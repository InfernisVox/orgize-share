// End-to-end encryption and session state, shared by the web page and the tests.
// Blob format (same as CryptoKit's AES.GCM combined): base64url( 12-byte nonce | ciphertext | 16-byte tag ).

const subtle = globalThis.crypto.subtle;

export const b64u = {
  encode(bytes) {
    let s = '';
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(text) {
    const s = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  },
};

export async function importKey(text) {
  const raw = b64u.decode(text);
  if (raw.length !== 32) throw new Error('bad key');
  return subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(key, value) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(value));
  const sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
  const out = new Uint8Array(12 + sealed.length);
  out.set(iv); out.set(sealed, 12);
  return b64u.encode(out);
}

export async function open(key, blob) {
  const bytes = b64u.decode(blob);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(plain));
}

// ---- session state ----

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const MAX_TIMERS = 20;

export function emptyState() {
  return { recipe: null, servings: 0, done: [], doneBy: [], people: [], ended: false,
    timers: {}, stopped: new Set() }; // timers: id → { step, title, minutes, end (ms), by }
}

/** Applies one decrypted event. Unknown or malformed events are ignored. */
export function apply(state, e) {
  if (!e || typeof e !== 'object') return state;
  const by = str(e.by, 40).trim();
  const was = e.t === 'hello' ? str(e.was, 40).trim() : '';
  if (by && was && was !== by) {
    // Same person, new name (e.g. a new random name): rename instead of adding someone.
    const at = state.people.indexOf(was);
    if (at >= 0) {
      if (state.people.includes(by)) state.people.splice(at, 1);
      else state.people[at] = by;
    }
    state.doneBy = state.doneBy.map((n) => (n === was ? by : n));
    for (const tm of Object.values(state.timers)) if (tm.by === was) tm.by = by;
  }
  if (by && e.t !== 'leave' && !state.people.includes(by) && state.people.length < 20) state.people.push(by);
  switch (e.t) {
    case 'recipe': {
      if (state.recipe) break; // only the first recipe counts
      const r = e.recipe || {};
      const steps = Array.isArray(r.steps) ? r.steps.slice(0, 80).map((s) => str(s, 2000)) : [];
      const ingCount = Array.isArray(r.ingredients) ? Math.min(r.ingredients.length, 120) : 0;
      // Layout like in orguys (ingredients per step, short lines). Older orguys versions send only `steps`.
      const details = Array.isArray(r.stepDetails) ? r.stepDetails : [];
      const layout = steps.map((text, i) => {
        const d = details[i] && typeof details[i] === 'object' ? details[i] : {};
        const ings = Array.isArray(d.ings)
          ? [...new Set(d.ings.map(num).filter((n) => n !== null && Number.isInteger(n) && n >= 0 && n < ingCount))].slice(0, 30)
          : [];
        const lines = Array.isArray(d.lines) ? d.lines.slice(0, 20).map((l) => str(l, 600)).filter(Boolean) : [];
        const minutes = num(d.minutes);
        // A timer only where the recipe itself names a time ("20 Minuten backen"), not for estimates.
        const timer = num(d.timer);
        return {
          ings, lines: lines.length ? lines : [text],
          minutes: minutes !== null && minutes > 0 && minutes < 10000 ? Math.round(minutes) : null,
          timer: timer !== null && timer > 0 && timer <= 24 * 60 ? Math.round(timer) : null,
          passive: d.passive === true,
        };
      });
      state.recipe = {
        title: str(r.title, 200) || 'Rezept',
        servings: Math.max(1, Math.min(99, Math.round(num(r.servings) || 2))),
        minutes: num(r.minutes),
        ingredients: (Array.isArray(r.ingredients) ? r.ingredients.slice(0, 120) : []).map((i) => ({
          text: str(i?.text, 300), amount: num(i?.amount), unit: str(i?.unit, 30), name: str(i?.name, 200),
          note: str(i?.note, 200),
        })),
        steps,
        layout,
        hasLayout: details.length > 0,
        overview: overview(r.overview, ingCount),
        sections: sections(r.sections, steps.length),
        en: english(r.en, steps.length, ingCount, Array.isArray(r.overview) ? Math.min(r.overview.length, 120) : 0),
      };
      state.servings = state.recipe.servings;
      state.done = Array.isArray(e.done) ? steps.map((_, i) => e.done[i] === true) : steps.map(() => false);
      state.doneBy = steps.map(() => '');
      break;
    }
    case 'step': {
      const i = num(e.i);
      if (!state.recipe || i === null || i < 0 || i >= state.done.length) break;
      state.done[i] = e.done === true;
      state.doneBy[i] = e.done === true ? by : '';
      break;
    }
    case 'servings': {
      const n = num(e.n);
      if (n !== null && n >= 1 && n <= 99) state.servings = Math.round(n);
      break;
    }
    case 'timer': {
      // Sent once with the moment it ends; stopping or confirming it anywhere removes it everywhere,
      // and a stopped one never comes back (a start may arrive after its stop).
      const k = str(e.k, 41);
      if (!/^[A-Za-z0-9_-]{4,40}$/.test(k)) break;
      if (e.off === true) { delete state.timers[k]; state.stopped.add(k); break; }
      const end = num(e.end), minutes = num(e.min), step = num(e.i);
      if (end === null || Math.abs(end - Date.now()) > 25 * 3600_000 || state.stopped.has(k) || state.timers[k]) break;
      if (Object.keys(state.timers).length >= MAX_TIMERS) break;
      state.timers[k] = {
        step: step !== null && Number.isInteger(step) && step >= 0 && step < state.done.length ? step : null,
        title: str(e.title, 60).trim(), minutes: minutes !== null && minutes > 0 ? Math.min(minutes, 24 * 60) : 0, end, by,
      };
      break;
    }
    case 'leave': {
      // orguys removed someone (their access is revoked on the server); drop them from the list.
      const who = str(e.who, 40).trim();
      if (who) state.people = state.people.filter((n) => n !== who);
      break;
    }
    // There is deliberately no 'end' event: every participant holds the key and could forge one.
    // A session ends only when orguys deletes it on the server (the stream then says "gone").
    default:
      break;
  }
  return state;
}

/**
 * The ingredient list with each ingredient once, as orguys sends it: lines of ingredient indices plus what
 * they are for ("Päckchen, Glasur"). null from older orguys versions (then one line per ingredient).
 */
function overview(list, ingCount) {
  if (!Array.isArray(list)) return null;
  return list.slice(0, 120).map((o) => {
    const x = o && typeof o === 'object' ? o : {};
    const ings = Array.isArray(x.ings)
      ? [...new Set(x.ings.map(num).filter((n) => n !== null && Number.isInteger(n) && n >= 0 && n < ingCount))].slice(0, 30)
      : [];
    return { ings, note: str(x.note, 200), condiment: x.condiment === true };
  });
}

/** The parts of the method ("Päckchen", "Glasur"), in order: { title, start }. Older orguys versions send none. */
function sections(list, stepCount) {
  const out = [];
  for (const x of Array.isArray(list) ? list.slice(0, 40) : []) {
    const start = num(x?.start), title = str(x?.title, 80).trim();
    if (title && Number.isInteger(start) && start < stepCount && start > (out.length ? out[out.length - 1].start : -1)) out.push({ title, start });
  }
  return out;
}

/** Heading of the part step `i` belongs to, or null. */
export const sectionAt = (r, i) => r.sections.filter((s) => s.start <= i).pop() || null;

/** "Salat: Radicchio …" → "Radicchio …" below the heading "Salat". */
export function withoutHeading(text, title) {
  if (!title || !text.toLowerCase().startsWith(`${title.toLowerCase()}:`)) return text;
  const rest = text.slice(title.length + 1).trim();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : text;
}

/** The same for a note under an ingredient: "Salat · entkernt" → "entkernt". */
export function withoutPart(note, title) {
  const [head, ...rest] = note.split(' · ');
  return title && head.trim().toLowerCase() === title.toLowerCase() ? rest.join(' · ') : note;
}

/** The English version orguys can send along (same order as the German texts), or null. */
function english(en, stepCount, ingCount, overviewCount = 0) {
  if (!en || typeof en !== 'object') return null;
  const ings = Array.isArray(en.ingredients) ? en.ingredients : [];
  const steps = Array.isArray(en.steps) ? en.steps : [];
  const lines = Array.isArray(en.lines) ? en.lines : [];
  return {
    title: str(en.title, 200),
    ingredients: Array.from({ length: ingCount }, (_, k) => {
      const x = ings[k] && typeof ings[k] === 'object' ? ings[k] : {};
      return { text: str(x.text, 300), name: str(x.name, 200), note: str(x.note, 200),
        unit: typeof x.unit === 'string' ? x.unit.slice(0, 30) : null };
    }),
    steps: Array.from({ length: stepCount }, (_, i) => str(steps[i], 2000)),
    lines: Array.from({ length: stepCount }, (_, i) =>
      (Array.isArray(lines[i]) ? lines[i].slice(0, 20).map((l) => str(l, 600)).filter(Boolean) : [])),
    overview: Array.from({ length: overviewCount }, (_, i) => (Array.isArray(en.overview) ? str(en.overview[i], 200) : '')),
    sections: Array.isArray(en.sections) ? en.sections.slice(0, 40).map((x) => str(x, 80).trim()) : [],
  };
}

/**
 * The recipe as one person reads it: 'en' takes the English texts where orguys sent them
 * (each missing one stays German), anything else the recipe as it is. Amounts, layout and ticks are shared.
 */
export function inLanguage(r, lang) {
  if (!r || lang !== 'en' || !r.en) return r;
  const e = r.en;
  return {
    ...r,
    title: e.title || r.title,
    ingredients: r.ingredients.map((ing, k) => {
      const x = e.ingredients[k];
      return { ...ing, text: x.text || ing.text, name: x.name || ing.name, note: x.note || ing.note,
        unit: x.unit === null ? ing.unit : x.unit };
    }),
    steps: r.steps.map((s, i) => e.steps[i] || s),
    layout: r.layout.map((l, i) => ({ ...l, lines: e.lines[i].length ? e.lines[i] : e.steps[i] ? [e.steps[i]] : l.lines })),
    overview: r.overview && r.overview.map((o, i) => ({ ...o, note: e.overview?.[i] || o.note })),
    sections: r.sections.map((x, i) => ({ ...x, title: e.sections[i] || x.title })),
  };
}

/**
 * The ingredient list to show: each ingredient once with what it is for (from orguys' overview),
 * else one line per ingredient. `amounts` are summed per unit ("1 EL + 1 TL" stays two).
 */
export function ingredientTotals(r) {
  const lines = r.overview && r.overview.some((o) => o.ings.length)
    ? r.overview.filter((o) => o.ings.length)
    : r.ingredients.map((ing, k) => ({ ings: [k], note: ing.note, condiment: false }));
  return lines.map((o) => {
    const members = o.ings.map((k) => r.ingredients[k]);
    const amounts = [];
    for (const m of members) {
      if (m.amount === null) continue;
      const same = amounts.find((a) => a.unit.toLowerCase() === (m.unit || '').toLowerCase());
      if (same) same.amount += m.amount; else amounts.push({ amount: m.amount, unit: m.unit || '' });
    }
    return { name: members[0].name || members[0].text, text: members[0].text, amounts, note: o.note || '', condiment: o.condiment === true };
  });
}

/** "1 ½ TL Salz", "⅓ TL + 1 Prise Zimt", scaled from `base` to `servings` servings. */
export function totalLine(total, base, servings, lang = 'de') {
  if (!total.amounts.length || !base) return total.text || total.name;
  const amount = total.amounts
    .map((a) => [formatAmount((a.amount * servings) / base, lang), a.unit].filter(Boolean).join(' '))
    .join(' + ');
  return [amount, total.name].filter(Boolean).join(' ');
}

/** "½", "1 ¾", "250", "1,5" — the same as orguys (RecipeFormat.amount); "1.5" in English. */
export function formatAmount(a, lang = 'de') {
  const fractions = [[0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾']];
  const whole = Math.floor(a);
  const frac = a - whole;
  const f = fractions.find(([v]) => Math.abs(v - frac) < 0.04);
  if (f && a < 10) return whole > 0 ? `${whole} ${f[1]}` : f[1];
  if (a >= 10) return String(Math.round(a));
  const r = Math.round(a * 10) / 10;
  return Number.isInteger(r) ? String(r) : lang === 'en' ? r.toFixed(1) : r.toFixed(1).replace('.', ',');
}

/** Amount with unit scaled from the recipe's servings to `servings` ("200 g"), or '' without amount. */
export function scaledAmount(ing, base, servings, lang = 'de') {
  if (ing.amount === null || !base) return '';
  return [formatAmount((ing.amount * servings) / base, lang), ing.unit].filter(Boolean).join(' ');
}

/** "200 g Mehl" scaled from the recipe's servings to `servings`. */
export function ingredientLine(ing, base, servings, lang = 'de') {
  const amount = scaledAmount(ing, base, servings, lang);
  if (!amount) return ing.text || ing.name;
  return [amount, ing.name].filter(Boolean).join(' ');
}

/** "4:59" / "1:05:00" for a countdown. */
export function clock(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

/** The token's SHA-256 (base64url): lets orguys name this browser when removing someone. */
export async function tokenRef(token) {
  return b64u.encode(await subtle.digest('SHA-256', new TextEncoder().encode(token)));
}

/** "1 h 15 min" / "25 min". */
export function duration(m) { // same in German and English
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
}

// ---- names and animals (same tables as ShareAvatar in orguys) ----

const ANIMALS = ['🐸', '🐭', '🦊', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐵', '🐧', '🐙', '🦉', '🐢', '🦔', '🐰'];
export const CREATURES = [
  ['Fuchs', '🦊', 'm'], ['Panda', '🐼', 'm'], ['Koala', '🐨', 'm'], ['Tiger', '🐯', 'm'], ['Löwe', '🦁', 'm'],
  ['Frosch', '🐸', 'm'], ['Maus', '🐭', 'f'], ['Kuh', '🐮', 'f'], ['Schwein', '🐷', 'n'], ['Affe', '🐵', 'm'],
  ['Pinguin', '🐧', 'm'], ['Oktopus', '🐙', 'm'], ['Eule', '🦉', 'f'], ['Schildkröte', '🐢', 'f'], ['Igel', '🦔', 'm'],
  ['Hase', '🐰', 'm'], ['Bär', '🐻', 'm'], ['Otter', '🦦', 'm'], ['Waschbär', '🦝', 'm'], ['Faultier', '🦥', 'n'],
  ['Einhorn', '🦄', 'n'], ['Biene', '🐝', 'f'], ['Wal', '🐳', 'm'], ['Flamingo', '🦩', 'm'],
];
const ADJECTIVES = ['Flink', 'Mutig', 'Fröhlich', 'Schlau', 'Wild', 'Sanft', 'Hungrig', 'Kühn', 'Munter',
  'Gemütlich', 'Frech', 'Tapfer', 'Neugierig', 'Flauschig', 'Eifrig', 'Verschmitzt'];

const pick = (list) => list[globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % list.length];

/** "Flinker Fuchs", "Hungrige Maus", "Gemütliches Faultier"; avoids names in `taken`. */
export function randomName(taken = []) {
  for (let i = 0; i < 40; i++) {
    const [animal, , g] = pick(CREATURES);
    const name = `${pick(ADJECTIVES)}${g === 'm' ? 'er' : g === 'f' ? 'e' : 'es'} ${animal}`;
    if (!taken.includes(name)) return name;
  }
  return `Koch ${10 + (globalThis.crypto.getRandomValues(new Uint8Array(1))[0] % 90)}`;
}

/** The animal of a random name, else one derived from the name (FNV-1a, as in orguys). */
export function avatar(name) {
  const last = (name.split(' ').pop() || '').toLowerCase();
  const c = CREATURES.find(([a]) => a.toLowerCase() === last);
  if (c) return c[1];
  let h = 2166136261;
  for (const b of new TextEncoder().encode(name.toLowerCase())) h = Math.imul(h ^ b, 16777619) >>> 0;
  return ANIMALS[h % ANIMALS.length];
}
