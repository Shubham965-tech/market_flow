import React, { useId, useMemo, useRef, useState } from 'react';

const ranking = { pct: 'Change %', value: 'Traded value', volume: 'Volume' };

function curve(side, index) {
  const direction = side === 'up' ? -1 : 1;
  const spread = 246 - index * 13;
  const y = 300 + direction * spread;
  const start = 300 + direction * (2 + spread * .02);
  return { y, path: `M 2 ${start} C 90 ${start}, 145 ${y}, 265 ${y} H 390` };
}

const sides = ['up', 'down'];
const idleCurves = sides.flatMap(side => Array.from({ length: 18 }, (_, index) => ({
  ...curve(side, index), key: `${side}-${index}`, side,
})));

function FlowTooltip({ entry, sort, id, position, formatPrice, formatPercent }) {
  const { row, side, rank } = entry;
  const fromOpen = row.open > 0 && Number.isFinite(row.price) ? (row.price / row.open - 1) * 100 : null;
  const momentumMinutes = Math.round(row.momentumSeconds / 60);
  return (
    <div className="flow-tooltip" role="tooltip" id={id}
      style={{ '--tip-left': `${position.x}px`, '--tip-top': `${position.y}px` }}>
      <div className="flow-tooltip-title">
        <strong>{row.symbol}</strong>
        <span className={side}>{side === 'up' ? 'Bullish' : 'Bearish'} #{rank}</span>
      </div>
      {row.name && <div className="flow-tooltip-name">{row.name}</div>}
      <div className="flow-tooltip-quote">
        <b>{Number.isFinite(row.price) ? `₹${formatPrice(row.price)}` : '—'}</b>
        <span className={side}>{formatPercent(row.pct)}</span>
      </div>
      <dl>
        <dt>Rank by</dt><dd>{ranking[sort]}</dd>
        {sort === 'value' && row.valueText && <><dt>Traded value</dt><dd>₹{row.valueText}</dd></>}
        {sort === 'volume' && row.volumeText && <><dt>Volume</dt><dd>{row.volumeText}</dd></>}
        {fromOpen !== null && <><dt>From open</dt><dd>{formatPercent(fromOpen)}</dd></>}
        {Number.isFinite(row.momentum) && momentumMinutes > 0 && <>
          <dt>~{momentumMinutes}m change</dt><dd>{formatPercent(row.momentum)}</dd>
        </>}
      </dl>
    </div>
  );
}

export const Flow = React.memo(function Flow({ up, down, sort, reduced, activeId, onHighlight, onSelect, formatPrice, formatPercent }) {
  const container = useRef(null);
  const tooltipId = useId();
  const [position, setPosition] = useState({ x: 8, y: 8 });
  const entries = useMemo(() => sides.flatMap(side => (side === 'up' ? up : down).map((row, index) => ({
    ...curve(side, index), row, side, rank: index + 1,
  }))), [up, down]);
  const active = entries.find(entry => entry.row.id === activeId);

  const highlight = (event, entry) => {
    if (event.pointerType === 'touch') return;
    const bounds = container.current.getBoundingClientRect();
    const focus = event.type === 'focus';
    const x = focus ? bounds.width * .65 : event.clientX - bounds.left;
    const y = focus ? entry.y / 600 * bounds.height : event.clientY - bounds.top;
    setPosition({
      x: x + 12,
      y: y > bounds.height - 155 ? y - 145 : y + 14,
    });
    onHighlight(entry.row.id);
  };

  return (
    <div className="flow" ref={container} data-flow-active={Boolean(active) || undefined}>
      <div className="flow-legend"><span><i /> BULLISH FLOW</span><span><i /> BEARISH FLOW</span></div>
      <svg className="flow-svg" viewBox="0 0 394 600" preserveAspectRatio="none" role="group" aria-label="Ranked stock curves">
        <defs>
          <filter id="flow-glow"><feGaussianBlur stdDeviation="3" /></filter>
          <pattern id="flow-dots" width="14" height="16" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".65" fill="#786578" opacity=".27" /></pattern>
        </defs>
        <rect width="394" height="600" fill="url(#flow-dots)" />
        <path d="M0 25 H238 L265 50 M265 50 V566 M318 50 V566 M2 300 H394" stroke="#85718d" strokeWidth=".7" fill="none" strokeDasharray="2 3" opacity=".55" />
        {!entries.length && idleCurves.map(({ path, side, key }) => (
          <path key={key} d={path} className={`flow-trace ${side}`} opacity=".08" />
        ))}
        {entries.map(entry => {
          const { row, path, side, rank } = entry;
          return (
            <g key={row.id} className={`flow-stock ${side}`} role="button" tabIndex={0}
              aria-label={`Open ${row.symbol} details, ${side === 'up' ? 'bullish' : 'bearish'} rank ${rank}, ${ranking[sort]}`}
              aria-describedby={active === entry ? tooltipId : undefined}
              onPointerEnter={event => highlight(event, entry)} onPointerLeave={() => onHighlight(null)}
              onFocus={event => highlight(event, entry)} onBlur={() => onHighlight(null)}
              onClick={() => onSelect(row)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelect(row);
                } else if (event.key === 'Escape') {
                  onHighlight(null);
                }
              }}>
              <path className="flow-trace" d={path} />
              {!reduced && rank % 4 === 1 && <path className="flow-pulse flow-stock-pulse" d={path}
                pathLength={230} strokeDasharray="4 226" style={{ animationDelay: `-${rank * .67}s` }} />}
              <path className="flow-hit" d={path} />
            </g>
          );
        })}
        {active && <g className={`flow-highlight ${active.side}`} aria-hidden="true">
          <path d={active.path} className="flow-halo" />
          <path d={active.path} className="flow-highlight-line" />
          <circle cx="390" cy={active.y} r="3" />
        </g>}
        <g aria-hidden="true" pointerEvents="none">
          {[50, 300, 566].map((y, i) => (
            <g key={y} fill={i === 1 ? '#efe6ff' : i === 0 ? '#ff63b2' : '#bc79ff'}>
              <circle cx="265" cy={y} r="5" filter="url(#flow-glow)" />
              <circle cx="265" cy={y} r="2.2" />
              <circle cx="318" cy={y} r="2" />
            </g>
          ))}
          <circle cx="2" cy="300" r="13" fill="#fda6ff" filter="url(#flow-glow)" opacity=".9" />
          <circle cx="2" cy="300" r="3.5" fill="white" />
        </g>
      </svg>
      <div className="flow-caption">MARKET FLOW</div>
      {active && <FlowTooltip entry={active} sort={sort} id={tooltipId} position={position}
        formatPrice={formatPrice} formatPercent={formatPercent} />}
    </div>
  );
});
