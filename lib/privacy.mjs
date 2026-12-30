// What leaves this program: hides common forms of secrets, and leaves out what the person chose not to show.
// No pattern finds every secret. The access check and the 'names' and 'private' settings are what really limits exposure.

import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const WORD = '(?:token|secret|password|passwd|pwd|passphrase|credentials?|(?:api|access|account|private|client|signing|encryption)[-_ ]?key|authorization)';
const PREFIXES = 'sk-|sk_|rk_|whsec_|gh[opsur]_|github_pat_|glpat-|npm_|pypi-|hf_|xox[abeprs]-|xapp-|AKIA|ASIA|AIza|ya29\\.|SG\\.|dop_v1_|AGE-SECRET-KEY-|eyJ';
const LONGEST = 20_000;

// A name such as API_KEY with what follows it: an equals sign or a colon, or a space after --api-key.
const ASSIGNED = `${WORD}\\\\{0,4}["'\`]?\\s{0,8}(?:={1,3}>?|:=|:)(?![=>])\\s{0,8}`;
const OPTION = `--?[\\w-]{0,40}${WORD}\\s{1,8}`;
const NAMED = `(?:${ASSIGNED}|${OPTION})`;
const RULES = [
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, '[hidden]'],
  [/((?:set-)?cookie["']?\s{0,8}:\s{0,8}["']?)[^\r\n"']+/gi, '$1[hidden]'],
  [/(authorization["']?\s{0,8}[=:]\s{0,8}["']?(?:basic|bearer|token|digest|negotiate|aws4-hmac-sha256)\s+)(?:"[^"\r\n]*"|[^\r\n"'])+/gi, '$1[hidden]'],
  [new RegExp(`(${WORD}["']?\\s{0,8}:\\s{0,8}[|>][-+]?)[ \\t]*\\r?\\n(?:[ \\t]+[^\\n]*(?:\\n|$))+`, 'gi'), '$1 [hidden]\n'], // YAML blocks
  // name = "value with spaces", also over several lines, inside escaped JSON, or without its closing quote
  [new RegExp(`(${NAMED})(\\\\{1,4})(["'\`])[\\s\\S]*?(?:\\2\\3|$)`, 'gi'), '$1$2$3[hidden]$2$3'],
  [new RegExp(`(${NAMED})(["'\`])(?!\\[hidden\\])(?:\\\\[\\s\\S]|(?!\\2)[^\\\\])*(?:\\2|$)`, 'gi'), '$1$2[hidden]$2'],
  [new RegExp(`(${ASSIGNED}(?:bearer\\s+)?)(?!\\[hidden\\]|[|>][-+]?\\s|(?:basic|bearer|token|digest|negotiate|aws4-hmac-sha256)\\s)[^\\s"'\`\\\\]+`, 'gi'), '$1[hidden]'],
  [new RegExp(`(${OPTION})(?!\\[hidden\\]|-)[^\\s"'\`\\\\]+`, 'gi'), '$1[hidden]'],
  [/((?:^|\s)(?:-u|--user)[\s=]+["']?[^\s:"']{1,200}:)[^\s"']+/g, '$1[hidden]'], // curl -u name:password
  [/\b(bearer\s+)[\w.~+/-]{16,}=*/gi, '$1[hidden]'],
  [new RegExp(`\\b(?:${PREFIXES})[\\w.-]{8,}`, 'g'), '[hidden]'],
  [/(:\/\/[^\s/:@]{0,200}:)[^\s@]+@/g, '$1[hidden]@'],
  [/([?&](?:sig|signature|code|key|x-amz-signature|x-goog-signature)=)[^&\s"']{8,}/gi, '$1[hidden]'],
];

export function hideSecrets(value) {
  let text = String(value);
  // Very long text is cut first to keep this fast. The last word goes too, since a secret cut in half looks like none.
  if (text.length > LONGEST) {
    text = text.slice(0, LONGEST);
    text = text.slice(0, Math.max(text.lastIndexOf(' '), text.lastIndexOf('\n'), LONGEST - 2000));
  }
  for (const [find, put] of RULES) text = text.replace(find, put);
  return text;
}

export const clip = (s, max = 400) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max)}…` : t; };
// Every text that comes from a log, a command line or a file name goes through here before it is shown or stored.
export const safe = (s, max) => (typeof s === 'string' && s.trim() ? clip(hideSecrets(s), max) : null);

// Every answer is built from the fields named here, so a new one has to be added on purpose.
const HIDDEN_ID = crypto.randomBytes(16);
const hide = (id) => crypto.createHmac('sha256', HIDDEN_ID).update(String(id)).digest('hex').slice(0, 16); // tells sessions apart, but says nothing else
const KNOWN_AGENTS = ['Explore', 'Plan', 'general-purpose']; // others are named by people
const KNOWN_PROGRAMS = ['node', 'python', 'python3', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'git', 'docker', 'dotnet', 'java', 'cargo', 'go', 'ruby', 'php', 'ssh', 'pwsh', 'powershell', 'cmd', 'bash']; // so are these
// Someone working in their own user folder has a "project" with their name.
const projectName = (name) => (name && name === path.basename(os.homedir()) ? 'home folder' : name || null);
const onDrive = (folder) => (/^[a-z]:[\\/]/i.test(folder ?? '') ? folder : null);
const program = (name) => (KNOWN_PROGRAMS.includes(String(name).toLowerCase().replace(/\.exe$/, '')) ? name : 'program');
const hidePaths = (text) => text?.replace(/(?:\b[a-z]:[\\/]|\\\\|~[\\/]|\/(?:home|users|mnt|tmp|var)\/)[^\s"'<>|]*/gi, '[path]') ?? null;

export function limitView(live, show) {
  const all = show === 'all';
  const hidden = show === 'private';
  const sessions = live.sessions.map((s) => ({
    key: hidden ? hide(s.key) : s.key, provider: s.provider, status: s.status, since: s.since, model: s.model, project: hidden ? projectName(s.project) : s.project,
    title: hidden ? projectName(s.project) : safe(s.title, 200), cwd: hidden ? projectName(s.project) : s.cwd,
    // The folder that a click opens. In private there is nothing to click, so that it does not have to be sent.
    window: hidden ? null : onDrive(s.window),
    ...(hidden ? {} : { id: s.id, terminal: s.terminal, ...(s.originalTitle !== undefined ? { originalTitle: safe(s.originalTitle, 200) } : {}) }),
    waitingFor: all ? s.waitingFor : null,
    events: s.events.map((e) => ({ at: e.at, kind: e.kind, ...(all ? { text: e.text } : {}) })),
    agents: s.agents.map((a) => ({
      title: hidden ? (KNOWN_AGENTS.includes(a.type) ? a.type : 'Subagent') : a.title, model: a.model, startedAt: a.startedAt,
      activity: all && a.activity ? { at: a.activity.at, kind: a.activity.kind, text: a.activity.text } : null,
    })),
  }));
  const commands = live.terminals.commands.map((c) => (hidden ? { name: program(c.name), command: program(c.name), startedAt: c.startedAt }
    : { name: c.name, command: all ? c.command : c.name, startedAt: c.startedAt, terminal: c.terminal }));
  return { scanned: live.scanned, show, sessions, terminals: { idle: live.terminals.idle, commands } };
}

export const historyView = (sessions, show) => sessions.map((s) => ({
  provider: s.provider, start: s.start, end: s.end, use: s.use, ...(s.uncertain ? { uncertain: true } : {}),
  ...(show === 'private' ? { id: hide(s.id), project: projectName(s.project), title: null }
    : { id: s.id, project: s.project, title: safe(s.title, 200), ...(s.originalTitle !== undefined ? { originalTitle: safe(s.originalTitle, 200) } : {}) }),
}));

// The message can come from Codex and name a file.
export const quotaView = (found, show) => (show !== 'private' ? found
  : Object.fromEntries(Object.entries(found).map(([name, q]) => [name, { ...q, error: hidePaths(q.error) }])));

export const settingsView = (value) => (value.show === 'private' && value.exclude.length ? { ...value, exclude: [], excluded: value.exclude.length } : value);
