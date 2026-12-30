import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, getKey, keyIsPrivate, prove, readKey, sign, useOnce } from './lib/access.mjs';
import { dataDir, isExcluded, oldHistory, Settings } from './lib/data.mjs';
import { LogStore } from './lib/logs.mjs';
import { readLive } from './lib/live.mjs';
import { readNames, withNames } from './lib/names.mjs';
import { historyView, limitView, quotaView, settingsView } from './lib/privacy.mjs';
import { QuotaStore } from './lib/quota.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const wanted = Number(process.env.PORT);
const port = Number.isInteger(wanted) && wanted > 0 && wanted < 65536 ? wanted : 4517;
const url = `http://127.0.0.1:${port}`; // not localhost, which can also lead to a program listening on ::1
const dir = dataDir();
let key; // made once the port is ours, so a second server never replaces the key of one that is running
let exposed = false; // whether other accounts may be able to open it
const settings = new Settings(dir);
const logs = new LogStore(dir, () => settings.value);
const quota = new QuotaStore();

const files = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/gate.js': ['gate.js', 'text/javascript'],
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

function openSession(code) {
  const pass = check(key, code, 'open');
  return pass && useOnce(dir, pass) ? { pass: sign(key, 'use') } : null;
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 20_000) return null; }
  try { return JSON.parse(text); } catch { return null; }
}

const showSettings = () => ({ ...settingsView(settings.value), ...(exposed ? { exposed } : {}), ...(oldHistory(dir).length ? { oldHistory: true } : {}) });

// Those that return a function leave the last step, which depends on the settings, until just before the answer goes out.
// So an answer never shows more than the settings allow at that moment.
const api = {
  'GET /api/quota': async (q) => {
    const found = await quota.get(q.has('force'));
    return () => quotaView(found, settings.value.show);
  },
  'GET /api/live': async (q) => {
    const { show, exclude } = settings.value;
    const found = await readLive({ scan: q.get('scan') !== '0', show, exclude });
    const names = await readNames(dir);
    return () => {
      const { show: allowed, exclude: hidden } = settings.value;
      const live = { ...limitView({ ...found, sessions: withNames(found.sessions.filter((s) => !isExcluded(s.cwd, hidden)), names) }, allowed), ...(exposed ? { exposed } : {}) };
      // The widget only needs each session's latest step.
      return q.has('brief') ? { ...live, sessions: live.sessions.map((s) => ({ ...s, events: s.events.filter((e) => e.kind !== 'you').slice(-1) })) } : live;
    };
  },
  'GET /api/sessions': async () => {
    await scanLogs();
    const names = await readNames(dir);
    return () => historyView(withNames(logs.sessions().filter((s) => !isExcluded(s.cwd, settings.value.exclude)), names), settings.value.show);
  },
  'GET /api/settings': () => showSettings,
  'POST /api/settings': async (q, body) => {
    if (!body || typeof body !== 'object') return null;
    const { show, exclude, keepDays } = body;
    settings.change(Object.fromEntries(Object.entries({ show, exclude, keepDays }).filter(([, v]) => v !== undefined)));
    scannedAt = 0;
    return showSettings;
  },
  // Forgets the usage up to now, in the data folder in use. Nothing outside it is touched.
  'POST /api/clear': async () => {
    settings.change({ historyFrom: Date.now() }); // first, so that nothing comes back if the rest fails
    scannedAt = 0;
    const failed = await logs.clear();
    return { ok: !failed.length, failed };
  },
  // Deletes the history that version 1.0 left next to the program, if this installation copied it from there.
  'POST /api/clear-old': () => {
    const found = oldHistory(dir);
    const failed = found.filter((f) => { try { fs.unlinkSync(f); return false; } catch { return true; } }).map((f) => path.basename(f));
    return found.length ? { ok: !failed.length, failed } : null;
  },
};

const server = http.createServer(async (req, res) => {
  const proof = prove(key, req.headers['x-llm-meter-nonce']);
  let view = {};
  const reply = (status, type, body) => {
    res.writeHead(status, { ...headers, ...view, ...(proof ? { 'x-llm-meter-proof': proof } : {}), 'content-type': `${type}; charset=utf-8` });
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
    const value = typeof answer === 'function' ? answer() : answer;
    view = { 'x-llm-meter-view': settings.version }; // see public/gate.js
    return value ? json(200, value) : json(400, { error: 'Not understood.' });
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
  key = readKey(dir); // not before the answer: the other server may have just made it
  if (key && answer === prove(key, nonce)) {
    console.log(`Already running: ${url}`);
    openBrowser();
    return;
  }
  console.error(`Port ${port} is used by another program, or by another version of LLM Meter. Close it, or set PORT to another number.`);
  process.exitCode = 1;
});
// Only reachable from this computer.
server.listen(port, '127.0.0.1', () => {
  key = getKey(dir);
  exposed = !keyIsPrivate(dir);
  if (exposed) console.warn(`Warning: other accounts on this computer may be able to open ${path.join(dir, 'access.key')}, and with it see your sessions. See SECURITY.md.`);
  console.log(`LLM Meter: ${url}\nTo open the dashboard again, run start.bat again. Press Ctrl+C to stop.`);
  openBrowser();
});
