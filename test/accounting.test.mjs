// Codex logs hold two versions of the same numbers. These check that each response counts exactly once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LogStore } from '../lib/logs.mjs';

const line = (o) => `${JSON.stringify(o)}\n`;
const START = Date.parse('2026-12-01T18:00:00Z');
const at = (min) => new Date(START + min * 60_000).toISOString();
const usage = ([input, cached, output]) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output });
const add = (...list) => list.reduce((a, b) => a.map((x, i) => x + b[i]));
const meta = (id, extra = {}) => line({ type: 'session_meta', timestamp: at(0), payload: { id, cwd: '/work/demo', ...extra } }) + line({ type: 'turn_context', timestamp: at(0), payload: { model: 'gpt-x' } });
const exact = (id, counts, min = 0) => line({ type: 'token_usage_record', timestamp: at(min), payload: { response_id: id, model: 'gpt-x', usage: usage(counts) } });
const total = (sum, min = 0, last) => line({ type: 'event_msg', timestamp: at(min), payload: { type: 'token_count', info: { total_token_usage: usage(sum), ...(last ? { last_token_usage: usage(last) } : {}) } } });
const A = [100, 60, 10], B = [200, 150, 20], C = [70, 0, 7];

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-count-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'), LLM_METER_DATA: path.join(dir, 'data') });
  const file = (name) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); return f; };
  return {
    data: path.join(dir, 'data'), file,
    write: (name, text) => { const f = file(name); fs.writeFileSync(f, text); return f; },
    async read(settings) { const s = new LogStore(path.join(dir, 'data'), settings && (() => ({ exclude: [], keepDays: 0, historyFrom: 0, ...settings }))); await s.scan(); return s; },
  };
}
const sums = (store) => {
  const out = { responses: 0, input: 0, cacheRead: 0, output: 0, total: 0 };
  for (const s of store.sessions()) for (const u of s.use) {
    for (const v of Object.values(u)) if (typeof v === 'number') assert.ok(v >= 0);
    out.responses += u.responses; out.input += u.input; out.cacheRead += u.cacheRead; out.output += u.output;
    out.total += u.input + u.cacheWrite + u.cacheRead + u.output;
  }
  return out;
};
const ONE = { responses: 1, input: 40, cacheRead: 60, output: 10, total: 110 };

test('One response written both ways counts once, in either order', async (t) => {
  for (const [name, text] of [['total first', total(A) + exact('r1', A)], ['exact first', exact('r1', A) + total(A)]]) {
    const x = setup(t);
    x.write('codex/sessions/a.jsonl', meta('a') + text);
    assert.deepEqual(sums(await x.read()), ONE, name);
  }
});

test('Also when the two arrive in different scans, with a restart in between', async (t) => {
  for (const parts of [[total(A), exact('r1', A)], [exact('r1', A), total(A)]]) {
    const x = setup(t);
    const f = x.write('codex/sessions/a.jsonl', meta('a') + parts[0]);
    assert.deepEqual(sums(await x.read()), ONE);
    fs.appendFileSync(f, parts[1]);
    assert.deepEqual(sums(await x.read()), ONE);
  }
});

test('One total can cover several exact records, and repeats add nothing', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A) + exact('r2', B) + total(add(A, B)) + total(add(A, B)) + exact('r3', C) + exact('r3', C) + total(add(A, B, C)));
  assert.deepEqual(sums(await x.read()), { responses: 3, input: 160, cacheRead: 210, output: 37, total: 407 });
});

test('Usage from before Codex wrote exact records is kept', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + total(A, 0) + total(add(A, B), 1) + exact('r3', C, 60) + total(add(A, B, C), 60));
  assert.deepEqual(sums(await x.read()), { responses: 3, input: 160, cacheRead: 210, output: 37, total: 407 });
});

test('Usage that only the totals show after exact records is kept', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A) + total(A) + total(add(A, B), 30));
  assert.equal(sums(await x.read()).total, 330);
});

test('Two responses with the same numbers are still two responses', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + total(A, 0) + exact('r2', A, 60) + total(add(A, A), 60));
  assert.equal(sums(await x.read()).responses, 2);
});

test('A total that restarts from zero counts from there', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', B) + total(B) + exact('r2', C) + total(C));
  assert.deepEqual(sums(await x.read()), { responses: 2, input: 120, cacheRead: 150, output: 27, total: 297 });
});

test('Helper threads start with a copy of their parent\'s totals, which is not new usage', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A) + total(A, 0, A) + exact('r2', B) + total(add(A, B), 1, B));
  // Codex copies the totals, but not the exact records.
  x.write('codex/sessions/b.jsonl', meta('b', { session_id: 'a', parent_thread_id: 'a' }) + total(A, 5, A) + total(add(A, B), 5, B) + exact('r3', C, 6) + total(add(A, B, C), 6, C));
  const store = await x.read();
  assert.equal(store.sessions().length, 1);
  assert.deepEqual(sums(store), { responses: 3, input: 160, cacheRead: 210, output: 37, total: 407 });
});

test('The same goes for older logs without exact records, and for forks of forks', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + total(A, 0, A));
  x.write('codex/sessions/b.jsonl', meta('b', { forked_from_id: 'a' }) + total(A, 5, A) + total(add(A, B), 6, B));
  x.write('codex/sessions/c.jsonl', meta('c', { forked_from_id: 'b' }) + total(A, 9, A) + total(add(A, B), 9, B) + total(add(A, B, C), 10, C));
  const store = await x.read();
  assert.deepEqual(sums(store), { responses: 3, input: 160, cacheRead: 210, output: 37, total: 407 });
  assert.deepEqual(store.sessions().map((s) => s.id).sort(), ['a', 'b', 'c']);
});

test('A fork that keeps its history elsewhere starts with its own response, not with the total', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', B) + total(B, 0, B));
  x.write('codex/sessions/b.jsonl', meta('b', { forked_from_id: 'a' }) + total(B, 5, B) + exact('r2', C, 6) + total(add(B, C), 6, C));
  assert.equal(sums(await x.read()).total, 297);
});

test('Moving a log to the archive while it grows does not count it twice', async (t) => {
  const x = setup(t);
  const f = x.write('codex/sessions/a.jsonl', meta('a') + total(A));
  await x.read();
  fs.rmSync(f);
  x.write('codex/archived_sessions/a.jsonl', meta('a') + total(A) + exact('r1', A));
  assert.deepEqual(sums(await x.read()), ONE);
});

test('A log replaced by another one of the same size is read, and the first one stays in history', async (t) => {
  const x = setup(t);
  const f = x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A));
  await x.read();
  fs.writeFileSync(f, meta('b') + exact('r2', A));
  fs.utimesSync(f, new Date(START), new Date(START));
  const store = await x.read();
  assert.deepEqual(store.sessions().map((s) => s.id).sort(), ['a', 'b']);
});

test('Broken and odd lines are skipped and never give negative or invalid numbers', async (t) => {
  const x = setup(t);
  const odd = [{ type: 'token_usage_record' }, { type: 'token_usage_record', payload: {} }, { type: 'event_msg', payload: { type: 'token_count' } }, { type: 'event_msg', payload: { type: 'token_count', info: null } },
    { type: 'turn_context' }, { type: 'session_meta' }, { type: 'token_usage_record', timestamp: 'never', payload: { response_id: 'x', usage: usage(A) } }].map(line).join('');
  x.write('codex/sessions/a.jsonl', `${odd}{"token_count" broken\n\n${meta('a')}${odd}${exact('neg', [-5, 'many', 3])}${exact('r1', A)}${total(A)}`);
  assert.deepEqual(sums(await x.read()), { responses: 2, input: 40, cacheRead: 60, output: 13, total: 113 });
});

test('Reading while a log grows gives the same result as reading it at the end', async (t) => {
  const text = meta('a') + total(A, 0) + [B, C, A, B].reduce(([out, sum], c, i) => { const s = add(sum, c); return [out + (i % 2 ? total(s, i + 20) + exact(`r${i}`, c, i + 20) : exact(`r${i}`, c, i + 20) + total(s, i + 20)), s]; }, ['', A])[0];
  const x = setup(t);
  const f = x.write('codex/sessions/a.jsonl', '');
  const store = await x.read();
  for (let i = 0; i < text.length; i += 97) { fs.appendFileSync(f, text.slice(i, i + 97)); await store.scan(); }
  const y = setup(t);
  y.write('codex/sessions/a.jsonl', text);
  const whole = sums(await y.read());
  assert.deepEqual(sums(store), whole);
  assert.equal(whole.total, 110 + 220 + 77 + 110 + 220);
});

test('Old cache: existing logs are read again, deleted ones are corrected, and a backup is kept', async (t) => {
  const x = setup(t);
  const f = x.write('codex/sessions/a.jsonl', meta('a') + total(A) + exact('r1', A));
  const gone = path.join(path.dirname(f), 'gone.jsonl');
  const old = path.join(path.dirname(f), 'old.jsonl');
  const entry = (counts, min, s) => [START + min * 60_000, 'gpt-x', s, counts[0] - counts[1], 0, counts[1], counts[2]];
  const v1 = JSON.stringify({ version: 1, files: {
    [f]: { provider: 'codex', offset: fs.statSync(f).size, session: 'a', thread: 'a', cwd: '/work/demo', title: null, exact: true, entries: { 'a:1': entry(A, 0, 'a'), r1: entry(A, 0, 'a') } },
    [gone]: { provider: 'codex', offset: 9, session: 'g', thread: 'g', cwd: '/work/demo', title: null, exact: true, entries: { 'g:1': entry(B, 0, 'g'), 'g:2': entry(A, 60, 'g'), g9: entry(A, 60, 'g') } },
    [old]: { provider: 'codex', offset: 9, session: 'o', thread: 'o', cwd: '/work/demo', title: null, entries: { 'o:1': entry(C, 0, 'o') } },
  } });
  x.write('data/cache.json', v1);
  const store = await x.read();
  const of = Object.fromEntries(store.sessions().map((s) => [s.id, [s.use.reduce((a, u) => a + u.input + u.cacheRead + u.output, 0), Boolean(s.uncertain)]]));
  assert.deepEqual(of, { a: [110, false], g: [330, true], o: [77, false] });
  assert.equal(fs.readFileSync(path.join(x.data, 'cache.v1.json'), 'utf8'), v1);
  assert.deepEqual(sums(await x.read()), sums(store)); // and it stays that way after a restart
});

test('A cache that cannot be read is set aside, not lost', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A));
  x.write('data/cache.json', '{"version":2,"fil');
  assert.deepEqual(sums(await x.read()), ONE);
  assert.equal(fs.readdirSync(x.data).filter((f) => f.startsWith('cache.unreadable-')).length, 1);
});

test('Excluded projects, retention and clearing apply to what is stored', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A));
  x.write('codex/sessions/s.jsonl', meta('s', { cwd: 'C:\\Work\\Secret\\api' }) + exact('r2', B));
  const stored = () => fs.readFileSync(path.join(x.data, 'cache.json'), 'utf8');
  assert.equal(sums(await x.read()).responses, 2);
  assert.match(stored(), /Secret/);
  assert.deepEqual(sums(await x.read({ exclude: ['c:/work/secret'] })), ONE);
  assert.doesNotMatch(stored(), /Secret/);
  assert.equal(sums(await x.read()).responses, 2); // allowed again, so read again
  const change = { exclude: ['demo'], keepDays: 0, historyFrom: 0 };
  const running = new LogStore(x.data, () => change);
  await running.scan();
  change.exclude = [];
  await running.scan();
  assert.equal(sums(running).responses, 2); // also right away, in a server that keeps running
  assert.equal(sums(await x.read({ keepDays: 1 })).responses, 0); // the logs are weeks old
  const y = setup(t);
  y.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A));
  const settings = { exclude: [], keepDays: 0, historyFrom: 0 };
  const store = new LogStore(y.data, () => settings);
  await store.scan();
  settings.historyFrom = START + 1;
  await store.clear();
  assert.equal(sums(await y.read(settings)).responses, 0);
});

test('A very long log is read in a reasonable time', async (t) => {
  const x = setup(t);
  let sum = [0, 0, 0];
  const rows = Array.from({ length: 15_000 }, (_, i) => { sum = add(sum, A); return exact(`r${i}`, A, i) + total(sum, i); });
  x.write('codex/sessions/a.jsonl', meta('a') + rows.join(''));
  const start = performance.now();
  assert.equal(sums(await x.read()).responses, 15_000);
  assert.ok(performance.now() - start < 8000);
});
