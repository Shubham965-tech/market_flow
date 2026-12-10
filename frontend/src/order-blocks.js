const MINUTE = 60_000;
const STRUCTURE_INTERVAL = 5 * MINUTE;
const PUBLICATION_GRACE = 3_000;
const BASELINE_BARS = 10;
const STRUCTURE_BARS = 5;
const ORIGIN_BARS = 4;
const MAX_BLOCK_AGE = 60 * MINUTE;
const RETEST_BARS = 3;

export function expectedCandleClose(nowMs) {
  return Math.floor((nowMs - PUBLICATION_GRACE) / MINUTE) * MINUTE;
}

export function findOrderBlocks(history, day) {
  const unique = new Map();
  for (const candle of history) {
    const { t, kind, open, high, low, close } = candle;
    const ms = Date.parse(t);
    if (kind !== 'minuteClose' || t?.slice(0, 10) !== day || !Number.isFinite(ms) || ms % MINUTE !== 0) continue;
    if (![open, high, low, close].every(n => Number.isFinite(n) && n > 0)
        || low > Math.min(open, close) || high < Math.max(open, close)) continue;
    unique.set(ms, { ...candle, ms });
  }
  const bars = [...unique.values()].sort((a, b) => a.ms-b.ms);
  const structureCandles = [];
  let blocks = [];
  let minuteRun = 0;
  let structureRun = 0;
  for (let i = 0; i < bars.length; i++) {
    const minute = bars[i];
    const consecutive = i > 0 && minute.ms - bars[i - 1].ms === MINUTE;
    minuteRun = consecutive ? minuteRun + 1 : 1;
    if (!consecutive) {
      blocks = [];
      structureRun = 0;
    }

    let candle;
    if (minuteRun >= 5 && minute.ms % STRUCTURE_INTERVAL === 0) {
      const group = bars.slice(i - 4, i + 1);
      candle = { ...minute, startMs: group[0].ms - MINUTE, open: group[0].open,
        high: Math.max(...group.map(bar => bar.high)), low: Math.min(...group.map(bar => bar.low)) };
      structureCandles.push(candle);
      structureRun++;
    }

    blocks = blocks.filter(block => minute.ms - block.confirmedMs <= MAX_BLOCK_AGE
      && (!candle || (block.side === 'buy' ? candle.close >= block.low : candle.close <= block.high)));

    for (const block of blocks) {
      if (block.retestIndex != null || minute.low > block.high || minute.high < block.low) continue;
      const third = (minute.high - minute.low) / 3;
      const rejected = block.side === 'buy'
        ? minute.close > block.high && minute.close > minute.open && minute.close >= minute.high - third
        : minute.close < block.low && minute.close < minute.open && minute.close <= minute.low + third;
      if (rejected) {
        block.retestIndex = i;
        block.retestAt = minute.t;
        block.retestMs = minute.ms;
      }
    }

    if (!candle || structureRun <= BASELINE_BARS) continue;
    const baseline = structureCandles.slice(-BASELINE_BARS - 1, -1);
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
        originStartMs: origin.startMs, confirmedAt: candle.t, confirmedMs: candle.ms});
    }
  }
  return { blocks, candles: bars, structureCandles, ready: structureRun > BASELINE_BARS,
    latestMs: bars.at(-1)?.ms, latestIndex: bars.length - 1 };
}

function swingLevels(candles, interval = MINUTE) {
  const swingHighs = [];
  const swingLows = [];
  for (let i = 2; i < candles.length - 2; i++) {
    const window = candles.slice(i - 2, i + 3);
    if (window[4].ms - window[0].ms !== 4 * interval) continue;
    const pivot = candles[i];
    const neighbors = [window[0], window[1], window[3], window[4]];
    if (neighbors.every(candle => candle.high < pivot.high)) swingHighs.push(pivot.high);
    if (neighbors.every(candle => candle.low > pivot.low)) swingLows.push(pivot.low);
  }
  return { swingHighs, swingLows };
}

export function orderBlockPlan(candles, block, entry, interval = STRUCTURE_INTERVAL) {
  if (!block || !Number.isFinite(entry)) return null;
  const { side, low, high } = block;
  const buy = side === 'buy';
  const direction = buy ? 1 : -1;
  const invalidation = buy ? low : high;
  const risk = direction * (entry - invalidation);
  if (risk <= 0 || (buy ? entry < high : entry > low)) return null;

  const { swingHighs, swingLows } = swingLevels(candles, interval);
  const extreme = buy ? Math.max(...candles.map(bar => bar.high)) : Math.min(...candles.map(bar => bar.low));
  const candidates = [...new Set([...(buy ? swingHighs : swingLows), extreme])];
  const targets = candidates.filter(value => Number.isFinite(value) && direction * (value - entry) > 0)
    .sort((a, b) => direction * (a - b)).slice(0, 2)
    .map((price, index) => ({
      label: `${buy ? 'R' : 'S'}${index + 1}`,
      price,
      rewardRisk: direction * (price - entry) / risk,
    }));
  return { side, entry, invalidation, risk, targets };
}

export function orderBlockChartData(candles, block, quote, forming) {
  const completed = candles.at(-1);
  const formingMs = Date.parse(forming?.t);
  const current = formingMs > (completed?.ms ?? -Infinity) ? { ...forming, ms: formingMs, forming: true } : null;
  const last = current ?? completed;
  if (!last) return null;

  const origin = block?.originStartMs ?? Date.parse(block?.originAt);
  const start = Math.min(last.ms - 35 * MINUTE, Number.isFinite(origin) ? origin - 2 * MINUTE : last.ms);
  const visible = candles.filter(candle => candle.ms >= start);
  const price = Number.isFinite(quote) && quote > 0 ? quote : last.close;
  const high = Math.max(...visible.map(candle => candle.high));
  const low = Math.min(...visible.map(candle => candle.low));
  const upper = Math.max(price, block?.high ?? price);
  const lower = Math.min(price, block?.low ?? price);
  const { swingHighs, swingLows } = swingLevels(visible);

  const above = swingHighs.filter(level => level > upper);
  const below = swingLows.filter(level => level < lower);
  const resistance = above.length ? Math.min(...above) : high > upper ? high : null;
  const support = below.length ? Math.max(...below) : low < lower ? low : null;
  const side = block?.side;
  const liquidity = side === 'buy' && support != null && low < support ? low
    : side === 'sell' && resistance != null && high > resistance ? high : null;

  return {
    visible: current ? [...visible, current] : visible,
    price, support, resistance, liquidity,
    min: Math.min(low, lower, current?.low ?? price),
    max: Math.max(high, upper, current?.high ?? price),
  };
}

export function orderBlockSetup(analysis, { price, tradeMs, feedStatus, nowMs = Date.now() }) {
  const { blocks, latestIndex, latestMs, ready } = analysis;
  if (feedStatus === 'closed') return { status: 'closed' };
  if (!ready) return { status: 'collecting' };
  if (feedStatus !== 'connected' || !Number.isFinite(tradeMs) || !Number.isFinite(price)
      || latestMs > nowMs || tradeMs > nowMs + PUBLICATION_GRACE || latestMs < expectedCandleClose(nowMs)
      || tradeMs-latestMs >= 2*MINUTE || latestMs-tradeMs > MINUTE) {
    return { status: 'delayed' };
  }

  const setups = blocks.filter(block => {
    const distance = block.side === 'buy' ? price-block.high : block.low-price;
    return block.retestIndex != null && latestIndex-block.retestIndex < RETEST_BARS
      && tradeMs >= block.retestMs && distance >= 0 && distance <= block.high-block.low;
  });
  if (setups.some(block => block.side === 'buy') && setups.some(block => block.side === 'sell')) {
    return { status: 'conflict' };
  }
  const confirmed = setups.reduce((latest, block) => !latest || block.retestIndex >= latest.retestIndex ? block : latest, null);
  if (confirmed) return { status: 'confirmed', block: confirmed };

  const pending = blocks.filter(block => block.retestIndex == null
    && (block.side === 'buy' ? price >= block.low : price <= block.high));
  const block = pending.at(-1);
  return { status: block ? 'retest' : 'none', block };
}
