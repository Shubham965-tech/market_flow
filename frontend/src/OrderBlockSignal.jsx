import React from 'react';

const descriptions = {
  collecting: 'Waiting for 11 consecutive completed candles.',
  delayed: 'Waiting for a recent quote and completed candles.',
  closed: 'Market closed.',
  unavailable: 'Candle history unavailable. Retrying.',
  conflict: 'Bullish and bearish retests overlap.',
  retest: 'Waiting for a completed candle to reject the zone.',
  none: 'No confirmed setup near the latest price.',
};

export function OrderBlockSignal({ signal, historyStatus, formatPrice, formatTime }) {
  const { action, block, status } = signal;
  const text = status === 'confirmed'
    ? `Retest confirmed at ${formatTime(block.retestAt)} IST.`
    : descriptions[status === 'collecting' && historyStatus === 'unavailable' ? 'unavailable' : status];
  return (
    <section className={`order-block order-block--${action}`} aria-labelledby="order-block-title">
      <div className="order-block-heading">
        <h2 id="order-block-title">Order block <small>1 min candles</small></h2>
        <strong className="order-block-action" aria-live="polite">{action.toUpperCase()}</strong>
      </div>
      <p>{text}</p>
      {block && (
        <dl>
          <div><dt>{block.side === 'buy' ? 'Bullish zone' : 'Bearish zone'}</dt><dd>₹{formatPrice(block.low)} – ₹{formatPrice(block.high)}</dd></div>
          <div><dt>Invalidation</dt><dd>Close {block.side === 'buy' ? 'below' : 'above'} ₹{formatPrice(block.side === 'buy' ? block.low : block.high)}</dd></div>
        </dl>
      )}
    </section>
  );
}
