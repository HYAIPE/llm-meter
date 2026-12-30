// Where LLM Meter keeps its own files, and the settings in them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Earlier versions kept their files next to the program, where an update or a shared folder could lose or expose them.
export const oldDataDir = () => fileURLToPath(new URL('../data', import.meta.url));

// A folder in this Windows user's own profile. Widget.cs looks in the same place and moves old files the same way.
export function dataDir() {
  if (process.env.LLM_METER_DATA) return path.resolve(process.env.LLM_METER_DATA);
  const dir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'LLM Meter');
  if (copyOldData(oldDataDir(), dir)) {
    // Says that this history came from there. Without it, the old copy is just never offered for deletion.
    try { writeFile(path.join(dir, 'moved.json'), JSON.stringify({ from: oldDataDir() })); } catch { /* see above */ }
  }
  return dir;
}

// The copies of the history in the old folder, which are only deleted when asked for separately. A folder with that name
// next to the program proves nothing, so this needs the note from when it was copied. Links are not followed.
export function oldHistory(dir) {
  const old = path.resolve(oldDataDir());
  try {
    const { from } = JSON.parse(fs.readFileSync(path.join(dir, 'moved.json'), 'utf8'));
    if (path.resolve(from).toLowerCase() !== old.toLowerCase() || !fs.lstatSync(old).isDirectory()) return [];
    if (path.resolve(dir).toLowerCase() === old.toLowerCase()) return [];
  } catch { return []; }
  return ['cache.json', 'cache.v1.json'].map((name) => path.join(old, name)).filter((f) => { try { return fs.lstatSync(f).isFile(); } catch { return false; } });
}

// Copies everything or nothing, and leaves the old folder as it was.
export function copyOldData(from, to) {
  if (fs.existsSync(to) || !fs.existsSync(from)) return false;
  const tmp = `${to}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.mkdirSync(tmp);
    for (const e of fs.readdirSync(from, { withFileTypes: true })) if (e.isFile()) fs.copyFileSync(path.join(from, e.name), path.join(tmp, e.name));
    fs.renameSync(tmp, to);
    return true;
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (!fs.existsSync(to)) throw err; // otherwise the widget or a status line just did the same
    return false;
  }
}

export function replaceFile(from, to) {
  for (let i = 0; ; i++) {
    // Windows refuses for a moment while another program has the file open.
    try { fs.renameSync(from, to); return; } catch (err) { if (i >= 5 || !/EPERM|EACCES|EBUSY/.test(err.code)) throw err; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
  }
}

// Readers see the old file or the new one, never half of it.
export function writeFile(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    replaceFile(tmp, file);
  } catch (err) { fs.rmSync(tmp, { force: true }); throw err; }
}

// show: 'all' adds what the agents are doing, 'names' stops at session names, 'private' hides those and folders too.
export const SHOW = ['all', 'names', 'private'];
const DEFAULTS = { show: 'names', exclude: [], keepDays: 0, historyFrom: 0 };

export function cleanSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    show: SHOW.includes(s.show) ? s.show : DEFAULTS.show,
    exclude: Array.isArray(s.exclude) ? [...new Set(s.exclude.filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean))].slice(0, 200) : [],
    keepDays: Number.isInteger(s.keepDays) && s.keepDays > 0 && s.keepDays <= 3650 ? s.keepDays : 0,
    historyFrom: Number.isFinite(s.historyFrom) && s.historyFrom > 0 ? s.historyFrom : 0,
  };
}

export const dayStart = (daysAgo) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - daysAgo); return d.getTime(); };

export class Settings {
  version = Date.now(); // goes up with every change, so the pages can tell an answer from before it

  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    let raw = null;
    let broken = false;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (err) { broken = err.code !== 'ENOENT'; }
    if (raw) { this.value = cleanSettings(raw); return; }
    // Whoever used LLM Meter before these settings existed keeps seeing what they saw. An unreadable file shows less.
    const usedBefore = !broken && ['cache.json', 'widget.json'].some((f) => fs.existsSync(path.join(dir, f)));
    this.value = cleanSettings({ show: usedBefore ? 'all' : broken ? 'private' : DEFAULTS.show });
    if (!broken) this.#save(this.value);
  }

  change(part) {
    const now = this.value;
    const next = cleanSettings({ ...now, ...part });
    // What was deleted stays deleted, also if a time limit is lifted later and the logs are still there.
    const limit = now.keepDays && next.keepDays !== now.keepDays ? dayStart(now.keepDays - 1) : 0;
    next.historyFrom = Math.max(now.historyFrom, next.historyFrom, limit);
    this.#save(next); // if this fails, nothing has changed
    this.version = Math.max(this.version + 1, Date.now());
    return (this.value = next);
  }

  #save(value) { writeFile(this.file, `${JSON.stringify(value, null, 2)}\n`); }
}

const plain = (p) => String(p).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
// An entry is a folder, which covers everything in it, or just a project's name.
export function isExcluded(cwd, exclude) {
  if (!cwd || !exclude.length) return false;
  const at = plain(cwd);
  return exclude.map(plain).some((x) => (x.includes('/') ? at === x || at.startsWith(`${x}/`) : at.split('/').includes(x)));
}
