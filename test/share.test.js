import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as session from '../api/session.js';
import * as stream from '../api/stream.js';
import { resetMemory } from '../lib/store.js';
import { apply, b64u, emptyState, importKey, ingredientLine, open, seal } from '../public/crypto.js';

const SECRET = process.env.ORGIZE_SHARE_SECRET;
const base = 'http://local.test';
const newID = () => b64u.encode(randomBytes(16));
const newKey = () => b64u.encode(randomBytes(32));

function post(body, auth) {
  return session.POST(new Request(`${base}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
    body: JSON.stringify(body),
  }));
}
const get = (id, from = 0) => session.GET(new Request(`${base}/api/session?id=${id}&from=${from}`));

const recipe = { t: 'recipe', recipe: { title: 'Carbonara', servings: 2, minutes: 25,
  ingredients: [{ text: '200 g Spaghetti', amount: 200, unit: 'g', name: 'Spaghetti' }, { text: 'Pfeffer', amount: null, unit: '', name: 'Pfeffer' }],
  steps: ['Wasser kochen', 'Speck braten', 'Mischen'] }, done: [true, false, false] };

beforeEach(() => resetMemory());

test('encrypt and decrypt round trip', async () => {
  const key = await importKey(newKey());
  const blob = await seal(key, { hello: 'wörld' });
  assert.match(blob, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(await open(key, blob), { hello: 'wörld' });
  const other = await importKey(newKey());
  await assert.rejects(open(other, blob));
});

test('only the owner can create; friends can append; everyone reads', async () => {
  const id = newID(); const key = await importKey(newKey());
  const first = await seal(key, recipe);
  assert.equal((await post({ id, blob: first, create: true })).status, 401);
  assert.equal((await post({ id, blob: first, create: true }, 'wrong-secret-wrong-secret-wrong-secret')).status, 401);
  assert.equal((await post({ id, blob: first, create: true }, SECRET)).status, 201);
  assert.equal((await post({ id, blob: first, create: true }, SECRET)).status, 409);

  const tick = await seal(key, { t: 'step', i: 1, done: true, by: 'Lena' });
  const res = await post({ id, blob: tick });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { index: 1 });

  const data = await (await get(id)).json();
  assert.equal(data.gone, false);
  assert.equal(data.events.length, 2);
  assert.equal(data.next, 2);
  const state = emptyState();
  for (const e of data.events) apply(state, await open(key, e.blob));
  assert.deepEqual(state.done, [true, true, false]);
  assert.deepEqual(state.doneBy, ['', 'Lena', '']);
  assert.deepEqual(state.people, ['Lena']);

  const later = await (await get(id, 1)).json();
  assert.equal(later.events.length, 1);
  assert.equal(later.events[0].index, 1);
});

test('rejects bad ids, bad payloads, unknown sessions and oversized ticks', async () => {
  const key = await importKey(newKey());
  const tick = await seal(key, { t: 'step', i: 0, done: true });
  assert.equal((await post({ id: 'short', blob: tick })).status, 400);
  assert.equal((await post({ id: newID(), blob: '<script>alert(1)</script>' })).status, 400);
  assert.equal((await post({ id: newID(), blob: tick })).status, 404);
  const id = newID();
  await post({ id, blob: await seal(key, recipe), create: true }, SECRET);
  assert.equal((await post({ id, blob: 'A'.repeat(5000) })).status, 413);
  assert.equal((await get('../etc')).status, 400);
});

test('owner can end the session; then it is gone', async () => {
  const id = newID(); const key = await importKey(newKey());
  await post({ id, blob: await seal(key, recipe), create: true }, SECRET);
  const del = (auth) => session.DELETE(new Request(`${base}/api/session?id=${id}`, { method: 'DELETE', headers: auth ? { Authorization: `Bearer ${auth}` } : {} }));
  assert.equal((await del()).status, 401);
  assert.equal((await del(SECRET)).status, 200);
  assert.equal((await get(id)).status, 200);
  assert.equal((await (await get(id)).json()).gone, true);
  assert.equal((await post({ id, blob: await seal(key, { t: 'step', i: 0, done: true }) })).status, 404);
});

test('stream delivers new events with ids, and "gone" after the end', async () => {
  const id = newID(); const key = await importKey(newKey());
  await post({ id, blob: await seal(key, recipe), create: true }, SECRET);
  const ac = new AbortController();
  const res = await stream.GET(new Request(`${base}/api/stream?id=${id}&from=1`, { signal: ac.signal }));
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  setTimeout(async () => { await post({ id, blob: await seal(key, { t: 'step', i: 2, done: true }) }); }, 100);
  setTimeout(() => session.DELETE(new Request(`${base}/api/session?id=${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${SECRET}` } })), 1500);
  while (!text.includes('event: gone')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  ac.abort();
  assert.match(text, /id: 1\ndata: [A-Za-z0-9_-]+\n\n/);
  assert.ok(!text.includes('id: 0\n'), 'starts at from');
  assert.match(text, /event: gone/);
});

test('state ignores malformed events and clamps values', () => {
  const s = emptyState();
  apply(s, { t: 'step', i: 0, done: true });            // before recipe: ignored
  apply(s, recipe);
  apply(s, { t: 'recipe', recipe: { title: 'Other', steps: ['x'] } }); // second recipe ignored
  apply(s, { t: 'step', i: 99, done: true });
  apply(s, { t: 'step', i: '1', done: true });
  apply(s, { t: 'servings', n: 500 });
  apply(s, { t: 'servings', n: 4 });
  apply(s, null); apply(s, { t: 'nope' });
  assert.equal(s.recipe.title, 'Carbonara');
  assert.deepEqual(s.done, [true, false, false]);
  assert.equal(s.servings, 4);
  assert.equal(ingredientLine(s.recipe.ingredients[0], 2, 4), '400 g Spaghetti');
  assert.equal(ingredientLine({ text: '1,5 EL Öl', amount: 1.5, unit: 'EL', name: 'Öl' }, 2, 3), '2,25 EL Öl');
  assert.equal(ingredientLine(s.recipe.ingredients[1], 2, 4), 'Pfeffer');
  apply(s, { t: 'end' });
  assert.equal(s.ended, true);
});
