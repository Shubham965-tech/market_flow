import React, { memo, useEffect, useMemo, useState } from 'react';
import { applyOrderBlockFrame, rankOrderBlocks } from './order-block-ranking.js';

export function useOrderBlockRanking(api) {
  const [frame, setFrame] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let previous;
    let timer;

    async function refresh() {
      let next = 2000;
      try {
        const query = new URLSearchParams({ generation: previous?.generation ?? '', after: previous?.cursor ?? 0 });
        const response = await fetch(`${api}/api/order-block-ranking?${query}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
          cache: 'no-store',
        });
        if (!response.ok) throw new Error('Order-block rankings unavailable');
        previous = applyOrderBlockFrame(previous, await response.json());
        if (!controller.signal.aborted) {
          setFrame(previous);
          setFailed(false);
        }
        if (previous.status !== 'open') next = 5000;
      } catch {
        if (!controller.signal.aborted) {
          setFrame(null);
          setFailed(true);
        }
        next = 5000;
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, next);
    }
    refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api]);

  const ranks = useMemo(() => rankOrderBlocks(frame), [frame]);
  return { frame, ...ranks, failed };
}

function RankingGroup({ side, entries, empty, formatPrice, onSelect }) {
  return (
    <div className={`ob-ranking-group ob-ranking-group--${side}`}>
      <h3>{side === 'buy' ? 'Buy setups' : 'Sell setups'}</h3>
      {entries.length ? (
        <ol>
          {entries.map(({ row, block, confirmed }, index) => (
            <li key={row.id}>
              <button type="button" onClick={() => onSelect(row)}>
                <span className="ob-ranking-position">{index + 1}</span>
                <strong>{row.symbol}</strong>
                <span className="ob-ranking-zone">₹{formatPrice(block.low)}–₹{formatPrice(block.high)}</span>
                <span className={`ob-ranking-state ${confirmed ? 'is-confirmed' : ''}`}>
                  {confirmed ? side.toUpperCase() : 'WAIT · RETEST'}
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : <p>{empty}</p>}
    </div>
  );
}

export const OrderBlockRankings = memo(function OrderBlockRankings({
  status, buy, sell, ready, failed, formatPrice, onSelect,
}) {
  const empty = failed ? 'Rankings temporarily unavailable.'
    : status === 'closed' ? 'Market closed.'
    : status !== 'open' ? 'Waiting for the live feed.'
    : !ready ? 'Building consecutive one-minute candles.' : 'No qualifying setup near price.';

  return (
    <section className="ob-rankings" aria-labelledby="ob-rankings-title">
      <div className="ob-rankings-heading">
        <h2 id="ob-rankings-title">Order-block rankings</h2>
        <span title="Confirmed retests rank first, then distance to the zone and breakout strength.">
          Ranked by retest, proximity and breakout strength
        </span>
      </div>
      <div className="ob-rankings-groups">
        <RankingGroup side="buy" entries={buy} empty={empty} formatPrice={formatPrice} onSelect={onSelect} />
        <RankingGroup side="sell" entries={sell} empty={empty} formatPrice={formatPrice} onSelect={onSelect} />
      </div>
    </section>
  );
});
