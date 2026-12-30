// What the dashboard does with answers that arrive around a change of the settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Gate, LATE } from '../public/gate.js';

// A page and a server, with answers that arrive when the test says so.
function page() {
  const p = { version: 100, mode: 'all', shows: [], forgot: 0 };
  p.gate = new Gate(() => { p.shows = []; p.forgot++; });
  p.ask = () => {
    let arrive;
    const sent = { version: p.version, mode: p.mode };
    const wait = new Promise((r) => { arrive = r; });
    let body;
    const whole = new Promise((r) => { body = r; });
    const done = p.gate.ask(async () => {
      const r = await wait;
      if (r === 'fail') throw new Error('network');
      return { headers: new Headers({ 'x-llm-meter-view': String(sent.version) }), json: async () => { await whole; return sent.mode; } };
    }).then((mode) => { p.shows.push(mode); return mode; });
    done.catch(() => {});
    return { done, head: () => arrive(), fail: () => arrive('fail'), body: () => body(), arrive: () => { arrive(); body(); return done; } };
  };
  p.change = (mode) => { p.mode = mode; p.version++; };
  return p;
}

test('An answer from before the change does not come back after it', async () => {
  const p = page();
  await p.ask().arrive();
  assert.deepEqual([p.shows, p.forgot], [['all'], 0]);
  const slow = p.ask();
  p.change('private');
  assert.equal(await p.ask().arrive(), 'private');
  assert.deepEqual([p.shows, p.forgot], [['private'], 1]);
  await assert.rejects(slow.arrive(), LATE);
  assert.deepEqual(p.shows, ['private']);
});

test('The news can also come with a slow answer that was asked for before anything was known', async () => {
  const p = page();
  const quick = p.ask();
  const wait = p.version;
  p.change('private');
  const slow = p.ask(); // sent at the start like the first one, but answered after the change
  assert.equal(wait, 100);
  await quick.arrive();
  assert.deepEqual([p.shows, p.forgot], [['all'], 0]);
  await slow.arrive();
  assert.deepEqual([p.shows, p.forgot], [['private'], 1]);
});

test('The page is emptied before the first new answer is complete, and stays empty if that fails', async () => {
  const p = page();
  await p.ask().arrive();
  p.change('private');
  const next = p.ask();
  next.head();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([p.shows, p.forgot], [[], 1]);
  const failing = p.ask();
  failing.fail();
  await assert.rejects(failing.done, /network/);
  assert.deepEqual(p.shows, []);
});

test('An answer that was still coming in when the change arrived is dropped', async () => {
  const p = page();
  await p.ask().arrive();
  const slow = p.ask();
  slow.head();
  await new Promise((r) => setImmediate(r));
  p.change('names');
  await p.ask().arrive();
  slow.body();
  await assert.rejects(slow.done, LATE);
  assert.deepEqual(p.shows, ['names']);
});

test('A server that started again with an earlier clock is still believed', async () => {
  const p = page();
  await p.ask().arrive();
  const slow = p.ask();
  p.version = 50;
  p.mode = 'names';
  assert.equal(await p.ask().arrive(), 'names');
  assert.deepEqual([p.shows, p.forgot], [['names'], 1]);
  p.version = 60;
  await p.ask().arrive();
  assert.equal(p.forgot, 2);
  assert.ok(slow);
});
