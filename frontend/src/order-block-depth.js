const MAX_BOOK_AGE_SECONDS = 10;
const MIN_COMPARABLE_LEVELS = 3;
const MIN_OBSERVATIONS = 3;
const MIN_PERSISTENCE_MS = 3000;

export function orderBlockDepth(book, block, price) {
  const stamp = Date.parse(book?.timestamp);
  if (book?.source !== 'websocket' || book.status !== 'updated' || !Number.isFinite(stamp)
      || !Number.isFinite(book.ageSeconds) || book.ageSeconds < 0 || book.ageSeconds >= MAX_BOOK_AGE_SECONDS
      || !(book.spread >= 0) || !Number.isFinite(book.spread)
      || !book.bids?.length || !book.asks?.length) return { state: 'unavailable' };

  const width = block.high - block.low;
  if (!Number.isFinite(price) || price < block.low - width || price > block.high + width) {
    return { state: 'waitingPrice' };
  }

  const bid = block.side === 'buy';
  const levels = (bid ? book.bids : book.asks).filter(
    level => Number.isFinite(level.price) && Number.isFinite(level.quantity) && level.quantity > 0,
  );
  if (levels.length < MIN_COMPARABLE_LEVELS) return { state: 'unavailable' };
  const quantities = levels.map(level => level.quantity).sort((a, b) => a - b);
  const middle = Math.floor(quantities.length / 2);
  const median = quantities.length % 2 ? quantities[middle] : (quantities[middle - 1] + quantities[middle]) / 2;
  const lower = block.low - width / 2;
  const upper = block.high + width / 2;
  const level = levels.reduce((best, item) => (
    item.price >= lower && item.price <= upper && item.quantity >= median * 2
      && (!best || item.quantity > best.quantity) ? item : best
  ), null);
  if (!level) return { state: 'noWall' };

  const key = JSON.stringify([block.originAt, block.side, block.low, block.high, book.levels, level.price]);
  return { state: 'visible', key, side: bid ? 'bid' : 'ask', stamp, age: book.ageSeconds, level };
}

export function trackOrderBlockWall(previous, observation) {
  if (observation.state !== 'visible') return null;
  const { key, stamp } = observation;
  if (!previous || key !== previous.key || stamp < previous.last
      || stamp - previous.last >= MAX_BOOK_AGE_SECONDS * 1000) {
    return { key, first: stamp, last: stamp, count: 1, persistent: false };
  }
  if (stamp === previous.last) return previous;
  const count = previous.count + 1;
  return { ...previous, last: stamp, count,
    persistent: count >= MIN_OBSERVATIONS && stamp - previous.first >= MIN_PERSISTENCE_MS };
}
