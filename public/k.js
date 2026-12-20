// The page friends open: /k/<session id>#<key>. Decrypts the recipe, shows it, and keeps the
// steps and servings in sync with everyone else (Server-Sent Events). All text goes in via
// textContent, never as HTML.
import { apply, avatar, duration, emptyState, importKey, ingredientLine, open, randomName, scaledAmount, seal } from './crypto.js';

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

// Everyone who joins gets a random name with an animal ("Flinker Fuchs" 🦊) for this session.
// It can be changed below the recipe; a reload keeps it (sessionStorage, per session).
const NAME_KEY = `orgize-name-${id}`;
const nameInput = $('name');
const shown = new Set(); // people chips already shown (new ones pop in)
const fresh = new Set(); // ticks seen being made here (their name line fades in)
let name = '';
try { name = sessionStorage.getItem(NAME_KEY) || ''; } catch {}
nameInput.value = name;
function setName(value, announce = true) {
  const old = name;
  name = value.trim().slice(0, 40);
  nameInput.value = name;
  try { sessionStorage.setItem(NAME_KEY, name); } catch {}
  if (old && old !== name) {
    // Show the rename right away; the others get it through `was`.
    apply(state, { t: 'hello', by: name, was: old });
    shown.add(name);
  }
  render();
  if (name && announce) send(old && old !== name ? { t: 'hello', was: old } : { t: 'hello' });
}
nameInput.addEventListener('change', () => setName(nameInput.value || randomName(state.people)));
$('reroll').addEventListener('click', () => setName(randomName(state.people)));
const myName = () => name;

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
    const e = await open(key, blob);
    if (live && e?.t === 'step' && e.done === true && Number.isInteger(e.i)) fresh.add(e.i);
    apply(state, e);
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


function renderPeople() {
  const list = $('people');
  const me = myName();
  const names = [...(me ? [me] : []), ...state.people.filter((n) => n !== me)];
  list.replaceChildren(...names.map((n) => {
    const chip = document.createElement('li');
    chip.className = `chip${n === me ? ' me' : ''}${shown.has(n) ? '' : ' fresh'}`;
    shown.add(n);
    const a = document.createElement('span'); a.className = 'animal'; a.textContent = avatar(n);
    const t = document.createElement('span'); t.textContent = n;
    chip.append(a, t);
    if (n === me) { const d = document.createElement('small'); d.textContent = 'du'; chip.append(d); }
    const ticks = state.doneBy.filter((b, i) => b === n && state.done[i]).length;
    if (ticks) { const c = document.createElement('small'); c.textContent = `${ticks} ✓`; chip.append(c); }
    return chip;
  }));
  $('people-count').textContent = names.length === 1 ? '1 Person dabei' : `${names.length} Personen dabei`;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** One step like in orguys: number (tick) · the ingredients it needs · what to do. The whole card ticks. */
function stepCard(r, i, current) {
  const done = state.done[i];
  const layout = r.layout[i];
  const li = el('li', `step${done ? ' done' : current ? ' current' : ''}`);
  const card = el('button', 'card-button');
  card.type = 'button';
  card.disabled = state.ended;
  card.setAttribute('aria-pressed', String(done));
  card.setAttribute('aria-label', `Schritt ${i + 1}: ${text(r, i)} – ${done ? 'als nicht erledigt markieren' : 'abhaken'}`);
  card.addEventListener('click', () => {
    state.done[i] = !state.done[i]; // optimistic
    state.doneBy[i] = state.done[i] ? myName() : '';
    if (state.done[i]) fresh.add(i);
    render();
    send({ t: 'step', i, done: state.done[i] });
  });

  const num = el('span', 'num');
  if (done) num.append(el('span', 'tick')); else num.textContent = String(i + 1);
  card.append(num);

  if (r.hasLayout) {
    const ings = el('span', 'ings');
    if (!layout.ings.length) ings.append(el('span', 'none', '–'));
    for (const k of layout.ings) {
      const ing = r.ingredients[k];
      const row = el('span', 'ing');
      const line = el('span', 'ing-line');
      const amount = scaledAmount(ing, r.servings, state.servings);
      if (amount) line.append(el('b', '', amount), ' ');
      line.append(ing.name || ing.text);
      row.append(line);
      if (ing.note) row.append(el('span', 'note', ing.note));
      ings.append(row);
    }
    card.append(ings, el('span', 'rule'));
  }

  const what = el('span', 'what');
  if (layout.lines.length > 1) {
    const list = el('span', 'lines');
    for (const l of layout.lines) list.append(el('span', 'line', l));
    what.append(list);
  } else {
    what.append(el('span', 'text', layout.lines[0]));
  }
  if (layout.minutes || layout.passive) {
    const badges = el('span', 'badges');
    if (layout.minutes) badges.append(el('span', 'badge', `⏱ ${duration(layout.minutes)}`));
    if (layout.passive) badges.append(el('span', 'badge', '⏳ läuft nebenbei'));
    what.append(badges);
  }
  // Who ticked it: small, under the step, with their animal.
  if (done && state.doneBy[i]) {
    const by = state.doneBy[i];
    const who = el('span', `by${fresh.has(i) ? ' fresh' : ''}`);
    who.title = `Abgehakt von ${by}`;
    who.append(el('span', 'animal', avatar(by)), el('span', '', by === myName() ? `${by} (du)` : by));
    what.append(who);
  }
  fresh.delete(i);
  card.append(what);
  li.append(card);
  return li;
}

const text = (r, i) => r.layout[i].lines.join(' · ');

function render() {
  const r = state.recipe;
  if (!r) return;
  $('recipe').hidden = false;
  $('message').hidden = !state.ended;
  if (state.ended) message('Die Koch-Sitzung ist beendet', 'Danke fürs Mitkochen! Die Seite zeigt den letzten Stand.');
  document.title = `${r.title} · Gemeinsam kochen`;
  $('title').textContent = r.title;
  $('meta').textContent = [r.minutes ? `${r.minutes} min` : '', `${r.steps.length} Schritte`].filter(Boolean).join(' · ');
  renderPeople();
  $('servings').textContent = `${state.servings} ${state.servings === 1 ? 'Portion' : 'Portionen'}`;
  $('less').disabled = state.ended || state.servings <= 1;
  $('more').disabled = state.ended || state.servings >= 99;

  $('ingredients').replaceChildren(...r.ingredients.map((ing) => {
    const li = document.createElement('li');
    li.textContent = ingredientLine(ing, r.servings, state.servings);
    return li;
  }));

  const next = state.done.indexOf(false);
  $('steps').classList.toggle('plain', !r.hasLayout);
  $('steps').replaceChildren(...r.steps.map((text, i) => stepCard(r, i, i === next)));
  const n = state.done.filter(Boolean).length;
  $('progress').textContent = `${n} / ${r.steps.length}`;
}

$('less').addEventListener('click', () => send({ t: 'servings', n: state.servings - 1 }));
$('more').addEventListener('click', () => send({ t: 'servings', n: state.servings + 1 }));

let nextIndex = 0;
let live = false; // after the first load: new ticks animate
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
  live = true;
  listen(data.next);
  if (!name) setName(randomName(state.people), false);
  render();
  send({ t: 'hello' });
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
    if (res.ok) {
      $('pin').value = ''; loginError('');
      if (!name) setName(randomName(), false); // new here: random name and animal
      await start(); return;
    }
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
