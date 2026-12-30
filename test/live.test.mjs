import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeEvents, codexEvents, findTerminals, nestThreads, readLive, terminalOf, windowFor, withDone } from '../lib/live.mjs';
import { readNames, withNames } from '../lib/names.mjs';
import { hideSecrets } from '../lib/privacy.mjs';

const timestamp = '2026-12-25T18:00:00Z';

test('Claude feed keeps prompts, replies, commands and errors, and drops injected text', () => {
  const { events, model } = claudeEvents([
    { type: 'user', timestamp, message: { content: '<system-reminder>x</system-reminder>Fix it' } },
    { type: 'user', timestamp, isMeta: true, message: { content: 'hidden' } },
    { type: 'assistant', timestamp, message: { model: 'm', content: [{ type: 'thinking', thinking: 'no' }, { type: 'text', text: 'On it' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'user', timestamp, message: { content: [{ type: 'tool_result', is_error: true, content: 'boom' }] } },
  ]);
  assert.equal(model, 'm');
  assert.deepEqual(events.map((e) => [e.kind, e.text]), [['you', 'Fix it'], ['says', 'On it'], ['does', 'Bash: ls'], ['error', 'boom']]);
});

test('Codex feed tracks whether a turn is still running', () => {
  const start = { type: 'event_msg', timestamp, payload: { type: 'task_started' } };
  const call = { type: 'response_item', timestamp, payload: { type: 'function_call', name: 'shell', arguments: '{"command":["npm","test"]}' } };
  const done = { type: 'event_msg', timestamp, payload: { type: 'task_complete' } };
  assert.equal(codexEvents([start, call]).working, true);
  assert.equal(codexEvents([start, call]).events[0].text, 'shell: npm test');
  assert.equal(codexEvents([start, call, done]).working, false);
  assert.equal(codexEvents([call]).working, true); // the start is too far back to see
});

test('Terminals: own commands are listed, agent commands are not, reused ids are not parents', () => {
  const p = (pid, ppid, name, cmd = name, start = pid) => ({ pid, ppid, name, cmd, start });
  const got = findTerminals([
    p(1, 0, 'Code.exe'), p(2, 1, 'powershell.exe'), p(3, 2, 'node.exe', 'node server.js --token abc123'), p(4, 1, 'powershell.exe'),
    p(5, 1, 'powershell.exe'), p(6, 5, 'claude.exe'), p(7, 6, 'bash.exe'), p(8, 7, 'python.exe'), p(9, 4, 'notepad.exe', 'notepad', 3),
  ]);
  assert.deepEqual(got.commands.map((c) => c.command), ['node server.js --token [hidden]']);
  assert.equal(got.idle, 1);
});

test('Terminal names give the shell, its number and the app around it', () => {
  const p = (pid, ppid, name, start = pid) => ({ pid, ppid, name, start });
  const list = [p(1, 0, 'Code.exe'), p(2, 1, 'powershell.exe'), p(3, 2, 'claude.exe'), p(5, 9, 'cmd.exe'), p(6, 5, 'node.exe'), p(7, 8, 'claude.exe')];
  assert.equal(terminalOf(3, list), 'PowerShell 2 in VS Code');
  assert.equal(terminalOf(6, list), 'Command Prompt 5');
  assert.equal(terminalOf(7, list), null);
});

test('A recent answer counts as done; an old, interrupted or running session does not', () => {
  const of = (status, minutes, kind) => withDone({ status, since: Date.now() - minutes * 60_000, events: [{ kind }] }).status;
  assert.deepEqual([of('idle', 5, 'says'), of('idle', 50, 'says'), of('idle', 5, 'you'), of('working', 5, 'says')], ['done', 'idle', 'idle', 'working']);
  assert.equal(withDone({ status: 'idle', since: Date.now(), events: [] }).status, 'idle');
});

test('Secrets are hidden and the closest editor window is chosen', () => {
  assert.equal(hideSecrets('curl -H "Authorization: Bearer abc.def" https://me:pw@x.io API_KEY=zzz'), 'curl -H "Authorization: Bearer [hidden]" https://me:[hidden]@x.io API_KEY=[hidden]');
  assert.equal(windowFor('C:\\Work\\app\\api', ['c:\\work', 'c:\\Work\\app', 'c:\\work\\ap']), 'c:\\Work\\app');
  assert.equal(windowFor('C:\\Other', ['c:\\work']), 'C:\\Other');
});

test('Live list: open sessions with running subagents and recent Codex threads', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'claude');
  process.env.CODEX_HOME = path.join(dir, 'codex');
  const write = (name, ...rows) => {
    const f = path.join(dir, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n'));
  };
  const say = { type: 'assistant', timestamp, message: { model: 'm', content: [{ type: 'text', text: 'Hi' }] } };
  write('claude/ide/1.lock', { workspaceFolders: [null, 5, '/w'], authToken: 'x' });
  write('claude/ide/2.lock', { workspaceFolders: 7 });
  write('claude/sessions/1.json', { pid: process.pid, sessionId: 's1', cwd: '/w/app', status: 'busy', name: 'Build', startedAt: 1 });
  write('claude/sessions/2.json', { pid: 2 ** 30, sessionId: 's2', cwd: '/w/app', status: 'busy', startedAt: 1 });
  write('claude/projects/p/s1.jsonl', say);
  write('claude/projects/p/s1/subagents/agent-a.jsonl', say);
  write('claude/projects/p/s1/subagents/agent-a.meta.json', { description: 'Search docs' });
  write('claude/projects/p/s1/subagents/agent-b.jsonl', say);
  write('claude/projects/p/s1/subagents/agent-b.meta.json', { description: 'Done one', finished: true });
  write('codex/sessions/2026/r.jsonl', { type: 'session_meta', payload: { id: 'c1', cwd: '/w/site' } }, { type: 'event_msg', timestamp, payload: { type: 'task_started' } });
  const { sessions } = await readLive();
  assert.deepEqual(sessions.map((s) => [s.provider, s.status, s.project]).sort(), [['claude', 'working', 'app'], ['codex', 'working', 'site']]);
  assert.deepEqual(sessions.find((s) => s.provider === 'claude').agents.map((a) => a.title), ['Search docs']);
});

test('Hides keys but leaves normal text alone', () => {
  for (const text of ['Count the token usage per day', 'Reset password flow is done', 'tokens: 500']) assert.equal(hideSecrets(text), text);
  const secrets = ['mytool --token abc123', 'AKIA' + 'ABCDEFGHIJKLMNOP', 'AIza' + 'SyA1234567890abcdef', 'Bearer abcdefghijklmnop1234', 'npm_' + 'abcdefgh12345678', 'DB_PASSWORD=hunter2'];
  for (const text of secrets) assert.match(hideSecrets(text), /\[hidden\]$/, text);
  assert.equal(hideSecrets('a -----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY----- b'), 'a [hidden] b');
});

test('Codex: a long turn still counts as working when Windows shows an old file time', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  const old = [process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME];
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'claude');
  process.env.CODEX_HOME = path.join(dir, 'codex');
  t.after(() => {
    ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'].forEach((name, i) => { if (old[i] === undefined) delete process.env[name]; else process.env[name] = old[i]; });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const call = (min) => ({ type: 'response_item', timestamp: ago(min), payload: { type: 'function_call', name: 'shell', arguments: '{"command":"npm test"}' } });
  const output = { type: 'response_item', timestamp: ago(5), payload: { type: 'function_call_output', output: 'x'.repeat(200_000) } };
  const file = path.join(dir, 'codex/sessions/long.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const started = ago(170);
  fs.writeFileSync(file, [{ type: 'session_meta', payload: { id: 'long', cwd: '/w/site' } }, { type: 'event_msg', timestamp: started, payload: { type: 'task_started' } },
    ...Array.from({ length: 20 }, () => [call(5), output]).flat(), call(1)].map((o) => `${JSON.stringify(o)}\n`).join(''));
  const threeHoursAgo = new Date(Date.now() - 180 * 60_000);
  fs.utimesSync(file, threeHoursAgo, threeHoursAgo);
  // Codex checks its own risky actions in a thread nobody opened.
  fs.writeFileSync(path.join(dir, 'codex/sessions/guardian.jsonl'), [{ type: 'session_meta', payload: { id: 'g', session_id: 'long', parent_thread_id: 'long', cwd: '/w/site', source: { subagent: { other: 'guardian' } } } }, call(1)].map((o) => JSON.stringify(o)).join('\n'));
  await new Promise((r) => setTimeout(r, 1600)); // the last answer is shared for a moment
  const { sessions } = await readLive({ scan: false });
  assert.deepEqual(sessions.map((s) => [s.id, s.status, s.since]), [['long', 'working', Date.parse(started)]]);
});

test('Names given in the widget replace titles and keep the original', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'names-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(await readNames(dir), {});
  fs.writeFileSync(path.join(dir, 'names.json'), '{"claude:a":"Shop"}');
  const list = [{ provider: 'claude', id: 'a', title: 'first prompt' }, { provider: 'codex', id: 'a', title: 'other' }];
  assert.deepEqual(withNames(list, await readNames(dir)), [{ provider: 'claude', id: 'a', title: 'Shop', originalTitle: 'first prompt' }, list[1]]);
  fs.writeFileSync(path.join(dir, 'names.json'), '{broken');
  assert.deepEqual(await readNames(dir), {});
});

test('Codex: threads it started itself go under their session', () => {
  const thread = (id, parent, status) => ({ id, parent, status, title: null, model: 'm', since: 1, startedAt: 1, events: [], agents: [] });
  const list = nestThreads([thread('main', null, 'working'), thread('helper', 'main', 'working'), thread('finished', 'main', 'idle'), thread('orphan', 'gone', 'idle')]);
  assert.deepEqual(list.map((s) => [s.id, s.agents.map((a) => a.id)]), [['main', ['helper']], ['orphan', []]]);
});
