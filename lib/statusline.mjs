// Claude Code runs this as its status line and passes it the current plan limits. It saves them for the dashboard and
// prints them. This is the documented way to get the limits, and it needs no access to the Claude login.
// https://code.claude.com/docs/en/statusline
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dataDir, writeFile } from './data.mjs';

export const limitsFile = () => path.join(dataDir(), 'claude-limits.json');
const WINDOWS = ['five_hour', 'seven_day'];

// Several sessions report limits, and an idle one can repeat old numbers. Use only grows until the window resets, so the
// later window wins, and within one window the higher number.
export function mergeLimits(old, reported) {
  const merged = {};
  for (const key of WINDOWS) {
    const [a, b] = [old?.[key], reported?.[key]].map((w) => (Number.isFinite(w?.used_percentage) && w.used_percentage >= 0 ? w : null));
    const [endA, endB] = [a?.resets_at ?? 0, b?.resets_at ?? 0];
    const best = !a || !b ? a ?? b : Math.abs(endA - endB) > 60 ? (endA > endB ? a : b) : a.used_percentage > b.used_percentage ? a : b;
    if (best) merged[key] = { used_percentage: best.used_percentage, resets_at: Number.isFinite(best.resets_at) ? best.resets_at : null };
  }
  return merged;
}

// Claude does not say which account a number belongs to. But when a session reports something else than it did before,
// it just heard from Claude, so that is the truth, also after signing in to another account. A repeat is old news.
export function addReport(saved, reported, session) {
  const windows = mergeLimits(null, reported);
  const text = JSON.stringify(windows);
  const { [session]: before, ...others } = saved?.reports ?? {};
  if (before === text) return null;
  const limits = before === undefined ? mergeLimits(saved, reported) : { ...mergeLimits(null, saved), ...windows };
  return { ...limits, updatedAt: Date.now(), reports: Object.fromEntries([...Object.entries(others).slice(-49), [session, text]]) };
}

export const readLimits = () => { try { return JSON.parse(fs.readFileSync(limitsFile(), 'utf8')); } catch { return null; } };

// Several sessions can save at the same moment, and each must build on what the other wrote.
function locked(file, work) {
  const lock = `${file}.lock`;
  for (let i = 0; i < 40; i++) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); } catch (err) {
      if (err.code === 'EEXIST') { try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { force: true }); } catch { /* just released */ } }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 + Math.random() * 15);
      continue;
    }
    try { return work(); } finally { fs.rmSync(lock, { force: true }); }
  }
  return undefined; // the next update will do
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  const reported = input?.rate_limits;
  if (!WINDOWS.some((k) => reported?.[k])) return; // absent until the first answer in a session
  const session = crypto.createHash('sha256').update(String(input.session_id)).digest('hex').slice(0, 12);
  try {
    const file = limitsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    locked(file, () => {
      const next = addReport(readLimits(), reported, session);
      if (next) writeFile(file, JSON.stringify(next));
    });
  } catch { /* showing the limits below still works */ }
  const limits = readLimits() ?? mergeLimits(null, reported);
  console.log([['5h', limits.five_hour], ['week', limits.seven_day]].filter(([, w]) => w).map(([name, w]) => `${name} ${Math.round(w.used_percentage)}%`).join('  '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
