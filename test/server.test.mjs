// Who gets an answer from the local server, and what is in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { check, getKey, prove, readKey, sign } from '../lib/access.mjs';
import { freePort, sandbox, startServer } from './helpers.mjs';

const now = () => new Date().toISOString();
const usage = { input_tokens: 100, cached_input_tokens: 60, output_tokens: 10 };
const LIMITS = `if(m.id===1)send({id:1,result:{}});if(m.id===2)send({id:2,result:{rateLimits:{planType:'plus',primary:{usedPercent:12,windowDurationMins:300,resetsAt:9999999999}}}})`;

function fill(x) {
  x.fakeCodex(LIMITS);
  x.write('codex/sessions/2026/a.jsonl', { type: 'session_meta', timestamp: now(), payload: { id: 'a', cwd: 'C:\\Work\\PRIVATEFOLDER\\demo' } }, { type: 'event_msg', timestamp: now(), payload: { type: 'task_started' } },
    { type: 'response_item', timestamp: now(), payload: { type: 'message', role: 'user', content: [{ text: 'SYNTHETICPROMPT' }] } },
    { type: 'response_item', timestamp: now(), payload: { type: 'function_call', name: 'shell', arguments: '{"command":"deploy SYNTHETICARG"}' } },
    { type: 'token_usage_record', timestamp: now(), payload: { response_id: 'r', model: 'm', usage } });
  x.write('codex/session_index.jsonl', { id: 'a', thread_name: 'SYNTHETICTITLE password="two words"' });
}
// Unlike fetch, this can send any Host and Origin.
const ask = (port, route, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
  http.request({ port, host: '127.0.0.1', path: route, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; }).on('end', () => done({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
  }).on('error', fail).end(body);
});
const DATA = ['/api/live?scan=0', '/api/sessions', '/api/quota', '/api/settings'];

test('Without a valid pass there is no data', async (t) => {
  const x = sandbox(t);
  fill(x);
  const { port, output } = await startServer(t, x);
  const key = readKey(x.at('data'));
  const old = sign(key, 'use', -1000);
  const bad = { none: undefined, empty: 'Bearer ', garbage: 'Bearer abc', basic: 'Basic eA==', old: `Bearer ${old}`, otherKey: `Bearer ${sign(Buffer.alloc(32, 1), 'use')}`, tooLong: `Bearer ${sign(key, 'use', 30 * 864e5)}`, wrongKind: `Bearer ${sign(key, 'open')}`, key: `Bearer ${key.toString('hex')}` };
  for (const [name, authorization] of Object.entries(bad)) for (const route of DATA) {
    const r = await ask(port, route, { headers: authorization === undefined ? {} : { authorization } });
    assert.equal(r.status, 401, `${name} ${route}`);
    assert.doesNotMatch(r.text, /SYNTHETIC|PRIVATE/);
  }
  assert.equal(fs.existsSync(x.at('codex-starts.txt')), false, 'and nothing expensive was started');
  assert.equal(fs.existsSync(x.at('data/cache.json')), false);
  const authorization = `Bearer ${sign(key, 'use')}`;
  for (const route of DATA) assert.equal((await ask(port, route, { headers: { authorization } })).status, 200, route);
  assert.equal(output().includes(key.toString('hex')) || /(use|open)\.\d{13}/.test(output()), false, 'nor is a pass or the key printed');
});

test('Other websites, hosts and methods are turned away, also with a valid pass', async (t) => {
  const x = sandbox(t);
  fill(x);
  const { port } = await startServer(t, x);
  const authorization = `Bearer ${sign(readKey(x.at('data')), 'use')}`;
  const status = async (route, headers, method) => (await ask(port, route, { headers: { authorization, ...headers }, method })).status;
  assert.equal(await status('/api/settings', { host: 'evil.example' }), 403);
  assert.equal(await status('/', { host: `evil.example:${port}` }), 403);
  assert.equal(await status('/api/settings', { origin: 'https://evil.example' }), 403);
  assert.equal(await status('/api/settings', { origin: 'null' }), 403);
  assert.equal(await status('/api/settings', { 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await status('/api/settings', { 'sec-fetch-site': 'same-site' }), 403);
  assert.equal(await status('/api/settings', { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' }), 200);
  assert.equal(await status('/api/live', {}, 'POST'), 405);
  assert.equal(await status('/api/settings', {}, 'DELETE'), 405);
  assert.equal(await status('/', {}, 'POST'), 405);
  assert.equal(await status('/api/nothing', {}), 404);
  assert.equal(await status('/../server.mjs', {}), 404);
  const page = await ask(port, '/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(page.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(page.headers['access-control-allow-origin'], undefined);
});

test('The link that opens the dashboard works once and not for long', async (t) => {
  const x = sandbox(t);
  const { port } = await startServer(t, x);
  const key = readKey(x.at('data'));
  const open = (code, headers = {}) => ask(port, '/api/session', { method: 'POST', headers: { 'x-open-code': code, ...headers } });
  const code = sign(key, 'open');
  assert.equal((await open(code, { origin: 'https://evil.example' })).status, 403);
  const first = await open(code);
  assert.equal(first.status, 200);
  assert.equal((await ask(port, '/api/settings', { headers: { authorization: `Bearer ${first.json().pass}` } })).status, 200);
  assert.equal((await open(code)).status, 401);
  assert.equal((await open(sign(key, 'open', -1))).status, 401);
  assert.equal((await open(sign(key, 'open', 3600_000))).status, 401);
  assert.equal((await open(sign(key, 'use'))).status, 401);
  assert.equal((await open('')).status, 401);
});

test('The server proves itself, and a stranger on the port is not mistaken for it', async (t) => {
  const x = sandbox(t);
  const { port } = await startServer(t, x);
  const nonce = 'abcdefghijklmnop1234';
  const good = prove(readKey(x.at('data')), nonce);
  assert.equal((await ask(port, '/', { headers: { 'x-llm-meter-nonce': nonce } })).headers['x-llm-meter-proof'], good);
  assert.equal((await ask(port, '/', { headers: { 'x-llm-meter-nonce': 'short' } })).headers['x-llm-meter-proof'], undefined);
  const again = await startServer(t, x, port);
  assert.equal(await again.exited, 0);
  assert.match(again.output(), /Already running/);
  // Looks the same, but does not know the key.
  const otherPort = await freePort();
  const stranger = http.createServer((q, r) => r.end('<title>LLM Meter</title>')).listen(otherPort, '127.0.0.1');
  await new Promise((r) => stranger.on('listening', r));
  t.after(() => { stranger.closeAllConnections(); stranger.close(); });
  const refused = await startServer(t, x, otherPort);
  assert.equal(await refused.exited, 1);
  assert.match(refused.output(), /used by another program/);
});

test('Asking for fresh limits over and over starts Codex once', async (t) => {
  const x = sandbox(t);
  fill(x);
  const { port } = await startServer(t, x);
  const headers = { authorization: `Bearer ${sign(readKey(x.at('data')), 'use')}` };
  const all = await Promise.all(Array.from({ length: 20 }, () => ask(port, '/api/quota?force', { headers })));
  assert.deepEqual(new Set(all.map((r) => r.status)), new Set([200]));
  assert.equal(all[0].json().codex.windows[0].used, 12);
  await ask(port, '/api/quota?force', { headers });
  assert.equal(fs.readFileSync(x.at('codex-starts.txt'), 'utf8').trim().split('\n').length, 1);
  assert.deepEqual(fs.readFileSync(x.at('codex-asked.txt'), 'utf8').trim().split('\n'), ['initialize', 'initialized', 'account/rateLimits/read']);
});

test('What is shown follows the setting, and new installations start without activity', async (t) => {
  const x = sandbox(t);
  fill(x);
  const { port } = await startServer(t, x);
  const headers = { authorization: `Bearer ${sign(readKey(x.at('data')), 'use')}` };
  const set = async (body) => (await ask(port, '/api/settings', { method: 'POST', headers, body: JSON.stringify(body) })).json();
  const see = async () => { const live = await ask(port, '/api/live?scan=0', { headers }); const history = await ask(port, '/api/sessions', { headers }); return { live, history, text: live.text + history.text }; };
  const start = await see();
  assert.equal(start.live.json().show, 'names');
  assert.match(start.text, /SYNTHETICTITLE password=\\"\[hidden\]\\"/);
  assert.doesNotMatch(start.text, /SYNTHETICPROMPT|SYNTHETICARG|two words/);
  assert.equal(start.live.json().sessions[0].status, 'working');
  assert.equal((await set({ show: 'all' })).show, 'all');
  assert.match((await see()).live.text, /SYNTHETICPROMPT.*SYNTHETICARG/);
  await set({ show: 'private' });
  const hidden = await see();
  assert.doesNotMatch(hidden.text, /SYNTHETIC/);
  assert.doesNotMatch(hidden.history.text, /PRIVATEFOLDER/);
  const [s] = hidden.live.json().sessions;
  assert.deepEqual([s.title, s.cwd, s.status], ['demo', 'demo', 'working']);
  assert.doesNotMatch(fs.readFileSync(x.at('data/cache.json'), 'utf8'), /SYNTHETICPROMPT|SYNTHETICARG|two words/);
  await set({ exclude: ['demo'] });
  const none = await see();
  assert.deepEqual([none.live.json().sessions, none.history.json()], [[], []]);
  assert.doesNotMatch(fs.readFileSync(x.at('data/cache.json'), 'utf8'), /PRIVATEFOLDER/);
  // Only known settings with sensible values are taken.
  assert.deepEqual(await set({ show: 'x', exclude: 'y', keepDays: -4, historyFrom: 5, other: 1 }), { show: 'names', exclude: [], keepDays: 0, historyFrom: 0 });
  assert.equal((await ask(port, '/api/settings', { method: 'POST', headers, body: 'x'.repeat(50_000) })).status, 400);
});

test('Clearing the history removes it from the file and it does not come back', async (t) => {
  const x = sandbox(t);
  fill(x);
  const { port } = await startServer(t, x);
  const headers = { authorization: `Bearer ${sign(readKey(x.at('data')), 'use')}` };
  assert.equal((await ask(port, '/api/sessions', { headers })).json().length, 1);
  x.write('data/cache.v1.json', '{}');
  assert.equal((await ask(port, '/api/clear', { method: 'POST', headers })).status, 200);
  assert.equal((await ask(port, '/api/sessions', { headers })).json().length, 0);
  assert.equal(fs.existsSync(x.at('data/cache.v1.json')), false);
  assert.equal(fs.existsSync(x.at('codex/sessions/2026/a.jsonl')), true);
});

test('The server closes with the program that started it', async (t) => {
  const x = sandbox(t);
  const s = await startServer(t, x, undefined, '--with-parent');
  s.process.stdin.end();
  assert.equal(await s.exited, 0);
});

test('A key is made once, and a damaged one is replaced', (t) => {
  const x = sandbox(t);
  const key = getKey(x.at('data'));
  assert.deepEqual(getKey(x.at('data')), key);
  fs.writeFileSync(path.join(x.at('data'), 'access.key'), 'oops');
  const next = getKey(x.at('data'));
  assert.equal(next.length, 32);
  assert.notDeepEqual(next, key);
  const pass = sign(next, 'use');
  assert.ok(check(next, pass, 'use'));
  assert.equal(check(next, pass.slice(0, -1) + (pass.endsWith('0') ? '1' : '0'), 'use'), null);
});
