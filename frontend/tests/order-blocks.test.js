import test from 'node:test';
import assert from 'node:assert/strict';
import {findOrderBlocks, orderBlockChartData, orderBlockPlan, orderBlockSetup} from '../src/order-blocks.js';

const day = '2026-12-04';
function candle(i, open, high, low, close) {
  const start = Date.parse(day + 'T09:16:00Z');
  const t = new Date(start + i * 60_000).toISOString().replace('.000Z', '+05:30');
  return {t, kind:'minuteClose', open, high, low, close};
}
const baseline = Array.from({length: 45}, (_, i) => candle(i, 100, 100.5, 99.5, 100));
const origin = Array.from({length:5}, (_, i) => candle(45+i, 100.2, 100.4, 99.4, 99.9));
const breakout = Array.from({length:5}, (_, i) => candle(50+i, 100, 102.2, 99.8, 102));
const retest = candle(55, 100.3, 101, 100, 100.8);
const buy = [...baseline, ...origin, ...breakout, retest];
const mirror = c => ({...c, open:200-c.open, high:200-c.low, low:200-c.high, close:200-c.close});
const analyze = (candles, price, opts) => orderBlockSetup(findOrderBlocks(candles, day), {
  price, tradeMs:Date.parse(candles.at(-1).t), nowMs:Date.parse(candles.at(-1).t),
  feedStatus:'connected', ...opts,
});

test('a completed rejection confirms a bullish or bearish retest of the zone', () => {
  const pending = analyze(buy.slice(0,-1), 102);
  assert.equal(pending.status,'retest');
  const result = analyze(buy, 100.8);
  assert.equal(result.status,'confirmed');
  assert.equal(result.block.side,'buy');
  assert.deepEqual([result.block.low,result.block.high], [99.4,100.4]);
  assert.equal(result.block.retestAt,retest.t);
  const bearish = analyze(buy.map(mirror), 99.2);
  assert.equal(bearish.status,'confirmed');
  assert.equal(bearish.block.side,'sell');
});

test('five-minute zones require all five minutes and only appear at the structure close', () => {
  const duringBreakout = buy.slice(0, -2);
  assert.equal(findOrderBlocks(duringBreakout, day).blocks.length, 0);
  assert.equal(findOrderBlocks(duringBreakout, day).ready, false);
  const ready = findOrderBlocks(buy.slice(0,-1), day);
  assert.equal(ready.structureCandles.length, 11);
  assert.equal(ready.blocks[0].confirmedAt, breakout.at(-1).t);
  assert.equal(ready.blocks[0].retestAt, undefined);
  assert.equal(findOrderBlocks(buy.filter((_, i) => i !== 52), day).ready, false);
});

test('a recent quote within the entry band is required for a confirmed setup', () => {
  assert.equal(analyze(buy,101.6).status,'none');
  assert.equal(analyze(buy,100.2).status,'none');
  assert.equal(analyze(buy,99).status,'none');
  assert.equal(analyze(buy,100.8,{feedStatus:'closed'}).status,'closed');
  assert.equal(analyze(buy,100.8,{feedStatus:'stale'}).status,'delayed');
  assert.equal(analyze(buy,100.8,{tradeMs:Date.parse(retest.t)-1000}).status,'none');
  assert.equal(analyze(buy,100.8,{tradeMs:Date.parse(retest.t)+120000}).status,'delayed');
});

test('a weak rejection stays pending for both sides', () => {
  const weak = [...buy.slice(0, -1), candle(55, 100.3, 101.4, 100, 100.8)];
  assert.equal(analyze(weak, 100.8).status, 'retest');
  assert.equal(analyze(weak.map(mirror), 99.2).status, 'retest');
});

test('a close through the zone, a missing candle or an expired retest rules out confirmation', () => {
  const earlyClose = [...buy, candle(56,100,100,99,99.2)];
  assert.equal(findOrderBlocks(earlyClose, day).blocks.length, 1);
  const throughClose = [...earlyClose, ...[57,58,59].map(i => candle(i,99.3,100,99,99.2))];
  assert.equal(findOrderBlocks(throughClose, day).blocks.length, 0);
  assert.equal(analyze([...buy,candle(57,100,101,99.8,100.8)],100.8).status,'collecting');
  const followThrough = [56,57,58].map(i => candle(i,100.8,101,100.6,100.9));
  assert.equal(analyze([...buy,...followThrough],100.8).status,'none');
  assert.equal(analyze([...buy.slice(0,-1),{...retest,kind:'tick'}],100.8).status,'retest');
});

test('an earlier retest needs the latest candle after the publication grace period', () => {
  const retestMs = Date.parse(retest.t);
  const tradeMs = retestMs + 61_000;
  assert.equal(analyze(buy, 100.8, { tradeMs, nowMs:retestMs+62_000 }).status, 'confirmed');
  assert.equal(analyze(buy, 100.8, { tradeMs, nowMs:retestMs+63_000 }).status, 'delayed');
  const latest = candle(56, 100.8, 101, 100.6, 100.9);
  assert.equal(analyze([...buy, latest], 100.8, { tradeMs, nowMs:retestMs+63_000 }).status, 'confirmed');
});

test('chart levels use observed swing prices and completed candles on either side of a block', () => {
  const bars = [
    candle(0, 100, 102, 98, 100),
    candle(1, 100, 103, 97, 100),
    candle(2, 100, 107, 94, 100),
    candle(3, 100, 103, 98, 100),
    candle(4, 100, 102, 98, 100),
    candle(5, 100, 105, 97, 100),
    candle(6, 100, 102, 98, 100),
    candle(7, 100, 101, 98, 100),
    candle(8, 100, 102, 99, 101),
  ];
  const block = { side: 'buy', low: 99, high: 100, originAt: bars[8].t };
  const analysis = findOrderBlocks([...bars, { ...bars[8], kind: 'tick' }], day);
  const chart = orderBlockChartData(analysis.candles, block, 101);
  assert.equal(chart.visible.length, bars.length);
  assert.equal(chart.resistance, 105);
  assert.equal(chart.support, 97);
  assert.equal(chart.liquidity, 94);

  const bearish = findOrderBlocks(bars.map(mirror), day);
  const reflected = orderBlockChartData(bearish.candles, { ...block, side:'sell', low:100, high:101 }, 99);
  assert.equal(reflected.support, 95);
  assert.equal(reflected.resistance, 103);
  assert.equal(reflected.liquidity, 106);
});

test('chart keeps the visible block origin and falls back to the last candle close', () => {
  const start = Date.parse(`${day}T09:16:00+05:30`);
  const seed = candle(0, 100, 101, 99, 100);
  const candles = Array.from({length:60}, (_, i) => ({ ...seed, ms:start + i * 60_000 }));
  const block = { side:'buy', low:99, high:100, originAt:new Date(candles[5].ms).toISOString() };
  assert.equal(orderBlockChartData([], block), null);
  const chart = orderBlockChartData(candles, block, undefined);
  assert.equal(chart.visible[0].ms, candles[3].ms);
  assert.equal(chart.price, 100);
  assert.equal(chart.liquidity, null);
});

test('the forming candle updates chart bounds without setting completed-candle levels', () => {
  const analysis = findOrderBlocks(buy, day);
  const forming = candle(56, 101, 110, 95, 102);
  const completed = orderBlockChartData(analysis.candles, null, 102);
  const chart = orderBlockChartData(analysis.candles, null, 102, forming);
  assert.equal(chart.visible.at(-1).forming, true);
  assert.equal(chart.max, 110);
  assert.equal(chart.min, 95);
  assert.equal(chart.resistance, completed.resistance);
  assert.equal(chart.support, completed.support);
  assert.equal(orderBlockChartData([], null, 102, forming).visible.length, 1);
  const alreadyClosed = orderBlockChartData(analysis.candles, null, 102, retest);
  assert.equal(alreadyClosed.visible.length, completed.visible.length);
  assert.equal(alreadyClosed.visible.at(-1).forming, undefined);
});

test('trade plan uses the latest entry reference and reports each directional target separately', () => {
  const bars = [102,103,107,103,102,105,102,101,102].map(
    (high, i) => candle(i * 5, 100, high, 200-high, 100),
  );
  const analysis = findOrderBlocks(bars, day);
  const bullish = orderBlockPlan(analysis.candles, { side:'buy', low:99, high:100 }, 101);
  assert.equal(bullish.invalidation, 99);
  assert.equal(bullish.risk, 2);
  assert.deepEqual(bullish.targets, [
    { label:'R1', price:105, rewardRisk:2 },
    { label:'R2', price:107, rewardRisk:3 },
  ]);
  const bearish = orderBlockPlan(analysis.candles, { side:'sell', low:100, high:101 }, 99);
  assert.equal(bearish.invalidation, 101);
  assert.deepEqual(bearish.targets, [
    { label:'S1', price:95, rewardRisk:2 },
    { label:'S2', price:93, rewardRisk:3 },
  ]);
  assert.equal(orderBlockPlan(analysis.candles, null, 101), null);
  assert.deepEqual(orderBlockPlan(analysis.candles, { side:'buy', low:105, high:107 }, 107).targets, []);
});
