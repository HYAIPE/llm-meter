// Setup changes a file that belongs to Claude Code, so it must be careful and leave a way back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { QuotaStore, codexWindows } from '../lib/quota.mjs';
import { addReport } from '../lib/statusline.mjs';
import { root, sandbox } from './helpers.mjs';

const setup = (x, ...args) => spawnSync(process.execPath, [path.join(root, 'lib/setup.mjs'), ...args], { encoding: 'utf8', env: x.env }).stdout;
const OURS = `node "${path.join(root, 'lib/statusline.mjs').replaceAll('\\', '/')}"`;
const line = (command) => JSON.stringify({ statusLine: { type: 'command', command } });
const read = (x) => fs.readFileSync(x.at('claude/settings.json'), 'utf8');
const backups = (x) => fs.readdirSync(x.at('claude')).filter((f) => f.includes('backup')).sort();

test('A status line whose script is missing could be anyone\'s, so it stays', (t) => {
  const x = sandbox(t);
  const text = line('node "/not-installed/other/lib/statusline.mjs"');
  x.write('claude/settings.json', text);
  assert.match(setup(x, '--remove'), /Nothing changed/);
  assert.match(setup(x), /Nothing changed.*no longer exists/);
  assert.equal(read(x), text);
  assert.deepEqual(backups(x), []);
  assert.match(setup(x, '--moved'), /Done/); // only when the person says it was LLM Meter
  assert.equal(JSON.parse(read(x)).statusLine.command, `node "${path.join(root, 'lib/statusline.mjs').replaceAll('\\', '/')}"`);
});

test('A status line that was set up from another folder is recognized by the record', (t) => {
  const x = sandbox(t);
  const command = 'node "D:/old place/lib/statusline.mjs"';
  x.write('claude/settings.json', line(command));
  x.write('data/setup.json', JSON.stringify({ file: x.at('claude/settings.json'), command }));
  assert.match(setup(x), /Done/);
  assert.match(setup(x, '--remove'), /Removed/);
  assert.deepEqual(JSON.parse(read(x)), {});
});

test('Backups are never replaced, and other settings keep their form', (t) => {
  const x = sandbox(t);
  const original = '\uFEFF{\n    "model": "opus",\n    "env": { "A": "1" }\n}\n';
  x.write('claude/settings.json', original);
  setup(x);
  assert.match(read(x), /^\{\n {4}"model"/);
  const changed = JSON.stringify({ ...JSON.parse(read(x)), model: 'sonnet' });
  x.write('claude/settings.json', changed);
  assert.match(setup(x, '--remove'), /Removed/);
  for (let i = 0; i < 3; i++) { setup(x); setup(x, '--remove'); }
  assert.equal(fs.readFileSync(x.at('claude/settings.json.llm-meter-backup'), 'utf8'), original);
  assert.equal(fs.readFileSync(x.at('claude/settings.json.llm-meter-backup-2'), 'utf8'), changed);
  assert.ok(backups(x).length <= 4, 'the same content is not saved again');
  assert.deepEqual(JSON.parse(read(x)), { model: 'sonnet', env: { A: '1' } });
  assert.deepEqual(fs.readdirSync(x.at('claude')).filter((f) => f.endsWith('.tmp')), []);
});

test('Settings that are no object, missing or unreadable are left alone', (t) => {
  for (const text of ['[]', 'null', '"x"', '{broken', '']) {
    const x = sandbox(t);
    x.write('claude/settings.json', text);
    const said = setup(x);
    assert.match(said, /not valid JSON/);
    assert.doesNotMatch(said, /broken/);
    assert.equal(read(x), text);
  }
  assert.match(setup(sandbox(t)), /not found/);
  const x = sandbox(t);
  x.write('claude/settings.json', '{"statusLine":{"type":"command","command":5}}');
  assert.match(setup(x), /already have a status line/);
  fs.rmSync(x.at('claude/settings.json'));
  assert.match(setup(x), /Done/);
});

test('The status line command works from a folder with spaces and brackets', (t) => {
  const x = sandbox(t);
  fs.cpSync(path.join(root, 'lib'), x.at('My (new) Folder & more/lib'), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), x.at('My (new) Folder & more/package.json'));
  fs.mkdirSync(x.at('claude'));
  assert.match(spawnSync(process.execPath, [x.at('My (new) Folder & more/lib/setup.mjs')], { encoding: 'utf8', env: x.env }).stdout, /Done/);
  const run = spawnSync(JSON.parse(read(x)).statusLine.command, { shell: true, encoding: 'utf8', env: x.env, input: '{"session_id":"s","rate_limits":{"five_hour":{"used_percentage":7,"resets_at":99}}}' });
  assert.equal(run.stdout.trim(), '5h 7%');
});

test('A status line of another project stays, whatever its script is called or contains', (t) => {
  const x = sandbox(t);
  const script = x.write('other project/lib/statusline.mjs', '// Not LLM Meter. It only mentions claude-limits.json.\n').replaceAll('\\', '/');
  const others = [`node "${script}"`, `node "${x.at('my.mjs')}" "${script}"`, `node "${x.at('my.mjs')}" ${OURS}`, `${OURS} | cat`, `${OURS} `, 'npx something', ''];
  for (const command of others) {
    const text = JSON.stringify({ statusLine: { type: 'command', command, padding: 2 }, model: 'opus' });
    x.write('claude/settings.json', text);
    assert.match(setup(x, '--remove'), /^Nothing to remove/, command);
    assert.match(setup(x), /^Nothing changed/, command);
    assert.equal(read(x), text, command);
  }
  assert.deepEqual(backups(x), []);
  assert.equal(fs.existsSync(x.at('data/setup.json')), false);
  // Someone who does have LLM Meter in two folders is shown both commands, and has to say so.
  x.write('claude/settings.json', line(others[0]));
  const said = setup(x);
  assert.ok(said.includes(others[0]) && said.includes(OURS) && said.includes('--moved'), said);
  // It only goes for that exact form, not for something built around it.
  x.write('claude/settings.json', line(others[2]));
  assert.match(setup(x, '--moved', '--remove'), /Nothing to remove/);
  assert.match(setup(x, '--moved'), /Nothing changed/);
});

test('What was changed after the setup is not ours any more, and other fields stay', (t) => {
  const x = sandbox(t);
  x.write('claude/settings.json', '{}');
  assert.match(setup(x), /Done/);
  x.write('claude/settings.json', line('node "D:/mine/lib/statusline.mjs"'));
  assert.match(setup(x, '--remove'), /Nothing changed/);
  assert.equal(read(x), line('node "D:/mine/lib/statusline.mjs"'));
  // Moving LLM Meter keeps what was added to its status line.
  const old = 'node "D:/old place/lib/statusline.mjs"';
  x.write('data/setup.json', JSON.stringify({ [x.at('claude/settings.json')]: old }));
  x.write('claude/settings.json', JSON.stringify({ statusLine: { type: 'command', command: old, padding: 0 } }));
  assert.match(setup(x), /Done/);
  assert.deepEqual(JSON.parse(read(x)).statusLine, { type: 'command', command: OURS, padding: 0 });
});

test('The note about one settings file says nothing about another', (t) => {
  const x = sandbox(t);
  const command = 'node "D:/old place/lib/statusline.mjs"';
  x.write('claude/settings.json', '{}');
  assert.match(setup(x), /Done/);
  const noted = JSON.parse(fs.readFileSync(x.at('data/setup.json'), 'utf8'));
  x.write('data/setup.json', JSON.stringify({ ...noted, [x.at('elsewhere/settings.json')]: command }));
  x.env.CLAUDE_CONFIG_DIR = x.at('second');
  x.write('second/settings.json', line(command));
  assert.match(setup(x, '--remove'), /Nothing changed/);
  x.write('second/settings.json', '{}');
  assert.match(setup(x), /Done/);
  x.env.CLAUDE_CONFIG_DIR = x.at('claude');
  assert.match(setup(x, '--remove'), /Removed/);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(x.at('data/setup.json'), 'utf8'))).sort(), [x.at('elsewhere/settings.json'), x.at('second/settings.json')].sort());
});

test('Settings that Claude Code saves in the meantime are not undone', (t) => {
  const x = sandbox(t);
  x.write('claude/settings.json', '{"model":"opus"}');
  // Runs inside the setup, and saves the settings right when the backup is made.
  x.write('meantime.mjs', `import fs from 'node:fs';const real=fs.writeFileSync;
fs.writeFileSync=(f,...rest)=>{real(f,...rest);if(String(f).endsWith('-backup'))real(${JSON.stringify(x.at('claude/settings.json'))},'{"model":"new"}');};`);
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(x.at('meantime.mjs')).href, path.join(root, 'lib/setup.mjs')], { encoding: 'utf8', env: x.env });
  assert.match(run.stdout, /just changed by something else/);
  assert.equal(read(x), '{"model":"new"}');
});

const five = (used_percentage, resets_at = 5000) => ({ five_hour: { used_percentage, resets_at } });
test('Limits: news counts, repeats do not, and signing in to another account shows at once', () => {
  let s = addReport(null, five(40), 'a');
  assert.equal(addReport(s, five(40), 'a'), null);
  s = addReport(s, five(45), 'b');
  assert.equal(addReport(s, five(40), 'a'), null); // an idle session repeats itself
  s = addReport(s, five(3, 4000), 'b');
  assert.deepEqual(s.five_hour, { used_percentage: 3, resets_at: 4000 });
  s = addReport(s, { five_hour: { used_percentage: 'x' }, seven_day: { used_percentage: 9, resets_at: 'soon' } }, 'b');
  assert.deepEqual([s.five_hour.used_percentage, s.seven_day], [3, { used_percentage: 9, resets_at: null }]);
  for (let i = 0; i < 80; i++) s = addReport(s, five(i), `s${i}`) ?? s;
  assert.equal(Object.keys(s.reports).length, 50);
});

test('Sessions that save at the same moment do not undo each other', async (t) => {
  const x = sandbox(t);
  await Promise.all(Array.from({ length: 12 }, (_, i) => new Promise((done) => {
    const p = spawn(process.execPath, [path.join(root, 'lib/statusline.mjs')], { env: x.env, stdio: ['pipe', 'ignore', 'inherit'] }).on('exit', done);
    p.stdin.end(JSON.stringify({ session_id: `s${i}`, rate_limits: five(i + 1) }));
  })));
  const saved = JSON.parse(fs.readFileSync(x.at('data/claude-limits.json'), 'utf8'));
  assert.equal(saved.five_hour.used_percentage, 12);
  assert.equal(Object.keys(saved.reports).length, 12);
  assert.deepEqual(fs.readdirSync(x.at('data')), ['claude-limits.json']);
});

test('Codex answers that are broken, empty or errors give a message instead of a crash', async (t) => {
  const old = { ...process.env };
  t.after(() => { for (const k of ['PATH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'LLM_METER_DATA']) process.env[k] = old[k] ?? ''; });
  const two = (reply) => `if(m.id===1)send({id:1,result:{}});if(m.id===2)${reply}`;
  const cases = [
    [two('send({id:2})'), /does not understand/], [two('send({id:2,result:7})'), /does not understand/], ['process.exit(1)', /did not start/],
    [two("send({id:2,error:{message:'auth required'}})"), /Sign in/], [two("send({id:2,error:{message:'bad token=SEKRET'}})"), /Codex: bad token=\[hidden\]/], [two('send({id:2,error:{}})'), /unknown error/],
    [two("send('not json');send({id:9,result:{}});send(null);send({id:2,result:{rateLimits:{primary:{usedPercent:'9'},secondary:null}}})"), null], ["process.stdout.write('x'.repeat(2e6))", /does not understand/],
  ];
  for (const [answer, want] of cases) {
    const x = sandbox(t);
    x.fakeCodex(answer);
    fs.mkdirSync(x.at('codex'));
    Object.assign(process.env, { PATH: x.env.PATH, CODEX_HOME: x.at('codex'), CLAUDE_CONFIG_DIR: x.at('claude'), LLM_METER_DATA: x.at('data') });
    const { codex, claude } = await new QuotaStore().get();
    if (want) assert.match(codex.error, want, answer); else assert.deepEqual([codex.error, codex.windows], [null, []]);
    assert.equal(claude.missing, true);
  }
  for (const odd of [null, {}, { rateLimits: null }, { rateLimits: [] }, { rateLimitsByLimitId: { a: null, b: { primary: 5 } } }]) assert.deepEqual(codexWindows(odd), []);
  assert.deepEqual(codexWindows({ rateLimits: { primary: { usedPercent: 5 } } }), [{ label: 'Limit', minutes: 0, used: 5, resetsAt: null }]);
});
