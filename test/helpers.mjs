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
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'), LLM_METER_DATA: path.join(dir, 'data') };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const at = (name) => path.join(dir, name);
  const write = (name, ...rows) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), rows.map((r) => (typeof r === 'string' ? r : `${JSON.stringify(r)}\n`)).join(''));
    return at(name);
  };
  // A stand-in for the Codex program. `answer` is the code that replies to a request `m` by calling send().
  const fakeCodex = (answer) => {
    write('bin/fake.mjs', `import fs from 'node:fs';import readline from 'node:readline';const send=(o)=>process.stdout.write((typeof o==='string'?o:JSON.stringify(o))+'\\n');
fs.appendFileSync(${JSON.stringify(at('codex-starts.txt'))}, process.cwd()+'\\n');
readline.createInterface({input:process.stdin}).on('line',(l)=>{const m=JSON.parse(l);fs.appendFileSync(${JSON.stringify(at('codex-asked.txt'))}, m.method+'\\n');${answer}}).on('close',()=>process.exit());`);
    write('bin/codex.cmd', `@"${process.execPath}" "${at('bin/fake.mjs')}" %*\r\n`);
    env.PATH = `${at('bin')}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')}`;
    for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH' && k !== 'PATH') delete env[k];
  };
  return { dir, env, at, write, fakeCodex };
}

export const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

export async function startServer(t, x, port, ...args) {
  port ??= await freePort();
  const p = spawn(process.execPath, [path.join(root, 'server.mjs'), ...args], { env: { ...x.env, PORT: String(port) }, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  const exited = new Promise((done) => p.on('exit', done));
  await new Promise((done) => { for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { output += d; done(); }); p.on('exit', done); });
  t.after(async () => { p.kill(); await exited; });
  return { port, process: p, exited, output: () => output, url: `http://127.0.0.1:${port}` };
}
