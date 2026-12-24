// The page friends open: /k/<session id>#<key>. Decrypts the recipe, shows it, and keeps the
// steps and servings in sync with everyone else (Server-Sent Events). All text goes in via
// textContent, never as HTML.
import { apply, avatar, clock, duration, emptyState, importKey, inLanguage, ingredientTotals, totalLine, open, randomName, scaledAmount, seal, sectionAt, tokenRef, withoutHeading, withoutPart } from './crypto.js';
import { countedNames, scaleNote, scaleText } from './amounts.js';
import { lang, setLang, t, translatePage } from './i18n.js';

const $ = (id) => document.getElementById(id);
const id = location.pathname.split('/').filter(Boolean)[1] || '';
// What this browser keeps for a session (key, sign-in token, name): in localStorage, so a phone
// that reloads or discards the tab while cooking stays in. Each entry ends with the session (24 h at most)
// and is deleted once the session is over or this browser was removed.
const DAY = 24 * 60 * 60 * 1000;
const kept = {
  get(kind) {
    try {
      const v = JSON.parse(localStorage.getItem(`orgize-${kind}-${id}`) || 'null');
      return v && v.until > Date.now() ? v.v : null;
    } catch { return null; }
  },
  set(kind, value) {
    try { localStorage.setItem(`orgize-${kind}-${id}`, JSON.stringify({ v: value, until: Date.now() + DAY })); } catch {}
  },
  drop(...kinds) { for (const k of kinds) { try { localStorage.removeItem(`orgize-${k}-${id}`); } catch {} } },
};
// Expired entries of earlier sessions.
try {
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith('orgize-')) continue;
    try { if (!(JSON.parse(localStorage.getItem(k))?.until > Date.now())) localStorage.removeItem(k); } catch { localStorage.removeItem(k); }
  }
} catch {}

// The key arrives in the #fragment. Keep it in this browser and remove it from the address bar,
// so a forwarded or screenshotted address no longer carries it (reload still works).
let keyText = location.hash.slice(1);
if (keyText) {
  kept.set('key', keyText);
  history.replaceState(null, '', location.pathname);
} else {
  keyText = kept.get('key') || '';
  if (!keyText) { try { keyText = sessionStorage.getItem(`orgize-key-${id}`) || ''; } catch {} } // older page version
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
let name = kept.get('name') || '';
try { name = name || sessionStorage.getItem(NAME_KEY) || ''; } catch {}
nameInput.value = name;
function setName(value, announce = true) {
  const old = name;
  name = value.trim().slice(0, 40);
  nameInput.value = name;
  kept.set('name', name);
  if (old && old !== name) {
    // Show the rename right away; the others get it through `was`.
    apply(state, { t: 'hello', by: name, was: old });
    shown.add(name);
  }
  render();
  if (name && announce) hello(old && old !== name ? old : undefined);
}

// "hello" carries this browser's token reference (inside the encryption), so orguys can remove it.
async function hello(was) {
  const token = kept.get('token');
  const ref = token ? await tokenRef(token) : undefined;
  send({ t: 'hello', ...(was ? { was } : {}), ...(ref ? { ref } : {}) });
}
nameInput.addEventListener('change', () => setName(nameInput.value || randomName(state.people)));
$('reroll').addEventListener('click', () => setName(randomName(state.people)));
const myName = () => name;

// Both take i18n keys and keep them, so switching the language redoes them.
let shownStatus = ['connecting', ''];
function status(textKey, kind = '') {
  shownStatus = [textKey, kind];
  const el = $('status');
  el.textContent = t(textKey);
  el.className = `pill ${kind}`;
}

let shownMessage = null;
function message(titleKey, textKey) {
  shownMessage = [titleKey, textKey];
  const box = $('message');
  box.replaceChildren();
  const h = document.createElement('h1'); h.textContent = t(titleKey);
  const p = document.createElement('p'); p.className = 'muted'; p.textContent = t(textKey);
  box.append(h, p);
  box.hidden = false;
}

// Each person's own language (button next to light/dark).
translatePage();
$('lang').addEventListener('click', () => {
  setLang(lang === 'en' ? 'de' : 'en');
  status(...shownStatus);
  if (shownMessage && !$('message').hidden) message(...shownMessage);
  if (!$('pin-error').hidden && shownPinError) loginError(shownPinError, ...shownPinArgs);
  render();
  updateTimers();
});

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

const unsent = [];
async function send(event, retried = false) {
  if (!key || state.ended) return;
  const blob = await seal(key, { by: myName(), ...event });
  let res;
  try {
    res = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, blob }),
    });
  } catch {
    // Offline: a timer already runs here, the others get it as soon as there is a connection again.
    if (event.t === 'timer') unsent.push({ by: myName(), ...event });
    return;
  }
  if (res.ok) {
    const { index } = await res.json();
    await handle(index, blob);
    render();
  } else if (res.status === 404) {
    gone();
  } else if (res.status === 401) {
    source?.close();
    if (!retried && await signInAgain(await res.json().catch(() => ({})))) { listen(nextIndex); send(event, true); }
  }
}

function gone() {
  state.ended = true;
  source?.close();
  stopAllTimers();
  kept.drop('key', 'token');
  status('ended', 'off');
  render();
}

/**
 * Asked for the password although we joined before (cookie lost, e.g. after the phone discarded the tab):
 * sign in again with the stored token. True when that worked; otherwise shows the password form or
 * the "removed" notice.
 */
async function signInAgain(info = {}) {
  const token = kept.get('token');
  if (!info.removed && token) {
    const res = await fetch('/api/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, token }),
    }).catch(() => null);
    if (res?.ok) return true;
    info = res ? await res.json().catch(() => ({})) : info;
    if (res?.status === 404) { ended(); return false; }
  }
  if (info.removed) { removed(); return false; }
  kept.drop('token');
  showLogin(info);
  return false;
}

function removed() {
  source?.close();
  state.ended = true;
  stopAllTimers();
  kept.drop('key', 'token');
  $('recipe').hidden = true;
  $('login').hidden = true;
  status('removedPill', 'off');
  message('removedTitle', 'removedText');
}

function ended() {
  $('login').hidden = true;
  status('ended', 'off');
  kept.drop('key', 'token');
  message('expiredTitle', 'expiredText');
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
    const label = document.createElement('span'); label.textContent = n;
    chip.append(a, label);
    if (n === me) { const d = document.createElement('small'); d.textContent = t('you'); chip.append(d); }
    const ticks = state.doneBy.filter((b, i) => b === n && state.done[i]).length;
    if (ticks) { const c = document.createElement('small'); c.textContent = `${ticks} ✓`; chip.append(c); }
    return chip;
  }));
  $('people-count').textContent = t('people', names.length);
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
  const factor = state.servings / r.servings;
  const lines = stepLines(r, i);
  const li = el('li', `step${done ? ' done' : current ? ' current' : ''}`);
  const card = el('button', 'card-button');
  card.type = 'button';
  card.disabled = state.ended;
  card.setAttribute('aria-pressed', String(done));
  card.setAttribute('aria-label', t('stepAria', i + 1, lines.join(' · '), done));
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
      const amount = scaledAmount(ing, r.servings, state.servings, lang);
      if (amount) line.append(el('b', '', amount), ' ');
      line.append(ing.name || ing.text);
      row.append(line);
      const note = withoutPart(scaleNote(ing.note, ing.unit, factor, lang), sectionAt(r, i)?.title);
      if (note) row.append(el('span', 'note', note));
      ings.append(row);
    }
    card.append(ings, el('span', 'rule'));
  }

  const what = el('span', 'what');
  if (lines.length > 1) {
    const list = el('span', 'lines');
    for (const l of lines) list.append(el('span', 'line', l));
    what.append(list);
  } else {
    what.append(el('span', 'text', lines[0]));
  }
  if (layout.minutes || layout.passive) {
    const badges = el('span', 'badges');
    if (layout.minutes) badges.append(el('span', 'badge', `⏱ ${duration(layout.minutes)}`));
    if (layout.passive) badges.append(el('span', 'badge', t('passive')));
    what.append(badges);
  }
  // Who ticked it: small, under the step, with their animal.
  if (done && state.doneBy[i]) {
    const by = state.doneBy[i];
    const who = el('span', `by${fresh.has(i) ? ' fresh' : ''}`);
    who.title = t('tickedBy', by);
    who.append(el('span', 'animal', avatar(by)), el('span', '', by === myName() ? t('youSuffix', by) : by));
    what.append(who);
  }
  fresh.delete(i);
  card.append(what);
  li.append(card);
  // Timer only where the recipe names a time itself. A button of its own: the card already ticks the step.
  const running = stepTimer(i);
  if (layout.timer && !state.ended && (!done || running)) {
    li.classList.add('has-timer');
    const b = el('button', 'timer-button');
    b.type = 'button';
    b.dataset.timer = String(i);
    b.dataset.minutes = String(layout.timer);
    b.addEventListener('click', () => {
      const now = stepTimer(i);
      if (now) stopTimer(now[0]); else startTimer({ step: i, minutes: layout.timer });
    });
    timerLabel(b);
    li.append(b);
  }
  return li;
}

/** What step `i` says: amounts for the chosen servings, without the heading its part already shows. */
function stepLines(r, i) {
  const counts = countedNames(r.ingredients), title = sectionAt(r, i)?.title;
  return r.layout[i].lines.map((l, k) =>
    scaleText(k === 0 ? withoutHeading(l, title) : l, state.servings / r.servings, { counts, lang }));
}

/** The recipe in this person's language (English only where orguys sent it along). */
const shownRecipe = () => inLanguage(state.recipe, lang);

function render() {
  const r = shownRecipe();
  if (!r) return;
  $('recipe').hidden = false;
  $('message').hidden = !state.ended;
  if (state.ended) message('endedTitle', 'endedText');
  document.title = `${r.title} · ${t('cooking')}`;
  $('title').textContent = r.title;
  $('meta').textContent = [r.minutes ? `${r.minutes} min` : '', t('stepCount', r.steps.length)].filter(Boolean).join(' · ');
  $('only-german').hidden = !(lang === 'en' && !r.en);
  renderPeople();
  $('servings').textContent = t('servings', state.servings);
  $('less').disabled = state.ended || state.servings <= 1;
  $('more').disabled = state.ended || state.servings >= 99;

  // Each ingredient once with the whole amount; below it what it is for ("Päckchen, Glasur").
  // Real ingredients first, then seasoning (salt, spices, oil …) under a small heading; orguys sends that order.
  const totals = ingredientTotals(r);
  $('ingredients').replaceChildren(...totals.flatMap((total, k) => {
    const items = [];
    if (total.condiment && k > 0 && !totals[k - 1].condiment) {
      const head = document.createElement('li');
      head.className = 'group';
      head.textContent = t('seasoning');
      items.push(head);
    }
    const li = document.createElement('li');
    const main = document.createElement('span');
    main.textContent = totalLine(total, r.servings, state.servings, lang);
    li.append(main);
    if (total.note) {
      const note = document.createElement('span');
      note.className = 'note';
      note.textContent = scaleNote(total.note, total.amounts[0]?.unit, state.servings / r.servings, lang);
      li.append(note);
    }
    items.push(li);
    return items;
  }));

  const next = state.done.indexOf(false);
  $('steps').classList.toggle('plain', !r.hasLayout);
  $('steps').replaceChildren(...r.steps.flatMap((_, i) => {
    const part = r.sections.find((x) => x.start === i);
    const card = stepCard(r, i, i === next);
    if (!part) return [card];
    const head = el('li', 'divider', part.title);
    head.setAttribute('role', 'heading'); head.setAttribute('aria-level', '3');
    return [head, card];
  }));
  $('new-timer').hidden = state.ended;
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
  source.onopen = () => {
    if (state.ended) return;
    status('live', 'live');
    for (const e of unsent.splice(0)) send(e);
  };
  source.onmessage = async (ev) => {
    nextIndex = Math.max(nextIndex, Number(ev.lastEventId) + 1);
    await handle(Number(ev.lastEventId), ev.data);
    render();
    updateTimers();
  };
  source.addEventListener('gone', gone);
  source.onerror = () => {
    if (state.ended) return;
    status('connecting');
    checkAccess();
  };
}

// The live channel can't tell "signed out" from "offline", so ask once when it fails.
let checking = false;
async function checkAccess() {
  if (checking) return;
  checking = true;
  try {
    const res = await fetch(`/api/session?id=${encodeURIComponent(id)}&from=${nextIndex}`);
    if (res.status === 401) {
      source?.close();
      if (await signInAgain(await res.json().catch(() => ({})))) listen(nextIndex);
    } else if (res.ok && (await res.json()).gone) gone();
  } catch {
    // offline: EventSource keeps retrying
  } finally {
    setTimeout(() => { checking = false; }, 5000);
  }
}

async function start(retried = false) {
  if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !keyText) {
    status('invalid', 'off');
    message('linkTitle', 'linkText');
    return;
  }
  try {
    key = await importKey(keyText);
  } catch {
    message('linkTitle', 'keyText');
    status('invalid', 'off');
    return;
  }
  const res = await fetch(`/api/session?id=${encodeURIComponent(id)}&from=0`);
  if (res.status === 401) {
    if (!retried && await signInAgain(await res.json().catch(() => ({})))) return start(true);
    return;
  }
  const date = Date.parse(res.headers.get('date') || '');
  if (Math.abs(date - Date.now()) > 3000) clockOffset = date - Date.now(); // the header has whole seconds only
  const data = res.ok ? await res.json() : { gone: true, events: [] };
  $('login').hidden = true;
  if (data.gone) { ended(); return; }
  for (const e of data.events) await handle(e.index, e.blob);
  if (!state.recipe) {
    status('error', 'off');
    message('unreadableTitle', 'unreadableText');
    return;
  }
  render();
  if (state.ended) { gone(); return; }
  live = true;
  listen(data.next);
  if (!name) setName(randomName(state.people), false);
  render();
  updateTimers();
  hello();
}

// No live connection while the tab is in the background (saves server requests); catch up when back.
document.addEventListener('visibilitychange', () => {
  if (!source || state.ended) return;
  if (document.hidden) { source.close(); status('paused', 'off'); }
  else listen(nextIndex);
});

// ---- timers ----
// Shared: `state.timers` comes out of the session's events like the ticks, so every device counts down to the
// same moment, and stopping or confirming one anywhere removes it everywhere. As many at once as needed.

let audio;
let wakeLock = null;
let ringing = null;
let rang = new Set(); // finished ones already announced here
/** This phone's clock may be off; the server's is the one the devices share. */
let clockOffset = 0;
const now = () => Date.now() + clockOffset;
const secondsLeft = (tm) => (tm.end - now()) / 1000;
/** [id, timer], the next to finish first. */
const allTimers = () => Object.entries(state.timers).sort((a, b) => a[1].end - b[1].end);
const stepTimer = (i) => allTimers().find(([, tm]) => tm.step === i);

function timerEvent(event) {
  apply(state, { by: myName(), ...event }); // shown at once; the event coming back changes nothing
  render();
  updateTimers();
  send(event);
}

function startTimer({ step = null, minutes, title = '' }) {
  unlockAudio();
  timerEvent({ t: 'timer', k: crypto.randomUUID(), ...(step === null ? {} : { i: step }), ...(title ? { title } : {}),
    end: Math.round(now() + minutes * 60_000), min: minutes });
}

const stopTimer = (k) => timerEvent({ t: 'timer', k, off: true });

function stopAllTimers() {
  state.timers = {};
  updateTimers();
}

function timerTitle(tm) {
  if (tm.step === null) return tm.title || `Timer ${duration(Math.max(1, Math.round(tm.minutes)))}`;
  const line = state.recipe ? stepLines(shownRecipe(), tm.step)[0] : '';
  return `${t('step', tm.step + 1)}${line ? ` · ${line}` : ''}`;
}

function timerLabel(b) {
  const tm = stepTimer(Number(b.dataset.timer))?.[1], d = duration(Number(b.dataset.minutes));
  const done = tm && secondsLeft(tm) <= 0;
  b.className = `timer-button${tm ? (done ? ' rang' : ' running') : ''}`;
  b.textContent = !tm ? `▶ Timer ${d}` : done ? t('timerDone') : `⏱ ${clock(secondsLeft(tm))}`;
  b.setAttribute('aria-label', !tm ? t('timerStart', d) : done ? t('timerDoneAria') : t('timerStop'));
}

/** Once a second: countdowns, the bar at the bottom, ringing. */
function updateTimers() {
  const entries = allTimers();
  const finished = entries.filter(([, tm]) => secondsLeft(tm) <= 0);
  for (const b of document.querySelectorAll('[data-timer]')) timerLabel(b);
  const bar = $('timers');
  bar.hidden = entries.length === 0;
  bar.classList.toggle('many', entries.length > 2);
  // Rows stay in place while only the time changes, so a tap never lands on a button that was just replaced.
  const rows = `${lang}|${state.servings}|${entries.map(([k, tm]) => `${k}:${secondsLeft(tm) <= 0}`).join()}`;
  if (bar.dataset.rows !== rows) {
    bar.dataset.rows = rows;
    bar.replaceChildren(...entries.map(([k, tm]) => {
      const done = secondsLeft(tm) <= 0;
      const row = el('div', `timer-chip${done ? ' rang' : ''}`);
      row.append(el('span', 'timer-icon', done ? '🔔' : '⏱'), el('span', 'timer-title', timerTitle(tm)));
      if (tm.by && tm.by !== myName()) row.append(el('span', 'timer-by', t('timerBy', tm.by)));
      const left = el('span', 'timer-left', done ? t('timerLeftDone') : '');
      if (!done) left.dataset.left = k;
      const x = el('button', 'timer-stop', done ? 'OK' : '✕');
      x.type = 'button';
      x.setAttribute('aria-label', `${done ? t('timerConfirm') : t('timerStop')}: ${timerTitle(tm)}`);
      x.addEventListener('click', () => stopTimer(k));
      row.append(left, x);
      return row;
    }));
  }
  for (const s of bar.querySelectorAll('[data-left]')) s.textContent = clock(secondsLeft(state.timers[s.dataset.left]));
  // Rings for each one that finishes, but not for one that ended long before this page was opened.
  const fresh = finished.filter(([k, tm]) => !rang.has(k) && secondsLeft(tm) > -120);
  rang = new Set(finished.map(([k]) => k));
  if (fresh.length) ring();
  if (!finished.length && ringing) { clearInterval(ringing); ringing = null; }
  document.title = finished.length ? t('timerTitle') : state.recipe ? `${shownRecipe().title} · ${t('cooking')}` : t('pageTitle');
  keepAwake(entries.length > finished.length);
}
setInterval(updateTimers, 1000);

$('timer-presets').append(...[1, 3, 5, 8, 10, 15, 20, 30].map((m) => {
  const b = el('button', 'small-button', `${m} min`);
  b.type = 'button';
  b.addEventListener('click', () => freeTimer(m));
  return b;
}));
function showTimerForm(on) {
  $('timer-form').hidden = !on;
  $('new-timer').setAttribute('aria-expanded', String(on));
}
function freeTimer(minutes) {
  startTimer({ minutes, title: $('timer-name').value.trim().slice(0, 60) });
  $('timer-name').value = ''; $('timer-minutes').value = '';
  showTimerForm(false);
}
$('new-timer').addEventListener('click', () => showTimerForm($('timer-form').hidden));
$('timer-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const m = Number($('timer-minutes').value.trim().replace(',', '.'));
  if (m > 0 && m <= 24 * 60) freeTimer(m); else $('timer-minutes').focus();
});

// Phones only play sound from a page that started audio during a tap. Any tap will do, because
// the timer that rings may have been started on another device.
document.addEventListener('click', unlockAudio, { capture: true });
function unlockAudio() {
  try {
    if (audio?.state === 'running') return;
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const b = audio.createBuffer(1, 1, 22050);
    const s = audio.createBufferSource(); s.buffer = b; s.connect(audio.destination); s.start(0);
  } catch {}
}

function beep() {
  try {
    if (!audio) return;
    if (audio.state === 'suspended') audio.resume();
    for (const [at, f] of [[0, 880], [0.18, 880], [0.36, 1175]]) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, audio.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.4, audio.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + at + 0.15);
      o.connect(g).connect(audio.destination);
      o.start(audio.currentTime + at); o.stop(audio.currentTime + at + 0.16);
    }
  } catch {}
}

/** Rings every 1.5 s until confirmed (at most 2 minutes). */
function ring() {
  if (ringing) clearInterval(ringing);
  let n = 0;
  const once = () => { beep(); navigator.vibrate?.([200, 100, 200]); };
  once();
  ringing = setInterval(() => { if (++n > 80) { clearInterval(ringing); return; } once(); }, 1500);
}

async function keepAwake(on) {
  try {
    if (on && !wakeLock && !document.hidden && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release(); wakeLock = null;
    }
  } catch { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) updateTimers(); });

// ---- password ----

// Takes an i18n key (and its arguments), so a language switch can redo it.
let shownPinError = '';
let shownPinArgs = [];
function loginError(key, ...args) {
  shownPinError = key; shownPinArgs = args;
  const el = $('pin-error');
  el.textContent = key ? t(key, ...args) : '';
  el.hidden = !key;
}

function showLogin(info = {}) {
  $('recipe').hidden = true;
  $('message').hidden = true;
  $('login').hidden = false;
  status('password', 'off');
  if (info.locked) loginError('locked');
  else if (info.expired) loginError('pinExpired');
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
  if (pin.length !== 6) { loginError('pinDigits'); return; }
  $('pin-go').disabled = true;
  try {
    const res = await fetch('/api/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, pin }),
    });
    const info = await res.json().catch(() => ({}));
    if (res.ok) {
      $('pin').value = ''; loginError('');
      if (typeof info.token === 'string') kept.set('token', info.token);
      if (!name) setName(randomName(), false); // new here: random name and animal
      await start(); return;
    }
    if (res.status === 401) {
      if (info.locked) loginError('locked'); else loginError('wrongPin', info.left);
    } else if (res.status === 410) loginError('pinExpired');
    else if (res.status === 429) loginError('locked');
    else if (res.status === 404) ended();
    else loginError('failed');
  } catch {
    loginError('offline');
  } finally {
    $('pin-go').disabled = false;
  }
});

start();
