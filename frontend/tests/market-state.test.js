import test from 'node:test';
import assert from 'node:assert/strict';
import {applyMarketFrame, applyStockFrame} from '../src/market-state.js';

test('market patches preserve unchanged identities and handle mover reordering and removal', () => {
  const history = [{price:10,t:'2026-12-04T09:16:00+05:30'}];
  const a = {id:'a', price:11, history};
  const b = {id:'b', price:10};
  const c = {id:'c', price:12};
  const original = {type:'snapshot', data:{advances:[a,b], declines:[c], breadth:{Total:3}}};
  const updated = applyMarketFrame(original,{type:'delta',data:{
    rows:[{id:'a', price:9}], advances:['b'], declines:['a'], breadth:{Total:2},
  }});
  assert.equal(updated.data.advances[0],b);
  assert.equal(updated.data.declines[0].history,history);
  assert.equal(updated.data.declines[0].price,9);
  assert.equal(original.data.declines[0],c);
  assert.equal(applyMarketFrame(updated,{type:'delta',data:{}}).data,updated.data);
  assert.throws(() => applyMarketFrame(null,{type:'delta',data:{}}));
});
test('field patches update price and history on rows that move between groups', () => {
  const first = { t: 'first', price: 100 };
  const old = { id: 'A', symbol: 'ABC', price: 105, volume: 200, history: [first, { t: 'last', price: 105 }] };
  const before = { data: { advances: [old], declines: [] } };
  const change = { type: 'delta', data: {
    advances: [], declines: ['A'], rowPatches: [
      { id: 'A', fields: { price: 99 }, removed: ['volume'], historyTail: [1, [{ t: 'last', price: 99 }]] },
    ],
  } };
  const next = applyMarketFrame(before, change);
  assert.deepEqual(next.data.advances, []);
  assert.deepEqual(next.data.declines, [{ id: 'A', symbol: 'ABC', price: 99, history: [first, { t: 'last', price: 99 }] }]);
  assert.strictEqual(next.data.declines[0].history[0], first);
  assert.equal(before.data.advances[0].price, 105);
});

test('stock quotes update independently of depth and keep stable history on book-only frames', () => {
  const history = [{ t: '09:16', price: 100 }];
  const book = { status: 'updated', ageSeconds: 0 };
  const initial = { type: 'snapshot', status: 'connected', row: { id: 'A', price: 100, history }, book };
  const trade = { type: 'delta', status: 'connected', rowPatch: { id: 'A', fields: { price: 101 },
    historyTail: [1, [{ t: '09:17', price: 101 }]] } };
  const next = applyStockFrame(initial, trade);
  assert.equal(next.row.price, 101);
  assert.equal(next.row.history.at(-1).price, 101);
  assert.strictEqual(next.book, book);
  assert.strictEqual(initial.row.history, history);
  const age = applyStockFrame(next, { type: 'delta', status: 'connected', bookAgeSeconds: 2 });
  assert.strictEqual(age.row, next.row);
  assert.equal(age.book.ageSeconds, 2);
  assert.strictEqual(applyStockFrame(age, { type: 'delta', status: 'connected' }), age);
  assert.throws(() => applyStockFrame(null, trade));
  assert.throws(() => applyStockFrame({ ...initial, row: null }, trade));
});

test('network-only stocks can gain a quote or move into the ranked cards without duplicates', () => {
  const before = { data: { advances: [{ id: 'A', pct: 1, history: [] }], declines: [], otherStocks: [{ id: 'B' }] } };
  const result = applyMarketFrame(before, { type: 'delta', data: {
    advances: ['B'], otherStocks: ['A'], rowPatches: [
      { id: 'A', fields: { pct: 0 }, removed: ['history'] },
      { id: 'B', fields: { pct: 2, history: [{ price: 102 }] } },
    ],
  } });
  assert.deepEqual(result.data.advances, [{ id: 'B', pct: 2, history: [{ price: 102 }] }]);
  assert.deepEqual(result.data.otherStocks, [{ id: 'A', pct: 0 }]);
  assert.deepEqual(before.data.otherStocks, [{ id: 'B' }]);
});
