// Codex logs hold two versions of the same numbers. These check that each response counts exactly once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Settings } from '../lib/data.mjs';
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

// ---- The numbers alone do not say which event is which ----

const turn = (id, min = 0) => line({ type: 'event_msg', timestamp: at(min), payload: { type: 'task_started', turn_id: `0198c0de-0000-7000-8000-${String(id).padStart(12, '0')}` } });
const exactIn = (thread, id, counts, min = 0, extra = {}) => line({ type: 'token_usage_record', timestamp: at(min), payload: { thread_id: thread, response_id: id, model: 'gpt-x', usage: usage(counts), ...extra } });
const plain = (input, output) => [input, 0, output];
const flagged = (store) => store.sessions().some((s) => s.uncertain);

// Reads the logs in one go, and again line by line with a restart after every line. Both must agree.
async function both(t, files) {
  const whole = setup(t);
  for (const [name, text] of Object.entries(files)) whole.write(`codex/sessions/${name}.jsonl`, text);
  const all = await whole.read();
  const steps = setup(t);
  let store;
  for (const [name, text] of Object.entries(files)) for (const row of text.split(/(?<=\n)/)) { fs.appendFileSync(steps.file(`codex/sessions/${name}.jsonl`), row); store = await steps.read(); }
  assert.deepEqual(sums(store), sums(all));
  assert.equal(flagged(store), flagged(all));
  return { ...sums(all), uncertain: flagged(all) };
}

test('A total that restarts and comes back to the same number is new usage', async (t) => {
  const got = await both(t, { a: meta('a') + total(plain(100, 10), 0) + total(plain(20, 2), 1) + total(plain(100, 10), 2) });
  assert.deepEqual([got.total, got.input, got.output], [220, 200, 20]);
  const more = await both(t, { a: meta('a') + total(A, 0) + total(C, 1) + total(A, 2) + total(C, 3) + total(A, 4) });
  assert.equal(more.total, 110 + 77 + 110 + 77 + 110); // from C to A more would be cached than was read, so that is a restart too
});

test('A restart shows in any of the counters, not only in the sum', async (t) => {
  assert.equal((await both(t, { a: meta('a') + total(plain(100, 10), 0) + total(plain(300, 5), 1) })).total, 110 + 305);
  // The first answer after a restart can be larger than everything before it. The answer's own usage tells.
  assert.equal((await both(t, { a: meta('a') + total(A, 0, A) + total(B, 1, B) })).total, 110 + 220);
  // When the context is full, Codex empties the counters but raises the sum to the size of the context.
  const full = (sum, counts = [0, 0, 0]) => line({ type: 'event_msg', timestamp: at(2), payload: { type: 'token_count', info: { total_token_usage: { ...usage(counts), total_tokens: sum } } } });
  assert.equal((await both(t, { a: meta('a') + total(A, 0) + total(add(A, B), 1) + full(272_000) + full(272_077, C) })).total, 330 + 77);
});

test('Several exact records can follow the one total that covers them', async (t) => {
  const P = plain(100, 10);
  for (const [a, b, sum] of [[0, 0, 0], [0, 1, 2], [2, 2, 2], [1, 1, 3]]) {
    const rows = [[sum, total(plain(200, 20), sum)], [a, exact('a', P, a)], [b, exact('b', P, b)]];
    for (const order of [[0, 1, 2], [1, 2, 0], [1, 0, 2], [2, 0, 1]]) {
      const got = await both(t, { a: meta('a') + order.map((i) => rows[i][1]).join('') });
      assert.deepEqual([got.total, got.responses], [220, 2], `${[a, b, sum]} ${order}`);
    }
  }
  const mixed = await both(t, { a: meta('a') + total(add(A, B, C)) + exact('c', C) + exact('a', A) + exact('b', B) });
  assert.deepEqual([mixed.total, mixed.responses, mixed.cacheRead], [407, 3, 210]);
});

test('What a total covers beyond the exact records stays', async (t) => {
  for (const order of [[0, 1], [1, 0]]) {
    const rows = [total(plain(200, 20)), exact('a', plain(100, 10))];
    assert.equal((await both(t, { a: meta('a') + order.map((i) => rows[i]).join('') })).total, 220);
  }
});

test('Equal numbers in another turn, or with another model, are not taken for the same response', async (t) => {
  const turns = await both(t, { a: meta('a') + turn(1) + total(A, 0) + turn(2, 1) + exactIn('a', 'r2', A, 1, { turn_id: '0198c0de-0000-7000-8000-000000000002' }) });
  assert.deepEqual([turns.total, turns.responses, turns.uncertain], [220, 2, false]);
  const models = await both(t, { a: meta('a') + total(A, 0) + exactIn('a', 'r2', A, 0, { model: 'other' }) });
  assert.deepEqual([models.total, models.uncertain], [220, true]);
});

test('Threads that go on from the same history count separately, also with equal numbers', async (t) => {
  for (const ids of [false, true]) {
    const T = (id, min) => (ids ? turn(id, min) : '');
    const files = {
      a: meta('a') + T(1, 0) + total(A, 0, A) + T(2, 10) + total(add(A, B), 10, B),
      b: meta('b', { forked_from_id: 'a' }) + T(1, 5) + total(A, 5, A) + T(3, 6) + total(add(A, B), 6, B),
      c: meta('c', { session_id: 'a', parent_thread_id: 'a' }) + T(1, 7) + total(A, 7, A) + T(4, 8) + total(add(A, B), 8, B),
    };
    assert.equal((await both(t, files)).total, 110 + 3 * 220, `turn ids: ${ids}`);
  }
});

test('Copied history counts once for a fork of a fork, and when the first thread is gone', async (t) => {
  const first = turn(1) + total(A, 0, A);
  const files = {
    b: meta('b', { forked_from_id: 'gone' }) + first + turn(2, 6) + total(add(A, B), 6, B),
    c: meta('c', { forked_from_id: 'b' }) + turn(1, 9) + total(A, 9, A) + turn(2, 9) + total(add(A, B), 9, B) + turn(3, 10) + total(add(A, B, C), 10, C),
    d: meta('d', { forked_from_id: 'gone' }) + turn(1, 20) + total(A, 20, A) + turn(4, 21) + total(add(A, C), 21, C),
  };
  assert.equal((await both(t, files)).total, 110 + 220 + 77 + 77);
});

test('Answers with the same id in different threads are different, copies of one are not', async (t) => {
  const different = { a: meta('a') + exactIn('a', 'resp_1', A), b: meta('b') + exactIn('b', 'resp_1', B) };
  assert.equal((await both(t, different)).total, 330);
  const unnamed = { a: meta('a') + exact(undefined, A), b: meta('b') + exact(undefined, A) };
  assert.equal((await both(t, unnamed)).total, 220);
  const copied = { a: meta('a') + exactIn('a', 'resp_1', A), b: meta('b', { forked_from_id: 'a' }) + exactIn('a', 'resp_1', A, 5) + exactIn('b', 'resp_1', C, 6) };
  assert.equal((await both(t, copied)).total, 187);
});

test('Cache writes are counted once, too', async (t) => {
  const written = { input_tokens: 100, cached_input_tokens: 60, cache_write_input_tokens: 30, output_tokens: 10, total_tokens: 110 };
  const rows = [line({ type: 'event_msg', timestamp: at(0), payload: { type: 'token_count', info: { total_token_usage: written } } }), exactIn('a', 'r1', A, 0, { usage: written })];
  for (const text of [rows.join(''), rows.reverse().join('')]) {
    const x = setup(t);
    x.write('codex/sessions/a.jsonl', meta('a') + text);
    const [u] = (await x.read()).sessions()[0].use;
    assert.deepEqual([u.responses, u.input, u.cacheWrite, u.cacheRead, u.output], [1, 10, 30, 60, 10]);
  }
});

test('Around midnight a response belongs to the day of its exact record', async (t) => {
  const midnight = new Date(2026, 11, 2).getTime();
  const stamp = (text, ms) => text.replace(/"timestamp":"[^"]*"/, `"timestamp":"${new Date(ms).toISOString()}"`);
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + stamp(total(A), midnight - 5) + stamp(exact('r1', A), midnight + 5));
  assert.deepEqual((await x.read()).sessions()[0].use.map((u) => [u.day, u.responses]), [['2026-12-02', 1]]);
});

test('How many responses a total stands for is an estimate, and says so', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + total(A) + exact('r2', B, 60) + total(add(A, B), 60));
  const [s] = (await x.read()).sessions();
  assert.deepEqual([s.use[0].responses, s.use[0].inferred], [2, 1]);
});

test('Logs made at random, with every known oddity, add up to what was really used', async (t) => {
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let round = 0; round < 40; round++) {
    let truth = 0;
    let min = 0;
    let id = round * 1000;
    // Follows what Codex does: an exact record and then the total, which helper threads copy without the record.
    const thread = (name, extra, copied, sum) => {
      let text = meta(name, extra) + copied.join('');
      const shared = [];
      const ids = round % 2 === 0;
      const steps = 3 + random(12);
      for (let i = 0; i < steps; i++) {
        min += 1 + random(30);
        if (i === 0 || random(3) === 0) { const row = ids ? turn(++id, min) : ''; text += row; shared.push(row); }
        const parts = Array.from({ length: 1 + (random(4) === 0 ? 1 : 0) }, () => { const input = 1 + random(4) * 100; return [input, random(2) * (input - 1), random(3) * 10]; });
        // A restart is written after a single answer. One to the very same number looks like a repeat, so leave that out.
        if (random(6) === 0 && parts.length === 1 && `${parts[0]}` !== `${sum}`) sum = [0, 0, 0];
        sum = add(sum, ...parts);
        for (const p of parts) truth += p[0] + p[2];
        const written = total(sum, min, parts.at(-1));
        const exacts = round % 4 < 2 ? parts.map((p) => exactIn(name, `r${++id}`, p, min)).join('') : '';
        text += random(8) === 0 ? written + exacts : exacts + written;
        if (random(3) === 0) text += written; // only the plan limits changed
        shared.push(written);
      }
      return { text, shared, sum };
    };
    const a = thread('a', {}, [], [0, 0, 0]);
    min += 60;
    const late = (rows) => rows.map((r) => r.replace(/"timestamp":"[^"]*"/, `"timestamp":"${at(min)}"`));
    const b = thread('b', { session_id: 'a', parent_thread_id: 'a' }, late(a.shared), a.sum);
    min += 60;
    const c = thread('c', { forked_from_id: 'b' }, late([...a.shared, ...b.shared]), b.sum);
    const x = setup(t);
    for (const [name, th] of Object.entries({ a, b, c })) x.write(`codex/sessions/${name}.jsonl`, th.text);
    const store = await x.read();
    assert.equal(sums(store).total, truth, `round ${round}`);
  }
});

// ---- Caches from earlier versions ----

const v2 = (files) => JSON.stringify({ version: 2, files });
const v2entry = (c, min, s = 'g') => [START + min * 60_000, 'gpt-x', s, c[0] - c[1], 0, c[1], c[2]];
const v2text = (c) => [c[0] - c[1], 0, c[1], c[2]].join('/');

test('Cache from 1.1 alpha: logs that exist are read again, deleted ones are kept and marked if they may be off', async (t) => {
  const x = setup(t);
  const f = x.write('codex/sessions/a.jsonl', meta('a') + total(plain(100, 10), 0) + total(plain(20, 2), 1) + total(plain(100, 10), 2));
  const at2 = (name) => path.join(path.dirname(f), `${name}.jsonl`);
  const state = (id, more) => ({ provider: 'codex', offset: 9, session: id, thread: id, cwd: '/work/demo', title: null, entries: {}, size: 9, mtimeMs: 1, ...more });
  const old = v2({
    [f]: state('a', { offset: fs.statSync(f).size, size: fs.statSync(f).size, mtimeMs: fs.statSync(f).mtimeMs, totals: { '100/0/0/10': v2entry(plain(100, 10), 0, 'a'), '20/0/0/2': v2entry(plain(20, 2), 1, 'a') } }),
    [at2('fine')]: state('fine', { totals: { [v2text(A)]: v2entry(A, 0, 'fine'), [v2text(add(A, B))]: v2entry(B, 9, 'fine') } }),
    [at2('restart')]: state('restart', { totals: { [v2text(B)]: v2entry(B, 0, 'restart'), [v2text(C)]: v2entry(C, 9, 'restart') } }),
    [at2('covered')]: state('covered', { entries: { r1: v2entry(A, 0, 'covered') }, totals: { [v2text(A)]: 0 } }),
    [at2('twice')]: state('twice', { entries: { r1: v2entry(A, 0, 'twice'), r2: v2entry(A, 0, 'twice') }, totals: { [v2text(add(A, A))]: v2entry(add(A, A), 0, 'twice') } }),
  });
  x.write('data/cache.json', old);
  const store = await x.read();
  const of = Object.fromEntries(store.sessions().map((s) => [s.id, [s.use.reduce((a, u) => a + u.input + u.cacheRead + u.output, 0), Boolean(s.uncertain)]]));
  assert.deepEqual(of, { a: [220, false], fine: [330, false], restart: [297, true], covered: [110, false], twice: [440, true] });
  assert.equal(fs.readFileSync(path.join(x.data, 'cache.v2.json'), 'utf8'), old);
  assert.deepEqual(sums(await x.read()), sums(store));
  // A helper thread whose parent is only known from the old cache still does not count the parent's history again.
  x.write('codex/sessions/h.jsonl', meta('h', { session_id: 'fine', parent_thread_id: 'fine' }) + turn(1, 20) + total(A, 20, A) + total(add(A, B), 20, B) + turn(2, 21) + total(add(A, B, C), 21, C));
  assert.equal(sums(await x.read()).total, sums(store).total + 77);
});

test('Reading the logs again does not bring back what was cleared', async (t) => {
  for (const version of [1, 2]) {
    const x = setup(t);
    const f = x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A, 0) + exact('r2', C, 90));
    const settings = { historyFrom: START + 60 * 60_000 };
    x.write('data/cache.json', JSON.stringify({ version, files: { [f]: { provider: 'codex', offset: 1, session: 'a', thread: 'a', cwd: '/work/demo', title: null, entries: {} } } }));
    assert.equal(sums(await x.read(settings)).total, 77);
    x.write('data/cache.json', 'damaged');
    assert.equal(sums(await x.read(settings)).total, 77);
  }
});

test('A conversion that was cut short starts again from the same place', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/other.jsonl', meta('other') + exact('r9', C));
  const old = v2({ '/gone/a.jsonl': { provider: 'codex', offset: 9, session: 'g', thread: 'g', cwd: '/work/demo', title: null, entries: { r1: v2entry(A, 0) } } });
  x.write('data/cache.json', old);
  x.write('data/cache.v2.json', '{"version":2,"fi'); // half a backup from the first try
  x.write('data/cache.json.123.abc.tmp', '{"ver');
  assert.equal(sums(await x.read()).total, 187);
  assert.equal(fs.readFileSync(path.join(x.data, 'cache.v2.json'), 'utf8'), old);
});

// ---- What is deleted, and what happens when that goes wrong ----

const claudeState = (id, cwd, min) => ({ provider: 'claude', offset: 9, session: id, thread: id, cwd, title: `Title ${id}`, entries: { [`m-${id}`]: [START + min * 60_000, 'm', id, 1, 0, 0, 1] } });

test('Backups follow the same rules as the history itself', async (t) => {
  const x = setup(t);
  const files = { '/gone/old': claudeState('old', '/w/demo', 0), '/gone/new': claudeState('new', '/w/demo', 90), '/gone/hid': claudeState('hid', '/w/secret', 90) };
  const totals = { provider: 'codex', offset: 9, session: 'g', thread: 'g', cwd: '/w/demo', title: null, entries: {}, totals: { [v2text(A)]: v2entry(A, 0), [v2text(add(A, B))]: v2entry(B, 90) } };
  x.write('data/cache.v1.json', JSON.stringify({ version: 1, files }));
  x.write('data/cache.v2.json', JSON.stringify({ version: 2, files: { ...files, '/gone/totals': totals } }));
  x.write('data/cache.unreadable-5.json', '{"version":2,"files":{"/w/secret');
  const read = (name) => fs.readFileSync(path.join(x.data, name), 'utf8');
  const before = [read('cache.v1.json'), read('cache.v2.json')];
  await x.read();
  assert.deepEqual([read('cache.v1.json'), read('cache.v2.json')], before, 'nothing to leave out, so nothing changes');
  await x.read({ exclude: ['secret'], historyFrom: START + 60 * 60_000 });
  assert.deepEqual(Object.keys(JSON.parse(read('cache.v1.json')).files), ['/gone/new']);
  const v2left = JSON.parse(read('cache.v2.json')).files;
  assert.deepEqual(Object.keys(v2left), ['/gone/new', '/gone/totals']);
  assert.deepEqual(Object.keys(v2left['/gone/totals'].totals), [v2text(add(A, B))]);
  assert.equal(fs.existsSync(path.join(x.data, 'cache.unreadable-5.json')), false, 'it cannot be checked');
});

test('Clearing keeps what came after it, by day and model, and a log that goes on stays right', async (t) => {
  const x = setup(t);
  const day = 24 * 60;
  const model = (name, min) => line({ type: 'turn_context', timestamp: at(min), payload: { model: name } });
  const f = x.write('codex/sessions/a.jsonl', meta('a') + total(A, 0, A) + model('gpt-y', day) + total(add(A, B), day, B) + exact('r3', C, day + 1)); // the total for r3 is still to come
  const settings = { exclude: [], keepDays: 0, historyFrom: 0 };
  const store = new LogStore(x.data, () => settings);
  await store.scan();
  settings.historyFrom = START + 60 * 60_000;
  assert.deepEqual(await store.clear(), []);
  const use = () => store.sessions().flatMap((s) => s.use.map((u) => [u.model, u.input + u.cacheRead + u.output])).sort();
  assert.deepEqual(use(), [['gpt-x', 77], ['gpt-y', 220]]);
  settings.historyFrom = START + (day + 2) * 60_000;
  assert.deepEqual(await store.clear(), []);
  assert.deepEqual(use(), []);
  assert.doesNotMatch(fs.readFileSync(path.join(x.data, 'cache.json'), 'utf8'), /gpt-x",40|gpt-y",50/);
  fs.appendFileSync(f, total(add(A, B, C, C), day + 3, C));
  await store.scan();
  assert.deepEqual(use(), [['gpt-y', 77]], 'only what is new, not the answer from before');
  assert.deepEqual(sums(await x.read(settings)), sums(store));
});

test('If saving or deleting fails, that is said, and nothing comes back', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A));
  x.write('data/cache.v1.json', 'old');
  const settings = new Settings(x.data);
  const store = new LogStore(x.data, () => settings.value);
  await store.scan();
  const saved = () => fs.readFileSync(path.join(x.data, 'cache.json'), 'utf8');
  const before = saved();
  const full = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  const rename = t.mock.method(fs, 'renameSync', full);
  // First the settings, which say from when on usage counts. If that fails, nothing has happened.
  const { version } = settings;
  assert.throws(() => settings.change({ historyFrom: Date.now() }), /disk full/);
  assert.deepEqual([settings.value.historyFrom, settings.version, saved()], [0, version, before]);
  assert.equal(sums(store).total, 110);
  rename.mock.restore();
  settings.change({ historyFrom: Date.now() });
  const unlink = t.mock.method(fs, 'unlinkSync', full);
  const again = t.mock.method(fs, 'renameSync', full);
  assert.deepEqual(await store.clear(), ['cache.json', 'cache.v1.json']);
  assert.equal(sums(store).total, 0);
  again.mock.restore();
  unlink.mock.restore();
  assert.equal(saved(), before);
  // As if it was closed at this point: the old file is still there, but its usage does not count.
  assert.equal(sums(await x.read(settings.value)).total, 0);
  assert.deepEqual(await store.clear(), []);
  assert.doesNotMatch(saved(), /r1":\[/);
  assert.equal(fs.existsSync(path.join(x.data, 'cache.v1.json')), false);
});

test('Clearing while the logs are being read leaves nothing behind', async (t) => {
  const x = setup(t);
  for (let i = 0; i < 40; i++) x.write(`codex/sessions/${i}.jsonl`, meta(`t${i}`) + exact(`r${i}`, A));
  const settings = { exclude: [], keepDays: 0, historyFrom: 0 };
  const store = new LogStore(x.data, () => settings);
  const scan = store.scan();
  settings.historyFrom = Date.now();
  await Promise.all([scan, store.clear(), store.scan()]);
  assert.equal(sums(store).total, 0);
  assert.equal(sums(await x.read()).total, 0, 'the cache itself remembers it too');
});

test('What a time limit deleted does not come back when the limit is lifted', async (t) => {
  const x = setup(t);
  x.write('codex/sessions/a.jsonl', meta('a') + exact('r1', A) + line({ type: 'token_usage_record', timestamp: new Date().toISOString(), payload: { response_id: 'r2', usage: usage(C) } }));
  const settings = new Settings(x.data);
  const total = async () => { const s = new LogStore(x.data, () => settings.value); await s.scan(); return sums(s).total; };
  assert.equal(await total(), 187);
  settings.change({ keepDays: 7 });
  assert.equal(await total(), 77);
  settings.change({ keepDays: 30 });
  settings.change({ keepDays: 0 });
  assert.equal(await total(), 77);
});
