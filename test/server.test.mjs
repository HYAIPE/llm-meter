// Who gets an answer from the local server, and what is in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, getKey, keyIsPrivate, prove, readKey, sign } from '../lib/access.mjs';
import { freePort, root, sandbox, snapshot, startServer } from './helpers.mjs';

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

test('A used link stays used after a restart, for two servers, and when many ask at once', async (t) => {
  const x = sandbox(t);
  const key = getKey(x.at('data'));
  const open = async (port, code) => (await ask(port, '/api/session', { method: 'POST', headers: { 'x-open-code': code } })).status;
  const one = await startServer(t, x);
  const two = await startServer(t, x);
  const code = sign(key, 'open');
  assert.equal(await open(one.port, code), 200);
  assert.equal(await open(two.port, code), 401, 'the other server');
  one.process.kill();
  await one.exited;
  const again = await startServer(t, x);
  assert.equal(await open(again.port, code), 401, 'after a restart');
  for (let round = 0; round < 5; round++) {
    const next = sign(key, 'open');
    const all = await Promise.all(Array.from({ length: 24 }, (_, i) => open(i % 2 ? two.port : again.port, next)));
    assert.equal(all.filter((s) => s === 200).length, 1);
    assert.equal(all.filter((s) => s === 401).length, 23);
  }
  // Close to the end of its time, and after.
  const short = sign(key, 'open', 700);
  const late = sign(key, 'open', 100);
  assert.equal(await open(again.port, short), 200);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await open(again.port, late), 401);
  for (const odd of ['open', `open.${'9'.repeat(13)}.${'a'.repeat(32)}.${'b'.repeat(64)}`, `../../${sign(key, 'open')}`, `${sign(key, 'open')}x`, 'x'.repeat(5000)]) assert.equal(await open(again.port, odd), 401);
  assert.equal(await open(again.port, sign(Buffer.alloc(32, 7), 'open')), 401, 'from another installation');
  assert.doesNotMatch(again.output(), /open\.\d/);
});

test('If a used link cannot be noted, it does not work, and old notes are removed', async (t) => {
  const x = sandbox(t);
  const key = getKey(x.at('data'));
  const { port } = await startServer(t, x);
  const open = async () => (await ask(port, '/api/session', { method: 'POST', headers: { 'x-open-code': sign(key, 'open') } })).status;
  x.write('data/used-links', 'a file where the folder should be');
  assert.equal(await open(), 401);
  fs.rmSync(x.at('data/used-links'));
  const old = `${Date.now() - 600_000}-${'a'.repeat(32)}`;
  x.write(`data/used-links/${old}`, '');
  x.write('data/used-links/mine.txt', 'not a note');
  assert.equal(await open(), 200);
  const left = fs.readdirSync(x.at('data/used-links'));
  assert.equal(left.length, 2);
  assert.ok(left.includes('mine.txt') && !left.includes(old));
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

const V1 = (project) => JSON.stringify({ version: 1, files: { [`/gone/${project}.jsonl`]: { provider: 'claude', offset: 1, session: project, thread: project, cwd: `/w/${project}`, title: project, entries: { [`m-${project}`]: [Date.now() - 1000, 'model', project, 1, 0, 0, 1] } } } });

test('Clearing only touches the history in the folder in use', async (t) => {
  const x = sandbox(t);
  fill(x);
  x.program = x.install();
  // Other installations, with data of their own.
  for (const other of ['app/data', 'local/LLM Meter', 'profile2']) for (const f of ['cache.json', 'cache.v1.json', 'cache.unreadable-1.json', 'names.json']) x.write(`${other}/${f}`, `${other} ${f}`);
  for (const f of ['cache.v1.json', 'cache.v2.json', 'cache.unreadable-1.json', 'cache.json.12.abc.tmp']) x.write(`data/${f}`, 'old usage');
  const keep = { 'names.json': '{"codex:a":"My name"}', 'setup.json': '{}', 'widget.json': '{}', 'claude-limits.json': '{}', 'cache.mine.json': 'mine', 'notes.txt': 'mine', 'more/cache.v1.json': 'mine' };
  for (const [f, text] of Object.entries(keep)) x.write(`data/${f}`, text);
  fs.mkdirSync(x.at('victim'));
  x.write('victim/cache.json', 'victim');
  fs.symlinkSync(x.at('victim'), x.at('data/cache.v3.json'), 'junction');
  let { port, process: p, exited } = await startServer(t, x);
  const headers = { authorization: `Bearer ${sign(readKey(x.at('data')), 'use')}` };
  const get = async (route) => (await ask(port, route, { headers })).json();
  const post = (route, body) => ask(port, route, { method: 'POST', headers, body: body && JSON.stringify(body) });
  assert.equal((await get('/api/sessions')).length, 1);
  const others = ['app/data', 'local', 'profile2', 'victim', 'codex'];
  const before = others.map((d) => snapshot(x.at(d)));

  const cleared = await post('/api/clear');
  assert.equal(cleared.status, 200);
  assert.deepEqual(others.map((d) => snapshot(x.at(d))), before, 'nothing outside the data folder changed');
  assert.deepEqual(cleared.json(), { ok: true, failed: [] });
  const after = snapshot(x.at('data'));
  for (const [f, text] of Object.entries(keep)) assert.equal(after[f], text, f);
  assert.deepEqual(Object.keys(after).filter((f) => f.startsWith('cache')).sort(), ['cache.json', 'cache.mine.json']);
  assert.doesNotMatch(after['cache.json'], /old usage/);
  // Without a note that this history was copied from there, the old folder is not offered or touched.
  assert.equal((await get('/api/settings')).oldHistory, undefined);
  assert.equal((await post('/api/clear-old')).status, 400);
  x.write('data/moved.json', JSON.stringify({ from: x.at('profile2') }));
  assert.equal((await post('/api/clear-old')).status, 400);
  assert.deepEqual(others.map((d) => snapshot(x.at(d))), before);

  // It stays gone after a time limit was set and lifted, and after a restart.
  assert.deepEqual(await get('/api/sessions'), []);
  await post('/api/settings', { keepDays: 30 });
  await post('/api/settings', { keepDays: 0 });
  assert.deepEqual(await get('/api/sessions'), []);
  p.kill();
  await exited;
  fs.rmSync(x.at('data/cache.json')); // even if every log is read again from the start
  ({ port } = await startServer(t, x));
  assert.deepEqual(await get('/api/sessions'), []);
});

test('The copy that version 1.0 left behind is deleted only when asked, and only if it was copied', async (t) => {
  const x = sandbox(t);
  x.program = x.install();
  delete x.env.LLM_METER_DATA;
  delete x.env.XDG_DATA_HOME;
  x.write('app/data/cache.json', V1('shop'));
  x.write('app/data/names.json', '{"claude:shop":"Named"}');
  x.write('app/data/notes.txt', 'mine');
  const { port } = await startServer(t, x);
  const data = x.at('local/LLM Meter');
  const headers = { authorization: `Bearer ${sign(readKey(data), 'use')}` };
  const get = async (route) => (await ask(port, route, { headers })).json();
  const post = (route) => ask(port, route, { method: 'POST', headers });
  assert.equal((await get('/api/sessions'))[0].title, 'Named');
  assert.equal((await get('/api/settings')).oldHistory, true);
  const before = snapshot(x.at('app/data'));
  assert.equal((await post('/api/clear')).status, 200);
  assert.deepEqual(snapshot(x.at('app/data')), before);
  assert.deepEqual(await get('/api/sessions'), []);
  assert.equal((await get('/api/settings')).oldHistory, true, 'it says that there is still a copy');

  // A link in its place leads somewhere else, so it is not followed.
  fs.renameSync(x.at('app/data'), x.at('aside'));
  x.write('victim/cache.json', 'victim');
  fs.symlinkSync(x.at('victim'), x.at('app/data'), 'junction');
  assert.equal((await post('/api/clear-old')).status, 400);
  assert.equal(fs.readFileSync(x.at('victim/cache.json'), 'utf8'), 'victim');
  fs.unlinkSync(x.at('app/data'));
  fs.renameSync(x.at('aside'), x.at('app/data'));

  assert.deepEqual((await post('/api/clear-old')).json(), { ok: true, failed: [] });
  assert.deepEqual(Object.keys(snapshot(x.at('app/data'))).sort(), ['names.json', 'notes.txt']);
  assert.equal((await get('/api/settings')).oldHistory, undefined);
  assert.equal((await post('/api/clear-old')).status, 400);
});

test('Private: whole answers hold no folder, name, text or excluded project', async (t) => {
  const x = sandbox(t);
  fill(x);
  x.fakeCodex(`if(m.id===1)send({id:1,result:{}});if(m.id===2)send({id:2,error:{message:'cannot read C:\\\\Users\\\\SYNTHETICUSER\\\\x.toml or /home/SYNTHETICUSER/y'}})`);
  x.write('data/names.json', '{"codex:a":"SYNTHETICNAME"}');
  const { port } = await startServer(t, x);
  const headers = { authorization: `Bearer ${sign(readKey(x.at('data')), 'use')}` };
  const view = async (show) => {
    const set = await ask(port, '/api/settings', { method: 'POST', headers, body: JSON.stringify({ show, exclude: ['C:\\SYNTHETICCLIENT\\x'] }) });
    const all = await Promise.all([...DATA, '/api/live?brief&scan=0'].map((route) => ask(port, route, { headers })));
    for (const r of [set, ...all]) assert.ok(Number(r.headers['x-llm-meter-view']) > 0);
    return [set, ...all].map((r) => r.text).join('\n');
  };
  assert.match(await view('names'), /SYNTHETICNAME[^]*SYNTHETICUSER[^]*SYNTHETICCLIENT/);
  const hidden = await view('private');
  assert.match(hidden, /"project":"demo"/);
  assert.doesNotMatch(hidden, /SYNTHETIC|PRIVATEFOLDER|[A-Z]:\\\\|"id":"a"|:a"/);
  assert.match(hidden, /"exclude":\[\][^\n]*"excluded":1/);
  assert.equal(JSON.parse(fs.readFileSync(x.at('data/settings.json'), 'utf8')).exclude.length, 1, 'but it is still left out');
  assert.equal((await ask(port, '/api/settings')).headers['x-llm-meter-view'], undefined, 'strangers learn nothing');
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

// ---- Who can open the key ----

const onWindows = { skip: process.platform !== 'win32' };
const icacls = (...args) => spawnSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), args, { encoding: 'utf8' }).stdout;
const rights = (f) => icacls(f).split('\n').filter((l) => /:\(/.test(l));
// What Windows itself says that the built-in guest account may do with each file. It takes part in no other way.
function guestCan(...files) {
  const { status, stdout, stderr } = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'test/access.ps1'), ...files], { encoding: 'utf8' });
  assert.equal(`${status} ${stderr}`, '0 ', 'the check itself works');
  return stdout.trim().split(/\r?\n/);
}
const EVERYONE = '*S-1-1-0', GUESTS = '*S-1-5-32-546';
const OLD_KEY = 'ab'.repeat(32);

test('Only this user can open the key, whatever the folder or the key itself allowed before', onWindows, async (t) => {
  const cases = {
    'nothing special': () => {},
    'the folder lets everyone in': (dir) => icacls(dir, '/grant', `${EVERYONE}:(OI)(CI)R`),
    'the key lets guests read': (dir, key) => icacls(key, '/grant', `${GUESTS}:R`),
    'the key is locked but lets guests read': (dir, key) => { icacls(key, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`); icacls(key, '/grant', `${GUESTS}:R`); },
    'the key lets everyone change it': (dir, key) => icacls(key, '/grant', `${EVERYONE}:F`),
  };
  await Promise.all(Object.entries(cases).map(async ([name, open]) => {
    const x = sandbox(t);
    const dir = x.at('data'), file = x.at('data/access.key');
    fs.mkdirSync(dir);
    x.write('data/access.key', OLD_KEY);
    x.write('data/other.txt', 'x');
    open(dir, file);
    const others = [rights(dir), rights(x.at('data/other.txt'))];
    const { port, output } = await startServer(t, x);
    assert.equal(rights(file).length, 3, `${name}: this user, Windows and administrators`);
    assert.ok(rights(file).every((l) => !l.includes('(I)')) && keyIsPrivate(dir), name);
    const key = readKey(dir);
    assert.notEqual(key.toString('hex'), OLD_KEY, `${name}: others could have read the old one`);
    assert.equal((await ask(port, '/api/settings', { headers: { authorization: `Bearer ${sign(Buffer.from(OLD_KEY, 'hex'), 'use')}` } })).status, 401);
    const answer = await ask(port, '/api/settings', { headers: { authorization: `Bearer ${sign(key, 'use')}` } });
    assert.deepEqual(Object.keys(answer.json()).sort(), ['exclude', 'historyFrom', 'keepDays', 'show']);
    assert.doesNotMatch(output(), /Warning/);
    assert.deepEqual([rights(dir), rights(x.at('data/other.txt'))], others, `${name}: nothing else changes`);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('access')), ['access.key'], `${name}: nothing is left over`);
    assert.deepEqual(getKey(dir), key, `${name}: a private key stays`);
  }));
});

test('Windows itself refuses another account', onWindows, (t) => {
  const x = sandbox(t);
  const dir = x.at('data');
  x.write('data/control.txt', 'x');
  x.write('data/access.key', OLD_KEY);
  const [guest] = guestCan(); // the account itself, so it does not matter which groups it is in
  for (const f of ['control.txt', 'access.key']) icacls(path.join(dir, f), '/grant', `*${guest}:R`);
  const files = [path.join(dir, 'control.txt'), path.join(dir, 'access.key')];
  assert.deepEqual(guestCan(...files), ['read', 'read'], 'before');
  getKey(dir);
  assert.deepEqual(guestCan(...files), ['read', 'nothing'], 'after');
});

test('A key that cannot be protected is not said to be', { skip: process.getuid?.() === 0 && 'root may do everything' }, async (t) => {
  const x = sandbox(t);
  x.write('data/access.key', OLD_KEY);
  if (process.platform === 'win32') {
    // Without icacls, nothing can be locked or checked, as on a drive without permissions.
    icacls(x.at('data/access.key'), '/grant', `${GUESTS}:R`);
    const without = x.write('bin/without.mjs', "import cp from 'node:child_process';import { syncBuiltinESMExports } from 'node:module';const run = cp.spawnSync;cp.spawnSync = (f, ...a) => (/icacls/.test(f) ? { status: 1 } : run(f, ...a));syncBuiltinESMExports();");
    x.env.NODE_OPTIONS = `--import=${pathToFileURL(without)}`;
  } else {
    // A folder in which nothing new can be made, so the key can neither be replaced nor locked.
    x.write('data/settings.json', { show: 'names' });
    fs.chmodSync(x.at('data/access.key'), 0o644);
    fs.chmodSync(x.at('data'), 0o500);
  }
  try {
    const { port, output } = await startServer(t, x);
    assert.match(output(), /Warning: other accounts/);
    assert.doesNotMatch(output(), new RegExp(OLD_KEY));
    const headers = { authorization: `Bearer ${sign(Buffer.from(OLD_KEY, 'hex'), 'use')}` };
    assert.equal((await ask(port, '/api/settings', { headers })).json().exposed, true, 'the dashboard says so');
    assert.equal((await ask(port, '/api/live?scan=0', { headers })).json().exposed, true, 'and the widget');
    assert.equal((await ask(port, '/api/settings')).status, 401, 'a pass is still needed');
  } finally { fs.chmodSync(x.at('data'), 0o700); } // or it could not be removed
});

test('Outside Windows, a key that others could read is replaced, too', { skip: process.platform === 'win32' }, (t) => {
  const x = sandbox(t);
  x.write('data/access.key', OLD_KEY);
  fs.chmodSync(x.at('data/access.key'), 0o644);
  assert.notEqual(getKey(x.at('data')).toString('hex'), OLD_KEY);
  assert.ok(keyIsPrivate(x.at('data')));
});

test('Servers that start at the same moment share one key, and a second one never replaces it', async (t) => {
  for (const start of ['no key yet', 'a key that others can read']) {
    const x = sandbox(t);
    if (start !== 'no key yet') {
      x.write('data/access.key', OLD_KEY);
      if (process.platform === 'win32') icacls(x.at('data/access.key'), '/grant', `${GUESTS}:R`); else fs.chmodSync(x.at('data/access.key'), 0o644);
    }
    const all = await Promise.all(Array.from({ length: 4 }, () => startServer(t, x)));
    const headers = { authorization: `Bearer ${sign(readKey(x.at('data')), 'use')}` };
    for (const s of all) assert.equal((await ask(s.port, '/api/settings', { headers })).status, 200, start);
    // The same port again, after the key was opened up: the server that runs keeps working.
    if (process.platform === 'win32') icacls(x.at('data/access.key'), '/grant', `${GUESTS}:R`); else fs.chmodSync(x.at('data/access.key'), 0o644);
    const key = readKey(x.at('data'));
    const again = await startServer(t, x, all[0].port);
    assert.equal(await again.exited, 0);
    assert.match(again.output(), /Already running/);
    assert.deepEqual(readKey(x.at('data')), key);
  }
});

test('A lock that a crash left behind does not stop the next start', (t) => {
  const x = sandbox(t);
  x.write('data/access.lock', '');
  x.write('data/access.new/access.key', 'half');
  fs.utimesSync(x.at('data/access.lock'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const key = getKey(x.at('data'));
  assert.equal(key.length, 32);
  assert.deepEqual(fs.readdirSync(x.at('data')), ['access.key']);
});
