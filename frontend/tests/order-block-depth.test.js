import test from 'node:test';
import assert from 'node:assert/strict';
import { orderBlockDepth, trackOrderBlockWall } from '../src/order-block-depth.js';

const started = Date.parse('2026-12-07T10:00:00+05:30');
const bullish = { side: 'buy', low: 99, high: 100, originAt: '2026-12-07T09:55:00+05:30' };
const bearish = { side: 'sell', low: 100, high: 101, originAt: bullish.originAt };
const base = {
  status: 'updated', source: 'websocket', levels: 5, ageSeconds: .2, spread: .2,
  bids: [{price:99.9,quantity:900,orders:4},{price:99.8,quantity:100},{price:99.7,quantity:110}],
  asks: [{price:100.1,quantity:850,orders:2},{price:100.2,quantity:100},{price:100.3,quantity:110}],
};
const book = (ms = 0, overrides = {}) => ({ ...base, timestamp: new Date(started + ms).toISOString(), ...overrides });

test('supporting depth uses resting quantity near the zone and requires a fresh WebSocket book', () => {
  const bid = orderBlockDepth(book(), bullish, 100.1);
  assert.equal(bid.side, 'bid');
  assert.equal(bid.level.quantity, 900);
  assert.equal(bid.level.orders, 4);
  const ask = orderBlockDepth(book(), bearish, 99.9);
  assert.equal(ask.side, 'ask');
  assert.equal(ask.level.price, 100.1);
  assert.equal(orderBlockDepth(book(0, { source:'rest' }), bullish, 100).state, 'unavailable');
  assert.equal(orderBlockDepth(book(0, { ageSeconds:10 }), bullish, 100).state, 'unavailable');
  assert.equal(orderBlockDepth(book(0, { spread:null }), bullish, 100).state, 'unavailable');
  assert.equal(orderBlockDepth(book(), bullish, 102).state, 'waitingPrice');
});

test('a wall is persistent only across distinct snapshots and resets on removal or a depth switch', () => {
  const observe = (ms, overrides) => orderBlockDepth(book(ms, overrides), bullish, 100);
  const first = trackOrderBlockWall(null, observe(0));
  const heartbeat = trackOrderBlockWall(first, observe(0));
  assert.strictEqual(heartbeat, first);
  const second = trackOrderBlockWall(first, observe(1000));
  assert.equal(second.persistent, false);
  const third = trackOrderBlockWall(second, observe(3000));
  assert.equal(third.persistent, true);
  assert.equal(trackOrderBlockWall(third, observe(4000, { levels:20 })).count, 1);
  assert.equal(trackOrderBlockWall(third, observe(14000)).persistent, false);
  const removed = observe(4000, { bids:base.bids.map(level => ({ ...level, quantity:100 })) });
  assert.equal(removed.state, 'noWall');
  assert.equal(trackOrderBlockWall(third, removed), null);
});
