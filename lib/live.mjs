// What is running right now: open Claude Code sessions, active Codex threads and commands in other terminals.
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isExcluded } from './data.mjs';
import { claudeHome, codexHome, findLogs, readCodexTitles } from './logs.mjs';
import { clip, hideSecrets, safe } from './privacy.mjs';

const MIN = 60_000;
const CODEX_OPEN = 7 * 24 * 60 * MIN; // Windows can show an old time for a log that is still open, so look back further
const CODEX_RECENT = 120 * MIN; // Codex does not record which threads are open, so show recently active ones
const QUIET = 30 * MIN; // an unfinished turn with no output for this long is no longer counted as working
const DONE = 30 * MIN;
const FEED = 40;

// Like Promise.all over a list, but only a few at a time: logs can be large.
async function eachOf(list, work, atOnce = 6) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await work(list[i]); }
  }));
  return out;
}
const readJson = async (file) => { try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; } };
const fileName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() ?? '';

function describeTool(name, input) {
  const i = input && typeof input === 'object' ? input : {};
  const detail = i.description || i.command || i.cmd || (i.file_path && fileName(i.file_path)) || i.pattern || i.query || i.url || i.skill || i.prompt || '';
  const text = Array.isArray(detail) ? detail.join(' ') : typeof detail === 'string' ? detail : '';
  return clip(hideSecrets(text ? `${name}: ${text}` : name), 220);
}

const unmark = (s) => s.replace(/\*\*|```\w*/g, ''); // replies are Markdown, the feed is plain text
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((b) => typeof b.text === 'string').map((b) => b.text).join('\n') : '');
// Drops text that the tools add around what the person typed.
const typed = (s) => {
  const t = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  return /^(<|# AGENTS\.md|Caveat:)/.test(t) ? '' : t;
};

export function claudeEvents(rows) {
  const events = [];
  let model = null;
  for (const o of rows) {
    const at = Date.parse(o.timestamp);
    if (o.type === 'assistant' && o.message) {
      if (o.message.model !== '<synthetic>') model = o.message.model ?? model;
      for (const b of Array.isArray(o.message.content) ? o.message.content : []) {
        if (b.type === 'text' && b.text?.trim()) events.push({ at, kind: 'says', text: clip(hideSecrets(unmark(b.text))) });
        if (b.type === 'tool_use') events.push({ at, kind: 'does', text: describeTool(b.name, b.input) });
      }
    } else if (o.type === 'user' && !o.isMeta && o.message) {
      const text = typed(textOf(o.message.content));
      if (text) events.push({ at, kind: 'you', text: clip(hideSecrets(text)) });
      for (const b of Array.isArray(o.message.content) ? o.message.content : []) {
        if (b.type === 'tool_result' && b.is_error) events.push({ at, kind: 'error', text: clip(hideSecrets(textOf(b.content)) || 'Failed', 220) });
      }
    }
  }
  return { events, model };
}

export function codexEvents(rows) {
  const events = [];
  let model = null;
  let working = null;
  let turnAt = null;
  let lastAt = null;
  for (const o of rows) {
    const at = Date.parse(o.timestamp);
    if (at) lastAt = at;
    const p = o.payload ?? {};
    if (o.type === 'turn_context') model = p.model ?? model;
    if (o.type === 'event_msg') {
      if (p.type === 'task_started') { working = true; turnAt = at; }
      if (p.type === 'task_complete' || p.type === 'turn_aborted') working = false;
    }
    if (o.type !== 'response_item') continue;
    if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const text = p.role === 'user' ? typed(textOf(p.content)) : unmark(textOf(p.content)).trim();
      if (text) events.push({ at, kind: p.role === 'user' ? 'you' : 'says', text: clip(hideSecrets(text)) });
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      let input = p.arguments ?? p.input;
      if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = { command: input }; } }
      events.push({ at, kind: 'does', text: describeTool(p.name, input) });
    }
  }
  // In a long turn the start is far back in the log. Its end would be among the last lines, so without one it is still going.
  working ??= events.length > 0 && events.at(-1).kind !== 'says';
  return { events, model, working, turnAt, lastAt };
}

// Reads the last part of a log. Widens the window when huge lines leave too little to show.
const tails = new Map();
let keepText = false; // without it, what was said and done is dropped as soon as the status is known
async function readTail(file, interpret) {
  const { size, mtimeMs } = await fsp.stat(file);
  const known = tails.get(file);
  if (known?.size === size && known.mtimeMs === mtimeMs) return known;
  const fh = await fsp.open(file, 'r');
  let result;
  try {
    for (let want = 512 * 1024; ; want *= 4) {
      const length = Math.min(size, want);
      const { buffer, bytesRead } = await fh.read(Buffer.alloc(length), 0, length, size - length);
      let text = buffer.toString('utf8', 0, bytesRead);
      if (length < size) text = text.slice(text.indexOf('\n') + 1);
      const rows = [];
      for (const line of text.split('\n')) { try { rows.push(JSON.parse(line)); } catch { /* cut off or still being written */ } }
      result = interpret(rows);
      // The first time, also look for the start of a running turn.
      const needStart = !known && result.working && !result.turnAt;
      if (length === size || want >= (needStart ? 32 : 8) * 1024 * 1024 || (result.events.length >= 8 && !needStart)) break;
    }
  } finally { await fh.close(); }
  if (result.working) result.turnAt ??= known?.turnAt;
  const value = { ...result, events: result.events.slice(-FEED).map((e) => (keepText ? e : { at: e.at, kind: e.kind })), size, mtimeMs };
  tails.delete(file);
  tails.set(file, value);
  if (tails.size > 200) tails.delete(tails.keys().next().value);
  return value;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

let processes = { at: 0, list: [], running: null };
function scanProcesses() {
  if (Date.now() - processes.at > 20_000 && !processes.running) {
    // Command lines can hold private things, so only those of programs started from a terminal are asked for, and only
    // when they are shown. Of the others, just whether it is Codex, which runs inside node.exe.
    const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8;$all=@(Get-CimInstance Win32_Process);$shells=@{};foreach($p in $all){if($p.Name -match '^(powershell|pwsh|cmd|bash|wsl)\\.exe$'){$shells[$p.ProcessId]=1}};$all|ForEach-Object{[pscustomobject]@{pid=$_.ProcessId;ppid=$_.ParentProcessId;name=$_.Name;codex=$_.CommandLine -match '[\\\\/]@openai[\\\\/]codex[\\\\/]';cmd=if(${keepText ? '$true' : '$false'} -and $shells[$_.ParentProcessId]){$_.CommandLine}else{$null};start=if($_.CreationDate){([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0}}}|ConvertTo-Json -Compress`;
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    processes.running = new Promise((resolve) => {
      execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20_000, maxBuffer: 32 << 20 }, (err, out) => {
        try { const list = err ? null : JSON.parse(out); if (Array.isArray(list)) processes.list = keepText ? list : list.map((p) => ({ ...p, cmd: null })); } catch { /* keep the previous list */ }
        processes.at = Date.now();
        processes.running = null;
        resolve();
      });
    });
  }
}

// Says where a program runs, such as "PowerShell 1234 in VS Code". VS Code shows the same number on the terminal tab.
export function terminalOf(pid, list) {
  const byPid = new Map(list.map((p) => [p.pid, p]));
  let p = byPid.get(pid);
  let shell = null;
  for (let i = 0; p && i < 12; i++) {
    const up = byPid.get(p.ppid);
    if (!up || up.start > p.start) break;
    p = up;
    if (SHELL.test(p.name)) shell = p;
    else if (HOSTS[p.name.toLowerCase()]) return shell ? `${shellName(shell)} in ${HOSTS[p.name.toLowerCase()]}` : HOSTS[p.name.toLowerCase()];
  }
  return shell && shellName(shell);
}
const HOSTS = { 'code.exe': 'VS Code', 'cursor.exe': 'Cursor', 'windowsterminal.exe': 'Windows Terminal' };
const shellName = (p) => `${{ powershell: 'PowerShell', pwsh: 'PowerShell', cmd: 'Command Prompt', bash: 'Bash', wsl: 'WSL' }[p.name.toLowerCase().replace('.exe', '')]} ${p.pid}`;

const SHELL = /^(powershell|pwsh|cmd|bash|wsl)\.exe$/i;
const AGENT = /^(claude|codex)\.exe$/i;

// Commands running in terminals the person opened, leaving out everything started by Claude or Codex.
export function findTerminals(list) {
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const parentOf = (p) => { const q = byPid.get(p.ppid); return q && q.start <= p.start ? q : null; }; // ids get reused
  const kids = new Map();
  for (const p of list) { const q = parentOf(p); if (q) kids.set(q.pid, [...(kids.get(q.pid) ?? []), p]); }
  const commands = [];
  let idle = 0;
  for (const p of list) {
    const parent = parentOf(p);
    if (!SHELL.test(p.name) || (parent && !/^(code|cursor|windowsterminal|explorer|wt)\.exe$/i.test(parent.name))) continue;
    const found = [];
    let agent = false;
    const visit = (q) => {
      for (const k of kids.get(q.pid) ?? []) {
        if (AGENT.test(k.name) || k.codex) agent = true;
        else if (SHELL.test(k.name)) visit(k);
        // Console helpers, not commands: conhost comes with Windows, AMDRSServ with AMD graphics drivers.
        else if (k.pid !== process.pid && !/^(conhost|AMDRSServ)\.exe$/i.test(k.name)) found.push(k);
      }
    };
    visit(p);
    if (!found.length && !agent && parent) idle++;
    for (const k of found) commands.push({ pid: k.pid, name: k.name.replace(/\.exe$/i, ''), command: clip(hideSecrets(k.cmd || k.name), 240), startedAt: k.start, terminal: terminalOf(k.pid, list) });
  }
  return { commands: commands.sort((a, b) => b.startedAt - a.startedAt), idle };
}

async function openWindows() {
  const dir = path.join(claudeHome(), 'ide');
  let names = [];
  try { names = (await fsp.readdir(dir)).filter((f) => f.endsWith('.lock')); } catch { /* no editor connected */ }
  const locks = await Promise.all(names.map((f) => readJson(path.join(dir, f))));
  return locks.flatMap((l) => l?.workspaceFolders ?? []).filter((f) => typeof f === 'string'); // nothing else in there is used
}
const plain = (p) => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
// Prefers the open VS Code window that contains the folder, so the link switches to it.
export function windowFor(cwd, folders) {
  const best = folders.filter((f) => plain(cwd) === plain(f) || plain(cwd).startsWith(`${plain(f)}/`)).sort((a, b) => b.length - a.length)[0];
  return best ?? cwd;
}

async function claudeAgents(dir) {
  let names;
  try { names = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jsonl')); } catch { return []; }
  const agents = await eachOf(names, async (f) => {
    const file = path.join(dir, f);
    try {
      const [meta, { mtimeMs, birthtimeMs }] = await Promise.all([readJson(file.replace(/\.jsonl$/, '.meta.json')), fsp.stat(file)]);
      if (meta?.finished || Date.now() - mtimeMs > QUIET) return null;
      const { events, model } = await readTail(file, claudeEvents);
      return { id: f, title: safe(meta?.description, 200) || safe(meta?.agentType, 80) || 'Subagent', type: safe(meta?.agentType, 80), model, startedAt: birthtimeMs, activity: events.filter((e) => e.kind !== 'you').at(-1) ?? null };
    } catch { return null; }
  });
  return agents.filter(Boolean).sort((a, b) => a.startedAt - b.startedAt);
}

const transcripts = new Map();
async function findTranscript(id) {
  if (transcripts.has(id)) return transcripts.get(id);
  const root = path.join(claudeHome(), 'projects');
  for (const d of await fsp.readdir(root).catch(() => [])) {
    const file = path.join(root, d, `${id}.jsonl`);
    if (await fsp.access(file).then(() => true, () => false)) { transcripts.set(id, file); return file; }
  }
  return null; // a new session has no log until its first message
}

const STATUS = { busy: 'working', idle: 'idle', shell: 'background', waiting: 'waiting' };

async function claudeSessions(folders) {
  const dir = path.join(claudeHome(), 'sessions');
  const names = (await fsp.readdir(dir).catch(() => [])).filter((f) => /^\d+\.json$/.test(f));
  // An old list could describe a program that has since closed and passed on its id.
  const list = Date.now() - processes.at < MIN ? processes.list : [];
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const found = await Promise.all(names.map(async (f) => {
    const s = await readJson(path.join(dir, f));
    if (!Number.isInteger(s?.pid) || !/^[\w-]+$/.test(s.sessionId ?? '') || typeof s.cwd !== 'string' || !alive(s.pid)) return null;
    const proc = byPid.get(s.pid);
    // The id now belongs to another program, or to one that started after this session did.
    if (proc && (!/^(claude|node|bun)/i.test(proc.name) || (s.startedAt && proc.start > s.startedAt + MIN))) return null;
    const file = await findTranscript(s.sessionId);
    const log = file ? await readTail(file, claudeEvents).catch(() => null) : null;
    const status = STATUS[s.status] ?? 'idle';
    return {
      key: `claude:${s.pid}`, id: s.sessionId, provider: 'claude', status, waitingFor: typeof s.waitingFor === 'string' ? clip(hideSecrets(s.waitingFor), 220) : null,
      terminal: terminalOf(s.pid, list),
      title: s.name || null, cwd: s.cwd, project: fileName(s.cwd), window: windowFor(s.cwd, folders), model: log?.model ?? null,
      since: (status === 'working' && s.promptedAt) || s.statusUpdatedAt || s.startedAt, events: log?.events ?? [],
      agents: file && status !== 'idle' ? await claudeAgents(path.join(file.replace(/\.jsonl$/, ''), 'subagents')) : [],
    };
  }));
  return found.filter(Boolean);
}

const metas = new Map();
async function codexMeta(file) {
  if (metas.has(file)) return metas.get(file);
  const fh = await fsp.open(file, 'r');
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(1 << 20), 0, 1 << 20, 0);
    const first = JSON.parse(buffer.toString('utf8', 0, bytesRead).split('\n', 1)[0]);
    const p = first.payload;
    const meta = {
      id: p.id, cwd: p.cwd ?? '', startedAt: Date.parse(p.timestamp ?? first.timestamp),
      parent: p.parent_thread_id ? p.session_id ?? p.parent_thread_id : null, // the thread the person opened
      guardian: p.source?.subagent?.other === 'guardian', // Codex checking the risk of its own action
    };
    metas.set(file, meta);
    return meta;
  } finally { await fh.close(); }
}

let codexFiles = { at: 0, dir: null, list: [] };
async function codexSessions(folders) {
  const dir = path.join(codexHome(), 'sessions');
  if (codexFiles.dir !== dir || Date.now() - codexFiles.at > 10_000) codexFiles = { at: Date.now(), dir, list: await findLogs(dir) };
  const titles = await readCodexTitles();
  const found = await eachOf(codexFiles.list, async (file) => {
    try {
      const { mtimeMs } = await fsp.stat(file);
      if (Date.now() - mtimeMs > CODEX_OPEN) return null;
      const log = await readTail(file, codexEvents);
      const lastAt = Math.max(mtimeMs, log.lastAt ?? 0);
      const age = Date.now() - lastAt;
      if (age > CODEX_RECENT) return null;
      const meta = await codexMeta(file);
      if (meta.guardian) return null;
      const working = log.working && age < QUIET;
      return {
        parent: meta.parent, startedAt: meta.startedAt, key: `codex:${meta.id}`, id: meta.id, provider: 'codex', status: working ? 'working' : 'idle', waitingFor: null, terminal: null,
        title: titles[meta.id] ?? null, cwd: meta.cwd, project: fileName(meta.cwd), window: windowFor(meta.cwd, folders), model: log.model,
        since: (working && log.turnAt) || lastAt, events: log.events, agents: [],
      };
    } catch { return null; }
  });
  return nestThreads(found.filter(Boolean));
}

// Threads that Codex started itself go under the one the person opened, and only while they work.
export function nestThreads(threads) {
  const byId = new Map(threads.map((s) => [s.id, s]));
  return threads.filter(({ parent, ...s }) => {
    const owner = parent !== s.id && byId.get(parent);
    if (!owner) return true;
    if (s.status === 'working') owner.agents.push({ id: s.id, title: safe(s.title, 200) ?? 'Subagent', type: null, model: s.model, startedAt: s.startedAt || s.since, activity: s.events.filter((e) => e.kind !== 'you').at(-1) ?? null });
    return false;
  });
}

// An idle session that answered a short while ago counts as done. One that was interrupted does not.
export function withDone(s) {
  const done = s.status === 'idle' && Date.now() - s.since < DONE && s.events.at(-1)?.kind === 'says';
  return done ? { ...s, status: 'done' } : s;
}

const ORDER = ['waiting', 'working', 'background', 'done', 'idle'];
let current = null;
let currentAt = 0;

// Listing processes takes about a second of processor time, so it is only done for views that show them.
export function readLive({ scan = true, show = 'all', exclude = [] } = {}) {
  if (keepText !== (show === 'all')) {
    keepText = show === 'all';
    tails.clear();
    processes = { ...processes, at: 0, list: processes.list.map((p) => ({ ...p, cmd: null })) };
    current = null;
  }
  if (scan) scanProcesses();
  // Several open pages share one read.
  if (!current || Date.now() - currentAt > 1500) {
    currentAt = Date.now();
    const reading = current = (async () => {
      const folders = await openWindows();
      const sessions = (await Promise.all([claudeSessions(folders), codexSessions(folders)])).flat().map(withDone);
      sessions.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.since - a.since);
      return { sessions, terminals: findTerminals(processes.list), scanned: processes.at > 0 };
    })();
    reading.catch(() => { if (current === reading) current = null; });
  }
  return current.then((found) => ({ ...found, sessions: found.sessions.filter((s) => !isExcluded(s.cwd, exclude)) }));
}
