// Who may read this server. Every program and every user on this computer can connect to it, so being local is not enough.
// The key lives in the data folder, which only this Windows user can open. It is never sent: the widget and the dashboard
// send passes signed with it, and the server signs its answers so that the widget notices another program on the port.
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

// The answer to a caller's random text. Only a program that can read the key knows it.
export const prove = (key, nonce) => (/^[\w-]{16,64}$/.test(nonce ?? '') ? mac(key, `server.${nonce}`) : null);
