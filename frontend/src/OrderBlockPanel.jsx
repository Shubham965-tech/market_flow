import React, { useEffect, useMemo, useState } from 'react';
import { orderBlockPlan } from './order-blocks.js';
import { MAX_DEPTH_AGE, retestDepthLevel, trackRetestDepth } from './order-block-depth.js';

const descriptions = {
  delayed: 'Recent quote or candle data is delayed.',
  retest: 'Retest pending.',
  testing: 'Price crossed the far edge. Watching the candle close.',
  away: 'Price is away from the zone.',
  none: 'No valid zone near the current price.',
};

export function OrderBlockPanel({ setup, analysis, row, book, formatPrice, formatTime }) {
  const { status } = setup;
  const text = status === 'confirmed'
    ? `Retest confirmed at ${formatTime(setup.block.retestAt)} IST.`
    : descriptions[status];
  const plan = useMemo(() => orderBlockPlan(analysis, setup.block, row.price), [analysis, setup.block, row.price]);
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
    <div className={`ob-context order-block-zone--${setup.block?.side ?? 'neutral'}`}>
      {text && <p aria-live="polite">{text}</p>}
      {(status === 'confirmed' || persistentDepth) && (
        <p>{persistentDepth ? `Persistent ${depth.side} at ₹${formatPrice(depth.price)} inside the zone.` : 'Live depth unverified.'}</p>
      )}
      {plan && (
        <section className="ob-trade-plan" aria-labelledby="ob-trade-plan-title">
          <h3 id="ob-trade-plan-title">Setup levels</h3>
          <dl className="ob-metrics">
            <div><dt>{plan.atQuote ? 'Entry reference' : 'Zone reference'}</dt><dd>₹{formatPrice(plan.entry)}</dd></div>
            {plan.targets.map(target => (
              <div key={target.label}>
                <dt>Target {target.label}</dt>
                <dd>₹{formatPrice(target.price)} <strong title="Risk to reward">1:{target.rewardRisk.toFixed(2)}</strong></dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
