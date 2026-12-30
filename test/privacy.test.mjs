import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanSettings, copyOldData, isExcluded, Settings } from '../lib/data.mjs';
import { claudeEvents, codexEvents } from '../lib/live.mjs';
import { hideSecrets, historyView, limitView, safe } from '../lib/privacy.mjs';
import { root, sandbox } from './helpers.mjs';

// None of these are real. Every one holds the word SEKRET where the secret is.
const SECRETS = [
  'password="SEKRET with SEKRET spaces"', "PASSWORD='SEKRET\nover SEKRET lines'", 'password="SEKRET \\"quoted\\" SEKRET" rest', 'password="SEKRET never closed SEKRET',
  '{"api_key": "SEKRET x", "a": 1}', '{\\"password\\":\\"SEKRET x\\",\\"a\\":1}', 'token => "SEKRET a"', 'password == "SEKRET a"', 'password: |\n  SEKRET\n  SEKRET\n', 'password=-SEKRET',
  'tool --token SEKRET', 'tool --db-password "SEKRET a" -v', 'Authorization: Basic SEKRET', 'authorization: Digest username="u", response="SEKRET"', '-H "Authorization: Bearer SEKRET.x"',
  'Cookie: id=SEKRET; b=SEKRET', 'Set-Cookie: id=SEKRET', 'https://me:SEKRET@host/x', 'curl -u me:SEKRET https://host', 'Server=x;Pwd=SEKRET;', 'AccountKey=SEKRET==', 'client-secret: SEKRET', 'ACCESS_KEY=SEKRET',
  'passphrase = SEKRET', 'PRIVATE_KEY="SEKRET"', 'sk-SEKRET12345678', 'ghp_SEKRET12345678', 'xoxb-SEKRET12345678', 'sk_live_SEKRET123456', 'AKIASEKRET12345678', 'eyJSEKRET.abc.def', 'https://h/x?sig=SEKRET1234&b=1',
  '-----BEGIN OPENSSH PRIVATE KEY-----\nSEKRET\n-----END OPENSSH PRIVATE KEY-----', '-----BEGIN PRIVATE KEY-----\nSEKRET cut off', 'Bearer SEKRETabcdefghijkl', 'пароль 🔑 password="SEKRET 🔑"',
];
const HARMLESS = ['Count the token usage per day', 'Reset password flow is done', 'tokens: 500', 'The key point: keep it simple', 'Fix the cookie banner', 'npm run build -- --watch', 'https://example.com/a?b=1', 'C:\\Users\\me\\Projects\\shop', 'Überprüfe 日本語 🔑', 'author: me'];

test('Common forms of secrets are hidden and normal text is not', () => {
  for (const text of SECRETS) { const got = hideSecrets(text); assert.doesNotMatch(got, /SEKRET/, text); assert.match(got, /\[hidden\]/, text); assert.equal(hideSecrets(got).includes('SEKRET'), false); }
  for (const text of HARMLESS) assert.equal(hideSecrets(text), text);
});

test('Secrets are hidden before text is shortened, and huge text stays fast', () => {
  assert.doesNotMatch(safe(`${'a '.repeat(190)}password="SEKRET SEKRET SEKRET"`, 400), /SEKRET/);
  const start = performance.now();
  for (const text of ['-', 'a', 'password="', '://', 'cookie:', 'password=\\"\\', ' -u a', '--password ']) hideSecrets(text.repeat(100_000));
  assert.ok(performance.now() - start < 5000);
});

test('Odd tool calls and messages neither break the feed nor leak', () => {
  const at = '2026-12-25T18:00:00Z';
  const odd = [null, 7, 'text', [], { command: { a: 1 } }, { command: ['x', '--token', 'SEKRET'] }, { description: 'password="SEKRET a"' }, { url: 'https://a:SEKRET@b' }];
  const claude = claudeEvents([{ type: 'assistant' }, { type: 'user', message: {} }, { type: 'user', message: { content: 5 } },
    ...odd.map((input) => ({ type: 'assistant', timestamp: at, message: { model: 'm', content: [{ type: 'tool_use', name: 'T', input }, { type: 'text' }] } }))]);
  assert.equal(claude.events.length, odd.length);
  const codex = codexEvents([{ type: 'response_item' }, { type: 'event_msg' }, ...odd.map((input) => ({ type: 'response_item', timestamp: at, payload: { type: 'function_call', name: 'T', arguments: JSON.stringify(input) } }))]);
  assert.equal(codex.events.length, odd.length);
  assert.doesNotMatch(JSON.stringify([claude, codex]), /SEKRET/);
});

test('Each setting leaves out what it promises, also in names given by hand', () => {
  const live = { scanned: true, sessions: [{ title: 'Shop password=SEKRET', originalTitle: 'token: SEKRET', project: 'shop', cwd: 'C:\\deep\\shop', window: 'C:\\deep\\shop', waitingFor: 'PROMPT', status: 'waiting', since: 1, model: 'm',
    events: [{ at: 1, kind: 'you', text: 'PROMPT' }], agents: [{ title: 'Read PLAN', type: 'Explore', activity: { text: 'PROMPT' } }] }], terminals: { idle: 0, commands: [{ name: 'node', command: 'node PROMPT', startedAt: 1 }] } };
  const [all, names, hidden] = ['all', 'names', 'private'].map((show) => limitView(structuredClone(live), show));
  assert.doesNotMatch(JSON.stringify([all, names, hidden]), /SEKRET/);
  assert.match(JSON.stringify(all), /PROMPT/);
  assert.doesNotMatch(JSON.stringify(names), /PROMPT/);
  assert.equal(names.sessions[0].agents[0].title, 'Read PLAN');
  assert.doesNotMatch(JSON.stringify(hidden), /PROMPT|PLAN|Shop/);
  assert.deepEqual([hidden.sessions[0].title, hidden.sessions[0].cwd, hidden.sessions[0].status, hidden.sessions[0].agents[0].title, hidden.terminals.commands[0].command], ['shop', 'shop', 'waiting', 'Explore', 'node']);
});

test('An answer only has the fields that are meant to be in it', () => {
  const mark = (names) => Object.fromEntries(names.map((n) => [n, `C:\\MARK\\${n}`]));
  const live = {
    scanned: true, extra: 'MARK',
    sessions: [{ ...mark(['id', 'title', 'originalTitle', 'cwd', 'window', 'terminal', 'waitingFor', 'extra', 'file']), key: 'claude:MARK', project: 'shop', provider: 'claude', status: 'working', since: 1, model: 'm',
      events: [{ at: 1, kind: 'does', text: 'MARK', extra: 'MARK' }], agents: [{ ...mark(['title', 'id', 'extra']), type: 'MARK-agent', model: 'm', startedAt: 1, activity: { at: 1, kind: 'does', text: 'MARK', extra: 'MARK' } }] }],
    terminals: { idle: 2, extra: 'MARK', commands: [{ name: 'MARK.exe', command: 'MARK --x', startedAt: 1, terminal: 'MARK', pid: 'MARK' }] },
  };
  const past = [{ ...mark(['id', 'title', 'originalTitle', 'cwd', 'extra']), provider: 'claude', project: 'shop', start: 1, end: 2, use: [] }];
  const text = JSON.stringify([limitView(structuredClone(live), 'private'), historyView(structuredClone(past), 'private')]);
  assert.doesNotMatch(text, /MARK/);
  assert.match(text, /"project":"shop"/);
  for (const show of ['all', 'names']) {
    const seen = limitView(structuredClone(live), show);
    assert.doesNotMatch(JSON.stringify([seen, historyView(structuredClone(past), show)]), /"extra"|"file"|"pid"/);
    assert.equal(seen.sessions[0].window, 'C:\\MARK\\window', 'a click can still open the folder');
  }
  // Two sessions of the same project can be told apart, and one keeps its key between answers.
  const [one, two] = ['claude:1', 'claude:2'].map((key) => limitView({ ...live, sessions: [{ ...live.sessions[0], key }] }, 'private').sessions[0].key);
  assert.notEqual(one, two);
  assert.equal(one, limitView({ ...live, sessions: [{ ...live.sessions[0], key: 'claude:1' }] }, 'private').sessions[0].key);
});

test('Excluded projects match by folder or by name, not by part of a name', () => {
  for (const [cwd, list, want] of [['C:\\Work\\App\\api', ['c:/work/app'], true], ['C:\\Work\\App2', ['c:/work/app'], false], ['/w/secret/x', ['secret'], true], ['/w/secrets', ['secret'], false], [null, ['x'], false], ['/w', [], false]]) assert.equal(isExcluded(cwd, list), want, cwd);
});

test('Settings: old users keep what they saw, new ones start with less, a damaged file shows least', (t) => {
  const x = sandbox(t);
  fs.mkdirSync(x.at('new'));
  assert.equal(new Settings(x.at('new')).value.show, 'names');
  x.write('new/cache.json', '{}'); // made later, so it says nothing about earlier use
  assert.equal(new Settings(x.at('new')).value.show, 'names');
  x.write('old/widget.json', '{}');
  assert.equal(new Settings(x.at('old')).value.show, 'all');
  x.write('bad/settings.json', '{oops');
  assert.equal(new Settings(x.at('bad')).value.show, 'private');
  assert.equal(fs.readFileSync(x.at('bad/settings.json'), 'utf8'), '{oops');
  assert.deepEqual(cleanSettings({ exclude: [' a ', '', 5, 'a'], keepDays: 1.5 }), { show: 'names', exclude: ['a'], keepDays: 0, historyFrom: 0 });
});

test('Old data is copied once, completely, and stays where it was', (t) => {
  const x = sandbox(t);
  x.write('repo/data/names.json', '{"claude:a":"Shop"}');
  x.write('repo/data/cache.json', '{}');
  assert.equal(copyOldData(x.at('repo/data'), x.at('local/LLM Meter')), true);
  assert.deepEqual(fs.readdirSync(x.at('local/LLM Meter')).sort(), ['cache.json', 'names.json']);
  assert.equal(fs.existsSync(x.at('repo/data/names.json')), true);
  x.write('local/LLM Meter/names.json', '{}');
  assert.equal(copyOldData(x.at('repo/data'), x.at('local/LLM Meter')), false);
  assert.equal(fs.readFileSync(x.at('local/LLM Meter/names.json'), 'utf8'), '{}');
  assert.equal(copyOldData(x.at('nothing'), x.at('local/other')), false);
  assert.deepEqual(fs.readdirSync(x.at('local')), ['LLM Meter']);
});

test('The dashboard never treats text as HTML or code', () => {
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  assert.doesNotMatch(app, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|DOMParser|srcdoc/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'public/index.html'), 'utf8'), /<script(?![^>]*src=)|\son\w+=|https?:/);
});
