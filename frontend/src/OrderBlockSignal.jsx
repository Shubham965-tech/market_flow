import React from 'react';
import { OrderBlockChart } from './OrderBlockChart.jsx';

const descriptions = {
  collecting: 'Waiting for 11 consecutive completed candles.',
  delayed: 'Waiting for a recent quote and completed candles.',
  closed: 'Market closed.',
  unavailable: 'Candle history unavailable. Retrying.',
  conflict: 'Bullish and bearish retests overlap.',
  retest: 'Waiting for a completed candle to reject the zone.',
  none: 'No confirmed setup near the latest price.',
};

export function OrderBlockSignal({ signal, analysis, row, historyStatus, formatPrice, formatTime }) {
  const { action, status } = signal;
  const block = signal.block || (status !== 'conflict' ? analysis.blocks.at(-1) : undefined);
  const text = status === 'confirmed'
    ? `Retest confirmed at ${formatTime(signal.block.retestAt)} IST.`
    : descriptions[status === 'collecting' && historyStatus === 'unavailable' ? 'unavailable' : status];
  return (
    <section className={`order-block order-block--${action} order-block-zone--${block?.side ?? 'neutral'}`} aria-labelledby="order-block-title">
      <div className="order-block-heading">
        <h2 id="order-block-title">Order block <small>1 min candles</small></h2>
        <strong className="order-block-action" aria-live="polite">{action.toUpperCase()}</strong>
      </div>
      <OrderBlockChart candles={analysis.candles} block={block} symbol={row.symbol} price={row.price}
        dailyClose={row.priceSource === 'dailyClose'} formatPrice={formatPrice} formatTime={formatTime} />
      <p>{text}</p>
      {block && (
        <dl className="order-block-invalidation">
          <div><dt>Invalidation</dt><dd>Close {block.side === 'buy' ? 'below' : 'above'} ₹{formatPrice(block.side === 'buy' ? block.low : block.high)}</dd></div>
        </dl>
      )}
    </section>
  );
}
