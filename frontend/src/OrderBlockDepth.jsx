import React, { useEffect, useMemo, useState } from 'react';
import { orderBlockDepth, trackOrderBlockWall } from './order-block-depth.js';

const messages = {
  unavailable: 'Fresh Dhan order-book depth is unavailable.',
  waitingPrice: 'Waiting for price to approach the zone.',
  noWall: 'No large resting order level near this zone.',
};
const integer = new Intl.NumberFormat('en-IN');

export function OrderBlockDepth({ book, block, price, formatPrice }) {
  const observation = useMemo(() => orderBlockDepth(book, block, price), [book, block, price]);
  const [track, setTrack] = useState(null);
  useEffect(() => setTrack(previous => trackOrderBlockWall(previous, observation)), [observation]);
  const visible = observation.state === 'visible';
  const current = visible ? trackOrderBlockWall(track, observation) : null;
  const persistent = current?.persistent;

  return (
    <section className="ob-depth-evidence" aria-labelledby="ob-depth-evidence-title">
      <div className="ob-evidence-heading">
        <h3 id="ob-depth-evidence-title">Order-book evidence</h3>
        {visible && <span className={persistent ? 'ob-depth-persistent' : ''}>{persistent ? 'Persistent' : 'Tracking'}</span>}
      </div>
      {visible ? (
        <dl className="ob-metrics">
          <div><dt>Dhan {observation.side}</dt><dd>₹{formatPrice(observation.level.price)}</dd></div>
          <div><dt>Resting quantity</dt><dd>{integer.format(observation.level.quantity)} shares</dd></div>
          <div><dt>Orders</dt><dd>{Number.isFinite(observation.level.orders) ? integer.format(observation.level.orders) : '—'}</dd></div>
          <div><dt>Book age</dt><dd>{observation.age.toFixed(1)} s</dd></div>
        </dl>
      ) : <p>{messages[observation.state]}</p>}
    </section>
  );
}
