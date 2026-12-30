// Reads token usage from the local session logs of Claude Code and Codex.
// Log files are append-only, so each scan only reads the bytes added since the last one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dayStart, isExcluded, writeFile } from './data.mjs';
import { safe } from './privacy.mjs';

const CACHE_VERSION = 3;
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

const newState = (provider) => ({ provider, offset: 0, session: null, cwd: null, title: null, entries: {}, ...(provider === 'codex' ? { events: [] } : {}) });
const NEAR = 10 * 60_000; // an exact record and its total are written together, so further apart they are not the same
const BURST = 5000; // copied history is written in one go, while an answer takes a while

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
// Older versions only wrote the total. So a total only counts for what no exact record explains.
//   entries: thread and response id -> entry, from the exact records
//   events:  one for every change of the total, see below
// The numbers in a total do not identify it: it can restart from zero and come back to the same value, and threads that go
// on from the same history can reach the same one. The turn it belongs to does, since helper threads and forks get a copy of
// the turns, too. Logs from before Codex named its turns are compared by number and time, see summarize().
//   [what the total looked like, its turn or 0, time, model, input, cacheWrite, cacheRead, output, 1 if surely one response]
// Events that nothing is left of end after the time. The first two are only fingerprints.
const print = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 14);
const same = (a, b) => a.every((x, i) => x === b[i]);
const fits = (a, b) => a.every((x, i) => x <= b[i]);
const minus = (a, b) => a.map((x, i) => Math.max(0, x - b[i]));
const plus = (a, b) => a.map((x, i) => x + b[i]);
const NOTHING = [0, 0, 0, 0];

const seenInTurn = new WeakMap();
function nameEvent(state, text) {
  if (!state.turn) return 0;
  let counts = seenInTurn.get(state);
  if (!counts) {
    seenInTurn.set(state, counts = new Map());
    for (const [, id] of state.events) if (id) { const [base] = id.split('.'); counts.set(base, (counts.get(base) ?? 0) + 1); }
  }
  const base = print(`${state.turn} ${text}`);
  counts.set(base, (counts.get(base) ?? 0) + 1);
  return `${base}.${counts.get(base)}`;
}

// What was used since the total before this one.
function increase(prev, now, all, last, inherits) {
  // In a thread that continues another one, the first total includes the other.
  if (!prev) return inherits && last ? last : all;
  const up = now.map((x, i) => x - prev[i]);
  const restarted = up.some((x) => x < 0) || up[1] + up[2] > up[0] || (last && same(last, all) && prev.slice(0, 4).some(Boolean));
  return restarted ? all : [up[0] - up[1] - up[2], up[2], up[1], up[3]];
}

// Decides which of the exact records since the last total belong to a total that was already there, and which to `next`.
// Returns what is left of each total, and whether that was a guess.
function match(state, next) {
  const left = new Map();
  const later = [];
  let unsure = false;
  const away = (r, l) => (r.thread && r.thread === l.text ? -1 : Math.abs(r.at - state.events[l.i][2])); // its own total for the thread is proof
  const homeOf = (r) => (state.loose ?? []).filter((l) => {
    const rest = left.get(l.i) ?? state.events[l.i].slice(4, 8);
    if (rest.length < 4 || !fits(r.counts, rest)) return false;
    if (away(r, l) < 0) return true;
    if (r.turn && l.turn) return r.turn === l.turn;
    if (away(r, l) > NEAR) return false;
    if (r.model && r.model !== state.events[l.i][3]) { unsure ||= !next && same(r.counts, rest); return false; }
    return true;
  }).reduce((best, l) => (best && away(r, best) <= away(r, l) ? best : l), null);
  const giveTo = (r, l) => {
    left.set(l.i, minus(left.get(l.i) ?? state.events[l.i].slice(4, 8), r.counts));
    unsure ||= !(r.turn && l.turn) && away(r, l) > 2000;
  };
  for (const r of state.open ?? []) {
    const home = homeOf(r);
    const nearer = home && (!next || (r.thread !== next.text && away(r, home) < Math.abs(next.at - r.at)));
    if (nearer) giveTo(r, home); else later.push(r);
  }
  if (!next) return { left, unsure };
  const sum = () => later.reduce((a, r) => plus(a, r.counts), NOTHING);
  for (let i = 0; i < later.length && !fits(sum(), next.counts);) {
    const home = homeOf(later[i]);
    if (home) giveTo(later.splice(i, 1)[0], home); else i++;
  }
  // Exact records win if the two contradict each other.
  const rest = minus(next.counts, sum());
  return { left, rest, unsure: unsure || (rest.some(Boolean) && !fits(sum(), next.counts)) };
}

const covered = (e) => e.slice(0, 3);
const reduced = (e, rest) => (rest.some(Boolean) ? [...e.slice(0, 4), ...rest, e[8]] : covered(e));

function readCodexLine(state, line) {
  if (line.includes('"session_meta"')) {
    const o = parse(line);
    if (o?.type === 'session_meta' && o.payload && !state.session) {
      const { id, session_id: root, parent_thread_id: parent, forked_from_id: origin } = o.payload;
      state.thread = id;
      state.session = parent ? root ?? parent : id; // what Codex starts itself counts toward the session it belongs to
      state.cwd = o.payload.cwd;
      state.from = origin ?? parent ?? null;
      state.born = Date.parse(o.timestamp) || 0;
    }
  } else if (line.includes('"turn_context"') || line.includes('"task_started"')) {
    const o = parse(line);
    if (o?.type === 'turn_context') state.model = o.payload?.model ?? state.model;
    else if (o?.type !== 'event_msg' || o.payload?.type !== 'task_started') return;
    const id = o.payload?.turn_id;
    if (id) state.turn = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id) ? id : null; // others, such as counters, are not unique
  } else if (line.includes('"token_usage_record"')) {
    const o = parse(line);
    const p = o?.type === 'token_usage_record' && o.payload;
    if (!p?.usage) return;
    const at = Date.parse(o.timestamp);
    const counts = codexCounts(p.usage);
    const thread = p.thread_token_usage ? codexCounts(p.thread_token_usage).join('/') : null;
    // Copies keep the id of the thread they come from. Some providers give every thread the same response ids.
    const key = p.response_id ? `${p.thread_id ? `${p.thread_id}/` : ''}${p.response_id}`
      : `${p.thread_id ?? state.thread}/${thread ? `${p.turn_id}/${thread}` : `${o.ordinal ?? o.timestamp}/${counts.join('/')}`}`;
    if (key in state.entries) return;
    state.entries[key] = [at, p.model || state.model || 'unknown', state.session, ...counts];
    if (!counts.some(Boolean)) return;
    state.open = [...(state.open ?? []).slice(-199), { at, counts, thread, turn: p.turn_id ?? state.turn ?? null, model: p.model ?? null }];
  } else if (line.includes('"token_count"')) {
    const o = parse(line);
    const info = o?.payload?.type === 'token_count' && o.payload.info;
    const total = info?.total_token_usage;
    if (!total) return;
    const now = [total.input_tokens, total.cached_input_tokens, total.cache_write_input_tokens, total.output_tokens, total.total_tokens].map(n);
    if (state.prev && same(now, state.prev)) return; // repeated when only the plan limits changed
    const all = codexCounts(total);
    const last = info.last_token_usage ? codexCounts(info.last_token_usage) : null;
    const counts = increase(state.prev, now, all, last, state.from);
    state.prev = now;
    if (!counts.some(Boolean)) return;
    const at = Date.parse(o.timestamp);
    const text = all.join('/');
    let rest = counts;
    if (state.open?.length) {
      const found = match(state, { at, text, counts });
      for (const [i, some] of found.left) state.events[i] = reduced(state.events[i], some);
      rest = found.rest;
      if (found.unsure) state.uncertain = true;
      state.open = [];
    }
    const event = [print(text), nameEvent(state, text), at, state.model || 'unknown', ...rest, last && same(last, counts) ? 1 : 0];
    state.events.push(rest.some(Boolean) ? event : covered(event));
    state.loose = [...(state.loose ?? []), { i: state.events.length - 1, text, turn: state.turn ?? null }].slice(-32).filter((l) => state.events[l.i].length > 3);
  }
}

// Logs that still exist are read again by a new version. For deleted ones the old numbers are all there is: correct what is
// certainly wrong, and mark what may be.

// Version 1 counted a response twice when its total came before its exact record, and counted what helper threads had
// copied from their parent.
export function fromVersion1(state) {
  const old = { ...state, title: safe(state.title, 200), entries: { ...state.entries }, old: true };
  if (state.provider !== 'codex') return old;
  old.events = [];
  const helper = state.thread && state.thread !== state.session;
  const isTotal = (k) => k.startsWith(`${state.thread ?? state.session}:`);
  const exact = Object.entries(state.entries).filter(([k]) => !isTotal(k));
  for (const k of Object.keys(old.entries).filter(isTotal)) {
    const t = old.entries[k];
    const twin = exact.findIndex(([, e]) => Math.abs(e[0] - t[0]) <= NEAR && [3, 4, 5, 6].every((i) => e[i] === t[i]));
    if (twin >= 0) exact.splice(twin, 1);
    if (twin >= 0 || (helper && state.exact)) delete old.entries[k];
    else if (helper || state.exact) old.uncertain = true;
  }
  return old;
}

// Version 2 lost usage when a total came back to an earlier value, and counted usage twice when several exact records
// followed their total. Neither can be repaired without the log, but both leave traces.
export function fromVersion2({ totals, open, prev, recent, inherits, origin, version1, ...state }) {
  const old = { ...state, old: true };
  if (state.provider !== 'codex') return old;
  old.from = origin ?? (state.thread !== state.session ? state.session : null);
  old.events = Object.entries(totals ?? {}).map(([text, e]) => (e ? [print(text), 0, e[0], e[1], ...e.slice(3, 7), 0] : [print(text), 0, 0]));
  const values = Object.keys(totals ?? {}).map((text) => text.split('/').map(Number));
  const restarted = values.some((v, i) => i && !fits(values[i - 1], v));
  const twice = Object.values(totals ?? {}).some((t) => t && Object.values(state.entries).some((e) => Math.abs(e[0] - t[0]) <= NEAR && fits(e.slice(3, 7), t.slice(3, 7))));
  if (restarted || twice) old.uncertain = true;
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

// Files that hold a copy of the history: from before a conversion, set aside as unreadable, or left by a crash while saving.
const BACKUP = /^cache\.(?:v\d+(?:-\d+)?|unreadable-\d+)\.json$/;
const LEFTOVER = /^cache\.json\.\d+\.\w+\.tmp$/;
const readJson = (text) => { try { return JSON.parse(text); } catch { return null; } };
const isEmpty = (s) => !Object.values(s.entries).some(Boolean) && !s.events?.some((e) => e.length > 3);

export class LogStore {
  constructor(dir, settings = () => ({ exclude: [], keepDays: 0, historyFrom: 0 })) {
    this.dir = dir;
    this.cacheFile = path.join(dir, 'cache.json');
    this.settings = settings;
    this.files = null;
    this.dirty = false; // whether there is something to save
    this.floor = 0; // nothing from before this time comes back, whatever happens to the settings
    this.running = null;
    this.last = Promise.resolve();
    this.skipped = new Map(); // logs of excluded projects, remembered only while running
  }

  // Scanning, converting and clearing never overlap.
  #alone(work) {
    const done = this.last.then(work);
    this.last = done.catch(() => {});
    return done;
  }

  // Concurrent callers share one scan.
  scan() {
    this.running ??= this.#alone(() => this.#scan()).finally(() => { this.running = null; });
    return this.running;
  }

  // Forgets the usage from before `historyFrom`, which has to be saved first: then nothing comes back if this is cut short.
  // Only touches LLM Meter's own files in its own folder. Returns the names of those that still hold old usage.
  clear() {
    return this.#alone(async () => {
      const failed = [];
      try {
        if (!this.files) await this.#load();
        this.#trim();
        this.#save();
      } catch { failed.push('cache.json'); }
      return [...failed, ...this.#ownFiles(BACKUP, LEFTOVER).filter((name) => { try { fs.unlinkSync(path.join(this.dir, name)); return false; } catch { return true; } })];
    });
  }

  #ownFiles(...patterns) {
    let found = [];
    try { found = fs.readdirSync(this.dir, { withFileTypes: true }); } catch { /* no folder yet */ }
    return found.filter((e) => !e.isDirectory() && patterns.some((p) => p.test(e.name))).map((e) => e.name);
  }

  async #load() {
    let text;
    try { text = await fsp.readFile(this.cacheFile, 'utf8'); } catch (err) {
      if (err.code !== 'ENOENT') throw err; // reading it later is better than starting over
      this.files = {};
      return;
    }
    const saved = readJson(text);
    this.floor = n(saved?.from);
    if (saved?.version === CACHE_VERSION && saved.files) { this.files = saved.files; return; }
    // Keep what is about to be converted or cannot be read. Deleted logs have no other record.
    const convert = saved?.files && { 1: fromVersion1, 2: fromVersion2 }[saved.version];
    const backup = (name) => path.join(this.dir, `cache.${name}.json`);
    const name = convert ? `v${saved.version}` : `unreadable-${Date.now()}`;
    let there = null;
    try { there = fs.readFileSync(backup(name), 'utf8'); } catch { /* the usual case */ }
    if (there !== text) writeFile(backup(readJson(there) ? `${name}-${Date.now()}` : name), text);
    this.files = convert ? Object.fromEntries(Object.entries(saved.files).map(([f, s]) => [f, convert(s)])) : {};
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
    const worker = async () => {
      for (let job; (job = queue.pop());) {
        const [file, provider, readLine] = job;
        try {
          const { size, mtimeMs } = await fsp.stat(file);
          const known = this.files[file];
          let state = known?.old ? null : known;
          if (state?.size === size && state.mtimeMs === mtimeMs) continue;
          if (this.skipped.get(file) === size) continue;
          if (known?.offset && (size < known.offset || (known.mark && known.mark !== await markAt(file, known.offset)))) {
            // Another log took its place. The first one's usage stays, like that of any deleted log.
            this.files[`${file}#${known.mark ?? known.offset}`] = known;
            state = null;
          }
          state ??= newState(provider);
          // Work on a copy so a failed read cannot leave a half-updated state.
          const next = { ...state, entries: { ...state.entries }, ...(state.events ? { events: [...state.events] } : {}) };
          next.offset = await readLines(file, state.offset, (l) => readLine(next, l));
          if (isExcluded(next.cwd, this.settings().exclude)) { this.skipped.set(file, size); continue; }
          next.mark = await markAt(file, next.offset);
          Object.assign(next, { size, mtimeMs });
          this.files[file] = next;
          this.dirty = true;
        } catch (err) {
          console.warn(`Skipped ${path.basename(file)}: ${err.code ?? err.name}`);
        }
      }
    };
    await Promise.all(Array.from({ length: FILES_AT_ONCE }, worker));
    // Archiving moves a log, and its old place would keep an earlier state of the same thread. If there is more in that
    // than in the new one, both stay, and summarize() sorts out what they share.
    const threads = new Map([...present].map((f) => this.files[f]).filter((s) => s?.thread).map((s) => [s.thread, s]));
    for (const [f, s] of Object.entries(this.files)) {
      const now = s.thread && !present.has(f) && threads.get(s.thread);
      if (!now) continue;
      const more = Object.keys(s.entries).some((k) => !(k in now.entries)) || (s.events?.length ?? 0) > now.events.length;
      if (!more || s.old) { delete this.files[f]; this.dirty = true; }
    }
    this.#trim();
    if (this.dirty) this.#save();
    this.#cleanBackups();
    this.codexTitles = await readCodexTitles();
  }

  #from() {
    const { keepDays, historyFrom } = this.settings();
    return Math.max(historyFrom, keepDays ? dayStart(keepDays - 1) : 0, this.floor);
  }

  // Drops what the settings say not to keep.
  #trim() {
    const { exclude } = this.settings();
    const from = this.floor = this.#from();
    const drop = () => { this.dirty = true; };
    const continued = new Set(Object.values(this.files).map((s) => s.from));
    for (const [f, s] of Object.entries(this.files)) {
      if (isExcluded(s.cwd, exclude)) { delete this.files[f]; drop(); continue; }
      if (!from) continue;
      // What is left says that something was here, but not when or how much. Without it, a copy would count as new.
      for (const [k, e] of Object.entries(s.entries)) if (e && !(e[0] >= from)) { s.entries[k] = 0; drop(); }
      s.events?.forEach((e, i) => { if (e[2] && !(e[2] >= from)) { s.events[i] = [e[0], e[1], 0]; drop(); } });
      s.loose = s.loose?.filter((l) => s.events[l.i].length > 3);
      if (isEmpty(s) && !continued.has(s.thread) && !fs.existsSync(f)) { delete this.files[f]; drop(); }
    }
  }

  // The same rules hold for copies of the history. One that cannot be read cannot be checked, so it goes.
  #cleanBackups() {
    const { exclude } = this.settings();
    const from = this.#from();
    const rules = JSON.stringify([exclude, from]);
    if (rules === this.cleaned || (!exclude.length && !from)) return;
    for (const name of this.#ownFiles(BACKUP)) {
      const file = path.join(this.dir, name);
      try {
        const text = fs.readFileSync(file, 'utf8');
        const saved = readJson(text);
        if (!saved?.files) { fs.unlinkSync(file); continue; }
        for (const [f, s] of Object.entries(saved.files)) {
          for (const list of [s.entries, s.totals ?? {}]) for (const [k, e] of Object.entries(list)) if (e && !(e[0] >= from)) delete list[k];
          if (isExcluded(s.cwd, exclude) || (from && ![s.entries, s.totals ?? {}].some((list) => Object.values(list).some(Boolean)))) delete saved.files[f];
        }
        const kept = JSON.stringify(saved);
        if (kept !== text) writeFile(file, kept);
      } catch (err) { console.warn(`Could not clean ${name}: ${err.code ?? err.name}`); return; } // tries again at the next scan
    }
    this.cleaned = rules;
  }

  #save() {
    writeFile(this.cacheFile, JSON.stringify({ version: CACHE_VERSION, from: this.floor, files: this.files }));
    this.dirty = false;
  }

  sessions() {
    if (this.files) this.#trim(); // the settings may have changed since the last scan
    return summarize(Object.values(this.files ?? {}), this.codexTitles);
  }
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

// The threads that this one goes on from, nearest first.
function lineage(s, byThread) {
  const ids = new Set();
  const up = (x) => x?.from ?? (x && x.session !== x.thread ? x.session : null);
  for (let id = up(s); id && id !== s.thread && !ids.has(id);) { ids.add(id); id = up(byThread.get(id)?.[0]); }
  return [...ids];
}

// Finds the events that only repeat what another thread, or another file of the same thread, already has.
// Also returns the logs for which that could not be decided.
function findCopies(states, byThread) {
  const copies = new Set();
  const unsure = new Set();
  const lines = new Map(states.map((s) => [s, lineage(s, byThread)]));
  // Same turn, same event. The original is the oldest, or else the one in the thread that was there first.
  const originals = new Map();
  for (const s of [...states].sort((a, b) => lines.get(a).length - lines.get(b).length)) {
    for (const e of s.events) {
      const first = e[1] && originals.get(e[1]);
      if (!first || e[2] < first[2]) originals.set(e[1], e);
    }
  }
  for (const s of states) for (const e of s.events) if (e[1] && originals.get(e[1]) !== e) copies.add(e);

  for (const s of states) {
    const twins = byThread.get(s.thread);
    const known = new Set(twins.slice(0, twins.indexOf(s)).flatMap((t) => t.events.map((e) => `${e[0]} ${e[2]}`)));
    if (known.size) for (const e of s.events) if (known.has(`${e[0]} ${e[2]}`)) copies.add(e);
    // Without turns: a new thread starts with everything it copied, written at once, and all of it is older elsewhere.
    const line = lines.get(s);
    if (!line.length) continue;
    const looks = new Map();
    for (const e of line.flatMap((id) => byThread.get(id) ?? []).flatMap((t) => t.events)) {
      const l = looks.get(e[0]);
      looks.set(e[0], { at: Math.min(e[2], l?.at ?? Infinity), named: Boolean(e[1]) && (l?.named ?? true) });
    }
    let alone = 0;
    for (const [i, e] of s.events.entries()) {
      if (i && e[2] - s.events[i - 1][2] > BURST) break;
      if (copies.has(e)) continue;
      const l = looks.get(e[0]);
      if (l && !(l.named && e[1]) && l.at <= e[2]) {
        copies.add(e);
        if (!i && s.born && Math.abs(e[2] - s.born) > BURST) unsure.add(s);
      } else if (byThread.has(line[0]) || ++alone > 1) {
        if (alone > 1) unsure.add(s); // looks copied, but from a thread that is not here
        break;
      }
    }
  }
  return { copies, unsure };
}

// Merges files into sessions. Subagent logs carry the parent's session id, so they fold into it.
function summarize(states, codexTitles = {}) {
  const codex = states.filter((s) => s.events && s.thread);
  const byThread = Map.groupBy ? Map.groupBy(codex, (s) => s.thread) : codex.reduce((m, s) => m.set(s.thread, [...(m.get(s.thread) ?? []), s]), new Map());
  const { copies, unsure } = findCopies(codex, byThread);
  const usage = new Map(states.map((s) => {
    const list = Object.entries(s.entries).filter(([, e]) => e).map(([key, e]) => [key, e, false]);
    if (!s.events) return [s, list];
    // Exact records that came after their total are settled when the next total comes. Until then, look ahead.
    const { left, unsure: guessed } = match(s, null);
    if (guessed) unsure.add(s);
    s.events.forEach((e, i) => {
      const now = left.has(i) ? reduced(e, left.get(i)) : e;
      if (now.length > 3 && !copies.has(e)) list.push([null, [now[2], now[3], s.session, ...now.slice(4, 8)], !now[8] || left.has(i)]);
    });
    return [s, list];
  }));
  const firstSeen = new Map(states.map((s) => [s, usage.get(s).reduce((a, [, e]) => (e[0] < a ? e[0] : a), Infinity)]));
  const ordered = [...states].sort((a, b) => (firstSeen.get(a) === firstSeen.get(b) ? 0 : firstSeen.get(a) - firstSeen.get(b)));
  const sessions = new Map();
  const info = new Map();
  for (const s of ordered) {
    const id = `${s.provider}:${s.session}`;
    const known = info.get(id) ?? {};
    info.set(id, { title: known.title ?? s.title, cwd: known.cwd ?? s.cwd });
  }
  // Resumed sessions and forks copy old responses. A response id without its thread is only compared within the family.
  const seen = new Set();
  const nameless = new Set();
  const roots = new Map(codex.map((s) => [s, lineage(s, byThread).at(-1) ?? s.thread]));
  const isNew = (s, key) => {
    if (s.provider !== 'codex') { const had = seen.has(key); seen.add(key); return !had; }
    const cut = key.indexOf('/');
    const inFamily = `${roots.get(s) ?? s.session} ${key.slice(cut + 1)}`;
    const had = cut < 0 ? seen.has(inFamily) : seen.has(key) || nameless.has(inFamily);
    seen.add(key).add(inFamily);
    if (cut < 0) nameless.add(inFamily);
    return !had;
  };
  for (const s of states) for (const [key, e] of Object.entries(s.entries)) if (!e) isNew(s, key); // cleared, so copies do not count either
  for (const s of ordered) {
    for (const [key, [ts, model, sid, input, cacheWrite, cacheRead, output], guess] of usage.get(s)) {
      if ((key && !isNew(s, key)) || !Number.isFinite(ts)) continue;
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
      if (s.uncertain || unsure.has(s)) out.uncertain = true;
      out.start = Math.min(out.start, ts);
      out.end = Math.max(out.end, ts);
      const day = localDay(ts);
      const slot = `${day}|${model}`;
      let u = out.use.get(slot);
      if (!u) out.use.set(slot, (u = { day, model, responses: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }));
      if (guess) u.inferred = (u.inferred ?? 0) + 1;
      u.responses++; u.input += input; u.cacheWrite += cacheWrite; u.cacheRead += cacheRead; u.output += output;
    }
  }
  return [...sessions.values()].map((s) => ({ ...s, use: [...s.use.values()] })).sort((a, b) => b.end - a.end);
}
