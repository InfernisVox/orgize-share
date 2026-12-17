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

export function emptyState() {
  return { recipe: null, servings: 0, done: [], doneBy: [], people: [], ended: false };
}

/** Applies one decrypted event. Unknown or malformed events are ignored. */
export function apply(state, e) {
  if (!e || typeof e !== 'object') return state;
  const by = str(e.by, 40).trim();
  if (by && !state.people.includes(by) && state.people.length < 20) state.people.push(by);
  switch (e.t) {
    case 'recipe': {
      if (state.recipe) break; // only the first recipe counts
      const r = e.recipe || {};
      const steps = Array.isArray(r.steps) ? r.steps.slice(0, 80).map((s) => str(s, 2000)) : [];
      state.recipe = {
        title: str(r.title, 200) || 'Rezept',
        servings: Math.max(1, Math.min(99, Math.round(num(r.servings) || 2))),
        minutes: num(r.minutes),
        ingredients: (Array.isArray(r.ingredients) ? r.ingredients.slice(0, 120) : []).map((i) => ({
          text: str(i?.text, 300), amount: num(i?.amount), unit: str(i?.unit, 30), name: str(i?.name, 200),
        })),
        steps,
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
    // There is deliberately no 'end' event: every participant holds the key and could forge one.
    // A session ends only when Orgize deletes it on the server (the stream then says "gone").
    default:
      break;
  }
  return state;
}

/** "200 g Mehl" scaled from the recipe's servings to `servings`. */
export function ingredientLine(ing, base, servings) {
  if (ing.amount === null || !base) return ing.text || ing.name;
  const v = (ing.amount * servings) / base;
  const rounded = v >= 10 ? Math.round(v) : Math.round(v * 4) / 4;
  const amount = String(rounded).replace('.', ',');
  return [amount, ing.unit, ing.name].filter(Boolean).join(' ');
}

// ---- names and animals (same tables as ShareAvatar in Orgize) ----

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

/** The animal of a random name, else one derived from the name (FNV-1a, as in Orgize). */
export function avatar(name) {
  const last = (name.split(' ').pop() || '').toLowerCase();
  const c = CREATURES.find(([a]) => a.toLowerCase() === last);
  if (c) return c[1];
  let h = 2166136261;
  for (const b of new TextEncoder().encode(name.toLowerCase())) h = Math.imul(h ^ b, 16777619) >>> 0;
  return ANIMALS[h % ANIMALS.length];
}
