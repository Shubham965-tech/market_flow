export const MAX_DEPTH_AGE = 5;

export function retestDepthLevel(book, block, price) {
  if (!block || book?.source !== 'websocket' || book.status !== 'updated'
      || !Number.isFinite(book.ageSeconds) || book.ageSeconds < 0 || book.ageSeconds >= MAX_DEPTH_AGE
      || !Number.isFinite(price)) return null;

  const { low, high, side, confirmedAt, originAt } = block;
  const width = high - low;
  if (price < low - width || price > high + width) return null;
  const stamp = Date.parse(book.timestamp);
  const breakout = Date.parse(confirmedAt);
  if (!Number.isFinite(stamp) || !Number.isFinite(breakout) || stamp < breakout) return null;

  const valid = level => Number.isFinite(level.price) && level.price > 0
    && Number.isFinite(level.quantity) && level.quantity > 0;
  const bids = (book.bids || []).filter(valid);
  const asks = (book.asks || []).filter(valid);
  const spread = Math.min(...asks.map(level => level.price)) - Math.max(...bids.map(level => level.price));
  if (!bids.length || !asks.length || spread <= 0 || spread > width) return null;

  const isBid = side === 'buy';
  const levels = isBid ? bids : asks;
  if (levels.length < 3) return null;
  const quantities = levels.map(level => level.quantity).sort((a, b) => a - b);
  const middle = Math.floor(quantities.length / 2);
  const median = quantities.length % 2 ? quantities[middle] : (quantities[middle - 1] + quantities[middle]) / 2;
  const level = levels.reduce((best, item) => item.price >= low && item.price <= high
    && item.quantity >= 2 * median && (!best || item.quantity > best.quantity) ? item : best, null);
  return level && {
    key: JSON.stringify([originAt, confirmedAt, side, low, high, book.levels, level.price]),
    stamp, price: level.price, side: isBid ? 'bid' : 'ask',
  };
}

export function trackRetestDepth(previous, next) {
  if (!next) return null;
  const gap = next.stamp - previous?.stamp;
  if (previous?.key !== next.key || gap < 0 || gap >= MAX_DEPTH_AGE * 1000) {
    return { ...next, first: next.stamp, count: 1, persistent: false };
  }
  if (gap === 0) return previous;
  const count = previous.count + 1;
  return { ...next, first: previous.first, count, persistent: count >= 3 && next.stamp - previous.first >= 3000 };
}
