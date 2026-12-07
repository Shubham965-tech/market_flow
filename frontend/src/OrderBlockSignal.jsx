import React, { useMemo } from 'react';
import { OrderBlockChart } from './OrderBlockChart.jsx';
import { OrderBlockDepth } from './OrderBlockDepth.jsx';
import { orderBlockPlan } from './order-blocks.js';

const descriptions = {
  collecting: 'Waiting for 11 consecutive completed candles.',
  delayed: 'Waiting for a recent quote and completed candles.',
  closed: 'Market closed.',
  unavailable: 'Candle history unavailable. Retrying.',
  conflict: 'Bullish and bearish retests overlap.',
  retest: 'Waiting for a completed candle to reject the zone.',
  none: 'No confirmed setup near the latest price.',
};

export function OrderBlockSignal({ signal, analysis, row, book, feedStatus, historyStatus, formatPrice, formatTime, formatPercent }) {
  const { action, status } = signal;
  const block = signal.block || (status !== 'conflict' ? analysis.blocks.at(-1) : undefined);
  const text = status === 'confirmed'
    ? `Retest confirmed at ${formatTime(signal.block.retestAt)} IST.`
    : descriptions[status === 'collecting' && historyStatus === 'unavailable' ? 'unavailable' : status];
  const priceTone = row.pct > 0 ? 'up' : row.pct < 0 ? 'down' : 'flat';
  const formingCandle = feedStatus === 'connected' && Date.parse(row.formingCandle?.t) > (analysis.latestMs ?? -Infinity)
    ? row.formingCandle : undefined;
  const confirmedBlock = status === 'confirmed' ? signal.block : null;
  const plan = useMemo(() => orderBlockPlan(analysis.candles, confirmedBlock, row.price),
    [analysis.candles, confirmedBlock, row.price]);
  return (
    <section className={`order-block order-block--${action} order-block-zone--${block?.side ?? 'neutral'}`} aria-labelledby="order-block-title">
      <div className="order-block-heading">
        <div className="ob-stock">
          <h1>{row.symbol}</h1>
          {row.price == null ? <span className="ob-stock-missing">NSE quote unavailable</span> : (
            <div className="ob-stock-quote" data-price-tone={priceTone}>
              <b>₹{formatPrice(row.price)}</b>
              {Number.isFinite(row.pct) && <span>{formatPercent(row.pct)}</span>}
            </div>
          )}
        </div>
        <strong className="order-block-action" aria-live="polite">{action.toUpperCase()}</strong>
      </div>
      <h2 id="order-block-title">Order block <small>1 min candles{formingCandle && ' · Current candle forming'}</small></h2>
      <OrderBlockChart candles={analysis.candles} formingCandle={formingCandle} block={block}
        symbol={row.symbol} price={row.price} tradeAt={row.timestamp} plan={plan}
        dailyClose={row.priceSource === 'dailyClose'} liveQuote={feedStatus === 'connected'}
        formatPrice={formatPrice} formatTime={formatTime} />
      <p>{text}</p>
      {plan ? (
        <section className="ob-trade-plan" aria-labelledby="ob-trade-plan-title">
          <h3 id="ob-trade-plan-title">Trade plan</h3>
          <dl className="ob-metrics">
            <div><dt>Entry reference</dt><dd>₹{formatPrice(plan.entry)}</dd></div>
            <div><dt>Invalidation</dt><dd>Close {plan.side === 'buy' ? 'below' : 'above'} ₹{formatPrice(plan.invalidation)}</dd></div>
            {plan.targets.map(target => (
              <div key={target.label}>
                <dt>Target {target.label}</dt>
                <dd>₹{formatPrice(target.price)} <strong title="Risk to reward">1:{target.rewardRisk.toFixed(2)}</strong></dd>
              </div>
            ))}
          </dl>
          {!plan.targets.length && <p>No observed target beyond entry.</p>}
        </section>
      ) : block && (
        <dl className="order-block-invalidation">
          <div><dt>Invalidation</dt><dd>Close {block.side === 'buy' ? 'below' : 'above'} ₹{formatPrice(block.side === 'buy' ? block.low : block.high)}</dd></div>
        </dl>
      )}
      {block && <OrderBlockDepth book={book} block={block} price={row.price} formatPrice={formatPrice} />}
    </section>
  );
}
