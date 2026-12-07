import { findOrderBlocks, orderBlockSignal } from './order-blocks.js';

const HISTORY_MINUTES = 75;
const IST_OFFSET = 330 * 60_000;

function inIST(seconds) {
  return new Date(seconds * 1000 + IST_OFFSET).toISOString().replace('Z', '+05:30');
}

export function applyOrderBlockFrame(previous, frame) {
  // The server sends a fresh constituent list when the candle stream resets.
  const reset = Boolean(frame.instruments) || previous?.generation !== frame.generation;
  const instruments = reset ? new Map(frame.instruments?.map(row => [row.securityId, row])) : previous.instruments;
  const analyses = reset ? new Map() : new Map(previous.analyses);
  for (const [securityId, bars] of frame.candles) {
    const latest = bars.map(([end, open, high, low, close]) => ({
      t: inIST(end), kind: 'minuteClose', open, high, low, close, price: close,
    }));
    const candles = analyses.get(securityId)?.candles ?? [];
    analyses.set(securityId, findOrderBlocks([...candles, ...latest].slice(-HISTORY_MINUTES), frame.day));
  }
  return { ...frame, instruments, analyses };
}

function compare(a, b) {
  return Number(b.confirmed) - Number(a.confirmed)
    || a.distance - b.distance
    || b.block.strength - a.block.strength
    || b.eventTime - a.eventTime
    || a.row.symbol.localeCompare(b.row.symbol);
}

export function rankOrderBlocks(frame, limit = 5) {
  const buy = [];
  const sell = [];
  let ready = 0;
  if (frame?.status !== 'open') return { buy, sell, ready };

  for (const [securityId, timestamp, price] of frame.quotes) {
    const listing = frame.instruments.get(securityId);
    const analysis = frame.analyses.get(securityId);
    if (!listing || !analysis) continue;
    const signal = orderBlockSignal(analysis, {
      price, tradeMs: timestamp * 1000, nowMs: frame.now * 1000, feedStatus: 'connected',
    });
    if (signal.status === 'collecting' || signal.status === 'delayed') continue;
    ready++;
    const { block } = signal;
    if (!block) continue;

    const edge = block.side === 'buy' ? block.high : block.low;
    const distance = Math.abs(price - edge) / (block.high - block.low);
    if (distance > 1) continue;
    const row = { ...listing, price, timestamp: inIST(timestamp) };
    const candidate = { row, block, distance, confirmed: signal.status === 'confirmed',
      eventTime: Date.parse(block.retestAt ?? block.confirmedAt) };
    const group = block.side === 'buy' ? buy : sell;
    group.push(candidate);
  }
  return { buy: buy.sort(compare).slice(0, limit), sell: sell.sort(compare).slice(0, limit), ready };
}
