import test from 'node:test';
import assert from 'node:assert/strict';
import { FLOW_HEIGHT, flowCurveY, flowRankLabel, layoutFlow, nearestFlowCurve, rankFlowStocks } from '../src/flow-layout.js';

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

  const { curves, zoomHeight } = layoutFlow(ranked);
  assert.equal(new Set(curves.map(entry => entry.row.id)).size, 401);
  assert.equal(curves.length, 401);
  for (const [index, curve] of curves.entries()) {
    if (index) assert.ok((curve.y - curves[index - 1].y) * zoomHeight / FLOW_HEIGHT >= 13.99);
    assert.strictEqual(nearestFlowCurve(curves, 380, curve.y, .1), curve);
    for (const x of [20, 126, 231, 340, 373.9]) {
      assert.strictEqual(nearestFlowCurve(curves, x, flowCurveY(curve, x), .1), curve);
    }
  }
  assert.equal(nearestFlowCurve(curves, 380, 0, 7), null);
});

test('the woven paths cross without changing rank endpoint order or flickering on a tie', () => {
  const stocks = Array.from({ length: 40 }, (_, i) => ({ id: i, symbol: `STOCK${i}`, pct: i < 20 ? i + 1 : -i }));
  const groups = rankFlowStocks(stocks, 'pct');
  const cache = new Map();
  const { curves } = layoutFlow(groups, cache);
  assert.ok(curves.some((upper, i) => curves.slice(i + 1).some(lower =>
    upper.side !== lower.side && flowCurveY(upper, 120) > flowCurveY(lower, 120))));
  const repeated = layoutFlow(groups, cache).curves;
  for (const [i, curve] of curves.entries()) {
    assert.equal(curve.path, repeated[i].path);
    if (i) assert.ok(curve.y > curves[i - 1].y);
  }
  const first = curves[0];
  const duplicate = { ...first, row: { id: 505 } };
  assert.strictEqual(nearestFlowCurve([first, duplicate], 126, flowCurveY(first, 126), .1, 505), duplicate);
});
