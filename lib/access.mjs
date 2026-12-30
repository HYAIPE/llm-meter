// Who may read this server. Every program and every user on this computer can connect to it, so being local is not enough.
// The key lives in the data folder, and only this Windows user can open it, see lockKey. It is never sent: the widget and the dashboard
// send passes signed with it, and the server signs its answers so that the widget notices another program on the port.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LIFE = { use: 7 * 24 * 60 * 60_000, open: 60_000 }; // the longest a pass may last

const keyFile = (dir) => path.join(dir, 'access.key');
export function readKey(dir) {
  try {
    const text = fs.readFileSync(keyFile(dir), 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(text) ? Buffer.from(text, 'hex') : null;
  } catch { return null; }
}
export function getKey(dir) {
  const known = readKey(dir);
  if (known) return known;
  fs.mkdirSync(dir, { recursive: true });
  const fresh = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(keyFile(dir), fresh, { flag: 'wx', mode: 0o600 }); } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    if (!readKey(dir)) fs.writeFileSync(keyFile(dir), fresh, { mode: 0o600 }); // damaged
  }
  return readKey(dir);
}

// Files get the permissions of their folder, and those can let others in: Codex, for one, gives the accounts that its
// sandboxed commands run as access to the user's profile. So the key only lets in this user, Windows and administrators.
export function lockKey(dir) {
  if (process.platform !== 'win32') return; // there it is made that way
  const run = (name, ...args) => spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', `${name}.exe`), args, { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  const user = /"(S-1-[\d-]+)"\s*$/.exec(run('whoami', '/user', '/fo', 'csv', '/nh').stdout ?? '')?.[1];
  if (!user) return;
  run('icacls', keyFile(dir), '/inheritance:r', '/grant:r', `*${user}:F`, '*S-1-5-18:F', '*S-1-5-32-544:F');
  if (!readKey(dir)) run('icacls', keyFile(dir), '/reset'); // better as before than not at all
}

const mac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');

// 'use' opens the data. 'open' is put in the address of the dashboard and can be swapped for a 'use' pass once.
export function sign(key, kind, life = LIFE[kind]) {
  const body = `${kind}.${Date.now() + life}.${crypto.randomBytes(16).toString('hex')}`;
  return `${body}.${mac(key, body)}`;
}
export function check(key, pass, kind) {
  const m = /^(use|open)\.(\d{13})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(pass ?? '');
  if (!m || m[1] !== kind) return null;
  const left = Number(m[2]) - Date.now();
  if (left <= 0 || left > LIFE[kind] + 5000) return null;
  const good = Buffer.from(mac(key, `${m[1]}.${m[2]}.${m[3]}`));
  return crypto.timingSafeEqual(good, Buffer.from(m[4])) ? { id: m[3], until: Number(m[2]) } : null;
}

// Lets a pass through once, also after a restart or with two servers: only the first can create the file. Its name does
// not help to make the pass. If it cannot be created, the pass does not work.
export function useOnce(dir, pass) {
  const used = path.join(dir, 'used-links');
  try {
    fs.mkdirSync(used, { recursive: true });
    for (const f of fs.readdirSync(used)) if (/^\d{13}-[0-9a-f]{32}$/.test(f) && Number(f.slice(0, 13)) < Date.now() - LIFE.open) fs.rmSync(path.join(used, f), { force: true });
    fs.closeSync(fs.openSync(path.join(used, `${pass.until}-${pass.id}`), 'wx', 0o600));
    return true;
  } catch { return false; }
}

// The answer to a caller's random text. Only a program that can read the key knows it.
export const prove = (key, nonce) => (/^[\w-]{16,64}$/.test(nonce ?? '') ? mac(key, `server.${nonce}`) : null);
