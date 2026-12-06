const MINUTE = 60_000;
const PUBLICATION_GRACE = 3_000;
const BASELINE_BARS = 10;
const STRUCTURE_BARS = 5;
const ORIGIN_BARS = 4;
const MAX_BLOCK_AGE = 60;
const SIGNAL_BARS = 3;

export function expectedCandleClose(nowMs) {
  return Math.floor((nowMs - PUBLICATION_GRACE) / MINUTE) * MINUTE;
}

export function findOrderBlocks(history, day) {
  const unique = new Map();
  for (const candle of history) {
    const { t, kind, open, high, low, close } = candle;
    const ms = Date.parse(t);
    if (kind !== 'minuteClose' || t?.slice(0, 10) !== day || !Number.isFinite(ms)) continue;
    if (![open, high, low, close].every(n => Number.isFinite(n) && n > 0)
        || low > Math.min(open, close) || high < Math.max(open, close)) continue;
    unique.set(ms, { ...candle, ms });
  }
  const bars = [...unique.values()].sort((a, b) => a.ms-b.ms);
  let blocks = [];
  let run = 0;
  for (let i = 0; i < bars.length; i++) {
    const candle = bars[i];
    const consecutive = i > 0 && candle.ms-bars[i-1].ms === MINUTE;
    run = consecutive ? run+1 : 1;
    // An omitted minute could contain an invalidation or a retest.
    if (!consecutive) blocks = [];
    blocks = blocks.filter(block => i-block.confirmedIndex <= MAX_BLOCK_AGE
      && (block.side === 'buy' ? candle.close >= block.low : candle.close <= block.high));

    for (const block of blocks) {
      if (block.retestIndex != null || candle.low > block.high || candle.high < block.low) continue;
      const rejected = block.side === 'buy'
        ? candle.close > block.high && candle.close > candle.open
        : candle.close < block.low && candle.close < candle.open;
      if (rejected) {
        block.retestIndex = i;
        block.retestAt = candle.t;
        block.retestMs = candle.ms;
      }
    }

    if (run <= BASELINE_BARS) continue;
    const baseline = bars.slice(i-BASELINE_BARS, i);
    const averageRange = baseline.reduce((sum, b) => sum+b.high-b.low, 0)/BASELINE_BARS;
    const body = candle.close-candle.open;
    if (averageRange <= 0 || Math.abs(body) < 1.25*averageRange) continue;
    const structure = baseline.slice(-STRUCTURE_BARS);
    const bullish = body > 0 && candle.close > Math.max(...structure.map(b => b.high));
    const bearish = body < 0 && candle.close < Math.min(...structure.map(b => b.low));
    if (!bullish && !bearish) continue;
    const origin = baseline.slice(-ORIGIN_BARS).reverse().find(b => bullish ? b.close < b.open : b.close > b.open);
    if (!origin || origin.low === origin.high || (bullish ? candle.close <= origin.high : candle.close >= origin.low)) continue;

    const side = bullish ? 'buy' : 'sell';
    // A later leg from the same origin keeps the original retest and expiry.
    if (!blocks.some(block => block.side === side && block.originAt === origin.t)) {
      blocks.push({side, low: origin.low, high: origin.high, originAt: origin.t,
        confirmedAt: candle.t, confirmedIndex: i});
    }
  }
  return { blocks, ready: run > BASELINE_BARS, latestMs: bars.at(-1)?.ms, latestIndex: bars.length-1 };
}

export function orderBlockSignal(analysis, { price, tradeMs, feedStatus, nowMs = Date.now() }) {
  const { blocks, latestIndex, latestMs, ready } = analysis;
  if (feedStatus === 'closed') return { action: 'wait', status: 'closed' };
  if (!ready) return { action: 'wait', status: 'collecting' };
  if (feedStatus !== 'connected' || !Number.isFinite(tradeMs) || !Number.isFinite(price)
      || latestMs < expectedCandleClose(nowMs)
      || tradeMs-latestMs >= 2*MINUTE || latestMs-tradeMs > MINUTE) {
    return { action: 'wait', status: 'delayed' };
  }

  const setups = blocks.filter(block => {
    const distance = block.side === 'buy' ? price-block.high : block.low-price;
    return block.retestIndex != null && latestIndex-block.retestIndex < SIGNAL_BARS
      && tradeMs >= block.retestMs && distance >= 0 && distance <= block.high-block.low;
  });
  if (setups.some(block => block.side === 'buy') && setups.some(block => block.side === 'sell')) {
    return { action: 'wait', status: 'conflict' };
  }
  const signal = setups.reduce((latest, block) => !latest || block.retestIndex >= latest.retestIndex ? block : latest, null);
  if (signal) return { action: signal.side, status: 'confirmed', block: signal };

  const pending = blocks.filter(block => block.retestIndex == null
    && (block.side === 'buy' ? price >= block.low : price <= block.high));
  const block = pending.at(-1);
  return { action: 'wait', status: block ? 'retest' : 'none', block };
}
