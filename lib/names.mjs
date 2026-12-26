// Names people gave their sessions in the widget, which saves them in data/names.json.
import fsp from 'node:fs/promises';
import path from 'node:path';

export async function readNames(dataDir) {
  try { return JSON.parse(await fsp.readFile(path.join(dataDir, 'names.json'), 'utf8')) ?? {}; } catch { return {}; }
}

export const withNames = (sessions, names) => sessions.map((s) => {
  const name = names[`${s.provider}:${s.id}`];
  return typeof name === 'string' && name ? { ...s, title: name, originalTitle: s.title } : s;
});
