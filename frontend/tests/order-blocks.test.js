import test from 'node:test';
import assert from 'node:assert/strict';
import {findOrderBlocks, orderBlockSignal} from '../src/order-blocks.js';

const day = '2026-12-04';
function candle(i, open, high, low, close) {
  return {t: `${day}T09:${String(i+16).padStart(2,'0')}:00+05:30`, kind:'minuteClose', open, high, low, close};
}
const baseline = Array.from({length: 9}, (_, i) => candle(i, 100, 100.5, 99.5, 100));
const origin = candle(9, 100.2, 100.4, 99.4, 99.9);
const breakout = candle(10, 100, 102.2, 99.8, 102);
const retest = candle(11, 100.3, 101, 100, 100.8);
const buy = [...baseline, origin, breakout, retest];
const mirror = c => ({...c, open:200-c.open, high:200-c.low, low:200-c.high, close:200-c.close});
const analyze = (candles, price, opts) => orderBlockSignal(findOrderBlocks(candles, day), {
  price, tradeMs:Date.parse(candles.at(-1).t), nowMs:Date.parse(candles.at(-1).t),
  feedStatus:'connected', ...opts,
});

test('a completed rejection confirms a buy or sell from the opposite candle zone', () => {
  const pending = analyze(buy.slice(0,-1), 102);
  assert.equal(pending.action,'wait');
  assert.equal(pending.status,'retest');
  const result = analyze(buy, 100.8);
  assert.equal(result.action,'buy');
  assert.deepEqual([result.block.low,result.block.high], [99.4,100.4]);
  assert.equal(result.block.retestAt,retest.t);
  assert.equal(analyze(buy.map(mirror), 99.2).action,'sell');
});

test('signals wait when a quote is stale, price leaves the entry band, or the session closes', () => {
  assert.equal(analyze(buy,101.6).action,'wait');
  assert.equal(analyze(buy,100.2).action,'wait');
  assert.equal(analyze(buy,99).action,'wait');
  assert.equal(analyze(buy,100.8,{feedStatus:'closed'}).status,'closed');
  assert.equal(analyze(buy,100.8,{feedStatus:'stale'}).status,'delayed');
  assert.equal(analyze(buy,100.8,{tradeMs:Date.parse(retest.t)-1000}).action,'wait');
  assert.equal(analyze(buy,100.8,{tradeMs:Date.parse(retest.t)+120000}).action,'wait');
});

test('a close through the zone, a missing candle or an expired retest suppresses signals', () => {
  assert.equal(analyze([...buy,candle(12,100,100,99,99.2)],100.8).action,'wait');
  assert.equal(analyze([...buy,candle(13,100,101,99.8,100.8)],100.8).status,'collecting');
  const followThrough = [12,13,14].map(i => candle(i,100.8,101,100.6,100.9));
  assert.equal(analyze([...buy,...followThrough],100.8).action,'wait');
  assert.equal(analyze([...buy.slice(0,-1),{...retest,kind:'tick'}],100.8).action,'wait');
});

test('a pending latest candle suppresses an earlier signal after the publication grace period', () => {
  const retestMs = Date.parse(retest.t);
  const tradeMs = retestMs + 61_000;
  assert.equal(analyze(buy, 100.8, { tradeMs, nowMs:retestMs+62_000 }).action, 'buy');
  assert.equal(analyze(buy, 100.8, { tradeMs, nowMs:retestMs+63_000 }).status, 'delayed');
  const latest = candle(12, 100.8, 101, 100.6, 100.9);
  assert.equal(analyze([...buy, latest], 100.8, { tradeMs, nowMs:retestMs+63_000 }).action, 'buy');
});
