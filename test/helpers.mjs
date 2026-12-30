// Everything here happens in a temporary folder with made-up data. Nothing reads or changes a real Claude or Codex folder.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));

export function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-test-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(dir, 'local'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'), LLM_METER_DATA: path.join(dir, 'data') };
  const servers = [];
  t.after(async () => {
    for (const s of servers) s.process.kill();
    await Promise.all(servers.map((s) => s.exited));
    // Windows keeps a folder for a moment after the last program in it has closed.
    for (let i = 0; ; i++) {
      try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (err) { if (i > 50) throw err; await new Promise((r) => setTimeout(r, 100)); }
    }
  });
  const at = (name) => path.join(dir, name);
  const write = (name, ...rows) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), rows.map((r) => (typeof r === 'string' ? r : `${JSON.stringify(r)}\n`)).join(''));
    return at(name);
  };
  // A stand-in for the Codex program, first in PATH, so the real one can never start. `answer` is the code that replies to a request `m` by calling send().
  const fakeCodex = (answer) => {
    write('bin/fake.mjs', `import fs from 'node:fs';import readline from 'node:readline';const send=(o)=>process.stdout.write((typeof o==='string'?o:JSON.stringify(o))+'\\n');
fs.appendFileSync(${JSON.stringify(at('codex-starts.txt'))}, process.cwd()+'\\n');
readline.createInterface({input:process.stdin}).on('line',(l)=>{const m=JSON.parse(l);fs.appendFileSync(${JSON.stringify(at('codex-asked.txt'))}, m.method+'\\n');${answer}}).on('close',()=>process.exit());`);
  };
  write('bin/codex.cmd', `@"${process.execPath}" "${at('bin/fake.mjs')}" %*\r\n`);
  fs.chmodSync(write('bin/codex', `#!/bin/sh\nexec "${process.execPath}" "${at('bin/fake.mjs')}" "$@"\n`), 0o755);
  fakeCodex('process.exit(1)');
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  env.PATH = [at('bin'), path.dirname(process.execPath), ...(process.platform === 'win32' ? [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')] : ['/usr/bin', '/bin'])].join(path.delimiter);
  // A copy of the whole program, for tests about the folder next to it: a real checkout can have one with real data.
  const install = () => {
    for (const f of ['lib', 'public', 'server.mjs', 'package.json']) fs.cpSync(path.join(root, f), at(`app/${f}`), { recursive: true });
    return at('app');
  };
  return { dir, env, at, write, fakeCodex, install, program: root, servers };
}

// Every file below a folder with its content, to see that nothing changed.
export function snapshot(dir) {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, e.name);
    if (e.isDirectory()) for (const [k, v] of Object.entries(snapshot(at))) out[`${e.name}/${k}`] = v;
    else out[e.name] = e.isFile() ? fs.readFileSync(at, 'utf8') : 'link';
  }
  return out;
}

export const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

export async function startServer(t, x, port, ...args) {
  port ??= await freePort();
  const p = spawn(process.execPath, [path.join(x.program, 'server.mjs'), ...args], { env: { ...x.env, PORT: String(port) }, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  const exited = new Promise((done) => p.on('exit', done));
  x.servers.push({ process: p, exited });
  await new Promise((done) => { for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { output += d; done(); }); p.on('exit', done); });
  return { port, process: p, exited, output: () => output, url: `http://127.0.0.1:${port}` };
}
