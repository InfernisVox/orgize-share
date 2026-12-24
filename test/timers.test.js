import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, emptyState, inLanguage, MAX_TIMERS, sectionAt, withoutHeading, withoutPart } from '../public/crypto.js';

const recipe = (extra = {}) => apply(emptyState(), { t: 'recipe', by: 'Mac', recipe: { title: 'T', servings: 2, ingredients: [], steps: ['a', 'b', 'c'], ...extra } });
const soon = () => Date.now() + 60_000;

test('several timers at once; stopping one anywhere removes just that one', () => {
  const s = recipe();
  apply(s, { t: 'timer', k: 'step-1', i: 1, end: soon(), min: 1, by: 'Igel' });
  apply(s, { t: 'timer', k: 'nudeln', title: ' Nudeln ', end: soon(), min: 9, by: 'Mac' });
  assert.deepEqual(Object.keys(s.timers), ['step-1', 'nudeln']);
  assert.equal(s.timers['step-1'].step, 1);
  assert.deepEqual([s.timers.nudeln.step, s.timers.nudeln.title, s.timers.nudeln.by], [null, 'Nudeln', 'Mac']);
  apply(s, { t: 'timer', k: 'step-1', off: true, by: 'Mac' });
  assert.deepEqual(Object.keys(s.timers), ['nudeln']);
  // A start that arrives late does not bring it back.
  apply(s, { t: 'timer', k: 'step-1', i: 1, end: soon(), min: 1, by: 'Igel' });
  assert.deepEqual(Object.keys(s.timers), ['nudeln']);
});

test('malformed or excessive timers are ignored', () => {
  const s = recipe();
  for (const e of [{ k: 'x' }, { k: '__proto__ x', end: soon() }, { k: 'none' }, { k: 'later', end: Date.now() + 90 * 3600_000 }, { k: 'text', end: 'bald' }]) apply(s, { t: 'timer', by: 'X', ...e });
  assert.deepEqual(Object.keys(s.timers), []);
  apply(s, { t: 'timer', k: 'step-9', i: 9, end: soon(), by: 'X' });
  assert.equal(s.timers['step-9'].step, null);
  for (let i = 0; i < 40; i++) apply(s, { t: 'timer', k: `timer-${i}`, end: soon(), by: 'X' });
  assert.equal(Object.keys(s.timers).length, MAX_TIMERS);
});

test('parts of the method, also in English', () => {
  const s = recipe({ sections: [{ title: 'Glasur', start: 0 }, { title: 'Salat', start: 2 }, { title: 'x', start: 1 }, { title: 'y', start: 7 }, null],
    en: { title: 'T', ingredients: [], steps: [], sections: ['Glaze'] } });
  assert.deepEqual(s.recipe.sections, [{ title: 'Glasur', start: 0 }, { title: 'Salat', start: 2 }]);
  assert.equal(sectionAt(s.recipe, 1).title, 'Glasur');
  assert.deepEqual(inLanguage(s.recipe, 'en').sections.map((x) => x.title), ['Glaze', 'Salat']);
  assert.equal(withoutHeading('Salat: radicchio schneiden', 'Salat'), 'Radicchio schneiden');
  assert.equal(withoutPart('Salat · 80 g Kerne', 'Salat'), '80 g Kerne');
  assert.equal(withoutPart('Salat', 'Salat'), '');
  assert.equal(withoutPart('zimmerwarm', 'Salat'), 'zimmerwarm');
  assert.deepEqual(recipe().recipe.sections, []); // older orguys versions
});
