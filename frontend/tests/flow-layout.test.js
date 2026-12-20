import test from 'node:test';
import assert from 'node:assert/strict';
import { FLOW_ORIGIN_X, FLOW_ORIGIN_Y, FLOW_SIGNAL_PHASES, flowCurveY, flowRankLabel, flowSignalPhases, layoutFlow, nearestFlowCurve, rankFlowStocks } from '../src/flow-layout.js';

test('signals cover 70% of displayed stocks and keep their phases when rankings change', () => {
  const curves = Array.from({ length: 500 }, (_, id) => ({ row: { id } }));
  const phases = flowSignalPhases(curves);
  assert.equal(phases.size, 350);
  assert.equal(new Set(phases.values()).size, FLOW_SIGNAL_PHASES);
  assert.deepEqual(flowSignalPhases([...curves].reverse()), phases);
  assert.equal(flowSignalPhases(curves.slice(0, 37)).size, 26);
  assert.equal(flowSignalPhases([]).size, 0);
});

test('the full network ranks both directions and omits unchanged stocks and retains unquoted and missing-metric stocks', () => {
  const stocks = Array.from({ length: 500 }, (_, index) => ({
    id: index,
    symbol: `STOCK${String(index).padStart(3, '0')}`,
    pct: index === 499 ? undefined : index < 200 ? index + 1 : index < 400 ? 199 - index : 0,
    volume: index === 199 || index === 0 ? undefined : 500 - index,
  }));
  const ranked = rankFlowStocks(stocks, 'pct');
  assert.equal(flowRankLabel(ranked.up[0]), 'Bullish #1');
  assert.equal(ranked.up[0].row.id, 199);
  assert.equal(ranked.down[0].row.id, 399);
  assert.deepEqual(ranked.pending.map(entry => entry.side), ['pending']);
  const byVolume = rankFlowStocks(stocks, 'volume');
  assert.equal(byVolume.up[0].row.id, 1);
  assert.equal(flowRankLabel(byVolume.up.at(-1)), 'Bullish · Unranked');

  const curves = layoutFlow(ranked);
  assert.equal(new Set(curves.map(entry => entry.row.id)).size, 401);
  assert.equal(curves.length, 401);
  for (const curve of curves) {
    assert.strictEqual(nearestFlowCurve(curves, 380, curve.y, .1), curve);
    for (const x of [20, 126, 231, 340, 373.9]) {
      assert.strictEqual(nearestFlowCurve(curves, x, flowCurveY(curve, x), .1, curve.row.id), curve);
    }
  }
  assert.equal(nearestFlowCurve(curves, 380, 0, 7), null);
});

test('bullish and bearish curves share an origin and weave only within their own side', () => {
  const stocks = Array.from({ length: 40 }, (_, i) => ({ id: i, symbol: `STOCK${i}`, pct: i < 20 ? i + 1 : -i }));
  const groups = rankFlowStocks(stocks, 'pct');
  const cache = new Map();
  const curves = layoutFlow(groups, cache);
  for (const curve of curves) {
    assert.equal(flowCurveY(curve, FLOW_ORIGIN_X), FLOW_ORIGIN_Y);
    for (const segment of curve.segments) {
      for (const y of [segment.a, segment.b, segment.c, segment.d]) {
        assert.ok(curve.side === 'up' ? y <= FLOW_ORIGIN_Y : y >= FLOW_ORIGIN_Y);
      }
    }
    assert.ok(curve.side === 'up' ? flowCurveY(curve, 120) < FLOW_ORIGIN_Y : flowCurveY(curve, 120) > FLOW_ORIGIN_Y);
  }
  assert.equal(nearestFlowCurve(curves, FLOW_ORIGIN_X, FLOW_ORIGIN_Y, 8), null);
  for (const side of ['up', 'down']) {
    const fan = curves.filter(curve => curve.side === side);
    assert.ok(fan.some((upper, i) => fan.slice(i + 1).some(lower =>
      flowCurveY(upper, 120) > flowCurveY(lower, 120))));
  }
  const repeated = layoutFlow(groups, cache);
  for (const [i, curve] of curves.entries()) {
    assert.equal(curve.segments, repeated[i].segments);
    if (i) assert.ok(curve.y > curves[i - 1].y);
  }
  const first = curves[0];
  const duplicate = { ...first, row: { id: 505 } };
  assert.strictEqual(nearestFlowCurve([first, duplicate], 126, flowCurveY(first, 126), .1, 505), duplicate);
});

test('a full network fills the center while its outer edges rise and fall', () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    id: `stock-${i}`, symbol: `STOCK${i}`, pct: (i % 2 ? 1 : -1) * (500 - i),
  }));
  const curves = layoutFlow(rankFlowStocks(rows, 'pct'));
  const up = curves.filter(curve => curve.side === 'up');
  const down = curves.filter(curve => curve.side === 'down');

  for (const x of [48, 95, 150, 220, 290, 340, 383]) {
    const upperCenter = Math.max(...up.map(curve => flowCurveY(curve, x)));
    const lowerCenter = Math.min(...down.map(curve => flowCurveY(curve, x)));
    assert.ok(lowerCenter - upperCenter < 5);
  }

  const outerUp = x => Math.min(...up.map(curve => flowCurveY(curve, x)));
  const outerDown = x => Math.max(...down.map(curve => flowCurveY(curve, x)));
  assert.ok(outerUp(150) + 10 < outerUp(180));
  assert.ok(outerUp(245) + 10 < outerUp(270));
  assert.ok(outerDown(200) - 10 > outerDown(220));
});

test('displacement uses signed opening moves and ranks by the rounded score', () => {
  const stock = (symbol, fromOpen, displacement, pct) => ({ id: symbol, symbol, fromOpen, displacement, pct });
  const rows = [
    stock('BSE', 8.5, 1.55, 7), stock('LUPIN', 3.5, 2.50, -1),
    stock('BANKBARODA', 3.8, 2.11, 0), stock('CUB', 7.2, 1.80, 14), stock('HAL', 2.3, 1.15, 4),
    stock('NIFTYBEAR', -5, -3.20, 13), stock('FIRSTBEAR', -4, -4.10, -2), stock('FLATOPEN', 0, 0, 1),
    stock('NOOPEN', undefined, undefined, 7),
  ];
  const groups = rankFlowStocks(rows, 'displacement');
  assert.deepEqual(groups.up.map(entry => entry.row.symbol), ['LUPIN', 'BANKBARODA', 'CUB', 'BSE', 'HAL']);
  assert.deepEqual(groups.down.map(entry => entry.row.symbol), ['FIRSTBEAR', 'NIFTYBEAR', 'FLATOPEN']);
  assert.deepEqual(groups.pending.map(entry => entry.row.symbol), ['NOOPEN']);
  const tied = rankFlowStocks([stock('ZETA', 6, 1.2, 5), stock('ALPHA', 1, 1.2, 0)], 'displacement');
  assert.deepEqual(tied.up.map(entry => entry.row.symbol), ['ALPHA', 'ZETA']);
});

test('animated curves keep their endpoints and support hit testing at the rendered position', () => {
  const curves = layoutFlow(rankFlowStocks([
    { id: 'up', symbol: 'UP', pct: 2 },
    { id: 'down', symbol: 'DOWN', pct: -1 },
  ], 'pct'));
  for (const curve of curves) {
    const restTime = curve.duration - curve.offset;
    const swayTime = restTime + curve.duration / 2;
    const x = 160;
    const rest = flowCurveY(curve, x, restTime);
    const sway = flowCurveY(curve, x, swayTime);
    assert.equal(rest, flowCurveY(curve, x));
    assert.ok(Math.abs(rest - sway) > 1);
    for (const time of [restTime, swayTime, restTime + curve.duration / 4]) {
      assert.equal(flowCurveY(curve, FLOW_ORIGIN_X, time), FLOW_ORIGIN_Y);
      assert.equal(flowCurveY(curve, 390, time), curve.y);
      const y = flowCurveY(curve, x, time);
      assert.ok(curve.side === 'up' ? y < FLOW_ORIGIN_Y : y > FLOW_ORIGIN_Y);
      assert.strictEqual(nearestFlowCurve(curves, x, y, .1, null, time), curve);
    }
  }
});
