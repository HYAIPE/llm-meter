// Claude Code runs this as its status line and passes it the current plan limits. It saves them for the dashboard and
// prints them. This is the documented way to get the limits, and it needs no access to the Claude login.
// https://code.claude.com/docs/en/statusline
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const limitsFile = () => path.join(process.env.LLM_METER_DATA || fileURLToPath(new URL('../data', import.meta.url)), 'claude-limits.json');
const WINDOWS = ['five_hour', 'seven_day'];

// Several sessions report limits, and an idle one can repeat old numbers. Use only grows until the window resets, so the
// later window wins, and within one window the higher number.
export function mergeLimits(old, reported) {
  const merged = {};
  for (const key of WINDOWS) {
    const [a, b] = [old?.[key], reported?.[key]].map((w) => (Number.isFinite(w?.used_percentage) ? w : null));
    const [endA, endB] = [a?.resets_at ?? 0, b?.resets_at ?? 0];
    const best = !a || !b ? a ?? b : Math.abs(endA - endB) > 60 ? (endA > endB ? a : b) : a.used_percentage > b.used_percentage ? a : b;
    if (best) merged[key] = { used_percentage: best.used_percentage, resets_at: best.resets_at ?? null };
  }
  return merged;
}

export const readLimits = () => { try { return JSON.parse(fs.readFileSync(limitsFile(), 'utf8')); } catch { return null; } };

function main() {
  let reported;
  try { reported = JSON.parse(fs.readFileSync(0, 'utf8')).rate_limits; } catch { return; }
  if (!WINDOWS.some((k) => reported?.[k])) return; // absent until the first answer in a session
  const limits = mergeLimits(readLimits(), reported);
  const file = limitsFile();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ ...limits, updatedAt: Date.now() }));
    fs.renameSync(tmp, file);
  } catch { fs.rmSync(tmp, { force: true }); } // another session is saving right now; the next update will do
  console.log([['5h', limits.five_hour], ['week', limits.seven_day]].filter(([, w]) => w).map(([name, w]) => `${name} ${Math.round(w.used_percentage)}%`).join('  '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
