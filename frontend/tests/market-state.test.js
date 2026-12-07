import test from 'node:test';
import assert from 'node:assert/strict';
import {applyMarketFrame} from '../src/market-state.js';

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
