// The same examples as ServingTextTests in orguys: both must give the same amounts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scaleNote, scaleText } from '../public/amounts.js';

test('amounts inside a step follow the servings, everything else stays', () => {
  for (const [text, factor, expected] of [
    ['Mit 1 EL Öl und ⅓ TL Salz einreiben.', 2, 'Mit 2 EL Öl und ⅔ TL Salz einreiben.'],
    ['Mit 16g Zucker verrühren.', 2, 'Mit 32g Zucker verrühren.'],
    ['3–4 EL Milch, 1,5 kg Mehl und 1.000 ml Wasser', 2, '6–8 EL Milch, 3 kg Mehl und 2000 ml Wasser'],
    ['1 ½ TL Zimt und 1 1/2 Tassen Mehl', 2, '3 TL Zimt und 3 Tassen Mehl'],
    ['1 Prise Salz, 2 Zehen Knoblauch', 0.5, '½ Prise Salz, 1 Zehe Knoblauch'],
    ['1 Prise Salz', 3, '3 Prisen Salz'],
    ['Bei 200 °C 25 Minuten backen, in 2 cm große Würfel schneiden.', 2, 'Bei 200 °C 25 Minuten backen, in 2 cm große Würfel schneiden.'],
    ['In 1-cm-Würfel und in 4 Stücke schneiden.', 2, 'In 1-cm-Würfel und in 4 Stücke schneiden.'],
    ['12 Kekse zu je etwa 2 EL Teig abstechen.', 2, '12 Kekse zu je etwa 2 EL Teig abstechen.'],
    ['Je 1 TL Salz und Pfeffer zugeben.', 2, 'Je 2 TL Salz und Pfeffer zugeben.'],
    ['Jeweils 1 EL Füllung daraufgeben, 5 g pro Stück.', 2, 'Jeweils 1 EL Füllung daraufgeben, 5 g pro Stück.'],
    ['Wasser in Schritten von ½ TL zugeben.', 2, 'Wasser in Schritten von ½ TL zugeben.'],
    ['1 Dose (400 g) Tomaten zugeben.', 2, '2 Dosen (400 g) Tomaten zugeben.'],
    ['Vier Flaschen (à 700 ml Fassungsvermögen) bereitstellen.', 2, 'Vier Flaschen (à 700 ml Fassungsvermögen) bereitstellen.'],
    ['In 400 ml Wasser 15 Minuten kochen.', 1.5, 'In 600 ml Wasser 15 Minuten kochen.'],
    ['2 Eier und 3 große Zwiebeln, 4 Bleche', 2, '4 Eier und 6 große Zwiebeln, 4 Bleche'],
    ['Add 2 tbsp oil and 1 clove garlic.', 2, 'Add 4 tbsp oil and 2 cloves garlic.'],
  ]) {
    assert.equal(scaleText(text, factor, { counts: ['Eier', 'rote Zwiebel'] }), expected);
    assert.equal(scaleText(text, 1), text);
  }
  assert.equal(scaleText('Add 1 cup milk.', 1.6, { lang: 'en' }), 'Add 1.6 cups milk.');
});

test('notes under an ingredient', () => {
  for (const [note, unit, expected] of [
    ['Päckchen · 16 g, geschält', '', 'Päckchen · 32 g, geschält'],
    ['Salat · 1–2 feste, entkernt', '', 'Salat · 2–4 feste, entkernt'],
    ['fein gemahlen, etwa 3 Teebeutel', 'EL', 'fein gemahlen, etwa 6 Teebeutel'],
    ['Kekse · Type 405', 'g', 'Kekse · Type 405'],
    ['Päckchen · Ø 22 cm', '', 'Päckchen · Ø 22 cm'],
    ['frisch, in 2 cm Stücken', '', 'frisch, in 2 cm Stücken'],
    ['400 ml, gern auch 2', 'Dose', '400 ml, gern auch 2'],
    ['3 EL für die Sauce, 1 EL für den Tofu', 'EL', '6 EL für die Sauce, 2 EL für den Tofu'],
    ['mind. 70 % Kakao', 'g', 'mind. 70 % Kakao'],
  ]) assert.equal(scaleNote(note, unit, 2), expected);
  assert.equal(scaleNote('1–2 feste, 80 g Kerne', '', 1.25), '1–3 feste, 100 g Kerne');
});
