// Who may read this server. Every program and every user on this computer can connect to it, so being local is not enough.
// The key lives in the data folder, and only this Windows user can open it, see getKey. It is never sent: the widget and the dashboard
// send passes signed with it, and the server signs its answers so that the widget notices another program on the port.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { replaceFile } from './data.mjs';

const LIFE = { use: 7 * 24 * 60 * 60_000, open: 60_000 }; // the longest a pass may last

const keyFile = (dir) => path.join(dir, 'access.key');
export function readKey(dir) {
  try {
    const text = fs.readFileSync(keyFile(dir), 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(text) ? Buffer.from(text, 'hex') : null;
  } catch { return null; }
}

// Files get the permissions of their folder, and those can let others in: Codex, for one, gives the accounts that its
// sandboxed commands run as access to the user's profile. So only this user, Windows and administrators may open the key.
const system = (name, ...args) => spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', `${name}.exe`), args, { encoding: 'utf8', windowsHide: true, timeout: 3000 });
let user;
const thisUser = () => (user ??= /"(S-1-[\d-]+)"\s*$/.exec(system('whoami', '/user', '/fo', 'csv', '/nh').stdout ?? '')?.[1]);

// `inside` also covers what is made in a folder later.
function lock(file, inside = '') {
  if (process.platform !== 'win32' || !thisUser()) return; // elsewhere it is made that way
  system('icacls', file, '/inheritance:r', '/grant:r', ...[thisUser(), 'S-1-5-18', 'S-1-5-32-544'].map((id) => `*${id}:${inside}F`));
}

// Asks Windows what the file has now, instead of trusting that locking it worked: permissions that someone gave to this
// file itself stay when it is locked, and some drives have none.
export function keyIsPrivate(dir, file = keyFile(dir)) {
  const list = path.join(dir, `access.${process.pid}.permissions`);
  try {
    const found = fs.lstatSync(file);
    if (!found.isFile()) return false;
    if (process.platform !== 'win32') return (found.mode & 0o077) === 0;
    system('icacls', file, '/save', list);
    // For example D:PAI(A;;FA;;;SY)(A;;FA;;;S-1-5-21-...). The P means that the folder's permissions do not apply.
    const rules = /D:P[A-Z]*((?:\([^()]*\))+)\s*$/.exec(fs.readFileSync(list, 'utf16le'))?.[1];
    // Windows may write well-known accounts as two letters. LA is the built-in administrator.
    const allowed = ['SY', 'BA', 'S-1-5-18', 'S-1-5-32-544', thisUser(), ...(thisUser()?.endsWith('-500') ? ['LA'] : [])];
    return Boolean(rules && thisUser()) && rules.slice(1, -1).split(')(').every((r) => /^A;[A-Z]*;[^;]*;;;[^;]+$/.test(r) && allowed.includes(r.split(';')[5]));
  } catch { return false; } finally { try { fs.rmSync(list, { force: true }); } catch { /* it only says who may open the key */ } }
}

// Two servers that start at the same moment must end up with the same key.
function alone(dir, work) {
  const file = path.join(dir, 'access.lock');
  let mine = false;
  for (let i = 0; i < 240 && !mine; i++) {
    try { fs.closeSync(fs.openSync(file, 'wx')); mine = true; } catch (err) {
      if (!/EEXIST|EPERM|EBUSY/.test(err.code)) break;
      try { if (Date.now() - fs.statSync(file).mtimeMs > 10_000) fs.rmSync(file, { force: true }); } catch { /* it is gone by now */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try { return work(); } finally { if (mine) try { fs.rmSync(file, { force: true }); } catch { /* it is ignored after a while */ } }
}

// Makes the key at the first start. A key that others could open may have been read, so it is replaced, unless the new
// one would be no safer.
export function getKey(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return alone(dir, () => {
    const known = readKey(dir);
    if (known && keyIsPrivate(dir)) return known;
    // A folder that is locked while it is empty: nobody can open the key before it is locked itself.
    const safe = path.join(dir, 'access.new');
    const made = path.join(safe, 'access.key');
    try {
      fs.rmSync(safe, { recursive: true, force: true });
      fs.mkdirSync(safe, { mode: 0o700 });
      lock(safe, '(OI)(CI)');
      fs.writeFileSync(made, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
      lock(made);
      if (!known || keyIsPrivate(dir, made)) replaceFile(made, keyFile(dir));
    } catch (err) { if (!known) throw err; } finally { try { fs.rmSync(safe, { recursive: true, force: true }); } catch { /* the next key cleans up */ } }
    return readKey(dir);
  });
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
