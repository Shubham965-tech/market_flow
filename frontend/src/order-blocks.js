const MINUTE = 60_000;
export const ORDER_BLOCK_INTERVAL = 5 * MINUTE;
const PUBLICATION_GRACE = 3_000;
const BASELINE_BARS = 5;
const ORIGIN_BARS = 3;

export function expectedCandleClose(nowMs) {
  return Math.floor((nowMs - PUBLICATION_GRACE) / MINUTE) * MINUTE;
}

function completedMinutes(history, day) {
  const byTime = new Map();
  for (const candle of history) {
    const { t, kind, open, high, low, close } = candle;
    const ms = Date.parse(t);
    if (kind !== 'minuteClose' || t?.slice(0, 10) !== day || !Number.isFinite(ms) || ms % MINUTE !== 0) continue;
    if (![open, high, low, close].every(n => Number.isFinite(n) && n > 0)
        || low > Math.min(open, close) || high < Math.max(open, close)) continue;
    byTime.set(ms, { ...candle, ms });
  }
  return [...byTime.values()].sort((a, b) => a.ms - b.ms);
}

function aggregate(group, ms, t) {
  return {
    t, ms, open: group[0].open, close: group.at(-1).close,
    high: Math.max(...group.map(bar => bar.high)), low: Math.min(...group.map(bar => bar.low)),
    volume: group.every(bar => Number.isFinite(bar.volume) && bar.volume >= 0)
      ? group.reduce((sum, bar) => sum + bar.volume, 0) : null,
  };
}

export function formingOrderBlockCandle(analysis, forming, nowMs = Date.now()) {
  const ms = Date.parse(forming?.t);
  if (!Number.isFinite(ms) || ms <= nowMs || ms - nowMs > MINUTE || ms <= (analysis.latestMs ?? -Infinity)) return null;
  const end = Math.ceil(ms / ORDER_BLOCK_INTERVAL) * ORDER_BLOCK_INTERVAL;
  const start = end - ORDER_BLOCK_INTERVAL;
  const minutes = analysis.unfinished;
  if (minutes.length !== (ms - start) / MINUTE - 1
      || (minutes.length && (minutes[0].ms !== start + MINUTE || minutes.at(-1).ms !== ms - MINUTE))) return null;
  return aggregate([...minutes, forming], end, new Date(end).toISOString());
}

function swingAt(left, pivot, right) {
  if (!left || pivot.ms - left.ms !== ORDER_BLOCK_INTERVAL || right.ms - pivot.ms !== ORDER_BLOCK_INTERVAL) return [];
  const levels = [];
  if (pivot.high >= left.high && pivot.high >= right.high && (pivot.high > left.high || pivot.high > right.high)) {
    levels.push({ side: 'high', price: pivot.high });
  }
  if (pivot.low <= left.low && pivot.low <= right.low && (pivot.low < left.low || pivot.low < right.low)) {
    levels.push({ side: 'low', price: pivot.low });
  }
  return levels;
}

function breakoutBlock(baseline, candle, swung) {
  const bullish = candle.close > candle.open;
  if (candle.close === candle.open || !swung.some(level => level.side === (bullish ? 'high' : 'low'))) return null;

  const origin = baseline.slice(-ORIGIN_BARS).reverse()
    .find(bar => bullish ? bar.close < bar.open : bar.close > bar.open);
  if (!origin || origin.low === origin.high) return null;

  const distance = bullish ? candle.close - origin.high : origin.low - candle.close;
  const range = baseline.reduce((sum, bar) => sum + bar.high - bar.low, 0) / BASELINE_BARS;
  const leg = [...baseline.filter(bar => bar.ms >= origin.ms), candle];
  const hasGap = leg.some((bar, index) => index >= 2
    && (bullish ? bar.low > leg[index - 2].high : bar.high < leg[index - 2].low));
  if (distance <= 0 || range <= 0 || (!hasGap && distance < range)) return null;

  const volumes = baseline.filter(bar => bar.ms !== origin.ms).map(bar => bar.volume);
  const averageVolume = volumes.every(Number.isFinite) ? volumes.reduce((a, b) => a + b, 0) / volumes.length : 0;
  return {
    side: bullish ? 'buy' : 'sell', low: origin.low, high: origin.high,
    originAt: origin.t, confirmedAt: candle.t, confirmedMs: candle.ms,
    originVolume: origin.volume, relativeVolume: averageVolume > 0 && Number.isFinite(origin.volume)
      ? origin.volume / averageVolume : null,
    displacement: hasGap ? 'Fair value gap' : 'Range expansion',
  };
}

export function findOrderBlocks(history, day) {
  const minutes = completedMinutes(history, day);
  const candles = [];
  let unfinished = [];
  let run = [];
  let blocks = [];
  let levels = [];
  for (const minute of minutes) {
    if (unfinished.length && minute.ms !== unfinished.at(-1).ms + MINUTE) unfinished = [];
    unfinished.push(minute);
    if (minute.ms % ORDER_BLOCK_INTERVAL !== 0) continue;

    const group = unfinished;
    unfinished = [];
    if (group.length !== 5 || group[0].ms !== minute.ms - 4 * MINUTE) continue;
    const candle = aggregate(group, minute.ms, minute.t);
    candles.push(candle);
    if (candle.ms - (run.at(-1)?.ms ?? 0) !== ORDER_BLOCK_INTERVAL) {
      run = [];
      blocks = [];
      levels = [];
    }

    // A pivot becomes available only when the candle on its right closes.
    levels.push(...swingAt(run.at(-2), run.at(-1), candle));
    const crossed = levels.filter(level => level.side === 'high' ? candle.close > level.price : candle.close < level.price);
    const lastHigh = levels.findLast(level => level.side === 'high');
    const lastLow = levels.findLast(level => level.side === 'low');
    const lastSwingBroken = crossed.filter(level => level === lastHigh || level === lastLow);
    levels = levels.filter(level => !crossed.includes(level));
    blocks = blocks.filter(block => block.side === 'buy' ? candle.close >= block.low : candle.close <= block.high);

    for (const block of blocks) {
      if (block.retestAt || candle.low > block.high || candle.high < block.low) continue;
      const held = block.side === 'buy' ? candle.close > block.high : candle.close < block.low;
      if (held) block.retestAt = candle.t;
    }

    if (run.length >= BASELINE_BARS) {
      const candidate = breakoutBlock(run.slice(-BASELINE_BARS), candle, lastSwingBroken);
      if (candidate && !blocks.some(block => block.side === candidate.side && block.originAt === candidate.originAt)) {
        blocks.push(candidate);
      }
    }
    run.push(candle);
  }

  const latestMs = minutes.at(-1)?.ms;
  // At an incomplete five-minute close, earlier zones cannot be assessed safely.
  const expectedStructure = Math.floor(latestMs / ORDER_BLOCK_INTERVAL) * ORDER_BLOCK_INTERVAL;
  const structureFresh = expectedStructure === run.at(-1)?.ms;
  return { day, blocks: structureFresh ? blocks : [], candles, levels: structureFresh ? levels : [],
    ready: structureFresh && run.length > BASELINE_BARS, latestMs, unfinished };
}

function ahead(levels, side, reference) {
  const buy = side === 'buy';
  return [...new Set(levels.filter(level => buy ? level.side === 'high' && level.price > reference
    : level.side === 'low' && level.price < reference).map(level => level.price))]
    .sort((a, b) => buy ? a - b : b - a);
}

export function orderBlockPlan(analysis, block, price) {
  if (!block) return null;
  const buy = block.side === 'buy';
  const edge = buy ? block.high : block.low;
  const invalidation = buy ? block.low : block.high;
  const distance = buy ? price - edge : edge - price;
  const atQuote = Number.isFinite(price) && distance >= 0 && distance <= block.high - block.low;
  const entry = atQuote ? price : edge;
  const risk = Math.abs(entry - invalidation);
  const targetBoundary = Number.isFinite(price) ? buy ? Math.max(entry, price) : Math.min(entry, price) : entry;
  const targets = ahead(analysis.levels, block.side, targetBoundary).slice(0, 2).map((target, index) => ({
    label: `${buy ? 'R' : 'S'}${index + 1}`, price: target, rewardRisk: Math.abs(target - entry) / risk,
  }));
  return { side: block.side, entry, atQuote, invalidation, targets };
}

export function orderBlockChartData(analysis, quote, forming) {
  const sessionStart = Date.parse(`${analysis.day}T09:15:00+05:30`);
  const sessionEnd = Date.parse(`${analysis.day}T15:30:00+05:30`);
  const visible = analysis.candles.filter(candle => candle.ms > sessionStart && candle.ms <= sessionEnd);
  const completed = visible.at(-1);
  if (forming && forming.ms > (completed?.ms ?? sessionStart) && forming.ms <= sessionEnd) {
    visible.push({ ...forming, forming: true });
  }
  const last = visible.at(-1);
  if (!last) return null;

  const price = Number.isFinite(quote) && quote > 0 ? quote : last.close;
  const blocks = analysis.blocks.filter(block =>
    Date.parse(block.originAt) > sessionStart && block.confirmedMs <= completed?.ms);
  const resistance = ahead(analysis.levels, 'buy', price)[0] ?? null;
  const support = ahead(analysis.levels, 'sell', price)[0] ?? null;
  return { visible, blocks, sessionStart, sessionEnd, price, support, resistance,
    min: Math.min(price, ...visible.map(candle => candle.low), ...blocks.map(block => block.low)),
    max: Math.max(price, ...visible.map(candle => candle.high), ...blocks.map(block => block.high)) };
}

export function orderBlockSetup(analysis, { price, tradeMs, feedStatus, nowMs = Date.now() }) {
  const { blocks, latestMs, ready } = analysis;
  if (feedStatus === 'closed') return { status: 'closed' };
  if (!ready) return { status: 'collecting' };
  const expectedStructure = Math.floor((nowMs - PUBLICATION_GRACE) / ORDER_BLOCK_INTERVAL) * ORDER_BLOCK_INTERVAL;
  if (feedStatus !== 'connected' || !Number.isFinite(tradeMs) || !Number.isFinite(price)
      || latestMs > nowMs || tradeMs > nowMs + PUBLICATION_GRACE || analysis.candles.at(-1).ms < expectedStructure
      || nowMs - tradeMs >= 2 * MINUTE) return { status: 'delayed' };

  if (!blocks.length) return { status: 'none' };
  const beyond = block => block.side === 'buy' ? price < block.low : price > block.high;
  const candidates = blocks.filter(block => !beyond(block));
  const distance = block => Math.max(0, block.low - price, price - block.high);
  const block = (candidates.length ? candidates : blocks)
    .reduce((best, candidate) => distance(candidate) <= distance(best) ? candidate : best);
  if (beyond(block)) return { status: 'testing', block };
  const near = distance(block) <= block.high - block.low;
  return { status: !near ? 'away' : block.retestAt ? 'confirmed' : 'retest', block };
}
