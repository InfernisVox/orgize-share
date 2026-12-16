// The page friends open: /k/<session id>#<key>. Decrypts the recipe, shows it, and keeps the
// steps and servings in sync with everyone else (Server-Sent Events). All text goes in via
// textContent, never as HTML.
import { apply, emptyState, importKey, ingredientLine, open, seal } from './crypto.js';

const $ = (id) => document.getElementById(id);
const id = location.pathname.split('/').filter(Boolean)[1] || '';
// The key arrives in the #fragment. Move it into this tab's sessionStorage and remove it from the
// address bar, so a forwarded or screenshotted address no longer carries it (reload still works).
const KEY_STORE = `orgize-key-${id}`;
let keyText = location.hash.slice(1);
if (keyText) {
  try { sessionStorage.setItem(KEY_STORE, keyText); } catch {}
  history.replaceState(null, '', location.pathname);
} else {
  try { keyText = sessionStorage.getItem(KEY_STORE) || ''; } catch {}
}

let key;
let state = emptyState();
const seen = new Set();
let source;

const NAME_KEY = 'orgize-share-name';
const nameInput = $('name');
nameInput.value = localStorage.getItem(NAME_KEY) || '';
nameInput.addEventListener('change', () => {
  const name = nameInput.value.trim().slice(0, 40);
  localStorage.setItem(NAME_KEY, name);
  if (name) send({ t: 'hello' });
});
const myName = () => nameInput.value.trim().slice(0, 40);

function status(text, kind = '') {
  const el = $('status');
  el.textContent = text;
  el.className = `pill ${kind}`;
}

function message(title, text) {
  const box = $('message');
  box.replaceChildren();
  const h = document.createElement('h1'); h.textContent = title;
  const p = document.createElement('p'); p.className = 'muted'; p.textContent = text;
  box.append(h, p);
  box.hidden = false;
}

async function handle(index, blob) {
  if (seen.has(index)) return;
  seen.add(index);
  try {
    apply(state, await open(key, blob));
  } catch {
    // Not decryptable with our key: ignore (someone without the key cannot forge events).
  }
}

async function send(event) {
  if (!key || state.ended) return;
  const blob = await seal(key, { ...event, by: myName() });
  const res = await fetch('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, blob }),
  });
  if (res.ok) {
    const { index } = await res.json();
    await handle(index, blob);
    render();
  } else if (res.status === 404) {
    gone();
  } else if (res.status === 401) {
    source?.close();
    showLogin(await res.json().catch(() => ({})));
  }
}

function gone() {
  state.ended = true;
  source?.close();
  status('Beendet', 'off');
  render();
}

function render() {
  const r = state.recipe;
  if (!r) return;
  $('recipe').hidden = false;
  $('message').hidden = !state.ended;
  if (state.ended) message('Die Koch-Sitzung ist beendet', 'Danke fürs Mitkochen! Die Seite zeigt den letzten Stand.');
  document.title = `${r.title} · Gemeinsam kochen`;
  $('title').textContent = r.title;
  $('meta').textContent = [r.minutes ? `${r.minutes} min` : '', `${r.steps.length} Schritte`].filter(Boolean).join(' · ');
  $('people').textContent = state.people.length ? `Dabei: ${state.people.map((n) => `${avatar(n)} ${n}`).join('  ')}` : '';
  $('servings').textContent = `${state.servings} ${state.servings === 1 ? 'Portion' : 'Portionen'}`;
  $('less').disabled = state.ended || state.servings <= 1;
  $('more').disabled = state.ended || state.servings >= 99;

  $('ingredients').replaceChildren(...r.ingredients.map((ing) => {
    const li = document.createElement('li');
    li.textContent = ingredientLine(ing, r.servings, state.servings);
    return li;
  }));

  const next = state.done.indexOf(false);
  $('steps').replaceChildren(...r.steps.map((text, i) => {
    const li = document.createElement('li');
    li.className = state.done[i] ? 'done' : i === next ? 'current' : '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'check';
    button.disabled = state.ended;
    button.setAttribute('aria-pressed', String(state.done[i]));
    button.setAttribute('aria-label', `Schritt ${i + 1} ${state.done[i] ? 'nicht erledigt' : 'erledigt'}`);
    button.addEventListener('click', () => {
      state.done[i] = !state.done[i]; // optimistic
      render();
      send({ t: 'step', i, done: state.done[i] });
    });
    const body = document.createElement('div');
    const p = document.createElement('p'); p.textContent = text;
    body.append(p);
    if (state.done[i] && state.doneBy[i]) {
      const who = document.createElement('span'); who.className = 'who'; who.textContent = `✓ ${state.doneBy[i]}`;
      body.append(who);
    }
    li.append(button, body);
    return li;
  }));
  const n = state.done.filter(Boolean).length;
  $('progress').textContent = `${n} / ${r.steps.length}`;
}

$('less').addEventListener('click', () => send({ t: 'servings', n: state.servings - 1 }));
$('more').addEventListener('click', () => send({ t: 'servings', n: state.servings + 1 }));

let nextIndex = 0;
function listen(from) {
  source?.close();
  nextIndex = from;
  source = new EventSource(`/api/stream?id=${encodeURIComponent(id)}&from=${from}`);
  source.onopen = () => { if (!state.ended) status('Live', 'live'); };
  source.onmessage = async (ev) => {
    nextIndex = Math.max(nextIndex, Number(ev.lastEventId) + 1);
    await handle(Number(ev.lastEventId), ev.data);
    render();
  };
  source.addEventListener('gone', gone);
  source.onerror = () => { if (!state.ended) status('Verbinde …'); };
}

async function start() {
  if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !keyText) {
    status('Ungültig', 'off');
    message('Link unvollständig', 'Der Link ist unvollständig. Bitte kopiere ihn noch einmal ganz, mit allem nach dem #.');
    return;
  }
  try {
    key = await importKey(keyText);
  } catch {
    message('Link unvollständig', 'Der Schlüssel im Link fehlt oder ist beschädigt.');
    status('Ungültig', 'off');
    return;
  }
  const res = await fetch(`/api/session?id=${encodeURIComponent(id)}&from=0`);
  if (res.status === 401) { showLogin(await res.json().catch(() => ({}))); return; }
  const data = res.ok ? await res.json() : { gone: true, events: [] };
  $('login').hidden = true;
  if (data.gone) {
    status('Beendet', 'off');
    message('Link abgelaufen', 'Diese Koch-Sitzung ist beendet oder älter als 24 Stunden.');
    return;
  }
  for (const e of data.events) await handle(e.index, e.blob);
  if (!state.recipe) {
    status('Fehler', 'off');
    message('Rezept nicht lesbar', 'Der Schlüssel im Link passt nicht zu dieser Sitzung.');
    return;
  }
  render();
  if (state.ended) { gone(); return; }
  listen(data.next);
  if (myName()) send({ t: 'hello' });
}

// No live connection while the tab is in the background (saves server requests); catch up when back.
document.addEventListener('visibilitychange', () => {
  if (!source || state.ended) return;
  if (document.hidden) { source.close(); status('Pausiert', 'off'); }
  else listen(nextIndex);
});

// ---- password ----

function loginError(text) {
  const el = $('pin-error');
  el.textContent = text;
  el.hidden = !text;
}

function showLogin(info = {}) {
  $('recipe').hidden = true;
  $('message').hidden = true;
  $('login').hidden = false;
  status('Passwort', 'off');
  if (info.locked) loginError('Zu viele falsche Versuche. Bitte um ein neues Passwort.');
  else if (info.expired) loginError('Das Passwort ist abgelaufen. Bitte um ein neues.');
  $('pin').focus();
}

$('pin').addEventListener('input', () => {
  const digits = $('pin').value.replace(/\D/g, '').slice(0, 6);
  $('pin').value = digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;
  loginError('');
});

$('login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const pin = $('pin').value.replace(/\D/g, '');
  if (pin.length !== 6) { loginError('Das Passwort hat 6 Ziffern.'); return; }
  $('pin-go').disabled = true;
  try {
    const res = await fetch('/api/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, pin }),
    });
    const info = await res.json().catch(() => ({}));
    if (res.ok) { $('pin').value = ''; loginError(''); await start(); return; }
    if (res.status === 401) {
      loginError(info.locked ? 'Zu viele falsche Versuche. Bitte um ein neues Passwort.'
        : `Falsches Passwort. Noch ${info.left} ${info.left === 1 ? 'Versuch' : 'Versuche'}.`);
    } else if (res.status === 410) loginError('Das Passwort ist abgelaufen. Bitte um ein neues.');
    else if (res.status === 429) loginError('Zu viele falsche Versuche. Bitte um ein neues Passwort.');
    else if (res.status === 404) { $('login').hidden = true; status('Beendet', 'off'); message('Link abgelaufen', 'Diese Koch-Sitzung ist beendet oder älter als 24 Stunden.'); }
    else loginError('Das hat nicht geklappt. Bitte noch einmal versuchen.');
  } catch {
    loginError('Keine Verbindung. Bitte noch einmal versuchen.');
  } finally {
    $('pin-go').disabled = false;
  }
});

start();

// Same animal as in Orgize (FNV-1a over the lower-cased name).
function avatar(name) {
  const animals = ['🐸', '🐭', '🦊', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐵', '🐧', '🐙', '🦉', '🐢', '🦔', '🐰'];
  let h = 2166136261;
  for (const b of new TextEncoder().encode(name.toLowerCase())) h = Math.imul(h ^ b, 16777619) >>> 0;
  return animals[h % animals.length];
}
