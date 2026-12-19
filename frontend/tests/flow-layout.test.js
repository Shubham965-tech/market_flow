import test from 'node:test';
import assert from 'node:assert/strict';
import { FLOW_HEIGHT, flowRankLabel, layoutFlow, nearestFlowCurve, rankFlowStocks } from '../src/flow-layout.js';

test('the full network ranks both directions and retains flat, unquoted and missing-metric stocks', () => {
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
  assert.deepEqual(ranked.neutral.map(entry => entry.side).slice(-2), ['flat', 'pending']);
  const byVolume = rankFlowStocks(stocks, 'volume');
  assert.equal(byVolume.up[0].row.id, 1);
  assert.equal(flowRankLabel(byVolume.up.at(-1)), 'Bullish · Unranked');

  const { curves, zoomHeight } = layoutFlow(ranked);
  assert.equal(new Set(curves.map(entry => entry.row.id)).size, 500);
  assert.equal(curves.length, 500);
  for (const [index, curve] of curves.entries()) {
    if (index) assert.ok((curve.y - curves[index - 1].y) * zoomHeight / FLOW_HEIGHT >= 13.99);
    assert.strictEqual(nearestFlowCurve(curves, 380, curve.y, .1), curve);
    const middleX = (2 + 3 * 90 + 3 * 145 + 265) / 8;
    const middleY = 300 + (curve.y - 300) * .52;
    assert.strictEqual(nearestFlowCurve(curves, middleX, middleY, .1), curve);
  }
  assert.equal(nearestFlowCurve(curves, 380, 0, 7), null);
});
