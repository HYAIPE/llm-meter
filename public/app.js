import { Gate, LATE } from '/gate.js';

const $ = (id) => document.getElementById(id);
const NAMES = { claude: 'Claude', codex: 'Codex' };
const PROVIDERS = ['claude', 'codex'];
const PAGE = 25;
let sessions = [];
let shown = PAGE;
let settings = null;
let locked = false;

// The address that the widget or start.bat opens ends in a pass that works once. This tab swaps it for its own, which
// stays in this tab only.
let pass = sessionStorage.getItem('pass');
if (location.hash.length > 1) {
  const code = location.hash.slice(1);
  history.replaceState(null, '', '/');
  const res = await fetch('/api/session', { method: 'POST', headers: { 'x-open-code': code } }).catch(() => null);
  if (res?.ok) sessionStorage.setItem('pass', pass = (await res.json()).pass);
}
addEventListener('hashchange', () => location.reload());

async function ask(url, body) {
  const cover = covers;
  const data = await gate.ask(async () => {
    if (locked) throw new Error('No access');
    const res = await fetch(url, { headers: { authorization: `Bearer ${pass}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    if (res.status === 401) lock();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  });
  if (cover === covers) document.body.classList.toggle('unchecked', document.hidden);
  return data;
}

// ---- When something else may be shown than before ----

const STRICT = ['all', 'names', 'private'];
let wanted = null; // a choice that the server has not saved yet
let covers = 0;
const gate = new Gate(() => { forget(); load(false); showLive(); });
const tabs = new BroadcastChannel('llm-meter'); // other tabs with the dashboard

// Empties everything that could hold a name, a folder or what an agent does. It fills again with what is allowed now.
function forget() {
  sessions = [];
  shown = PAGE;
  cards.clear();
  for (const id of ['live', 'terminals', 'tiles', 'chart', 'chart-table', 'models', 'projects', 'sessions', 'tip', 'live-count']) $(id)?.replaceChildren();
  $('tip').hidden = true;
  $('search').value = '';
  $('more').hidden = true;
  $('exclude').value = '';
  $('exclude').disabled = true;
}
tabs.onmessage = ({ data }) => {
  if (locked) return;
  forget();
  if (data === 'changed') { load(false); showLive(); }
};
// A hidden tab does not ask for news. When it comes back, names stay covered until the server has said that nothing changed.
document.addEventListener('visibilitychange', () => {
  if (locked) return;
  if (document.hidden) { covers++; document.body.classList.add('unchecked'); } else showLive();
});
function lock() {
  locked = true;
  sessionStorage.removeItem('pass');
  $('refresh').hidden = true;
  document.querySelector('main').replaceChildren(h('section', { class: 'card' }, h('h2', {}, 'Open the dashboard from LLM Meter'),
    h('p', {}, 'Right-click the widget and choose "Open dashboard", or run start.bat. This keeps other programs and users on this computer from reading your sessions.')));
}

// Builds elements with textContent only, so text from the logs is never treated as HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k === 'class' ? (el.className = v) : el.setAttribute(k, v);
  el.append(...kids.filter((k) => k != null));
  return el;
}
function s(tag, props, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}
const short = (v) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
const full = (v) => v.toLocaleString('en');
const key = (p) => h('span', { class: `key bg-${p}` });
const dayDate = (day) => new Date(`${day}T12:00:00`);
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayText = (day) => dayDate(day).toLocaleDateString([], { month: 'short', day: 'numeric' });
const count = (u) => u.input + u.cacheWrite + u.output + ($('metric').value === 'total' ? u.cacheRead : 0);

function until(ms) {
  const m = Math.max(0, Math.round((ms - Date.now()) / 60000));
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

function drawQuota(data) {
  const found = PROVIDERS.filter((p) => !data[p].missing);
  $('quota').replaceChildren(...(found.length ? found : PROVIDERS).map((p) => {
    const q = data[p];
    const card = h('div', { class: 'card' },
      h('div', { class: 'row head' }, h('h2', {}, key(p), NAMES[p], q.plan ? ` ${q.plan[0].toUpperCase()}${q.plan.slice(1)}` : ''),
        q.updatedAt ? h('span', { class: 'muted' }, Date.now() - q.updatedAt < 90_000 ? 'Updated just now' : `Updated ${ago(q.updatedAt)} ago`) : null));
    for (const w of q.windows) {
      const over = w.resetsAt && w.resetsAt < Date.now();
      const elapsed = w.resetsAt && !over && w.minutes > 0 ? 100 - ((w.resetsAt - Date.now()) / (w.minutes * 60000)) * 100 : null;
      const used = over ? 0 : Math.round(w.used); // the last number belongs to the window before
      const level = over ? null : used >= 90 ? 'critical' : used >= 75 ? 'warning' : null;
      const fill = h('div', { class: `fill bg-${p}` });
      fill.style.width = `${Math.min(100, over ? 0 : w.used)}%`;
      const meter = h('div', { class: 'meter', role: 'meter', 'aria-label': `${NAMES[p]} ${w.label} limit used`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': used }, fill);
      if (elapsed >= 0 && elapsed <= 100 && elapsed !== null) {
        const now = h('div', { class: 'now', title: `${Math.round(elapsed)}% of this window has passed` });
        now.style.left = `${elapsed}%`;
        meter.append(now);
      }
      card.append(h('div', { class: 'limit' },
        h('div', { class: 'row' }, h('span', {}, w.label), h('strong', {}, over ? 'Reset' : `${used}% used`)),
        meter,
        h('div', { class: 'row muted' },
          h('span', {}, over ? 'This window has reset' : w.resetsAt ? `Resets in ${until(w.resetsAt)}` : 'Starts with your next message'),
          level ? h('span', { class: `badge ${level}` }, used >= 100 ? 'Limit reached' : level === 'critical' ? 'Almost out' : 'Running low')
            : elapsed !== null ? h('span', {}, `${Math.round(elapsed)}% of time passed`) : null)));
    }
    if (q.error) card.append(h('p', { class: 'error' }, q.error));
    else if (!q.windows.length) card.append(h('p', { class: 'muted' }, 'No limits reported.'));
    return card;
  }));
}

function table(cols, rows) {
  if (!rows.length) return h('p', { class: 'muted' }, 'Nothing in this range.');
  return h('table', {},
    h('thead', {}, h('tr', {}, ...cols.map(([name, num]) => h('th', { class: num ? 'num' : '', scope: 'col' }, name)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c, i) =>
      h('td', { class: cols[i][1] ? 'num' : cols[i][2] ?? '' }, ...(Array.isArray(c) ? c : [c])))))));
}

function selected() {
  const days = Number($('range').value);
  const provider = $('provider').value;
  const from = new Date();
  from.setDate(from.getDate() - days + 1);
  const first = days ? isoDay(from) : '';
  return sessions.filter((x) => !provider || x.provider === provider)
    .map((x) => ({ ...x, use: x.use.filter((u) => u.day >= first) }))
    .filter((x) => x.use.length)
    .map((x) => ({ ...x, tokens: x.use.reduce((a, u) => a + count(u), 0) }));
}

function buckets(list) {
  const days = Number($('range').value);
  const used = list.flatMap((x) => x.use.map((u) => u.day)).sort();
  const start = new Date();
  start.setHours(12, 0, 0, 0);
  if (days) start.setDate(start.getDate() - days + 1);
  else if (used.length) start.setTime(dayDate(used[0]).getTime());
  const today = isoDay(new Date());
  const span = (dayDate(today) - start) / 864e5;
  const step = span > 92 ? 7 : 1;
  const out = [];
  const slotOf = new Map();
  for (const d = start; isoDay(d) <= today; d.setDate(d.getDate() + 1)) {
    if (out.length === 0 || out.at(-1).size === step) out.push({ day: isoDay(d), size: 0, claude: 0, codex: 0 });
    out.at(-1).size++;
    slotOf.set(isoDay(d), out.at(-1));
  }
  for (const x of list) for (const u of x.use) { const b = slotOf.get(u.day); if (b) b[x.provider] += count(u); }
  return { rows: out, weekly: step === 7 };
}

function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v || 1));
  return [1, 2, 4, 5, 10].find((m) => m * p >= v) * p;
}

function drawChart(list) {
  const { rows, weekly } = buckets(list);
  $('chart-title').textContent = weekly ? 'Tokens per week' : 'Tokens per day';
  const active = PROVIDERS.filter((p) => !$('provider').value || $('provider').value === p);
  $('legend').replaceChildren(...(active.length > 1 ? active.map((p) => h('span', {}, key(p), NAMES[p])) : []));
  const label = (b) => (weekly ? `Week of ${dayText(b.day)}` : dayText(b.day));
  $('chart-table').replaceChildren(table([[weekly ? 'Week' : 'Day'], ...active.map((p) => [NAMES[p], true])],
    [...rows].reverse().map((b) => [label(b), ...active.map((p) => full(b[p]))])));

  const W = Math.max(320, $('chart').clientWidth), H = 240, L = 48, B = 24, T = 10;
  const max = niceMax(Math.max(...rows.map((b) => b.claude + b.codex)));
  const y = (v) => H - B - (v / max) * (H - B - T);
  const slot = (W - L) / rows.length;
  const bar = Math.max(1, Math.min(24, slot - 2));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': `${$('chart-title').textContent}. The same numbers are in the table below.` });
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append(s('line', { class: f ? 'grid' : 'axis', x1: L, x2: W, y1: y(max * f), y2: y(max * f) }),
      s('text', { x: L - 8, y: y(max * f) + 4, 'text-anchor': 'end' }, short(max * f)));
  }
  const every = Math.ceil(64 / slot);
  rows.forEach((b, i) => {
    const mid = L + slot * (i + 0.5);
    let base = 0;
    const present = active.filter((p) => b[p] > 0);
    present.forEach((p, j) => {
      const top = y(base + b[p]);
      const height = Math.max(1, y(base) - top - (j ? 2 : 0));
      const r = j === present.length - 1 ? Math.min(4, bar / 2, height) : 0;
      const x = mid - bar / 2;
      svg.append(s('path', { class: p, d: `M${x} ${top + height}V${top + r}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}V${top + height}Z` }));
      base += b[p];
    });
    if ((rows.length - 1 - i) % every === 0 && mid > L + 20) {
      const last = i === rows.length - 1;
      svg.append(s('text', { x: last ? Math.min(W, mid + 20) : mid, y: H - 6, 'text-anchor': last ? 'end' : 'middle' }, dayText(b.day)));
    }
    const hit = s('rect', { class: 'hit', x: L + slot * i, y: T, width: slot, height: H - B - T, tabindex: 0, 'aria-label': `${label(b)}: ${active.map((p) => `${NAMES[p]} ${full(b[p])}`).join(', ')}` });
    const show = () => {
      const tip = $('tip');
      tip.replaceChildren(h('strong', {}, label(b)), ...active.map((p) => h('div', {}, h('span', {}, key(p), NAMES[p]), h('span', {}, full(b[p])))));
      tip.hidden = false;
      const box = hit.getBoundingClientRect();
      const left = box.right + 8 + tip.offsetWidth > innerWidth ? box.left - tip.offsetWidth - 8 : box.right + 8;
      tip.style.left = `${Math.max(4, left)}px`;
      tip.style.top = `${box.top + 10}px`;
    };
    for (const e of ['pointerenter', 'focus']) hit.addEventListener(e, show);
    for (const e of ['pointerleave', 'blur']) hit.addEventListener(e, () => { $('tip').hidden = true; });
    svg.append(hit);
  });
  $('chart').replaceChildren(svg);
}

function group(list, nameOf) {
  const out = new Map();
  for (const x of list) for (const u of x.use) {
    const name = nameOf(x, u);
    const g = out.get(name) ?? { name, providers: new Set(), sessions: new Set(), tokens: 0, output: 0 };
    g.providers.add(x.provider); g.sessions.add(x.id); g.tokens += count(u); g.output += u.output;
    out.set(name, g);
  }
  return [...out.values()].sort((a, b) => b.tokens - a.tokens);
}

function responses(x) {
  const n = full(x.use.reduce((a, u) => a + u.responses, 0));
  return x.use.some((u) => u.inferred) ? h('span', { title: 'An estimate: for some of these, the log only has a running total.' }, `~${n}`) : n;
}

function drawSessions(list) {
  const q = $('search').value.trim().toLowerCase();
  const hits = list.filter((x) => !q || `${x.title ?? ''} ${x.project}`.toLowerCase().includes(q));
  const when = (ms) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  $('sessions').replaceChildren(table([['Session', false, 'title'], ['Models'], ['Last active'], ['Responses', true], ['Output', true], ['Tokens', true]],
    hits.slice(0, shown).map((x) => [
      [h('div', {}, key(x.provider), x.title ?? 'Untitled'), h('div', { class: 'muted' }, `${NAMES[x.provider]}, ${x.project}`)],
      [...new Set(x.use.map((u) => u.model))].join(', '), when(x.end),
      responses(x), short(x.use.reduce((a, u) => a + u.output, 0)),
      x.uncertain ? h('span', { title: 'Part of this could not be worked out for certain. It may be too high or too low.' }, `≈ ${short(x.tokens)}`) : short(x.tokens),
    ])));
  $('more').hidden = hits.length <= shown;
}

function draw() {
  const list = selected();
  const sum = (f) => list.reduce((a, x) => a + x.use.reduce((b, u) => b + f(u), 0), 0);
  const read = sum((u) => u.cacheRead);
  const input = sum((u) => u.input + u.cacheWrite) + read;
  $('tiles').replaceChildren(...[
    ['Tokens, without cache reads', short(sum((u) => u.input + u.cacheWrite + u.output))],
    ['Output tokens', short(sum((u) => u.output))],
    ['Cache reads', short(read)],
    ['Input served from cache', input ? `${Math.round((read / input) * 100)}%` : '–'],
    ['Sessions', full(list.length)],
  ].map(([name, v]) => h('div', { class: 'card tile' }, h('span', { class: 'muted' }, name), h('b', {}, v))));
  drawChart(list);
  const cols = (name) => [[name], ['Sessions', true], ['Output', true], ['Tokens', true]];
  const row = (g) => [[...[...g.providers].sort().map(key), g.name], full(g.sessions.size), short(g.output), short(g.tokens)];
  $('models').replaceChildren(table(cols('Model'), group(list, (x, u) => u.model).map(row)));
  $('projects').replaceChildren(table(cols('Project'), group(list, (x) => x.project).slice(0, 12).map(row)));
  drawSessions(list);
}

// ---- Running now ----

const STATUS = { waiting: ['▲', 'Needs you'], working: ['●', 'Working'], background: ['◐', 'Idle, command still on'], done: ['✓', 'Done'], idle: ['○', 'Idle'] };
const KINDS = { you: 'you', says: 'reply', does: 'run', error: 'error' };
const cards = new Map(); // kept between updates so open feeds, focus and scrolling survive

function ago(ms) {
  const m = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  return m < 1 ? 'under 1m' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}
const editorLink = (folder) => `vscode://file/${folder.replaceAll('\\', '/').split('/').map((p, i) => (i ? encodeURIComponent(p) : p)).join('/')}`;
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

function newCard(x) {
  const c = { status: h('span'), title: h('strong'), meta: h('span', { class: 'muted' }), now: h('div', { class: 'now-line' }), agents: h('ul', { class: 'agents' }), feed: h('div', { class: 'feed', tabindex: 0, role: 'log', 'aria-label': 'Recent activity', hidden: '' }), feedKey: '' };
  c.toggle = h('button', { type: 'button', 'aria-expanded': 'false' }, 'Show activity');
  c.toggle.addEventListener('click', () => {
    c.feed.hidden = !c.feed.hidden;
    c.toggle.setAttribute('aria-expanded', String(!c.feed.hidden));
    c.toggle.textContent = c.feed.hidden ? 'Show activity' : 'Hide activity';
    c.feed.scrollTop = c.feed.scrollHeight;
  });
  c.root = h('article', { class: 'live' },
    h('div', { class: 'live-head' }, h('div', { class: 'live-title' }, h('div', {}, c.status, ' ', c.title), c.meta),
      h('div', { class: 'live-actions' }, c.toggle, x.window ? h('a', { href: editorLink(x.window) }, 'Open in VS Code') : null)),
    c.now, c.agents, c.feed);
  return c;
}

function updateCard(c, x) {
  const [mark, name] = STATUS[x.status];
  c.status.className = `state ${x.status}`;
  if (c.shown !== x.status) {
    c.shown = x.status;
    c.status.replaceChildren(h('span', { class: 'mark' }, mark), ` ${name}`);
    if (x.provider === 'codex') c.status.title = 'Worked out from its log, since Codex does not report this';
  }
  setText(c.title, x.title ?? 'New session');
  setText(c.meta, [NAMES[x.provider], x.project, x.terminal, x.model, x.status === 'done' ? `finished ${ago(x.since)} ago` : `${x.status === 'idle' ? 'idle' : 'for'} ${ago(x.since)}`].filter(Boolean).join(' · '));
  const last = x.events.filter((e) => e.kind !== 'you').at(-1);
  setText(c.now, x.waitingFor ? `Waiting for: ${x.waitingFor}` : last?.text ?? '');
  c.agents.replaceChildren(...x.agents.map((a) => h('li', {}, h('span', { class: 'state working' }, h('span', { class: 'mark' }, '●')), ` ${a.title}`,
    h('span', { class: 'muted' }, ` · ${[a.model, ago(a.startedAt)].filter(Boolean).join(' · ')}${a.activity ? ` · ${a.activity.text}` : ''}`))));
  c.toggle.hidden = settings?.show !== 'all';
  if (c.toggle.hidden) c.feed.hidden = true;
  const key = JSON.stringify(x.events.at(-1) ?? null) + x.events.length;
  if (key === c.feedKey) return;
  c.feedKey = key;
  const atEnd = c.feed.scrollHeight - c.feed.scrollTop - c.feed.clientHeight < 30;
  c.feed.replaceChildren(...(x.events.length ? x.events.map((e) => h('div', { class: `line ${e.kind}` },
    h('time', {}, new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })), h('b', {}, KINDS[e.kind]), h('span', {}, e.text ?? '')))
    : [h('p', { class: 'muted' }, 'Nothing yet.')]));
  if (atEnd) c.feed.scrollTop = c.feed.scrollHeight;
}

function drawLive({ sessions: list, terminals, scanned }) {
  if (wanted) return;
  const count = (st) => list.filter((x) => x.status === st).length;
  const agents = list.reduce((a, x) => a + x.agents.length, 0);
  setText($('live-count'), [count('waiting') && `${count('waiting')} need${count('waiting') === 1 ? 's' : ''} you`, `${count('working')} working`, agents && `${agents} subagent${agents > 1 ? 's' : ''}`,
    count('background') && `${count('background')} in background`, count('done') && `${count('done')} done`, `${count('idle')} idle`].filter(Boolean).join(', '));
  const keys = new Set(list.map((x) => x.key));
  for (const [k, c] of cards) if (!keys.has(k)) { c.root.remove(); cards.delete(k); }
  if (!list.length) $('live').replaceChildren(h('p', { class: 'muted' }, 'No Claude or Codex sessions are open.'));
  else {
    for (const el of [...$('live').children]) if (el.tagName === 'P') el.remove();
    list.forEach((x, i) => {
      if (!cards.has(x.key)) cards.set(x.key, newCard(x));
      const c = cards.get(x.key);
      updateCard(c, x);
      if ($('live').children[i] !== c.root) $('live').insertBefore(c.root, $('live').children[i] ?? null);
    });
  }
  const rows = terminals.commands.map((t) => [t.name, t.command, ago(t.startedAt)]);
  $('terminals').replaceChildren(h('h3', {}, 'Other terminals'),
    !scanned ? h('p', { class: 'muted' }, 'Checking…') : rows.length ? h('div', { class: 'scroll' }, table([['Program'], ['Command', false, 'title'], ['Running for', true]], rows)) : h('p', { class: 'muted' }, 'No commands running.'),
    ...(terminals.idle ? [h('p', { class: 'muted' }, `${terminals.idle} more terminal${terminals.idle > 1 ? 's' : ''} open with nothing running.`)] : []));
}

async function pollLive() {
  if (locked) return;
  if (!document.hidden) {
    if (wanted) await save({ show: wanted });
    await showLive();
  }
  setTimeout(pollLive, 3000);
}
const showLive = () => ask('/api/live').then(drawLive).catch((err) => { if (err !== LATE) setText($('live-count'), 'Not updating. Is the server still running?'); });

// ---- Settings ----

function drawSettings() {
  if (!settings) return;
  $('show').value = settings.show;
  $('keep').value = settings.keepDays;
  if ($('keep').selectedIndex < 0) { $('keep').append(h('option', { value: settings.keepDays }, `${settings.keepDays} days`)); $('keep').value = settings.keepDays; }
  const hidden = settings.excluded > 0; // in private, the server only says how many there are
  if (hidden || $('exclude').disabled || document.activeElement !== $('exclude')) $('exclude').value = settings.exclude.join('\n');
  $('exclude').disabled = hidden;
  $('exclude').placeholder = hidden ? `${settings.excluded} left out. To see or change them, choose something other than Private above.` : '';
  $('clear-old').hidden = !settings.oldHistory;
  $('exposed').hidden = !settings.exposed;
}
// A stricter choice empties the page at once. If it cannot be saved, the page stays empty and tries again.
async function save(change) {
  if (change.show) {
    wanted = change.show;
    if (STRICT.indexOf(wanted) > STRICT.indexOf(settings?.show)) { forget(); tabs.postMessage('changing'); }
  }
  try { settings = await ask('/api/settings', change); } catch (err) {
    if (err !== LATE) { setText($('saved'), wanted ? 'Could not save. Nothing is shown until that works.' : 'Could not save. Is the server still running?'); return; }
  }
  if (change.show === wanted) wanted = null;
  setText($('saved'), 'Saved');
  drawSettings();
  tabs.postMessage('changed');
  if (change.show) { load(false); showLive(); }
}
$('show').addEventListener('change', () => save({ show: $('show').value }));
$('keep').addEventListener('change', () => {
  const days = Number($('keep').value);
  if (!days || confirm(`Delete saved usage older than ${days} days, now and from now on? This cannot be undone.`)) save({ keepDays: days }); else drawSettings();
});
$('exclude').addEventListener('change', () => { if (!$('exclude').disabled) save({ exclude: $('exclude').value.split('\n') }); });
$('clear').addEventListener('click', async () => {
  if (!confirm('Delete the token history that LLM Meter has saved up to now, with its backup copies? Session names, settings, and the logs of Claude Code and Codex stay. This cannot be undone.')) return;
  await erase('/api/clear', 'History cleared');
});
$('clear-old').addEventListener('click', async () => {
  if (!confirm('Delete the token history that version 1.0 left in the "data" folder next to the program (cache.json and cache.v1.json)? It was copied when you updated. Other files there stay. This cannot be undone.')) return;
  await erase('/api/clear-old', 'Old copy deleted');
});
async function erase(url, done) {
  try {
    const { ok, failed } = await ask(url, {});
    setText($('saved'), ok ? done : `Could not delete ${failed.join(', ')}. It may be in use, so try again.`);
  } catch (err) { setText($('saved'), err === LATE ? done : 'That did not work completely. Try again.'); }
  load(false);
}
async function load(force) {
  if (locked) return;
  $('refresh').disabled = true;
  const fail = (id) => (err) => err !== LATE && $(id)?.replaceChildren(h('p', {}, 'Could not reach the dashboard server. Check that its window is still open, then press Refresh.'));
  await Promise.all([
    ask(`/api/quota${force ? '?force' : ''}`).then(drawQuota).catch(fail('quota')),
    ask('/api/sessions').then((d) => { if (!wanted) { sessions = d; draw(); } }).catch(fail('chart')),
    ask('/api/settings').then((d) => { settings = d; drawSettings(); }).catch(() => {}),
  ]);
  $('refresh').disabled = false;
}

for (const id of ['range', 'provider', 'metric']) $(id).addEventListener('change', () => { shown = PAGE; draw(); });
$('search').addEventListener('input', () => { shown = PAGE; drawSessions(selected()); });
$('more').addEventListener('click', () => { shown += PAGE; drawSessions(selected()); });
$('refresh').addEventListener('click', () => load(true));
addEventListener('resize', () => sessions.length && drawChart(selected()));
setInterval(() => { if (!document.hidden) load(false); }, 60_000);

if (!pass) lock();
else {
  load(false);
  pollLive();
}
