import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyList, emptyList, groups, splitAmount } from '../public/list.js';

const A = '11111111-1111-4111-8111-111111111111'; const B = '22222222-2222-4222-8222-222222222222';
const item = (id, name, more = {}) => ({ id, name, emoji: '🥛', cat: 'Kühlregal', note: '', done: false, ...more });

test('list, ticks, additions and removals', () => {
  const s = emptyList();
  applyList(s, { t: 'list', by: 'Jo', items: [item(A, 'Milch')] }, 0);
  applyList(s, { t: 'item', by: 'Bo', item: item(B, 'Brot', { cat: '' }) }, 1);
  assert.deepEqual(groups(s).open.map(([c, l]) => [c, l.length]), [['Kühlregal', 1], ['Neu', 1]]);
  applyList(s, { t: 'item', by: 'Bo', item: item(A, 'Milch', { done: true }) }, 2);
  assert.equal(groups(s).done[0].name, 'Milch');
  applyList(s, { t: 'remove', by: 'Bo', id: B }, 3);
  assert.equal(s.items.size, 1);
  assert.deepEqual(s.people, ['Jo', 'Bo']);
});

test('the latest event wins, whatever arrives first', () => {
  const s = emptyList();
  applyList(s, { t: 'list', by: '', items: [item(A, 'Milch')] }, 0);
  applyList(s, { t: 'item', by: '', item: item(A, 'Milch', { done: true }) }, 5);
  applyList(s, { t: 'item', by: '', item: item(A, 'Milch') }, 4);
  assert.equal(s.items.get(A).done, true);
  applyList(s, { t: 'remove', by: '', id: A }, 7);
  applyList(s, { t: 'item', by: '', item: item(A, 'Milch') }, 6);
  assert.equal(s.items.size, 0);
});

test('junk is ignored', () => {
  const s = emptyList();
  for (const e of [null, 5, { t: 'item' }, { t: 'item', item: { id: 'x', name: 'a' } }, { t: 'item', item: item(A, '  ') }, { t: 'list', items: 'no' }]) applyList(s, e, 1);
  assert.equal(s.items.size, 0);
});

test('amount and product', () => {
  assert.deepEqual(splitAmount('2 l Milch'), { note: '2 l', name: 'Milch' });
  assert.deepEqual(splitAmount('3 Zitronen'), { note: '3×', name: 'Zitronen' });
  assert.deepEqual(splitAmount('Brot'), { note: '', name: 'Brot' });
});
