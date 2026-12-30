// Checks a running widget: its server answers only those who have the key. Used on GitHub, after starting the widget.
import assert from 'node:assert/strict';
import { readKey, sign } from '../lib/access.mjs';
import { dataDir } from '../lib/data.mjs';

const url = `http://127.0.0.1:${process.env.PORT || 4517}/api/quota`;
assert.equal((await fetch(url)).status, 401);
const res = await fetch(url, { headers: { authorization: `Bearer ${sign(readKey(dataDir()), 'use')}` } });
assert.equal(res.status, 200);
const { claude, codex } = await res.json();
assert.ok(Array.isArray(claude.windows) && Array.isArray(codex.windows));
console.log('The widget and its server work.');
