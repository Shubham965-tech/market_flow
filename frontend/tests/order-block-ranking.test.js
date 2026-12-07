import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOrderBlockFrame, rankOrderBlocks } from '../src/order-block-ranking.js';

const timestamp = Date.parse('2026-12-07T10:00:00+05:30') / 1000;
const rows = ['FAR', 'WEAK', 'STRONG', 'PENDING', 'SHORT', 'STALE'].map((symbol, i) => (
  { id: `NSE:${i + 1}`, symbol, securityId: i + 1 }
));

function setup({ side = 'buy', strength = 2, confirmed = true, delay = 0 } = {}) {
  const block = {
    side, low: 100, high: 101, strength, confirmedAt: new Date((timestamp - 180) * 1000).toISOString(),
    retestIndex: confirmed ? 12 : undefined, retestMs: (timestamp - 60) * 1000,
  };
  return { blocks: [block], ready: true, latestIndex: 12, latestMs: (timestamp - delay) * 1000 };
}

test('ranks confirmed setups first, then nearer zones and stronger breakouts', () => {
  const analyses = new Map([
    [1, setup({ strength: 5 })],
    [2, setup()],
    [3, setup({ strength: 3 })],
    [4, setup({ confirmed: false })],
    [5, setup({ side: 'sell' })],
    [6, setup({ delay: 120 })],
  ]);
  const frame = { status: 'open', now: timestamp + 5, analyses,
    instruments: new Map(rows.map(row => [row.securityId, row])),
    quotes: [[1, timestamp, 101.9], [2, timestamp, 101.3], [3, timestamp, 101.3],
      [4, timestamp, 101.1], [5, timestamp, 99.8], [6, timestamp, 101.2]],
  };
  const rankings = rankOrderBlocks(frame);
  assert.deepEqual(rankings.buy.map(candidate => candidate.row.symbol), ['STRONG', 'WEAK', 'FAR', 'PENDING']);
  assert.deepEqual(rankings.sell.map(candidate => candidate.row.symbol), ['SHORT']);
  assert.equal(rankings.buy.at(-1).confirmed, false);
  assert.equal(rankings.ready, 5);
  assert.deepEqual(rankOrderBlocks({ ...frame, status: 'closed' }).buy, []);
  frame.quotes[3][2] = 103;
  assert.equal(rankOrderBlocks(frame).buy.length, 3);
});

test('applies incremental candles in IST and drops history on a stream reset', () => {
  const manifest = { generation: 'first', day: '2026-12-07', instruments: rows };
  const first = applyOrderBlockFrame(undefined, { ...manifest, candles: [[1, [[timestamp, 100, 101, 99, 100]]]] });
  const delta = applyOrderBlockFrame(first, { generation: 'first', day: manifest.day,
    candles: [[1, [[timestamp + 60, 100, 102, 100, 101]]]],
  });
  const candles = delta.analyses.get(1).candles;
  assert.equal(candles[0].t, '2026-12-07T10:00:00.000+05:30');
  assert.equal(candles.length, 2);
  const reset = applyOrderBlockFrame(delta, { ...manifest, generation: 'second', candles: [] });
  assert.equal(reset.analyses.size, 0);
});
