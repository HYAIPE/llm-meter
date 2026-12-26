// Adds the status line to Claude Code's settings, or removes it again with --remove. Never replaces someone's own.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeHome } from './logs.mjs';

const file = path.join(claudeHome(), 'settings.json');
const script = fileURLToPath(new URL('./statusline.mjs', import.meta.url)).replaceAll('\\', '/');
const command = `node "${script}"`;
const remove = process.argv.includes('--remove');

// True for this script, also at the place this folder was before it was moved.
function isOurs(line) {
  const file = /^node "(.+[\\/]lib[\\/]statusline\.mjs)"$/.exec(line ?? '')?.[1];
  if (!file) return false;
  try { return fs.readFileSync(file, 'utf8').includes('claude-limits.json'); } catch { return true; } // gone, so it cannot be in use
}

function run() {
  if (!fs.existsSync(claudeHome())) return 'Claude Code was not found. Install it and start it once, then run this again.';
  let settings = {};
  if (fs.existsSync(file)) {
    try { settings = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { settings = null; }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return `Nothing changed: ${file} is not valid JSON.`;
  }
  const current = settings.statusLine?.command;
  const ours = isOurs(current);
  if (remove) {
    if (!ours) return 'Nothing to remove.';
    delete settings.statusLine;
  } else {
    if (current === command) return 'Already set up.';
    if (settings.statusLine && !ours) {
      return `Nothing changed: you already have a status line.\nTo use both, have your script pass its input on to:\n  ${command}`;
    }
    settings.statusLine = { type: 'command', command };
  }
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.llm-meter-backup`);
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  return remove ? 'Removed.' : 'Done. Claude limits appear after the next answer in Claude Code.';
}
console.log(run());
