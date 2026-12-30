import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, getKey, prove, sign } from './lib/access.mjs';
import { dataDir, oldDataDir, Settings } from './lib/data.mjs';
import { LogStore } from './lib/logs.mjs';
import { readLive } from './lib/live.mjs';
import { readNames, withNames } from './lib/names.mjs';
import { limitView, historyView } from './lib/privacy.mjs';
import { QuotaStore } from './lib/quota.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const wanted = Number(process.env.PORT);
const port = Number.isInteger(wanted) && wanted > 0 && wanted < 65536 ? wanted : 4517;
const url = `http://127.0.0.1:${port}`; // not localhost, which can also lead to a program listening on ::1
const dir = dataDir();
const key = getKey(dir);
const settings = new Settings(dir);
const logs = new LogStore(dir, () => settings.value);
const quota = new QuotaStore();

const files = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};
const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

// Reading all logs is the expensive part, so it happens at most every few seconds however often it is asked for.
let scannedAt = 0;
async function scanLogs() {
  if (Date.now() - scannedAt > 5000) { await logs.scan(); scannedAt = Date.now(); }
}

const usedCodes = new Map();
function openSession(code) {
  const pass = check(key, code, 'open');
  for (const [id, until] of usedCodes) if (until < Date.now()) usedCodes.delete(id);
  if (!pass || usedCodes.has(pass.id)) return null;
  usedCodes.set(pass.id, pass.until);
  return { pass: sign(key, 'use') };
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 20_000) return null; }
  try { return JSON.parse(text); } catch { return null; }
}

const api = {
  'GET /api/quota': (q) => quota.get(q.has('force')),
  'GET /api/live': async (q) => {
    const { show, exclude } = settings.value;
    const found = await readLive({ scan: q.get('scan') !== '0', show, exclude });
    const live = limitView({ ...found, sessions: withNames(found.sessions, await readNames(dir)) }, show);
    // The widget only needs each session's latest step.
    return q.has('brief') ? { ...live, sessions: live.sessions.map((s) => ({ ...s, events: s.events.filter((e) => e.kind !== 'you').slice(-1) })) } : live;
  },
  'GET /api/sessions': async () => {
    await scanLogs();
    return historyView(withNames(logs.sessions(), await readNames(dir)), settings.value.show);
  },
  'GET /api/settings': () => settings.value,
  'POST /api/settings': async (q, body) => {
    if (!body || typeof body !== 'object') return null;
    const { show, exclude, keepDays } = body;
    const next = settings.change(Object.fromEntries(Object.entries({ show, exclude, keepDays }).filter(([, v]) => v !== undefined)));
    scannedAt = 0;
    return next;
  },
  // Forgets the usage up to now, in every copy LLM Meter made. The logs of Claude Code and Codex are not touched.
  'POST /api/clear': async () => {
    settings.change({ historyFrom: Date.now() });
    await logs.clear();
    for (const name of ['cache.json', 'cache.v1.json']) fs.rmSync(path.join(oldDataDir(), name), { force: true });
    scannedAt = 0;
    return { ok: true };
  },
};

const server = http.createServer(async (req, res) => {
  const proof = prove(key, req.headers['x-llm-meter-nonce']);
  const reply = (status, type, body) => {
    res.writeHead(status, { ...headers, ...(proof ? { 'x-llm-meter-proof': proof } : {}), 'content-type': `${type}; charset=utf-8` });
    res.end(body);
  };
  const json = (status, value) => reply(status, 'application/json', JSON.stringify(value));
  try {
    // Checking the host stops other websites from reading this server through DNS tricks.
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) return reply(403, 'text/plain', 'Forbidden');
    const { pathname, searchParams } = new URL(req.url, url);
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET') return reply(405, 'text/plain', 'Method not allowed');
      const file = Object.hasOwn(files, pathname) && files[pathname];
      return file ? reply(200, file[1], await fsp.readFile(path.join(root, 'public', file[0]))) : reply(404, 'text/plain', 'Not found');
    }
    // Browsers say where a request comes from. Nothing outside the dashboard has a reason to ask.
    const { origin, 'sec-fetch-site': site } = req.headers;
    if ((origin && origin !== `http://${req.headers.host}`) || (site && site !== 'same-origin' && site !== 'none')) return json(403, { error: 'Forbidden' });
    const route = `${req.method} ${pathname}`;
    if (route === 'POST /api/session') {
      const session = openSession(req.headers['x-open-code']);
      return session ? json(200, session) : json(401, { error: 'This link was used before or is too old.' });
    }
    if (!check(key, /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1], 'use')) return json(401, { error: 'Open the dashboard from the widget or with start.bat.' });
    if (!Object.hasOwn(api, route)) {
      return Object.keys(api).some((r) => r.endsWith(` ${pathname}`)) ? json(405, { error: 'Method not allowed' }) : json(404, { error: 'Not found' });
    }
    const answer = await api[route](searchParams, req.method === 'POST' ? await readBody(req) : null);
    return answer ? json(200, answer) : json(400, { error: 'Not understood.' });
  } catch (err) {
    console.error(err.stack?.split('\n').slice(0, 4).join('\n') ?? err);
    if (!res.headersSent) json(500, { error: 'Something went wrong. See the server window.' });
  }
});
server.maxConnections = 64;
server.requestTimeout = 10_000;
server.headersTimeout = 5000;

// The widget starts this server and holds its input open; when the widget goes away, so does the server.
if (process.argv.includes('--with-parent')) {
  process.stdin.on('end', () => process.exit()).on('error', () => process.exit()).resume();
}

// The pass in the address works once and for a minute. It comes after a #, which browsers do not send to servers.
const openBrowser = () => {
  if (!process.argv.includes('--open')) return;
  spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [`${url}/#${sign(key, 'open')}`], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
};

server.on('error', async (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  const nonce = crypto.randomBytes(16).toString('hex');
  const answer = await fetch(`${url}/api/settings`, { headers: { 'x-llm-meter-nonce': nonce }, signal: AbortSignal.timeout(3000) }).then((r) => r.headers.get('x-llm-meter-proof'), () => null);
  if (answer === prove(key, nonce)) {
    console.log(`Already running: ${url}`);
    openBrowser();
    return;
  }
  console.error(`Port ${port} is used by another program, or by another version of LLM Meter. Close it, or set PORT to another number.`);
  process.exitCode = 1;
});
// Only reachable from this computer.
server.listen(port, '127.0.0.1', () => {
  console.log(`LLM Meter: ${url}\nTo open the dashboard again, run start.bat again. Press Ctrl+C to stop.`);
  openBrowser();
});
