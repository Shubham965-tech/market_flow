import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeChartOrderBlocks, expectedCandleClose, findOrderBlocks, formingOrderBlockCandle, orderBlockChartData,
  orderBlockPlan, orderBlockSetup,
} from '../src/order-blocks.js';

const day = '2026-12-04';
const start = Date.parse(day + 'T09:15:00Z');
const prices = [
  [100, 102, 98, 101], [101, 109, 100, 104], [104, 106, 99, 103],
  [103, 108.8, 100, 104], [104, 104.5, 100, 101], [101, 103, 99, 102],
  [102, 104, 100, 103], [103, 103.5, 100, 101], [101, 108.7, 100.5, 108.6],
];
const retest = [106, 107, 103, 104];

function minutes(groups) {
  return groups.flatMap(([open, high, low, close], index) => Array.from({length:5}, (_, minute) => ({
    t: new Date(start + (index * 5 + minute + 1) * 60_000).toISOString().replace('.000Z', '+05:30'),
    kind: 'minuteClose', open, high, low, close, volume: index === 7 ? 200 : 100,
  })));
}

function setup(analysis, price, options = {}) {
  return orderBlockSetup(analysis, { price, tradeMs:analysis.latestMs, nowMs:analysis.latestMs,
    feedStatus:'connected', ...options });
}

const reflect = ([open, high, low, close]) => [200-open, 200-low, 200-high, 200-close];

test('a finished five-minute breakout creates the full opposite candle zone in both directions', () => {
  const history = minutes(prices);
  const early = findOrderBlocks(history.slice(0, -1), day);
  assert.equal(early.blocks.length, 0);
  const analysis = findOrderBlocks(history, day);
  assert.equal(analysis.candles.length, prices.length);
  const [zone] = analysis.blocks;
  assert.deepEqual([zone.side, zone.low, zone.high, zone.confirmedAt], ['buy', 100, 103.5, history.at(-1).t]);
  assert.equal(zone.originAt, history[39].t);
  assert.equal(zone.originVolume, 1000);
  assert.equal(zone.relativeVolume, 2);
  assert.equal(zone.displacement, 'Range expansion');
  assert.equal(setup(analysis, 108.6).status, 'away');
  assert.equal(setup(analysis, 99.9).status, 'testing');

  const bearish = findOrderBlocks(minutes(prices.map(reflect)), day);
  assert.deepEqual(bearish.blocks.map(block => [block.side, block.low, block.high]), [['sell', 96.5, 100]]);
});

test('wicks and weak closes cannot create zones, but a fair value gap can validate a short displacement', () => {
  const base = prices.slice(0, -1);
  const wick = findOrderBlocks(minutes([...base, [101, 109, 100.5, 103.8]]), day);
  assert.equal(wick.blocks.length, 0);
  const weak = findOrderBlocks(minutes([...base, [104, 105.5, 100.5, 105]]), day);
  assert.equal(weak.blocks.length, 0);
  const gap = findOrderBlocks(minutes([...base.slice(0, -2), [103, 104, 100, 101],
    [101, 103.5, 100, 102], [104.5, 105.5, 104.25, 105]]), day);
  assert.equal(gap.blocks[0].displacement, 'Fair value gap');
});

test('a completed five-minute retest can hold a wick through the far edge; a close through invalidates it', () => {
  const hold = [106, 107, 99, 104];
  const broken = [106, 107, 99, 99.5];
  for (const mirrored of [false, true]) {
    const direction = group => mirrored ? reflect(group) : group;
    const history = minutes([...prices, hold].map(direction));
    const pending = findOrderBlocks(history.slice(0, -1), day);
    const near = mirrored ? 96 : 104;
    const match = block => block.side === (mirrored ? 'sell' : 'buy');
    assert.equal(pending.blocks.find(match).retestAt, undefined);
    const confirmed = findOrderBlocks(history, day);
    assert.equal(setup(confirmed, near).status, 'confirmed');
    assert.equal(confirmed.blocks.find(match).retestAt, history.at(-1).t);
    const breached = minutes([...prices, broken].map(direction));
    assert.ok(findOrderBlocks(breached.slice(0, -1), day).blocks.some(match));
    assert.equal(findOrderBlocks(breached, day).blocks.some(match), false);
  }
});

test('a missing minute cannot form a structure candle or keep an unverified zone active', () => {
  const history = minutes([...prices, retest, retest]);
  history.splice(46, 1);
  const analysis = findOrderBlocks(history, day);
  assert.equal(analysis.candles.length, 10);
  assert.equal(analysis.blocks.length, 0);
  assert.equal(analysis.ready, false);
});

test('stale quotes or missing five-minute closes suppress the live setup', () => {
  const analysis = findOrderBlocks(minutes([...prices, retest]), day);
  assert.equal(setup(analysis, 104, {feedStatus:'closed'}).status, 'closed');
  assert.equal(setup(analysis, 104, {tradeMs:analysis.latestMs - 120_000}).status, 'delayed');
  assert.equal(setup(analysis, 104, {nowMs:analysis.latestMs + 63_000, tradeMs:analysis.latestMs + 60_000}).status, 'confirmed');
  assert.equal(setup(analysis, 104, {nowMs:analysis.latestMs + 303_000, tradeMs:analysis.latestMs + 300_000}).status, 'delayed');
  assert.equal(expectedCandleClose(analysis.latestMs + 62_999), analysis.latestMs);
});

test('setup levels use unbroken swings and reprice the entry only while the quote is near', () => {
  const analysis = findOrderBlocks(minutes([...prices, retest]), day);
  const block = setup(analysis, 104).block;
  const live = orderBlockPlan(analysis, block, 104);
  assert.deepEqual(live.targets.map(target => [target.label, target.price]), [['R1',108.7],['R2',108.8]]);
  assert.equal(live.atQuote, true);
  assert.equal(live.targets[1].rewardRisk.toFixed(2), '1.20');
  const away = orderBlockPlan(analysis, block, 115);
  assert.equal(away.atQuote, false);
  assert.equal(away.entry, 103.5);
  assert.deepEqual(away.targets, []);
  const taken = findOrderBlocks(minutes([...prices, retest, [105, 110.5, 104, 110]]), day);
  assert.deepEqual(orderBlockPlan(taken, taken.blocks[0], 110).targets, []);
});

test('live forming candle combines known minutes and a trade-driven minute, without qualifying zones', () => {
  const history = minutes(prices);
  const analysis = findOrderBlocks(history.slice(0,-2), day);
  const {t} = history.at(-2);
  const now = Date.parse(t) - 1000;
  const forming = formingOrderBlockCandle(analysis, {t,open:100,high:120,low:98,close:119}, now);
  assert.equal(forming.high, 120);
  assert.equal(forming.volume, null);
  assert.equal(forming.ms, Date.parse(history.at(-1).t));
  const chart = orderBlockChartData(analysis, 119, forming);
  assert.equal(chart.visible.at(-1).forming, true);
  assert.equal(chart.max, 120);
  assert.equal(analysis.blocks.length, 0);
  assert.equal(formingOrderBlockCandle(analysis, {t}, now + 1000), null);
  const gapped = findOrderBlocks(history.slice(0,-2).filter((_,index) => index !== history.length - 4), day);
  assert.equal(formingOrderBlockCandle(gapped, {t}, now), null);
});

test('the chart keeps the full NSE session and leaves missing intervals empty', () => {
  const session = minutes(Array.from({length:75}, () => [100, 102, 99, 101]));
  const early = orderBlockChartData(findOrderBlocks(session.slice(0, 25), day), 101);
  const everyBar = orderBlockChartData(findOrderBlocks(session, day), 101);
  assert.equal(early.visible.length, 5);
  assert.equal(everyBar.visible.length, 75);
  assert.equal(early.sessionStart, Date.parse(day + 'T09:15:00+05:30'));
  assert.equal(early.sessionEnd, Date.parse(day + 'T15:30:00+05:30'));
  assert.equal(early.sessionStart, everyBar.sessionStart);
  assert.equal(early.sessionEnd, everyBar.sessionEnd);
  const gapped = session.filter((_, index) => index !== 21);
  const chart = orderBlockChartData(findOrderBlocks(gapped, day), 101);
  assert.equal(chart.visible.length, 74);
  assert.equal(chart.visible[0].t, session[4].t);
  assert.equal(chart.visible.at(-1).t, session.at(-1).t);
});

test('the chart includes bullish and bearish zones from different origins at the same time', () => {
  const groups = [...prices,
    [108.6,112,108,111], [111,111.5,107,107.8], [107.8,109,106,108], [109,117,108.5,116],
    [116,118,115,117], [117,117.5,114,115], [115,116.5,114.5,116.25], [116.25,116.5,109,109.5],
  ];
  const chart = orderBlockChartData(findOrderBlocks(minutes(groups), day), 109.5);
  assert.deepEqual(chart.blocks.map(({side,low,high}) => [side,low,high]),
    [['buy',100,103.5], ['sell',114.5,116.5]]);
  assert.ok(Date.parse(chart.blocks[0].originAt) < Date.parse(chart.blocks[1].originAt));
  assert.equal(chart.support, 106);
  assert.equal(chart.resistance, 118);
});

test('native 15-minute, hourly and daily bars produce zones only after their own close', () => {
  const friday = Date.parse('2026-12-04T09:15:00+05:30') / 1000;
  const monday = Date.parse('2026-12-07T09:15:00+05:30') / 1000;
  const makeBars = (groups, times) => groups.map(([open, high, low, close], index) =>
    ({ time: times[index], open, high, low, close, volume: 100 }));
  const daily = [
    '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07',
    '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11',
  ].map(day => Date.parse(`${day}T00:00:00+05:30`) / 1000);
  const cases = [
    ['15m', prices.map((_, index) => friday + index * 900), 900],
    ['1H', prices.map((_, index) => index < 7 ? friday + index * 3600 : monday + (index - 7) * 3600), 3600],
    ['1D', daily, 55_800],
  ];
  for (const [interval, times, length] of cases) {
    const bars = makeBars(prices, times);
    const close = (times.at(-1) + length) * 1000;
    assert.equal(analyzeChartOrderBlocks(bars, interval, close - 1).blocks.length, 0);
    const result = analyzeChartOrderBlocks(bars, interval, close);
    assert.deepEqual(result.blocks.map(block => [block.side, block.low, block.high]), [['buy', 100, 103.5]]);
    assert.equal(result.latestMs, close);
    assert.equal(Date.parse(result.blocks[0].originAt), times[7] * 1000);
    assert.equal(Date.parse(result.blocks[0].confirmedAt), close);
    assert.deepEqual(analyzeChartOrderBlocks(makeBars(prices.map(reflect), times), interval, close)
      .blocks.map(block => [block.side, block.low, block.high]), [['sell', 96.5, 100]]);
  }
});

test('a missing intraday bar resets structure and a partial closing hour is complete at market close', () => {
  const friday = Date.parse('2026-12-04T09:15:00+05:30');
  const bars = prices.map(([open, high, low, close], index) =>
    ({ time: (friday + index * 900_000) / 1000, open, high, low, close }));
  bars.splice(4, 1);
  assert.equal(analyzeChartOrderBlocks(bars, '15m', friday + 9 * 900_000).blocks.length, 0);
  const lastHour = bars.map((bar, index) => ({ ...bar, time: friday / 1000 + index * 3600 })).slice(0, 7);
  const close = Date.parse('2026-12-04T15:30:00+05:30');
  assert.equal(analyzeChartOrderBlocks(lastHour, '1H', close - 1).candles.length, 6);
  assert.equal(analyzeChartOrderBlocks(lastHour, '1H', close).latestMs, close);
});
