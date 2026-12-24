// Shared shopping list in the browser: everything is decrypted here, the server only passes blobs on.
import { avatar, importKey, open, randomName, seal } from './crypto.js';
import { applyList, emptyList, groups, splitAmount } from './list.js';

const $ = (id) => document.getElementById(id);
const id = location.pathname.split('/').filter(Boolean)[1] || '';
const KEY_STORE = `orgize-key-${id}`;
const NAME_KEY = `orgize-name-${id}`;
// The key arrives in the #fragment and moves out of the address bar into this tab's storage.
let keyText = location.hash.slice(1);
if (keyText) {
  try { sessionStorage.setItem(KEY_STORE, keyText); } catch {}
  history.replaceState(null, '', location.pathname);
} else { try { keyText = sessionStorage.getItem(KEY_STORE) || ''; } catch {} }
let name = '';
try { name = sessionStorage.getItem(NAME_KEY) || ''; } catch {}

const state = emptyList();
const busy = new Set();
let key; let source; let nextIndex = 0;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
function status(text, kind = '') { $('status').textContent = text; $('status').className = `pill ${kind}`; }
function message(title, text) {
  $('message').replaceChildren(el('h1', '', title), el('p', 'muted', text));
  $('message').hidden = false;
}
function setName(v) { name = v.trim().slice(0, 40) || randomName(state.people); try { sessionStorage.setItem(NAME_KEY, name); } catch {} $('name').value = name; }

async function handle(index, blob) {
  try { applyList(state, await open(key, blob), index); } catch { /* not ours: ignore */ }
}

let errorTimer;
function hint(text) {
  $('error').textContent = text; $('error').hidden = !text;
  clearTimeout(errorTimer);
  if (text) errorTimer = setTimeout(() => hint(''), 6000);
}

async function send(event) {
  if (!key || state.ended) return false;
  try {
    const blob = await seal(key, { ...event, by: name });
    const res = await fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, blob }) });
    if (res.ok) { await handle((await res.json()).index, blob); render(); return true; }
    if (res.status === 404) gone();
    else if (res.status === 401) { source?.close(); showLogin(await res.json().catch(() => ({}))); }
    else if (res.status === 429) hint('Diese Liste ist voll. Bitte um einen neuen Link.');
    else hint('Nicht gespeichert. Bitte noch einmal versuchen.');
  } catch { hint('Keine Verbindung. Nicht gespeichert.'); }
  return false;
}

function gone() {
  state.ended = true; source?.close(); status('Beendet', 'off');
  message('Die Liste wird nicht mehr geteilt', 'Die Seite zeigt den letzten Stand.');
  render();
}

function row(i) {
  const li = el('li', `item${i.done ? ' done' : ''}`);
  const b = el('button', 'item-button');
  b.type = 'button';
  b.disabled = state.ended || busy.has(i.id);
  b.setAttribute('aria-pressed', String(i.done));
  b.append(el('span', 'check', i.done ? '✓' : ''), el('span', 'emoji', i.emoji || '🛒'), el('span', 'item-name', i.name));
  if (i.note) b.append(el('span', 'muted small', i.note));
  b.addEventListener('click', async () => {
    busy.add(i.id); render();
    await send({ t: 'item', item: { ...i, done: !i.done } });
    busy.delete(i.id); render();
  });
  const x = el('button', 'remove', '✕');
  x.type = 'button'; x.disabled = state.ended;
  x.setAttribute('aria-label', `${i.name} entfernen`);
  x.addEventListener('click', () => send({ t: 'remove', id: i.id }));
  li.append(b, x);
  return li;
}

function render() {
  if (!state.ready) return;
  $('list').hidden = false;
  const { open: cats, done } = groups(state);
  const n = cats.reduce((s, [, l]) => s + l.length, 0);
  $('meta').textContent = n ? `${n} offen` : 'Alles erledigt';
  $('add').hidden = state.ended;
  $('groups').replaceChildren(...cats.map(([cat, items]) => {
    const box = el('section', 'card group'); const ul = el('ul', 'items');
    ul.append(...items.map(row)); box.append(el('h2', '', cat), ul);
    return box;
  }));
  if (done.length) {
    const box = el('section', 'card group'); const ul = el('ul', 'items');
    ul.append(...done.map(row)); box.append(el('h2', '', 'Im Wagen'), ul); $('groups').append(box);
  }
  $('people').replaceChildren(...[name, ...state.people.filter((p) => p !== name)].filter(Boolean).map((p) => {
    const c = el('li', `chip${p === name ? ' me' : ''}`);
    c.append(el('span', 'animal', avatar(p)), el('span', '', p));
    return c;
  }));
}

$('add').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const { name: product, note } = splitAmount($('new').value);
  if (!product) return;
  const twin = [...state.items.values()].find((i) => i.name.toLowerCase() === product.toLowerCase());
  const item = twin ? { ...twin, done: false, note: note || twin.note } : { id: crypto.randomUUID().toUpperCase(), name: product, emoji: '', cat: '', note, done: false };
  if (await send({ t: 'item', item })) $('new').value = '';
});
$('name').addEventListener('change', () => { const was = name; setName($('name').value); if (was !== name) send({ t: 'hello', was }); });

function listen(from) {
  source?.close();
  nextIndex = from;
  source = new EventSource(`/api/stream?id=${encodeURIComponent(id)}&from=${from}`);
  source.onopen = () => { if (!state.ended) status('Live', 'live'); };
  source.onmessage = async (ev) => {
    nextIndex = Math.max(nextIndex, Number(ev.lastEventId) + 1);
    await handle(Number(ev.lastEventId), ev.data); render();
  };
  source.addEventListener('gone', gone);
  source.onerror = () => { if (!state.ended) status('Verbinde …'); };
}

async function start() {
  try {
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) throw new Error('id');
    key = await importKey(keyText);
  } catch {
    status('Ungültig', 'off');
    message('Link unvollständig', 'Bitte kopiere den Link noch einmal ganz, mit allem nach dem #.');
    return;
  }
  try {
    for (let from = 0; ;) {
      const res = await fetch(`/api/session?id=${encodeURIComponent(id)}&from=${from}`);
      if (res.status === 401) { showLogin(await res.json().catch(() => ({}))); return; }
      const data = res.ok ? await res.json() : { gone: true, events: [] };
      $('login').hidden = true;
      if (data.gone) { status('Beendet', 'off'); message('Link abgelaufen', 'Diese Liste wird nicht mehr geteilt oder ist älter als 24 Stunden.'); return; }
      for (const e of data.events) await handle(e.index, e.blob);
      from = data.next;
      if (!data.events.length) { nextIndex = from; break; }
    }
  } catch { status('Offline', 'off'); message('Keine Verbindung', 'Bitte lade die Seite neu.'); return; }
  if (!state.ready) { status('Fehler', 'off'); message('Liste nicht lesbar', 'Der Schlüssel im Link passt nicht zu dieser Liste.'); return; }
  setName(name); render(); listen(nextIndex); send({ t: 'hello' });
}

document.addEventListener('visibilitychange', () => {
  if (!source || state.ended) return;
  if (document.hidden) { source.close(); status('Pausiert', 'off'); } else listen(nextIndex);
});

function loginError(t) { $('pin-error').textContent = t; $('pin-error').hidden = !t; }
function showLogin(info = {}) {
  $('list').hidden = true; $('message').hidden = true; $('login').hidden = false; status('Passwort', 'off');
  if (info.locked) loginError('Zu viele falsche Versuche. Bitte um ein neues Passwort.');
  else if (info.expired) loginError('Das Passwort ist abgelaufen. Bitte um ein neues.');
  $('pin').focus();
}
$('pin').addEventListener('input', () => {
  const d = $('pin').value.replace(/\D/g, '').slice(0, 6);
  $('pin').value = d.length > 3 ? `${d.slice(0, 3)} ${d.slice(3)}` : d;
  loginError('');
});
$('login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const pin = $('pin').value.replace(/\D/g, '');
  if (pin.length !== 6) { loginError('Das Passwort hat 6 Ziffern.'); return; }
  $('pin-go').disabled = true;
  try {
    const res = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, pin }) });
    const info = await res.json().catch(() => ({}));
    if (res.ok) { $('pin').value = ''; await start(); }
    else if (res.status === 401 && !info.locked) loginError(`Falsches Passwort. Noch ${info.left} ${info.left === 1 ? 'Versuch' : 'Versuche'}.`);
    else if (res.status === 401 || res.status === 429) loginError('Zu viele falsche Versuche. Bitte um ein neues Passwort.');
    else if (res.status === 410) loginError('Das Passwort ist abgelaufen. Bitte um ein neues.');
    else if (res.status === 404) { $('login').hidden = true; status('Beendet', 'off'); message('Link abgelaufen', 'Diese Liste wird nicht mehr geteilt oder ist älter als 24 Stunden.'); }
    else loginError('Das hat nicht geklappt. Bitte noch einmal versuchen.');
  } catch { loginError('Keine Verbindung. Bitte noch einmal versuchen.'); } finally { $('pin-go').disabled = false; }
});

start();
