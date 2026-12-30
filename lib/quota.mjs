// Plan limits, as reported by Claude Code and Codex themselves. Neither login is read here.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeHome, codexHome } from './logs.mjs';
import { safe } from './privacy.mjs';
import { readLimits } from './statusline.mjs';

const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const system = (name) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);

const TIMEOUT = 20_000;
const label = (mins) => (!(mins > 0) ? 'Limit' : mins === 300 ? '5-hour' : mins === 10080 ? 'Weekly'
  : mins % 1440 === 0 ? `${mins / 1440}-day` : `${Math.round(mins / 60)}-hour`);

// For a tool that is not on this computer. The pages leave it out unless there is nothing else to show.
const missing = (message) => Object.assign(new Error(message), { missing: true });

export function claudeWindows(limits) {
  return [['five_hour', 300], ['seven_day', 10080]].filter(([key]) => Number.isFinite(limits[key]?.used_percentage)).map(([key, minutes]) => ({
    label: label(minutes), minutes, used: limits[key].used_percentage, resetsAt: limits[key].resets_at ? limits[key].resets_at * 1000 : null,
  }));
}

async function claude() {
  if (!fs.existsSync(claudeHome())) throw missing('Claude Code was not found.');
  const limits = readLimits();
  if (!limits) throw new Error('Run setup-claude.bat to show Claude limits. Already done? They appear after the next answer in Claude Code.');
  return { plan: null, windows: claudeWindows(limits), updatedAt: limits.updatedAt };
}

const list = (v) => (v && typeof v === 'object' ? Object.values(v) : []).filter((x) => x && typeof x === 'object');
export function codexWindows(result) {
  const byId = list(result?.rateLimitsByLimitId);
  const limits = byId.length ? byId : list([result?.rateLimits]);
  return limits.flatMap((l) => list([l.primary, l.secondary]).filter((w) => Number.isFinite(w.usedPercent)).map((w) => ({
    label: label(w.windowDurationMins) + (l.limitId && l.limitId !== 'codex' ? ` (${safe(String(l.limitName ?? l.limitId), 40)})` : ''),
    minutes: w.windowDurationMins > 0 ? w.windowDurationMins : 0, used: Math.max(0, w.usedPercent), resetsAt: Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt * 1000 : null,
  })));
}

// Asks the installed Codex CLI.
function codex() {
  return new Promise((resolve, reject) => {
    // Codex is a .cmd file for many people, which needs a shell. The variable stops the shell from also looking in the
    // current folder for something called codex.
    const p = spawn('codex app-server', {
      shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: os.homedir(), env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' },
    });
    const send = (o) => p.stdin.write(`${JSON.stringify(o)}\n`);
    const stop = () => { if (p.exitCode === null && p.pid) spawn(system('taskkill.exe'), ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => p.kill()); };
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      p.stdin.end(); // Codex exits when its input closes, or else gets stopped
      const late = setTimeout(stop, 5000);
      p.on('exit', () => clearTimeout(late));
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => { finish(new Error('Codex did not answer in time.')); stop(); }, TIMEOUT);
    p.on('error', finish);
    p.stdin.on('error', () => {});
    p.on('exit', () => finish(fs.existsSync(codexHome())
      ? new Error('Codex did not start. Check that the codex command works in a terminal.') : missing('Codex was not found.')));
    const read = (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m?.id !== 1 && m?.id !== 2) return;
      if (m.error) finish(new Error(/auth/i.test(m.error.message) ? 'Sign in to Codex to show its limits.' : `Codex: ${safe(m.error.message, 200) ?? 'unknown error'}`));
      else if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read' }); }
      else if (!m.result || typeof m.result !== 'object') finish(new Error('Codex gave an answer this version does not understand.'));
      else finish(null, { plan: safe(m.result.rateLimits?.planType, 40), windows: codexWindows(m.result) });
    };
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      if (done) return;
      buf += d;
      for (let i; !done && (i = buf.indexOf('\n')) !== -1;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); read(line); }
      if (buf.length > 1 << 20) { finish(new Error('Codex gave an answer this version does not understand.')); stop(); }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'llm-meter', version } } });
  });
}

// Caches answers, since each Codex check starts a program and goes online. Keeps the last good answer on failure.
export class QuotaStore {
  #slots = {
    claude: { every: 2000, read: claude, data: null, checkedAt: 0, error: null, running: null },
    codex: { every: 300_000, read: codex, data: null, checkedAt: 0, error: null, running: null },
  };

  async get(force = false) {
    const all = await Promise.all(Object.entries(this.#slots).map(async ([name, s]) => {
      if (Date.now() - s.checkedAt >= Math.min(s.every, force ? 60_000 : Infinity)) {
        s.running ??= s.read()
          .then((d) => { s.data = { updatedAt: Date.now(), ...d }; s.error = null; s.missing = false; }, (e) => { s.error = e.message; s.missing = Boolean(e.missing) && !s.data; })
          .finally(() => { s.checkedAt = Date.now(); s.running = null; });
        await s.running;
      }
      return [name, { plan: null, windows: [], updatedAt: null, ...s.data, error: s.error, missing: s.missing }];
    }));
    return Object.fromEntries(all);
  }
}
