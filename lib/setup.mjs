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
const recordFile = path.join(dataDir(), 'setup.json'); // which status line was set where, so only that one is ever removed

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// Returns 'yes', 'no', or 'gone' for a script that looks like this one but no longer exists, which could be anyone's.
function isOurs(line, record) {
  if (typeof line !== 'string') return 'no';
  if (line === command || (record?.file === settingsFile && record.command === line)) return 'yes';
  const file = /^node "(.+[\\/]lib[\\/]statusline\.mjs)"$/.exec(line)?.[1];
  if (!file) return 'no';
  try { return fs.readFileSync(file, 'utf8').includes('claude-limits.json') ? 'yes' : 'no'; } catch { return 'gone'; }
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
  const found = isOurs(current, readJson(recordFile));
  const ours = found === 'yes' || (found === 'gone' && moved);
  const unsure = `Nothing changed: the status line runs a script that no longer exists:\n  ${current}\nIf that was LLM Meter before you moved its folder, run this again with --moved${remove ? ' --remove' : ''}.`;
  if (remove) {
    if (!ours) return found === 'gone' ? unsure : 'Nothing to remove.';
    delete settings.statusLine;
  } else {
    if (/["$`%\n]/.test(script)) return `Nothing changed: move LLM Meter to a folder without $, % or \` in its path first.\n  ${script}`;
    if (current === command) return 'Already set up.';
    if (settings.statusLine && !ours) {
      return found === 'gone' ? unsure : `Nothing changed: you already have a status line.\nTo use both, have your script pass its input on to:\n  ${command}`;
    }
    settings.statusLine = { type: 'command', command };
  }
  if (before !== null) backUp(settingsFile, before);
  const indent = /^\uFEFF?\{\r?\n([ \t]+)/.exec(before ?? '')?.[1] ?? 2;
  // Claude Code can save its settings too. Do not undo that.
  if (before !== null && fs.readFileSync(file, 'utf8') !== before) return 'Nothing changed: the settings were just changed by something else. Run this again.';
  if (!remove) writeFile(recordFile, JSON.stringify({ file: settingsFile, command }));
  writeFile(file, `${JSON.stringify(settings, null, indent)}\n`);
  if (remove) fs.rmSync(recordFile, { force: true });
  return remove ? 'Removed.' : 'Done. Claude limits appear after the next answer in Claude Code.';
}

try { console.log(run()); } catch (err) {
  console.log(`Nothing changed: ${err.message}`);
  process.exitCode = 1;
}
