import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LogStore } from './lib/logs.mjs';
import { readLive } from './lib/live.mjs';
import { readNames, withNames } from './lib/names.mjs';
import { QuotaStore } from './lib/quota.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 4517;
const url = `http://localhost:${port}`;
const dataDir = process.env.LLM_METER_DATA || path.join(root, 'data');
const logs = new LogStore(dataDir);
const quota = new QuotaStore();

const files = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};
const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
};

const server = http.createServer(async (req, res) => {
  const reply = (status, type, body) => {
    res.writeHead(status, { ...headers, 'content-type': `${type}; charset=utf-8` });
    res.end(body);
  };
  try {
    // Checking the host stops other websites from reading this server through DNS tricks.
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) return reply(403, 'text/plain', 'Forbidden');
    if (req.method !== 'GET') return reply(405, 'text/plain', 'Method not allowed');
    const { pathname, searchParams } = new URL(req.url, url);
    if (pathname === '/api/quota') {
      return reply(200, 'application/json', JSON.stringify(await quota.get(searchParams.has('force'))));
    }
    if (pathname === '/api/live') {
      const found = await readLive({ scan: searchParams.get('scan') !== '0' });
      const live = { ...found, sessions: withNames(found.sessions, await readNames(dataDir)) };
      // The widget only needs each session's latest step.
      const body = searchParams.has('brief') ? { ...live, sessions: live.sessions.map((s) => ({ ...s, events: s.events.filter((e) => e.kind !== 'you').slice(-1) })) } : live;
      return reply(200, 'application/json', JSON.stringify(body));
    }
    if (pathname === '/api/sessions') {
      await logs.scan();
      return reply(200, 'application/json', JSON.stringify(withNames(logs.sessions(), await readNames(dataDir))));
    }
    const file = files[pathname];
    if (!file) return reply(404, 'text/plain', 'Not found');
    return reply(200, file[1], await fsp.readFile(path.join(root, 'public', file[0])));
  } catch (err) {
    console.error(err);
    if (!res.headersSent) reply(500, 'application/json', JSON.stringify({ error: 'Something went wrong. See the server window.' }));
  }
});

// The widget starts this server and holds its input open; when the widget goes away, so does the server.
if (process.argv.includes('--with-parent')) {
  process.stdin.on('end', () => process.exit()).on('error', () => process.exit()).resume();
}

const openBrowser = () => {
  if (process.argv.includes('--open')) spawn('explorer.exe', [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
};

server.on('error', async (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  const page = await fetch(url, { signal: AbortSignal.timeout(3000) }).then((r) => r.text(), () => '');
  if (page.includes('<title>LLM Meter</title>')) {
    console.log(`Already running: ${url}`);
    openBrowser();
    return;
  }
  console.error(`Port ${port} is already in use. Set PORT to another number.`);
  process.exitCode = 1;
});
// Only reachable from this computer.
server.listen(port, '127.0.0.1', () => {
  console.log(`LLM Meter: ${url}\nPress Ctrl+C to stop.`);
  openBrowser();
});
