// State of a shared shopping list. Same events as ShoppingShare.swift in orguys:
// list (everything), item (added, changed, ticked), remove, hello. Per item the event with the highest index wins,
// so it does not matter in which order they arrive here.

const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '');
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const MAX_ITEMS = 500;

export const emptyList = () => ({ ready: false, items: new Map(), rev: new Map(), people: [], ended: false });

function put(state, raw, index) {
  const id = str(raw?.id, 40).toUpperCase();
  const name = str(raw?.name, 120).trim();
  if (!UUID.test(id) || !name || index < (state.rev.get(id) ?? -1)) return;
  if (!state.items.has(id) && state.items.size >= MAX_ITEMS) return;
  state.rev.set(id, index);
  state.items.set(id, { id, name, emoji: str(raw.emoji, 8), cat: str(raw.cat, 60), note: str(raw.note, 80), done: raw.done === true });
}

export function applyList(state, e, index) {
  if (!e || typeof e !== 'object') return state;
  const by = str(e.by, 40).trim();
  if (e.t === 'hello') {
    const was = str(e.was, 40).trim();
    const i = state.people.indexOf(was);
    if (was && i >= 0) { if (state.people.includes(by)) state.people.splice(i, 1); else if (by) state.people[i] = by; }
  }
  if (by && !state.people.includes(by) && state.people.length < 20) state.people.push(by);
  if (e.t === 'list' && Array.isArray(e.items)) {
    for (const i of e.items.slice(0, MAX_ITEMS)) put(state, i, index);
    state.ready = true;
  } else if (e.t === 'item') put(state, e.item, index);
  else if (e.t === 'remove') {
    const id = str(e.id, 40).toUpperCase();
    if (index >= (state.rev.get(id) ?? -1)) { state.rev.set(id, index); state.items.delete(id); }
  }
  return state;
}

/** Open items by category in the order they first appear, then what is done. */
export function groups(state) {
  const open = new Map(); const done = [];
  for (const i of state.items.values()) {
    if (i.done) { done.push(i); continue; }
    const cat = i.cat || 'Neu';
    if (!open.has(cat)) open.set(cat, []);
    open.get(cat).push(i);
  }
  return { open: [...open], done };
}

/** "2 l Milch" → amount and product, like orguys does. */
export function splitAmount(text) {
  const t = text.trim();
  const m = /^(\d+(?:[.,]\d+)?)\s*(kg|g|ml|cl|l|EL|TL|Pck\.?|Packung(?:en)?|Dosen?|Gläser|Glas|Flaschen?|Bund|Becher|Tüten?|x|Stück)\s+(.+)$/i.exec(t);
  if (m) return { note: /^(x|stück)$/i.test(m[2]) ? `${m[1]}×` : `${m[1]} ${m[2]}`, name: m[3] };
  const n = /^(\d{1,3})\s+(\p{L}.*)$/u.exec(t);
  return n ? { note: `${n[1]}×`, name: n[2] } : { note: '', name: t };
}
