import React, { useEffect, useMemo, useState } from 'react';
import { OrderBlockChart } from './OrderBlockChart.jsx';
import { formingOrderBlockCandle, orderBlockPlan } from './order-blocks.js';
import { MAX_DEPTH_AGE, retestDepthLevel, trackRetestDepth } from './order-block-depth.js';

const shareCount = new Intl.NumberFormat('en-IN');
const descriptions = {
  collecting: 'Collecting completed 5-minute candles.',
  delayed: 'Recent quote or candle data is delayed.',
  closed: 'Market closed.',
  unavailable: 'Candle history unavailable. Retrying.',
  retest: 'Retest pending.',
  testing: 'Price crossed the far edge. Watching the 5-minute close.',
  away: 'Price is away from the zone.',
  none: 'No valid zone near the current price.',
};

export function OrderBlockPanel({ setup, analysis, row, book, feedStatus, historyStatus, breadth, averageRange, formatPrice, formatTime, formatPercent }) {
  const { status } = setup;
  const block = setup.block ?? (status === 'closed' || status === 'delayed' ? analysis.blocks.at(-1) : undefined);
  const text = status === 'confirmed'
    ? `Retest confirmed at ${formatTime(setup.block.retestAt)} IST.`
    : descriptions[status === 'collecting' && historyStatus === 'unavailable' ? 'unavailable' : status];
  const priceTone = row.pct > 0 ? 'up' : row.pct < 0 ? 'down' : 'flat';
  const formingCandle = feedStatus === 'connected' ? formingOrderBlockCandle(analysis, row.formingCandle) : null;
  const plan = useMemo(() => orderBlockPlan(analysis, setup.block, row.price), [analysis, setup.block, row.price]);
  const dayRange = Number.isFinite(row.high) && Number.isFinite(row.low) && row.high >= row.low
    ? row.high - row.low : null;
  const strength = dayRange != null && averageRange > 0 ? dayRange / averageRange : null;
  const { Advances, Declines } = breadth || {};
  const breadthLabel = Number.isFinite(Advances) && Number.isFinite(Declines)
    ? `${Advances} up · ${Declines} down` : '—';
  const volumeLabel = Number.isFinite(block?.originVolume)
    ? `${shareCount.format(block.originVolume)} shares` : '—';
  const watchedBlock = status === 'retest' || status === 'confirmed' ? setup.block : undefined;
  const depth = useMemo(() => retestDepthLevel(book, watchedBlock, row.price), [book, watchedBlock, row.price]);
  const [tracked, setTracked] = useState(null);
  useEffect(() => setTracked(previous => trackRetestDepth(previous, depth)), [depth]);
  useEffect(() => {
    if (book?.status !== 'updated' || !Number.isFinite(book.ageSeconds)) return;
    const timer = setTimeout(() => setTracked(null), Math.max(0, MAX_DEPTH_AGE - book.ageSeconds) * 1000);
    return () => clearTimeout(timer);
  }, [book]);
  const persistentDepth = trackRetestDepth(tracked, depth)?.persistent;
  return (
    <section className={`order-block order-block-zone--${block?.side ?? 'neutral'}`} aria-labelledby="order-block-title">
      <div className="ob-stock">
        <h1>{row.symbol}</h1>
        {row.price == null ? <span className="ob-stock-missing">NSE quote unavailable</span> : (
          <div className="ob-stock-quote" data-price-tone={priceTone}>
            <b>₹{formatPrice(row.price)}</b>
            {Number.isFinite(row.pct) && <span>{formatPercent(row.pct)}</span>}
          </div>
        )}
      </div>
      <h2 id="order-block-title">Order block <small>5 min candles{formingCandle && ' · Current candle forming'}</small></h2>
      <OrderBlockChart analysis={analysis} formingCandle={formingCandle} block={block}
        symbol={row.symbol} price={row.price} tradeAt={row.timestamp} plan={plan}
        dailyClose={row.priceSource === 'dailyClose'} liveQuote={feedStatus === 'connected'}
        formatPrice={formatPrice} formatTime={formatTime} />
      <p aria-live="polite">{text}</p>
      {(status === 'confirmed' || persistentDepth) && (
        <p>{persistentDepth ? `Persistent Dhan ${depth.side} at ₹${formatPrice(depth.price)} inside the zone.` : 'Live depth unverified.'}</p>
      )}
      {plan ? (
        <section className="ob-trade-plan" aria-labelledby="ob-trade-plan-title">
          <h3 id="ob-trade-plan-title">Setup levels</h3>
          <dl className="ob-metrics">
            <div><dt>{plan.atQuote ? 'Entry reference' : 'Zone reference'}</dt><dd>₹{formatPrice(plan.entry)}</dd></div>
            <div><dt>Invalidation</dt><dd>5 min close {plan.side === 'buy' ? 'below' : 'above'} ₹{formatPrice(plan.invalidation)}</dd></div>
            {plan.targets.map(target => (
              <div key={target.label}>
                <dt>Target {target.label}</dt>
                <dd>₹{formatPrice(target.price)} <strong title="Risk to reward">1:{target.rewardRisk.toFixed(2)}</strong></dd>
              </div>
            ))}
          </dl>
          {!plan.targets.length && <p>No unbroken swing level beyond the reference.</p>}
        </section>
      ) : block && (
        <dl className="order-block-invalidation">
          <div><dt>Invalidation</dt><dd>5 min close {block.side === 'buy' ? 'below' : 'above'} ₹{formatPrice(block.side === 'buy' ? block.low : block.high)}</dd></div>
        </dl>
      )}
      {block && (
        <dl className="ob-metrics ob-context">
          <div><dt>Break confirmed</dt><dd>{formatTime(block.confirmedAt)} IST · {block.displacement}</dd></div>
          <div><dt>Origin volume</dt><dd>{volumeLabel}{block.relativeVolume != null && ` · ${block.relativeVolume.toFixed(1)}× recent`}</dd></div>
          <div><dt>Range vs last 50 sessions</dt><dd>{strength == null ? '—' : `${strength.toFixed(2)}×`}</dd></div>
          <div><dt>Nifty 500 breadth</dt><dd>{breadthLabel}</dd></div>
        </dl>
      )}
    </section>
  );
}
