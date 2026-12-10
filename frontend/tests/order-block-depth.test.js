import test from 'node:test';
import assert from 'node:assert/strict';
import { retestDepthLevel, trackRetestDepth } from '../src/order-block-depth.js';

const confirmedAt = '2026-12-10T09:35:00+05:30';
const breakout = Date.parse(confirmedAt);
const block = { side: 'buy', low: 99, high: 100, originAt: '2026-12-10T09:34:00+05:30', confirmedAt };
const level = (price, quantity) => ({ price, quantity });
const book = (offset = 0, extra = {}) => ({
  source: 'websocket', status: 'updated', levels: 20, ageSeconds: .2,
  timestamp: new Date(breakout + offset).toISOString(),
  bids: [level(99.95, 1000), level(99.90, 100), level(99.85, 120)],
  asks: [level(100.05, 1000), level(100.10, 100), level(100.15, 120)],
  ...extra,
});

test('depth corroboration requires a fresh coherent book and a large level inside the correct zone', () => {
  assert.equal(retestDepthLevel(book(), block, 100.05).side, 'bid');
  const bearish = { ...block, side: 'sell', low: 100, high: 101 };
  assert.equal(retestDepthLevel(book(), bearish, 99.95).side, 'ask');
  assert.equal(retestDepthLevel(book(), block, 101.5), null);
  assert.equal(retestDepthLevel(book(-1000), block, 100.05), null);
  assert.equal(retestDepthLevel(book(0, { ageSeconds: 5 }), block, 100.05), null);
  assert.equal(retestDepthLevel(book(0, { source: 'rest' }), block, 100.05), null);
  assert.equal(retestDepthLevel(book(0, { asks: [level(99.90, 200)] }), block, 100.05), null);
  assert.equal(retestDepthLevel(book(0, { asks: [level(102, 200)] }), block, 100.05), null);
  assert.equal(retestDepthLevel(book(0, { bids: [level(99.95, 100), level(99.9, 120), level(99.8, 100)] }), block, 100.05), null);
});

test('identical timestamps, flickering depth and long gaps cannot provide confirmation', () => {
  const observe = (offset, extra) => retestDepthLevel(book(offset, extra), block, 100.05);
  const first = trackRetestDepth(null, observe(0));
  assert.strictEqual(trackRetestDepth(first, observe(0)), first);
  const second = trackRetestDepth(first, observe(1500));
  assert.equal(second.persistent, false);
  assert.equal(trackRetestDepth(second, observe(2800)).persistent, false);
  const confirmed = trackRetestDepth(second, observe(3100));
  assert.equal(confirmed.persistent, true);
  assert.equal(trackRetestDepth(confirmed, null), null);
  assert.equal(trackRetestDepth(confirmed, observe(8200)).count, 1);
  assert.equal(trackRetestDepth(confirmed, observe(3100, { levels: 5 })).count, 1);
  const moved = [level(99.90, 1000), level(99.85, 100), level(99.80, 120)];
  assert.equal(trackRetestDepth(confirmed, observe(3200, { bids: moved })).count, 1);
});
