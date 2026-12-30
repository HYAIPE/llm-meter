// Adds the status line to Claude Code's settings, or removes it again with --remove. Never touches someone's own.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir, writeFile } from './data.mjs';
import { claudeHome } from './logs.mjs';

const script = fileURLToPath(new URL('./statusline.mjs', import.meta.url)).replaceAll('\\', '/');
const command = `node "${script}"`;
const remove = process.argv.includes('--remove');
const moved = process.argv.includes('--moved');
const settingsFile = path.join(claudeHome(), 'settings.json');
const recordFile = path.join(dataDir(), 'setup.json'); // settings file -> the status line that was set there

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

function records() {
  const saved = readJson(recordFile);
  if (!saved || typeof saved !== 'object') return {};
  return typeof saved.command === 'string' ? { [saved.file]: saved.command } : saved; // 1.1.0-alpha.1 kept only one
}

// Only the exact command that this copy sets, or that was noted when it was set, is ours. Names and contents of scripts
// prove nothing. 'maybe' is one that LLM Meter could have set from another folder, which only the person can tell.
function whose(line) {
  if (typeof line !== 'string') return 'other';
  const known = records();
  if (line === command || (Object.hasOwn(known, settingsFile) && known[settingsFile] === line)) return 'ours';
  return /^node "[^"]+[\\/]lib[\\/]statusline\.mjs"$/.test(line) ? 'maybe' : 'other';
}

// Every different version is kept, so running this again cannot replace the only copy of the original.
function backUp(file, text) {
  for (let i = 1; ; i++) {
    const copy = `${file}.llm-meter-backup${i > 1 ? `-${i}` : ''}`;
    try { fs.writeFileSync(copy, text, { flag: 'wx', mode: 0o600 }); return; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (fs.readFileSync(copy, 'utf8') === text) return;
    }
  }
}

function run() {
  if (!fs.existsSync(claudeHome())) return 'Claude Code was not found. Install it and start it once, then run this again.';
  let settings = {};
  let before = null;
  let file = settingsFile;
  if (fs.existsSync(settingsFile)) {
    file = fs.realpathSync(settingsFile); // it can be a link to a file someone keeps elsewhere
    before = fs.readFileSync(file, 'utf8');
    try { settings = JSON.parse(before.replace(/^\uFEFF/, '')); } catch { settings = null; }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return `Nothing changed: ${settingsFile} is not valid JSON.`;
  }
  const current = settings.statusLine?.command;
  const found = whose(current);
  const ours = found === 'ours' || (found === 'maybe' && moved);
  const gone = found === 'maybe' && !fs.existsSync(/"([^"]+)"/.exec(current)[1]);
  const unsure = `${gone ? 'Nothing changed: the status line runs a script that no longer exists' : `${remove ? 'Nothing to remove' : 'Nothing changed'}: the status line was not set by this copy of LLM Meter`}:
  ${current}
${remove ? 'If that is LLM Meter in another folder and you want to remove it' : `If that is LLM Meter in another folder and you want to replace it with\n  ${command}`}
run this again with --moved${remove ? ' --remove' : ''}.`;
  if (remove) {
    if (!ours) return found === 'maybe' ? unsure : 'Nothing to remove.';
    delete settings.statusLine;
  } else {
    if (/["$`%\n]/.test(script)) return `Nothing changed: move LLM Meter to a folder without $, % or \` in its path first.\n  ${script}`;
    if (current === command) return 'Already set up.';
    if (settings.statusLine && !ours) {
      return found === 'maybe' ? unsure : `Nothing changed: you already have a status line.\nTo use both, have your script pass its input on to:\n  ${command}`;
    }
    settings.statusLine = { ...(ours ? settings.statusLine : {}), type: 'command', command };
  }
  if (before !== null) backUp(settingsFile, before);
  const indent = /^\uFEFF?\{\r?\n([ \t]+)/.exec(before ?? '')?.[1] ?? 2;
  // Claude Code can save its settings too. Do not undo that.
  if (before !== null && fs.readFileSync(file, 'utf8') !== before) return 'Nothing changed: the settings were just changed by something else. Run this again.';
  const { [settingsFile]: mine, ...others } = records();
  if (!remove) writeFile(recordFile, JSON.stringify({ ...others, [settingsFile]: command }));
  writeFile(file, `${JSON.stringify(settings, null, indent)}\n`);
  if (remove && mine) writeFile(recordFile, JSON.stringify(others));
  return remove ? 'Removed.' : 'Done. Claude limits appear after the next answer in Claude Code.';
}

try { console.log(run()); } catch (err) {
  console.log(`Nothing changed: ${err.message}`);
  process.exitCode = 1;
}
