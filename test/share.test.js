import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import * as session from '../api/session.js';
import * as stream from '../api/stream.js';
import * as joinAPI from '../api/join.js';
import { resetMemory } from '../lib/store.js';
import { clock } from '../lib/session.js';
import { apply, b64u, emptyState, importKey, inLanguage, ingredientLine, ingredientTotals, open, seal, totalLine } from '../public/crypto.js';

const SECRET = process.env.ORGIZE_SHARE_SECRET;
const base = 'http://local.test';
const newID = () => b64u.encode(randomBytes(16));
const newKey = () => b64u.encode(randomBytes(32));

const PIN = '482913';
function post(body, auth, cookie) {
  return session.POST(new Request(`${base}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  }));
}
const get = (id, from = 0, cookie) => session.GET(new Request(`${base}/api/session?id=${id}&from=${from}`, { headers: cookie ? { Cookie: cookie } : {} }));
const ownerGet = (id) => session.GET(new Request(`${base}/api/session?id=${id}`, { headers: { Authorization: `Bearer ${SECRET}` } }));
const createSession = async (id, blob, pin = PIN) => post({ id, blob, pin, create: true }, SECRET);
async function join(id, pin) {
  const res = await joinAPI.POST(new Request(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, pin }) }));
  const set = res.headers.get('set-cookie');
  return { res, cookie: set ? set.split(';')[0] : null, set };
}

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
  assert.equal((await post({ id, blob: first, pin: PIN, create: true })).status, 401);
  assert.equal((await post({ id, blob: first, pin: PIN, create: true }, 'wrong-secret-wrong-secret-wrong-secret')).status, 401);
  assert.equal((await post({ id, blob: first, create: true }, SECRET)).status, 400, 'password required');
  assert.equal((await createSession(id, first)).status, 201);
  assert.equal((await createSession(id, first)).status, 409);

  // Without the password nothing is readable or writable.
  const locked = await get(id);
  assert.equal(locked.status, 401);
  assert.equal((await locked.json()).password, true);
  const tick = await seal(key, { t: 'step', i: 1, done: true, by: 'Lena' });
  assert.equal((await post({ id, blob: tick })).status, 401);

  const { res: joined, cookie, set } = await join(id, PIN);
  assert.equal(joined.status, 200);
  assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Strict/); assert.match(set, /Path=\/api/);
  const res = await post({ id, blob: tick }, null, cookie);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { index: 1 });
  assert.equal((await post({ id, blob: tick }, null, `${cookie.split('=')[0]}=${'A'.repeat(43)}`)).status, 401, 'forged cookie');

  const data = await (await get(id, 0, cookie)).json();
  assert.equal(data.gone, false);
  assert.equal(data.events.length, 2);
  assert.equal(data.next, 2);
  const state = emptyState();
  for (const e of data.events) apply(state, await open(key, e.blob));
  assert.deepEqual(state.done, [true, true, false]);
  assert.deepEqual(state.doneBy, ['', 'Lena', '']);
  assert.deepEqual(state.people, ['Lena']);

  const later = await (await get(id, 1, cookie)).json();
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
  await createSession(id, await seal(key, recipe));
  assert.equal((await post({ id, blob: 'A'.repeat(5000) }, SECRET)).status, 413);
  assert.equal((await createSession(newID(), await seal(key, recipe), '12345')).status, 400);
  assert.equal((await get('../etc')).status, 400);
});

test('owner can end the session; then it is gone', async () => {
  const id = newID(); const key = await importKey(newKey());
  await createSession(id, await seal(key, recipe));
  const del = (auth) => session.DELETE(new Request(`${base}/api/session?id=${id}`, { method: 'DELETE', headers: auth ? { Authorization: `Bearer ${auth}` } : {} }));
  assert.equal((await del()).status, 401);
  assert.equal((await del(SECRET)).status, 200);
  assert.equal((await get(id)).status, 200);
  assert.equal((await (await get(id)).json()).gone, true);
  assert.equal((await post({ id, blob: await seal(key, { t: 'step', i: 0, done: true }) }, SECRET)).status, 404);
  assert.equal((await join(id, PIN)).res.status, 404);
});

test('stream delivers new events with ids, and "gone" after the end', async () => {
  const id = newID(); const key = await importKey(newKey());
  await createSession(id, await seal(key, recipe));
  const denied = await stream.GET(new Request(`${base}/api/stream?id=${id}&from=1`));
  assert.equal(denied.status, 401);
  const { cookie } = await join(id, PIN);
  const ac = new AbortController();
  const res = await stream.GET(new Request(`${base}/api/stream?id=${id}&from=1`, { signal: ac.signal, headers: { Cookie: cookie } }));
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  setTimeout(async () => { await post({ id, blob: await seal(key, { t: 'step', i: 2, done: true }) }, null, cookie); }, 100);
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
  assert.equal(ingredientLine({ text: '1,5 EL Öl', amount: 1.5, unit: 'EL', name: 'Öl' }, 2, 3), '2 ¼ EL Öl'); // like orguys: fractions
  assert.equal(ingredientLine(s.recipe.ingredients[1], 2, 4), 'Pfeffer');
  apply(s, { t: 'end' });
  assert.equal(s.ended, false, 'participants cannot end the session');
  for (let i = 0; i < 40; i++) apply(s, { t: 'hello', by: `Gast ${i}` });
  assert.equal(s.people.length, 20);
});

test('English version: each person picks it, German stays, missing texts fall back', () => {
  const s = emptyState();
  apply(s, { t: 'recipe', recipe: {
    title: 'Nudeln', servings: 2,
    ingredients: [{ text: '1,5 EL Öl', amount: 1.5, unit: 'EL', name: 'Öl' }, { text: '1 Zehe Knoblauch', amount: 1, unit: 'Zehe', name: 'Knoblauch' }],
    steps: ['Wasser kochen. Nudeln garen.', 'Abgießen'],
    stepDetails: [{ ings: [0], lines: ['Wasser kochen', 'Nudeln garen'], timer: 10 }, { ings: [1], lines: ['Abgießen'] }],
    en: { title: 'Pasta', ingredients: [{ text: '1.5 tbsp oil', name: 'Oil', unit: 'tbsp' }, { text: '', name: 'Garlic', unit: 'clove' }],
      steps: ['Boil water. Cook pasta.'], lines: [['Boil water', 'Cook pasta']] },
  } });
  assert.equal(inLanguage(s.recipe, 'de'), s.recipe);
  const en = inLanguage(s.recipe, 'en');
  assert.equal(en.title, 'Pasta');
  assert.equal(s.recipe.title, 'Nudeln', 'the shared state stays German');
  assert.deepEqual(en.ingredients.map((i) => i.name), ['Oil', 'Garlic']);
  assert.equal(ingredientLine(en.ingredients[0], 2, 3, 'en'), '2 ¼ tbsp Oil');
  assert.equal(ingredientLine({ amount: 0.6, unit: 'kg', name: 'x' }, 1, 2, 'en'), '1.2 kg x');
  assert.deepEqual(en.layout[0].lines, ['Boil water', 'Cook pasta']);
  assert.equal(en.layout[0].timer, 10);
  assert.deepEqual(en.layout[1].lines, ['Abgießen'], 'no English text: German');
  assert.equal(en.ingredients[1].text, '1 Zehe Knoblauch');

  const old = emptyState();
  apply(old, recipe);
  assert.equal(old.recipe.en, null);
  assert.equal(inLanguage(old.recipe, 'en'), old.recipe, 'older orguys: German only');
});

test('wrong passwords count, lock after 10, a new password unlocks', async () => {
  const id = newID(); const key = await importKey(newKey());
  await createSession(id, await seal(key, recipe));
  const first = await join(id, '000000');
  assert.equal(first.res.status, 401);
  assert.equal((await first.res.json()).left, 9);
  assert.equal(first.cookie, null);
  assert.equal((await join(id, 'abc')).res.status, 400);
  for (let i = 0; i < 8; i++) await join(id, '000000');
  const last = await join(id, '000000');
  assert.equal((await last.res.json()).locked, true);
  assert.equal((await join(id, PIN)).res.status, 429, 'even the right one is refused once locked');
  assert.equal((await (await get(id)).json()).locked, true);

  const renew = (auth) => post({ id, pin: '135790', renewPin: true }, auth);
  assert.equal((await renew()).status, 401);
  assert.equal((await renew(SECRET)).status, 200);
  assert.equal((await join(id, PIN)).res.status, 401, 'old password no longer works');
  assert.equal((await join(id, '135790')).res.status, 200);
});

test('a correct join does not use up tries (many friends can join)', async () => {
  const id = newID(); const key = await importKey(newKey());
  await createSession(id, await seal(key, recipe));
  for (let i = 0; i < 15; i++) assert.equal((await join(id, PIN)).res.status, 200);
});

test('password expires after 30 minutes, joined friends keep access, owner can always read', async (t) => {
  const id = newID(); const key = await importKey(newKey());
  await createSession(id, await seal(key, recipe));
  const { cookie } = await join(id, PIN);
  const realNow = clock.now;
  clock.now = () => Date.now() + 31 * 60 * 1000;
  t.after(() => { clock.now = realNow; });
  const late = await join(id, PIN);
  assert.equal(late.res.status, 410);
  assert.equal((await (await get(id)).json()).expired, true);
  assert.equal((await get(id, 0, cookie)).status, 200);
  assert.equal((await ownerGet(id)).status, 200);
});

test('random names carry their animal, same table as orguys', async () => {
  const { randomName, avatar } = await import('../public/crypto.js');
  for (let i = 0; i < 50; i++) {
    const n = randomName();
    assert.match(n, /^\p{Lu}\p{L}+(er|e|es) \p{Lu}\p{L}+$/u);
    assert.notEqual(avatar(n), undefined);
  }
  assert.equal(avatar('Flinker Fuchs'), '🦊');
  assert.equal(avatar('Hungrige Maus'), '🐭');
  assert.equal(avatar('Gemütliches Faultier'), '🦥');
  assert.equal(avatar('Lena'), avatar('lena'));
  assert.notEqual(randomName(['x']), 'x');
});

test('step layout like in orguys, with fallback for older versions', () => {
  const s = emptyState();
  apply(s, { t: 'recipe', recipe: {
    title: 'Pasta', servings: 2,
    ingredients: [{ text: '200 g Nudeln', amount: 200, unit: 'g', name: 'Nudeln', note: 'kurz' }, { text: 'Salz', name: 'Salz' }],
    steps: ['Wasser kochen. Nudeln garen.', 'Abgießen'],
    stepDetails: [{ ings: [0, 1, 7, -1, 'x', 0], lines: ['Wasser kochen', 'Nudeln garen'], minutes: 10 }, { ings: [], lines: [], passive: true }],
  } });
  assert.equal(s.recipe.hasLayout, true);
  assert.deepEqual(s.recipe.layout[0], { ings: [0, 1], lines: ['Wasser kochen', 'Nudeln garen'], minutes: 10, timer: null, passive: false });
  assert.deepEqual(s.recipe.layout[1], { ings: [], lines: ['Abgießen'], minutes: null, timer: null, passive: true });
  assert.equal(s.recipe.ingredients[0].note, 'kurz');

  const old = emptyState();
  apply(old, { t: 'recipe', recipe: { title: 'Alt', servings: 2, steps: ['Eins'] } });
  assert.equal(old.recipe.hasLayout, false);
  assert.deepEqual(old.recipe.layout[0].lines, ['Eins']);
});

test('a new name renames the person instead of adding one', () => {
  const s = emptyState();
  apply(s, { t: 'recipe', recipe: { title: 'R', servings: 2, steps: ['a', 'b'] }, by: 'Koch' });
  apply(s, { t: 'hello', by: 'Flinker Fuchs' });
  apply(s, { t: 'step', i: 0, done: true, by: 'Flinker Fuchs' });
  apply(s, { t: 'hello', by: 'Müder Panda', was: 'Flinker Fuchs' });
  assert.deepEqual(s.people, ['Koch', 'Müder Panda']);
  assert.equal(s.doneBy[0], 'Müder Panda');
  apply(s, { t: 'hello', by: 'Koch', was: 'Müder Panda' }); // name already taken: merged
  assert.deepEqual(s.people, ['Koch']);
});

test('joined browsers stay in until the session ends, also with a lost cookie', async () => {
  const id = newID(); const key = await importKey(newKey());
  assert.equal((await createSession(id, await seal(key, recipe))).status, 201);
  const { res, cookie } = await join(id, PIN);
  const { token } = await res.json();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(cookie.split('=')[1], token);

  // Two hours later the password has long expired, but the browser is still in.
  const real = clock.now;
  clock.now = () => real() + 2 * 60 * 60 * 1000;
  try {
    assert.equal((await get(id, 0, cookie)).status, 200);
    // Cookie gone (tab discarded, browser cleaned up): the stored token signs it in again.
    const again = await joinAPI.POST(new Request(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, token }) }));
    assert.equal(again.status, 200);
    assert.equal(again.headers.get('set-cookie').split(';')[0], cookie);
    // An invented token does not.
    const fake = await joinAPI.POST(new Request(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, token: 'B'.repeat(43) }) }));
    assert.equal(fake.status, 401);
  } finally { clock.now = real; }

  // Once Orgize ends the session, the token is useless.
  await session.DELETE(new Request(`${base}/api/session?id=${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${SECRET}` } }));
  const after = await joinAPI.POST(new Request(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, token }) }));
  assert.equal(after.status, 404);
});

test('only Orgize can remove someone, and that locks them out at once', async () => {
  const id = newID(); const key = await importKey(newKey());
  assert.equal((await createSession(id, await seal(key, recipe))).status, 201);
  const lena = await join(id, PIN); const { token } = await lena.res.json();
  const tom = await join(id, PIN);
  const ref = b64u.encode(createHash('sha256').update(token).digest());
  const del = (q, auth) => session.DELETE(new Request(`${base}/api/session?id=${id}&${q}`, { method: 'DELETE', headers: auth ? { Authorization: `Bearer ${auth}` } : {} }));

  assert.equal((await del(`remove=${ref}`)).status, 401, 'friends cannot remove');
  assert.equal((await del('remove=nope', SECRET)).status, 400);
  assert.equal((await del(`remove=${ref}`, SECRET)).status, 200);

  const out = await get(id, 0, lena.cookie);
  assert.equal(out.status, 401);
  assert.equal((await out.json()).removed, true);
  const back = await joinAPI.POST(new Request(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, token }) }));
  assert.equal(back.status, 401);
  assert.equal((await back.json()).removed, true);
  assert.equal((await get(id, 0, tom.cookie)).status, 200, 'the others stay');
  assert.equal((await get(id, 0)).status, 401);
});

test('timers only where the recipe names a time; Orgize can drop people from the list', async () => {
  const state = emptyState();
  apply(state, { t: 'recipe', recipe: { title: 'Curry', servings: 2, ingredients: [], steps: ['Marinieren', 'Braten', 'Kaputt'],
    stepDetails: [{ ings: [], lines: ['30 Minuten marinieren'], minutes: 30, timer: 30 }, { ings: [], lines: ['Braten'], minutes: 8 },
      { ings: [], lines: ['x'], timer: 'zehn' }] }, by: 'Mac' });
  assert.deepEqual(state.recipe.layout.map((l) => l.timer), [30, null, null]);
  assert.deepEqual(state.recipe.layout.map((l) => l.minutes), [30, 8, null]);
  apply(state, { t: 'hello', by: 'Lena', ref: 'x' });
  apply(state, { t: 'hello', by: 'Tom' });
  apply(state, { t: 'leave', who: 'Lena', by: 'Mac' });
  assert.deepEqual(state.people, ['Mac', 'Tom']);
});

test('Ingredient list: each ingredient once with the whole amount and what it is for', () => {
  const s = emptyState();
  apply(s, { t: 'recipe', recipe: {
    title: 'Päckchen', servings: 4,
    ingredients: [
      { text: '½ TL Salz', amount: 0.5, unit: 'TL', name: 'Salz', note: 'Päckchen' },
      { text: '⅓ TL Zimt', amount: 1 / 3, unit: 'TL', name: 'Zimt', note: 'Päckchen' },
      { text: '1 Prise Zimt', amount: 1, unit: 'Prise', name: 'Zimt', note: 'Glasur' },
      { text: '1 TL Salz', amount: 1, unit: 'TL', name: 'Salz', note: 'Salat' },
      { text: 'Pilze', amount: null, unit: '', name: 'Pilze', note: 'Päckchen' },
    ],
    steps: ['Würzen'],
    overview: [{ ings: [0, 3], note: 'Päckchen, Salat' }, { ings: [1, 2, 99], note: 'Päckchen, Glasur', condiment: true }, { ings: [4], note: 'Päckchen', condiment: 'yes' }],
    en: { title: 'Parcels', ingredients: [{ name: 'Salt', unit: 'tsp' }, { name: 'Cinnamon', unit: 'tsp' }, { name: 'Cinnamon', unit: 'pinch' },
      { name: 'Salt', unit: 'tsp' }, { name: 'Mushrooms', unit: '' }], steps: [], overview: ['Parcels, salad'] },
  } });
  const de = ingredientTotals(s.recipe);
  assert.deepEqual(de.map((t) => totalLine(t, 4, 8)), ['3 TL Salz', '⅔ TL + 2 Prise Zimt', 'Pilze']);
  assert.deepEqual(de.map((t) => t.note), ['Päckchen, Salat', 'Päckchen, Glasur', 'Päckchen']);
  assert.deepEqual(s.recipe.overview[1].ings, [1, 2], 'indices outside the list are dropped');
  assert.deepEqual(de.map((t) => t.condiment), [false, true, false], 'only a real true marks seasoning');
  const en = ingredientTotals(inLanguage(s.recipe, 'en'));
  assert.equal(totalLine(en[0], 4, 4, 'en'), '1 ½ tsp Salt');
  assert.deepEqual(en.map((t) => t.note), ['Parcels, salad', 'Päckchen, Glasur', 'Päckchen'], 'missing English stays German');

  const old = emptyState();
  apply(old, recipe);
  assert.equal(old.recipe.overview, null);
  assert.equal(ingredientTotals(old.recipe).length, old.recipe.ingredients.length, 'older orguys: one line per ingredient');
});
