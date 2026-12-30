// What leaves this program: hides common forms of secrets, and leaves out what the person chose not to show.
// No pattern finds every secret. The access check and the 'names' and 'private' settings are what really limits exposure.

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

// Leaves out what the setting does not allow, so it never reaches the widget or the browser.
// `window` stays: it is the folder that a click opens, and neither page shows it. Only folders on a drive can be opened.
export function limitView(live, show) {
  const sessions = live.sessions.map((s) => {
    const base = { ...s, title: safe(s.title, 200), window: /^[a-z]:[\\/]/i.test(s.window ?? '') ? s.window : null, ...(s.originalTitle !== undefined ? { originalTitle: safe(s.originalTitle, 200) } : {}) };
    if (show === 'all') return base;
    const hidden = show === 'private';
    const strip = (e) => ({ at: e.at, kind: e.kind });
    return {
      ...base, waitingFor: null, events: base.events.map(strip),
      ...(hidden ? { title: base.project || null, originalTitle: undefined, cwd: base.project } : {}),
      agents: base.agents.map((a) => ({ ...a, title: hidden ? a.type ?? 'Subagent' : a.title, activity: null })),
    };
  });
  const commands = show === 'all' ? live.terminals.commands : live.terminals.commands.map((c) => ({ ...c, command: c.name }));
  return { ...live, show, sessions, terminals: { ...live.terminals, commands } };
}

export const historyView = (sessions, show) => sessions.map(({ cwd, ...s }) => (show === 'private'
  ? { ...s, title: null, originalTitle: undefined } : { ...s, title: safe(s.title, 200), ...(show === 'all' ? { cwd } : {}) }));
