// Reads token usage from the local session logs of Claude Code and Codex.
// Log files are append-only, so each scan only reads the bytes added since the last one.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CACHE_VERSION = 1;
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
const n = (v) => (Number.isFinite(v) ? v : 0);

const newState = (provider) => ({ provider, offset: 0, session: null, cwd: null, title: null, entries: {} });

// An entry is [timestampMs, model, sessionId, input, cacheWrite, cacheRead, output]; input excludes cache.
function readClaudeLine(state, line) {
  if (!state.cwd && line.includes('"cwd"')) state.cwd = parse(line)?.cwd ?? null;
  if (line.includes('-title"')) {
    const o = parse(line);
    if (o?.type === 'custom-title' && o.customTitle) { state.title = o.customTitle; state.customTitle = true; }
    else if (o?.type === 'ai-title' && o.aiTitle && !state.customTitle) state.title = o.aiTitle;
  }
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return;
  const o = parse(line);
  const u = o?.type === 'assistant' && o.message?.usage;
  if (!u || o.message.model === '<synthetic>') return;
  state.session ??= o.sessionId;
  // One response spans several lines (one per content block); the last holds the final counts.
  const key = o.message.id || o.uuid;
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

function readCodexLine(state, line) {
  if (line.includes('"session_meta"')) {
    const o = parse(line);
    if (o?.type === 'session_meta' && !state.session) {
      const { id, session_id: root, parent_thread_id: parent } = o.payload;
      state.thread = id;
      state.session = parent ? root ?? parent : id; // what Codex starts itself counts toward the session it belongs to
      state.cwd = o.payload.cwd;
    }
  } else if (line.includes('"turn_context"')) {
    const o = parse(line);
    if (o?.type === 'turn_context') state.model = o.payload.model ?? state.model;
  } else if (line.includes('"token_usage_record"')) {
    const o = parse(line);
    if (o?.type !== 'token_usage_record') return;
    state.exact = true;
    const p = o.payload;
    state.entries[p.response_id || `r${o.ordinal}`] =
      [Date.parse(o.timestamp), p.model || state.model || 'unknown', state.session, ...codexCounts(p.usage)];
  } else if (!state.exact && line.includes('"token_count"')) {
    // Older logs only have a running total. It restarts from zero at times.
    const o = parse(line);
    const total = o?.payload?.type === 'token_count' && o.payload.info?.total_token_usage;
    if (!total) return;
    const prev = state.prev && total.total_tokens >= state.prev.total_tokens ? state.prev : {};
    state.prev = total;
    const delta = {};
    for (const k of ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens']) {
      delta[k] = Math.max(0, n(total[k]) - n(prev[k]));
    }
    const counts = codexCounts(delta);
    if (!counts.some(Boolean)) return;
    state.seq = (state.seq ?? 0) + 1;
    state.entries[`${state.thread ?? state.session}:${state.seq}`] =
      [Date.parse(o.timestamp), state.model || 'unknown', state.session, ...counts];
  }
}

export class LogStore {
  constructor(dataDir) {
    this.cacheFile = path.join(dataDir, 'cache.json');
    this.files = null;
    this.running = null;
  }

  // Concurrent callers share one scan.
  scan() {
    this.running ??= this.#scan().finally(() => { this.running = null; });
    return this.running;
  }

  async #scan() {
    if (!this.files) {
      try {
        const saved = JSON.parse(await fsp.readFile(this.cacheFile, 'utf8'));
        this.files = saved.version === CACHE_VERSION ? saved.files : {};
      } catch { this.files = {}; }
    }
    const [claude, codex, archived] = await Promise.all([
      findLogs(path.join(claudeHome(), 'projects')),
      findLogs(path.join(codexHome(), 'sessions')),
      findLogs(path.join(codexHome(), 'archived_sessions')),
    ]);
    const queue = [
      ...claude.map((f) => [f, 'claude', readClaudeLine]),
      ...[...codex, ...archived].map((f) => [f, 'codex', readCodexLine]),
    ];
    let changed = false;
    const worker = async () => {
      for (let job; (job = queue.pop());) {
        const [file, provider, readLine] = job;
        try {
          const { size } = await fsp.stat(file);
          let state = this.files[file];
          if (!state || size < state.offset) state = newState(provider);
          if (size === state.offset) continue;
          // Work on a copy so a failed read cannot leave a half-updated state.
          const next = { ...state, entries: { ...state.entries } };
          next.offset = await readLines(file, state.offset, (l) => readLine(next, l));
          if (next.offset === state.offset) continue;
          this.files[file] = next;
          changed = true;
        } catch (err) {
          console.warn(`Skipped ${file}: ${err.message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: FILES_AT_ONCE }, worker));
    if (changed) await this.#save();
    this.codexTitles = await readCodexTitles();
  }

  async #save() {
    await fsp.mkdir(path.dirname(this.cacheFile), { recursive: true });
    const tmp = `${this.cacheFile}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ version: CACHE_VERSION, files: this.files }));
    await fsp.rename(tmp, this.cacheFile);
  }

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
  const firstSeen = (s) => Math.min(Infinity, ...Object.values(s.entries).slice(0, 1).map((e) => e[0]));
  const ordered = states.map((s) => [firstSeen(s), s]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const seen = new Set();
  const sessions = new Map();
  const info = new Map();
  for (const s of ordered) {
    const id = `${s.provider}:${s.session}`;
    const known = info.get(id) ?? {};
    info.set(id, { title: known.title ?? s.title, cwd: known.cwd ?? s.cwd });
  }
  for (const s of ordered) {
    for (const [key, [ts, model, sid, input, cacheWrite, cacheRead, output]] of Object.entries(s.entries)) {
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
