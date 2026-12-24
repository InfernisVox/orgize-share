// Amounts that stand inside a text ("Mit 1 EL Öl einreiben", note "16 g, geschält") for another number of
// servings. Only amounts of food change: times, temperatures, sizes ("2 cm große Würfel"), amounts per piece
// ("zu je 2 EL") and the size of a pack ("1 Dose (400 g)") stay as they are.
// Same rules as ServingText.swift in orguys, so change both. No lookbehind: iOS before 16.4 can't load it.
import { formatAmount } from './crypto.js';

const NUMBER = String.raw`\d{1,3}\.\d{3}(?!\d)|\d+[.,]\d+|\d+ ?[¼⅓½⅔¾]|\d+ \d\/\d|\d\/\d|\d+|[¼⅓½⅔¾]`;
const MEASURES = String.raw`kg|mg|g|ml|cl|dl|l|Liter|Gramm|Kilo|EL|TL|Esslöffel|Teelöffel|Msp\.?|Messerspitzen?|Prisen?`
  + '|tbsp|tsp|tablespoons?|teaspoons?|cups?|oz|lbs?|pinch(?:es)?';
const COUNTED = String.raw`Zehen?|Bund|Dosen?|Packung(?:en)?|Pck\.?|Päckchen|Becher|Gläser|Glas|Tassen?|Handvoll|Zweige?|Blatt|Blätter`
  + '|Scheiben?|Stück|Stangen?|Würfel|Tropfen|Spritzer|Schuss|cloves?|bunch(?:es)?|cans?|packs?|jars?|handfuls?|sprigs?|slices?|stalks?';
const PACKS = String.raw`Dosen?|Packung(?:en)?|Pck\.?|Becher|Gläser|Glas|Flaschen?|Tüten?|Beutel|cans?|packs?|jars?|bottles?`;
const ABOUT = String.raw`(?:(?:etwa|ca\.?|circa|rund|knapp|gut|about|around) ?)?`;

const AMOUNT = new RegExp(`(${NUMBER})(?:( ?(?:-|–|bis|to|oder|or) ?)(${NUMBER}))?( ?)(?:(${MEASURES})|(${COUNTED}))?(?![\\p{L}\\d/])`, 'gu');
const IN_WORD = /[\p{L}\d.,/–-]$/u;
const PER_PIECE = new RegExp(`(?:^|[^\\p{L}])(?:zu je|à|pro|per|jeweils|jedes|each|Schritten von|steps of) ?${ABOUT}$`, 'iu');
const PER_AFTER = /^ [\p{L}-]+ (?:pro|per|je|each|at a time)(?!\p{L}| ?\d)|^ (?:pro|per|each)(?!\p{L})/u;
const EACH = new RegExp(`(?:^|[^\\p{L}])je ?${ABOUT}$`, 'iu');
const LISTED = /^ [\p{L}-]+(?:,| (?:und|and|sowie) )/u;
const PACK_SIZE = new RegExp(`(?:^|[^\\p{L}])(?:${PACKS})(?: [\\p{L}-]+)? ?\\( ?(?:à )?${ABOUT}$`, 'iu');
const HOLDS = /^ (?:Fassungsvermögen|Inhalt|Volumen)/u;
const CUTS = new RegExp(`(?:^|[^\\p{L}])(?:in|into) ?${ABOUT}$`, 'iu');
const NO_COUNT_BEFORE = /(?:Type|Typ|Tipo|Nr\.?|Ø|Stufe|Größe|No\.?|x|×) ?$/u;
const NO_COUNT_AFTER = /^ ?(?:-|–|:|%|°|(?:cm|mm|m|x|×|Grad|Prozent|kcal|Std|Stunden?|Min|Minuten?|Sek|Sekunden?|Tage?n?|Wochen?|Monate?n?|Jahre?|hours?|min|minutes?|days?|weeks?)(?!\p{L}))/u;
const IS_PACK = new RegExp(`^(?:${PACKS})$`, 'u');

const PLURALS = [['Prise', 'Prisen'], ['Messerspitze', 'Messerspitzen'], ['Zehe', 'Zehen'], ['Dose', 'Dosen'], ['Packung', 'Packungen'],
  ['Glas', 'Gläser'], ['Tasse', 'Tassen'], ['Zweig', 'Zweige'], ['Blatt', 'Blätter'], ['Scheibe', 'Scheiben'], ['Stange', 'Stangen'],
  ['cup', 'cups'], ['pinch', 'pinches'], ['clove', 'cloves'], ['bunch', 'bunches'], ['can', 'cans'], ['pack', 'packs'],
  ['jar', 'jars'], ['handful', 'handfuls'], ['sprig', 'sprigs'], ['slice', 'slices'], ['stalk', 'stalks'],
  ['tablespoon', 'tablespoons'], ['teaspoon', 'teaspoons']];
function inflect(unit, from, to) {
  if (to > 1.001) return PLURALS.find(([one]) => one === unit)?.[1] ?? unit;
  return from > 1.001 ? PLURALS.find(([, many]) => many === unit)?.[0] ?? unit : unit;
}

const FRACTIONS = { '¼': 0.25, '⅓': 1 / 3, '½': 0.5, '⅔': 2 / 3, '¾': 0.75 };
function value(s) {
  const f = FRACTIONS[s.slice(-1)];
  if (f) return Number(s.slice(0, -1).trim() || 0) + f;
  if (s.includes('/')) {
    const parts = s.split(' ');
    const [a, b] = parts.pop().split('/').map(Number);
    return b > 0 ? Number(parts[0] || 0) + a / b : null;
  }
  if (/^\d{1,3}\.\d{3}$/.test(s)) return Number(s.replace('.', ''));
  return Number(s.replace(',', '.'));
}

function stem(w) {
  for (const x of ['en', 'es', 'er', 'n', 's', 'e']) if (w.length > 4 && w.endsWith(x)) return w.slice(0, -x.length);
  return w;
}

function changes(before, after, measured, counted, counts, note) {
  if (PER_PIECE.test(before) || PER_AFTER.test(after)) return false;
  if (EACH.test(before) && !LISTED.test(after)) return false; // "je 1 TL Salz und Pfeffer" means each of them
  if (PACK_SIZE.test(before) || HOLDS.test(after)) return false;
  if (measured) return true;
  const cuts = CUTS.test(before); // "in 4 Stücke schneiden"
  if (counted) return !cuts;
  if (note) return !cuts && !NO_COUNT_BEFORE.test(before) && !NO_COUNT_AFTER.test(after);
  if (cuts || !counts.length || !after.startsWith(' ')) return false;
  // "2 Eier", "3 große Zwiebeln": the number stands right before the ingredient, or one adjective before it.
  const next = after.split(/[^\p{L}-]+/u).filter(Boolean).slice(0, 2);
  if (!next.length) return false;
  const words = /^\p{Ll}/u.test(next[0]) ? next : [next[0]];
  return words.some((w) => counts.some((name) => stem(w.toLowerCase()) === stem((name.trim().split(' ').pop() || '').toLowerCase())));
}

/** `counts`: names of ingredients counted without a unit ("Eier"). `note`: a bare number is a count as well. */
export function scaleText(text, factor, { counts = [], note = false, lang = 'de' } = {}) {
  if (!(factor > 0) || Math.abs(factor - 1) <= 0.0001) return text;
  return text.replace(AMOUNT, (whole, a, sep, b, space, measure, count, at) => {
    const before = text.slice(0, at), after = text.slice(at + whole.length);
    if (IN_WORD.test(before) || !changes(before, after, !!measure, !!count, counts, note)) return whole;
    const x = value(a), y = b === undefined ? null : value(b);
    if (x === null || (b !== undefined && y === null)) return whole;
    const last = y ?? x;
    // A bare count in a note is a rough one ("1–2 feste"): whole numbers, not "1 ¼–2 ½".
    const show = (v) => formatAmount(note && !measure && !count && v * factor >= 1 ? Math.round(v * factor) : v * factor, lang);
    return show(x) + (y === null ? '' : sep + show(y)) + space
      + (measure || count ? inflect(measure || count, last, last * factor) : '');
  });
}

/** A note under an ingredient. For packs it names the size of one ("1 Dose Kokosmilch · 400 ml") and stays. */
export const scaleNote = (note, unit, factor, lang) => (unit && IS_PACK.test(unit) ? note : scaleText(note, factor, { note: true, lang }));

export const countedNames = (ingredients) => ingredients.filter((i) => i.amount !== null && !i.unit).map((i) => i.name);
