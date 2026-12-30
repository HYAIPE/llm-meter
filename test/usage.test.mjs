import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LogStore } from '../lib/logs.mjs';
import { claudeWindows, codexWindows } from '../lib/quota.mjs';
import { mergeLimits } from '../lib/statusline.mjs';

const line = (o) => `${JSON.stringify(o)}\n`;
const claude = (id, session, output, extra = {}) => line({
  type: 'assistant', sessionId: session, cwd: 'C:\\work\\demo', timestamp: '2026-12-01T18:00:00Z',
  message: { id, model: 'claude-x', usage: { input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: 100, output_tokens: output } }, ...extra,
});
const total = (input, cached, output) => line({
  type: 'event_msg', timestamp: '2026-12-01T18:00:00Z',
  payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } } },
});
const meta = (id) => line({ type: 'session_meta', payload: { id, cwd: '/work/demo' } });

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-meter-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'claude');
  process.env.CODEX_HOME = path.join(dir, 'codex');
  process.env.LLM_METER_DATA = path.join(dir, 'data');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    data: path.join(dir, 'data'),
    write(name, text) {
      const f = path.join(dir, name);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
      return f;
    },
  };
}
const sum = (s) => s.use.reduce((a, u) => ({ responses: a.responses + u.responses, input: a.input + u.input, cacheRead: a.cacheRead + u.cacheRead, output: a.output + u.output }), { responses: 0, input: 0, cacheRead: 0, output: 0 });

test('Claude: repeated lines, copied messages and subagents are counted once', async (t) => {
  const x = setup(t);
  x.write('claude/projects/p/a.jsonl', line({ type: 'ai-title', aiTitle: 'Hello' }) + claude('m1', 'a', 2) + claude('m1', 'a', 7) + claude('s', 'a', 9, { message: { id: 's', model: '<synthetic>', usage: { output_tokens: 9 } } }));
  x.write('claude/projects/p/a/subagents/agent.jsonl', claude('m2', 'a', 5));
  x.write('claude/projects/p/b.jsonl', claude('m1', 'a', 7));
  const store = new LogStore(x.data);
  await store.scan();
  const got = store.sessions();
  assert.equal(got.length, 1);
  assert.equal(got[0].title, 'Hello');
  assert.equal(got[0].project, 'demo');
  assert.deepEqual(sum(got[0]), { responses: 2, input: 2, cacheRead: 200, output: 12 });
});

test('Appended lines are picked up, half-written ones wait, deleted logs stay in history', async (t) => {
  const x = setup(t);
  const next = claude('m2', 'a', 5);
  const f = x.write('claude/projects/p/a.jsonl', claude('m1', 'a', 7) + next.slice(0, 40));
  const store = new LogStore(x.data);
  await store.scan();
  assert.equal(sum(store.sessions()[0]).output, 7);
  fs.appendFileSync(f, next.slice(40));
  await store.scan();
  assert.equal(sum(store.sessions()[0]).output, 12);
  fs.rmSync(f);
  const reopened = new LogStore(x.data);
  await reopened.scan();
  assert.equal(sum(reopened.sessions()[0]).output, 12);
});

test('Codex: running totals become deltas and survive a restart from zero', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/2026/a.jsonl', meta('a') + total(100, 60, 10) + total(100, 60, 10) + total(150, 80, 15) + total(20, 0, 2));
  const store = new LogStore(x.data);
  await store.scan();
  assert.deepEqual(sum(store.sessions()[0]), { responses: 3, input: 90, cacheRead: 80, output: 17 });
});

test('Codex: exact records win over running totals', async (t) => {
  const x = setup(t);
  const rec = line({ type: 'token_usage_record', timestamp: '2026-12-01T18:00:00Z', payload: { response_id: 'r1', model: 'gpt-x', usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 10 } } });
  x.write('codex/sessions/2026/a.jsonl', meta('a') + rec + total(100, 60, 10));
  const store = new LogStore(x.data);
  await store.scan();
  assert.deepEqual(sum(store.sessions()[0]), { responses: 1, input: 40, cacheRead: 60, output: 10 });
});

test('Quota answers are normalized', () => {
  assert.deepEqual(claudeWindows({ five_hour: { used_percentage: 23.5, resets_at: 10 }, updatedAt: 1 }), [{ label: '5-hour', minutes: 300, used: 23.5, resetsAt: 10000 }]);
  assert.deepEqual(codexWindows({ rateLimits: { limitId: 'codex', primary: { usedPercent: 3, windowDurationMins: 300, resetsAt: 10 }, secondary: null } }),
    [{ label: '5-hour', minutes: 300, used: 3, resetsAt: 10000 }]);
});

test('Status line: old numbers from idle sessions do not replace newer ones', () => {
  const w = (used_percentage, resets_at) => ({ five_hour: { used_percentage, resets_at } });
  assert.equal(mergeLimits(w(40, 5000), w(30, 5000)).five_hour.used_percentage, 40);
  assert.equal(mergeLimits(w(40, 5000), w(45, 5000)).five_hour.used_percentage, 45);
  assert.equal(mergeLimits(w(90, 5000), w(2, 23000)).five_hour.used_percentage, 2);
  assert.equal(mergeLimits(w(2, 23000), w(90, 5000)).five_hour.used_percentage, 2);
  assert.deepEqual(mergeLimits(null, undefined), {});
});

test('Status line script saves and prints the limits', (t) => {
  const x = setup(t);
  const run = (input) => spawnSync(process.execPath, ['lib/statusline.mjs'], { input, encoding: 'utf8', env: { ...process.env, LLM_METER_DATA: x.data } }).stdout.trim();
  assert.equal(run('{"model":{}}'), '');
  assert.equal(run('{"rate_limits":{"five_hour":{"used_percentage":23.5,"resets_at":99},"seven_day":{"used_percentage":41,"resets_at":999}}}'), '5h 24%  week 41%');
  assert.equal(JSON.parse(fs.readFileSync(path.join(x.data, 'claude-limits.json'), 'utf8')).seven_day.used_percentage, 41);
});

test('Setup keeps other settings, never replaces a status line, and can be undone', (t) => {
  const x = setup(t);
  const run = (...args) => spawnSync(process.execPath, ['lib/setup.mjs', ...args], { encoding: 'utf8', env: process.env }).stdout;
  const own = x.write('claude/settings.json', '{"model":"opus","statusLine":{"type":"command","command":"mine"}}');
  assert.match(run(), /Nothing changed/);
  assert.equal(JSON.parse(fs.readFileSync(own, 'utf8')).statusLine.command, 'mine');
  // Another tool's script can have the same name.
  const other = x.write('other/lib/statusline.mjs', 'console.log(1)').replaceAll('\\', '/');
  x.write('claude/settings.json', JSON.stringify({ statusLine: { type: 'command', command: `node "${other}"` } }));
  assert.match(run(), /Nothing changed/);
  assert.match(run('--remove'), /Nothing to remove/);
  x.write('claude/settings.json', '{"model":"opus"}');
  assert.match(run(), /Done/);
  assert.match(JSON.parse(fs.readFileSync(own, 'utf8')).statusLine.command, /statusline\.mjs"$/);
  assert.match(run(), /Already/);
  assert.match(run('--remove'), /Removed/);
  assert.deepEqual(JSON.parse(fs.readFileSync(own, 'utf8')), { model: 'opus' });
  x.write('claude/settings.json', '{broken');
  assert.match(run(), /not valid JSON/);
});

test('Codex: threads it started itself count toward the session they belong to', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/2026/a.jsonl', meta('a') + total(100, 60, 10));
  x.write('codex/sessions/2026/b.jsonl', line({ type: 'session_meta', payload: { id: 'b', session_id: 'a', parent_thread_id: 'a', cwd: '/work/demo' } }) + total(50, 0, 5));
  const store = new LogStore(x.data);
  await store.scan();
  const got = store.sessions();
  assert.equal(got.length, 1);
  assert.deepEqual(sum(got[0]), { responses: 2, input: 90, cacheRead: 60, output: 15 });
});
