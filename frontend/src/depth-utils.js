// Full quote packets expose pending quantities across the book, unlike the
// displayed top price levels. Never use the number of orders as quantity.
export function depthQuantities(book) {
  const sum = levels => (levels || []).reduce((total, level) => {
    const n = level.quantity;
    return total + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);
  const visibleBid = sum(book?.bids), visibleAsk = sum(book?.asks);
  const buy = book?.totalBuyQty, sell = book?.totalSellQty;
  const full = Number.isFinite(buy) && Number.isFinite(sell) &&
    buy >= visibleBid && sell >= visibleAsk && buy + sell > 0;
  const bid = full ? buy : visibleBid, ask = full ? sell : visibleAsk;
  const total = bid + ask;
  // Round once so displayed sides always add to exactly 100.00%.
  const buyPct = total > 0 ? Math.round(bid / total * 10000) / 100 : null;
  return {bid, ask, buyPct, sellPct: buyPct === null ? null : (10000 - Math.round(buyPct * 100)) / 100,
    imbalance: total > 0 ? (bid - ask) / total : null, full};
}
