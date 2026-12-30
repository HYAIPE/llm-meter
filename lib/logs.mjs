// Reads token usage from the local session logs of Claude Code and Codex.
// Log files are append-only, so each scan only reads the bytes added since the last one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isExcluded, writeFile } from './data.mjs';
import { safe } from './privacy.mjs';

const CACHE_VERSION = 2;
const FILES_AT_ONCE = 4;

export const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

export async function findLogs(dir) {
  let items;
  try { items = await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const nested = await Promise.all(items.map((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return findLogs(p);
    return e.isFile() && e.name.endsWith('.jsonl') ? [p] : [];
  }));
  return nested.flat();
}

// Calls onLine for each complete line from `offset`; returns the offset after the last one.
async function readLines(file, offset, onLine) {
  let carry = [];
  let consumed = offset;
  for await (const chunk of fs.createReadStream(file, { start: offset, highWaterMark: 1 << 20 })) {
    let from = 0;
    let nl;
    while ((nl = chunk.indexOf(10, from)) !== -1) {
      const part = chunk.subarray(from, nl);
      const line = carry.length ? Buffer.concat([...carry, part]) : part;
      carry = [];
      consumed += line.length + 1;
      onLine(line);
      from = nl + 1;
    }
    if (from < chunk.length) carry.push(chunk.subarray(from));
  }
  return consumed;
}

const parse = (line) => { try { return JSON.parse(line.toString('utf8')); } catch { return null; } };
const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

const newState = (provider) => ({ provider, offset: 0, session: null, cwd: null, title: null, entries: {} });
const SAME_RESPONSE = 10 * 60_000;

// An entry is [timestampMs, model, sessionId, input, cacheWrite, cacheRead, output]; input excludes cache.
function readClaudeLine(state, line) {
  if (!state.cwd && line.includes('"cwd"')) state.cwd = parse(line)?.cwd ?? null;
  if (line.includes('-title"')) {
    const o = parse(line);
    if (o?.type === 'custom-title' && o.customTitle) { state.title = safe(o.customTitle, 200); state.customTitle = true; }
    else if (o?.type === 'ai-title' && o.aiTitle && !state.customTitle) state.title = safe(o.aiTitle, 200);
  }
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return;
  const o = parse(line);
  const u = o?.type === 'assistant' && o.message?.usage;
  if (!u || o.message.model === '<synthetic>') return;
  state.session ??= o.sessionId;
  // One response spans several lines (one per content block); the last holds the final counts.
  const key = o.message.id || o.uuid || `${o.sessionId}:${o.timestamp}`;
  const old = state.entries[key];
  state.entries[key] = [
    old ? old[0] : Date.parse(o.timestamp), o.message.model, o.sessionId,
    n(u.input_tokens), n(u.cache_creation_input_tokens), n(u.cache_read_input_tokens),
    Math.max(n(u.output_tokens), old ? old[6] : 0),
  ];
}

const codexCounts = (u) => {
  const cached = n(u.cached_input_tokens);
  const written = n(u.cache_write_input_tokens);
  return [Math.max(0, n(u.input_tokens) - cached - written), written, cached, n(u.output_tokens)];
};

// Codex writes usage twice: an exact record for every response, and right after it a running total for the whole thread.
// Older versions only wrote the total. Every total is compared with the exact records since the one before it, and only
// what they do not explain is kept, so nothing counts twice and usage that only the totals show still counts.
//   entries: response id -> entry, from the exact records
//   totals:  the four totals as text -> entry with the unexplained rest, or 0 if the exact records explain all of it
// A helper thread starts with a copy of its parent's totals, but without the exact records. The copies have the same
// text as the originals, which is how summarize() tells that they are not new.
function readCodexLine(state, line) {
  if (line.includes('"session_meta"')) {
    const o = parse(line);
    if (o?.type === 'session_meta' && o.payload && !state.session) {
      const { id, session_id: root, parent_thread_id: parent, forked_from_id: origin } = o.payload;
      state.thread = id;
      state.session = parent ? root ?? parent : id; // what Codex starts itself counts toward the session it belongs to
      state.cwd = o.payload.cwd;
      if (origin) state.origin = origin;
      state.inherits = Boolean(parent || origin);
    }
  } else if (line.includes('"turn_context"')) {
    const o = parse(line);
    if (o?.type === 'turn_context') state.model = o.payload?.model ?? state.model;
  } else if (line.includes('"token_usage_record"')) {
    const o = parse(line);
    const p = o?.type === 'token_usage_record' && o.payload;
    if (!p?.usage) return;
    const key = p.response_id || `r${o.ordinal ?? o.timestamp}`;
    if (state.entries[key]) return;
    const at = Date.parse(o.timestamp);
    const counts = codexCounts(p.usage);
    state.entries[key] = [at, p.model || state.model || 'unknown', state.session, ...counts];
    // Its total may already be there, if the two were written the other way around.
    const twin = state.recent?.findLast((k) => {
      const t = state.totals[k];
      return t && Math.abs(at - t[0]) <= SAME_RESPONSE && counts.every((c, i) => c === t[i + 3]);
    });
    if (twin) state.totals[twin] = 0;
    else state.open = counts.map((c, i) => c + (state.open?.[i] ?? 0));
  } else if (line.includes('"token_count"')) {
    const o = parse(line);
    const info = o?.payload?.type === 'token_count' && o.payload.info;
    const total = info?.total_token_usage;
    if (!total) return;
    const all = codexCounts(total);
    const text = all.join('/');
    const prev = state.prev;
    if (prev && text === prev.text) return; // repeated when only the plan limits changed
    let fresh;
    // The total restarts from zero at times. In a thread that continues another one, the first total includes the other.
    const sum = n(total.total_tokens) || all.reduce((a, c) => a + c, 0);
    if (prev && sum >= prev.sum) fresh = all.map((c, i) => Math.max(0, c - prev.all[i]));
    else fresh = !prev && state.inherits && info.last_token_usage ? codexCounts(info.last_token_usage) : all;
    state.prev = { text, all, sum };
    if (!fresh.some(Boolean)) return;
    const rest = fresh.map((c, i) => Math.max(0, c - (state.open?.[i] ?? 0)));
    state.open = null;
    state.totals ??= {};
    state.recent = [...(state.recent ?? []).slice(-7), text];
    state.totals[text] ??= rest.some(Boolean) ? [Date.parse(o.timestamp), state.model || 'unknown', state.session, ...rest] : 0;
  }
}

// Version 1 counted a response twice when its total came before its exact record, and counted what helper threads had
// copied from their parent. Logs that still exist are simply read again. For deleted ones the old numbers are all there
// is: remove what is certainly double, and mark what may be.
export function fromVersion1(state) {
  const old = { ...state, title: safe(state.title, 200), entries: { ...state.entries }, version1: true };
  if (state.provider !== 'codex') return old;
  const helper = state.thread && state.thread !== state.session;
  const isTotal = (k) => k.startsWith(`${state.thread ?? state.session}:`);
  const exact = Object.entries(state.entries).filter(([k]) => !isTotal(k));
  for (const k of Object.keys(old.entries).filter(isTotal)) {
    const t = old.entries[k];
    const twin = exact.findIndex(([, e]) => Math.abs(e[0] - t[0]) <= SAME_RESPONSE && [3, 4, 5, 6].every((i) => e[i] === t[i]));
    if (twin >= 0) exact.splice(twin, 1);
    if (twin >= 0 || (helper && state.exact)) delete old.entries[k];
    else if (helper || state.exact) old.uncertain = true;
  }
  return old;
}

// A few bytes from before the point read so far. If they change, this is another file with the same name.
async function markAt(file, offset) {
  if (!offset) return null;
  const length = Math.min(256, offset);
  const fh = await fsp.open(file, 'r');
  try {
    const { buffer } = await fh.read(Buffer.alloc(length), 0, length, offset - length);
    return crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 16);
  } finally { await fh.close(); }
}

const dayStart = (daysAgo) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - daysAgo); return d.getTime(); };

export class LogStore {
  constructor(dir, settings = () => ({ exclude: [], keepDays: 0, historyFrom: 0 })) {
    this.dir = dir;
    this.cacheFile = path.join(dir, 'cache.json');
    this.settings = settings;
    this.files = null;
    this.running = null;
    this.skipped = new Map(); // logs of excluded projects, remembered only while running
  }

  // Concurrent callers share one scan.
  scan() {
    this.running ??= this.#scan().finally(() => { this.running = null; });
    return this.running;
  }

  async clear() {
    await this.running?.catch(() => {});
    if (!this.files) await this.#load();
    this.#trim();
    await this.#save();
    await fsp.rm(path.join(this.dir, 'cache.v1.json'), { force: true });
  }

  async #load() {
    let text;
    try { text = await fsp.readFile(this.cacheFile, 'utf8'); } catch (err) {
      if (err.code !== 'ENOENT') throw err; // reading it later is better than starting over
      this.files = {};
      return;
    }
    let saved = null;
    try { saved = JSON.parse(text); } catch { /* damaged */ }
    if (saved?.version === CACHE_VERSION && saved.files) { this.files = saved.files; return; }
    // Keep what is about to be converted or cannot be read. Deleted logs have no other record.
    const backup = path.join(this.dir, saved?.version === 1 ? 'cache.v1.json' : `cache.unreadable-${Date.now()}.json`);
    if (!fs.existsSync(backup)) await fsp.copyFile(this.cacheFile, backup);
    this.files = saved?.version === 1 && saved.files ? Object.fromEntries(Object.entries(saved.files).map(([f, s]) => [f, fromVersion1(s)])) : {};
  }

  async #scan() {
    if (!this.files) await this.#load();
    const excluded = JSON.stringify(this.settings().exclude);
    if (this.excluded !== excluded) { this.excluded = excluded; this.skipped.clear(); }
    const [claude, codex, archived] = await Promise.all([
      findLogs(path.join(claudeHome(), 'projects')),
      findLogs(path.join(codexHome(), 'sessions')),
      findLogs(path.join(codexHome(), 'archived_sessions')),
    ]);
    const queue = [
      ...claude.map((f) => [f, 'claude', readClaudeLine]),
      ...[...codex, ...archived].map((f) => [f, 'codex', readCodexLine]),
    ];
    const present = new Set(queue.map(([f]) => f));
    let changed = false;
    const worker = async () => {
      for (let job; (job = queue.pop());) {
        const [file, provider, readLine] = job;
        try {
          const { size, mtimeMs } = await fsp.stat(file);
          const known = this.files[file];
          let state = known?.version1 ? null : known;
          if (state?.size === size && state.mtimeMs === mtimeMs) continue;
          if (this.skipped.get(file) === size) continue;
          if (state?.offset && (size < state.offset || (state.mark && state.mark !== await markAt(file, state.offset)))) {
            // Another log took its place. The first one's usage stays, like that of any deleted log.
            this.files[`${file}#${state.mark}`] = state;
            state = null;
          }
          state ??= newState(provider);
          // Work on a copy so a failed read cannot leave a half-updated state.
          const next = { ...state, entries: { ...state.entries }, ...(state.totals ? { totals: { ...state.totals } } : {}) };
          next.offset = await readLines(file, state.offset, (l) => readLine(next, l));
          if (isExcluded(next.cwd, this.settings().exclude)) { this.skipped.set(file, size); continue; }
          next.mark = await markAt(file, next.offset);
          Object.assign(next, { size, mtimeMs });
          this.files[file] = next;
          changed = true;
        } catch (err) {
          console.warn(`Skipped ${path.basename(file)}: ${err.code ?? err.name}`);
        }
      }
    };
    await Promise.all(Array.from({ length: FILES_AT_ONCE }, worker));
    // Archiving moves a log. Its old place would keep an earlier state of the same thread.
    const threads = new Set([...present].map((f) => this.files[f]).filter((s) => s?.thread).map((s) => s.thread));
    for (const [f, s] of Object.entries(this.files)) if (s.thread && !present.has(f) && threads.has(s.thread)) { delete this.files[f]; changed = true; }
    if (this.#trim() || changed) await this.#save();
    this.codexTitles = await readCodexTitles();
  }

  // Drops what the settings say not to keep. Returns whether there was anything.
  #trim() {
    const { exclude, keepDays, historyFrom } = this.settings();
    const from = Math.max(historyFrom, keepDays ? dayStart(keepDays - 1) : 0);
    let dropped = false;
    for (const [f, s] of Object.entries(this.files)) {
      if (isExcluded(s.cwd, exclude)) { delete this.files[f]; dropped = true; continue; }
      for (const [k, e] of Object.entries(s.entries)) if (e[0] < from) { delete s.entries[k]; dropped = true; }
      // 0 still tells copies of this total apart from new usage, without saying anything about it.
      for (const [k, e] of Object.entries(s.totals ?? {})) if (e && e[0] < from) { s.totals[k] = 0; dropped = true; }
      if (!Object.keys(s.entries).length && !Object.values(s.totals ?? {}).some(Boolean) && !fs.existsSync(f)) { delete this.files[f]; dropped = true; }
    }
    return dropped;
  }

  async #save() { writeFile(this.cacheFile, JSON.stringify({ version: CACHE_VERSION, files: this.files })); }

  sessions() { return summarize(Object.values(this.files ?? {}), this.codexTitles); }
}

export async function readCodexTitles() {
  const titles = {};
  try {
    const text = await fsp.readFile(path.join(codexHome(), 'session_index.jsonl'), 'utf8');
    for (const line of text.split('\n')) {
      const o = line && parse(Buffer.from(line));
      if (o?.id && o.thread_name) titles[o.id] = o.thread_name;
    }
  } catch { /* no index yet */ }
  return titles;
}

const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Merges files into sessions. Subagent logs carry the parent's session id, so they fold into it.
function summarize(states, codexTitles = {}) {
  const firstSeen = (s) => Math.min(Infinity, ...[s.entries, s.totals ?? {}].map((x) => Object.values(x).find(Boolean)?.[0] ?? Infinity));
  const ordered = states.map((s) => [firstSeen(s), s]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const seen = new Set();
  const sessions = new Map();
  const info = new Map();
  const origins = new Map(ordered.filter((s) => s.origin).map((s) => [s.session, s.origin]));
  for (const s of ordered) {
    const id = `${s.provider}:${s.session}`;
    const known = info.get(id) ?? {};
    info.set(id, { title: known.title ?? s.title, cwd: known.cwd ?? s.cwd });
  }
  // A running total and its copies in helper and forked threads share the thread they all go back to.
  const family = (s) => { let id = s.session; for (let i = 0; origins.has(id) && i < 50; i++) id = origins.get(id); return `total:${id}:`; };
  for (const s of ordered) for (const [text, rest] of Object.entries(s.totals ?? {})) if (!rest) seen.add(`codex:${family(s)}${text}`);
  const usage = (s) => {
    const start = s.totals && family(s);
    return [...Object.entries(s.entries), ...Object.entries(s.totals ?? {}).filter(([, e]) => e).map(([text, e]) => [start + text, e])];
  };
  for (const s of ordered) {
    for (const [key, [ts, model, sid, input, cacheWrite, cacheRead, output]] of usage(s)) {
      const unique = `${s.provider}:${key}`;
      if (seen.has(unique) || !Number.isFinite(ts)) continue; // resumed sessions copy old messages
      seen.add(unique);
      const id = `${s.provider}:${sid}`;
      let out = sessions.get(id);
      if (!out) {
        const meta = info.get(id) ?? { cwd: s.cwd };
        out = {
          id: sid, provider: s.provider,
          title: (s.provider === 'codex' && codexTitles[sid]) || meta.title || null,
          project: meta.cwd ? meta.cwd.split(/[\\/]/).filter(Boolean).pop() : 'unknown',
          cwd: meta.cwd ?? null, start: ts, end: ts, use: new Map(),
        };
        sessions.set(id, out);
      }
      if (s.uncertain) out.uncertain = true;
      out.start = Math.min(out.start, ts);
      out.end = Math.max(out.end, ts);
      const day = localDay(ts);
      const slot = `${day}|${model}`;
      let u = out.use.get(slot);
      if (!u) out.use.set(slot, (u = { day, model, responses: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }));
      u.responses++; u.input += input; u.cacheWrite += cacheWrite; u.cacheRead += cacheRead; u.output += output;
    }
  }
  return [...sessions.values()].map((s) => ({ ...s, use: [...s.use.values()] })).sort((a, b) => b.end - a.end);
}
