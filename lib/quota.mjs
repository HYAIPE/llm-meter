// Plan limits, as reported by Claude Code and Codex themselves. Neither login is read here.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { claudeHome, codexHome } from './logs.mjs';
import { readLimits } from './statusline.mjs';

const TIMEOUT = 20_000;
const label = (mins) => (mins === 300 ? '5-hour' : mins === 10080 ? 'Weekly'
  : mins % 1440 === 0 ? `${mins / 1440}-day` : `${Math.round(mins / 60)}-hour`);

// For a tool that is not on this computer. The pages leave it out unless there is nothing else to show.
const missing = (message) => Object.assign(new Error(message), { missing: true });

export function claudeWindows(limits) {
  return [['five_hour', 300], ['seven_day', 10080]].filter(([key]) => limits[key]).map(([key, minutes]) => ({
    label: label(minutes), minutes, used: limits[key].used_percentage, resetsAt: limits[key].resets_at ? limits[key].resets_at * 1000 : null,
  }));
}

async function claude() {
  if (!fs.existsSync(claudeHome())) throw missing('Claude Code was not found.');
  const limits = readLimits();
  if (!limits) throw new Error('Run setup-claude.bat to show Claude limits. Already done? They appear after the next answer in Claude Code.');
  return { plan: null, windows: claudeWindows(limits), updatedAt: limits.updatedAt };
}

export function codexWindows(result) {
  const byId = result.rateLimitsByLimitId ?? {};
  const limits = Object.keys(byId).length ? Object.values(byId) : [result.rateLimits].filter(Boolean);
  return limits.flatMap((l) => [l.primary, l.secondary].filter(Boolean).map((w) => ({
    label: label(w.windowDurationMins ?? 0) + (l.limitId && l.limitId !== 'codex' ? ` (${l.limitName ?? l.limitId})` : ''),
    minutes: w.windowDurationMins, used: w.usedPercent, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null,
  })));
}

// Asks the installed Codex CLI.
function codex() {
  return new Promise((resolve, reject) => {
    const p = spawn('codex app-server', { shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const send = (o) => p.stdin.write(`${JSON.stringify(o)}\n`);
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      p.stdin.end(); // Codex exits when its input closes
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => {
      finish(new Error('Codex did not answer in time.'));
      spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }, TIMEOUT);
    p.on('error', finish);
    p.stdin.on('error', () => {});
    p.on('exit', () => finish(fs.existsSync(codexHome())
      ? new Error('Codex did not start. Check that the codex command works in a terminal.') : missing('Codex was not found.')));
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) !== -1;) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.error && (m.id === 1 || m.id === 2)) finish(new Error(/auth/i.test(m.error.message) ? 'Sign in to Codex to show its limits.' : `Codex: ${m.error.message}`));
        else if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read' }); }
        else if (m.id === 2) finish(null, { plan: m.result.rateLimits?.planType ?? null, windows: codexWindows(m.result) });
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'llm-meter', version: '1.0.0' } } });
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
