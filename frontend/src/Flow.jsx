import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FLOW_HEIGHT, FLOW_WIDTH, flowCurveY, flowRankLabel, layoutFlow, nearestFlowCurve } from './flow-layout.js';

const ranking = { pct: 'Change %', value: 'Traded value', volume: 'Volume' };

function FlowTooltip({ entry, sort, id, position, formatPrice, formatPercent }) {
  const { row, side, rank } = entry;
  const fromOpen = row.open > 0 && Number.isFinite(row.price) ? (row.price / row.open - 1) * 100 : null;
  const momentumMinutes = Math.round(row.momentumSeconds / 60);
  return (
    <div className="flow-tooltip" role="tooltip" id={id}
      style={{ '--tip-left': `${position.x}px`, '--tip-top': `${position.y}px` }}>
      <div className="flow-tooltip-title">
        <strong>{row.symbol}</strong>
        <span className={side}>{flowRankLabel(entry)}</span>
      </div>
      {row.name && <div className="flow-tooltip-name">{row.name}</div>}
      <div className="flow-tooltip-quote">
        <b>{Number.isFinite(row.price) ? `₹${formatPrice(row.price)}` : 'Quote unavailable'}</b>
        <span className={side}>{formatPercent(row.pct)}</span>
      </div>
      <dl>
        {rank != null && <><dt>Rank by</dt><dd>{ranking[sort]}</dd></>}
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

const FlowLines = React.memo(function FlowLines({ curves, reduced }) {
  return curves.map(({ row, path, side, rank }) => (
    <g key={row.id} className={`flow-stock ${side}${rank != null && rank <= 18 ? ' flow-stock--leader' : ''}`} aria-hidden="true">
      <path className="flow-trace" d={path} data-stock-id={row.id} />
      {!reduced && (side === 'up' || side === 'down') && rank != null && rank <= 18 && rank % 4 === 1 && (
        <path className="flow-pulse flow-stock-pulse" d={path} pathLength={230} strokeDasharray="4 226"
          style={{ animationDelay: `-${rank * .67}s` }} />
      )}
    </g>
  ));
}, (before, after) => before.reduced === after.reduced && before.curves.length === after.curves.length
  && before.curves.every((curve, index) => {
    const next = after.curves[index];
    return curve.row.id === next.row.id && curve.path === next.path && curve.side === next.side && curve.rank === next.rank;
  }));

function revealCurve(viewport, svg, y) {
  const plot = svg.getBoundingClientRect();
  const area = viewport.getBoundingClientRect();
  const endpoint = plot.top + y / FLOW_HEIGHT * plot.height;
  if (endpoint < area.top || endpoint > area.bottom) {
    viewport.scrollTop += endpoint - area.top - area.height / 2;
  }
}

export const Flow = React.memo(function Flow({ groups, sort, reduced, activeId, gridHoverId, onHighlight, onSelect, formatPrice, formatPercent }) {
  const container = useRef(null);
  const viewport = useRef(null);
  const svg = useRef(null);
  const lastInspected = useRef(null);
  const geometryCache = useRef(new Map());
  const tooltipId = useId();
  const [position, setPosition] = useState({ x: 8, y: 8 });
  const [zoomed, setZoomed] = useState(false);
  const { curves, zoomHeight } = useMemo(() => layoutFlow(groups, geometryCache.current), [groups]);
  const active = activeId == null ? null : curves.find(curve => curve.row.id === activeId);
  const fromGrid = gridHoverId == null ? null : curves.find(curve => curve.row.id === gridHoverId);
  const highlighted = fromGrid ?? active;
  const showTooltip = active && !fromGrid;
  const gridCurveY = fromGrid?.y;
  const pending = groups.pending.length;

  useLayoutEffect(() => {
    if (zoomed && gridCurveY != null) revealCurve(viewport.current, svg.current, gridCurveY);
  }, [zoomed, gridCurveY]);

  const highlight = (entry, clientX, clientY) => {
    if (entry?.row.id === activeId || (!entry && activeId == null)) return;
    if (entry) {
      lastInspected.current = entry.row.id;
      const bounds = container.current.getBoundingClientRect();
      const y = clientY - bounds.top;
      setPosition({
        x: clientX - bounds.left + 12,
        y: y > bounds.height - 155 ? y - 145 : y + 14,
      });
    }
    onHighlight(entry?.row.id ?? null);
  };

  const pointedCurve = event => {
    const bounds = svg.current.getBoundingClientRect();
    const scaleY = FLOW_HEIGHT / bounds.height;
    return nearestFlowCurve(curves,
      (event.clientX - bounds.left) * FLOW_WIDTH / bounds.width,
      (event.clientY - bounds.top) * scaleY, 8 * scaleY, activeId);
  };

  const inspect = index => {
    const entry = curves[index];
    if (!entry) return;
    const labelX = 382;
    const labelY = flowCurveY(entry, labelX);
    revealCurve(viewport.current, svg.current, labelY);
    const bounds = svg.current.getBoundingClientRect();
    highlight(entry, bounds.left + bounds.width * labelX / FLOW_WIDTH, bounds.top + labelY / FLOW_HEIGHT * bounds.height);
  };

  const navigate = event => {
    const current = active ? curves.indexOf(active) : -1;
    if (event.key === 'Escape') {
      onHighlight(null);
    } else if ((event.key === 'Enter' || event.key === ' ') && active) {
      event.preventDefault();
      onSelect(active.row);
    } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const last = curves.length - 1;
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? last
        : Math.max(0, Math.min(last, current + (event.key === 'ArrowUp' ? -1 : 1)));
      inspect(index);
    }
  };

  return (
    <div className="flow" ref={container} data-flow-active={Boolean(highlighted) || undefined}>
      <div className="flow-controls">
        <div className="flow-counts">
          <span className="up"><i /> Bullish <b>{groups.up.length}</b></span>
          <span className="down"><i /> Bearish <b>{groups.down.length}</b></span>
          {pending > 0 && <span><i /> Awaiting quote <b>{pending}</b></span>}
        </div>
        {curves.length > 0 && <button type="button" className="flow-zoom" aria-pressed={zoomed} onClick={() => {
          viewport.current.scrollTop = 0;
          onHighlight(null);
          setZoomed(!zoomed);
        }}>{zoomed ? 'Show overview' : 'Zoom lines'}</button>}
      </div>
      <div className="flow-viewport" ref={viewport} data-flow-zoomed={zoomed || undefined}
        onScroll={() => { if (document.activeElement !== svg.current) onHighlight(null); }}>
        <svg ref={svg} className="flow-svg" viewBox={`0 0 ${FLOW_WIDTH} ${FLOW_HEIGHT}`} preserveAspectRatio="none"
          style={zoomed ? { height: `max(100%, ${zoomHeight}px)` } : undefined}
          role="group" tabIndex={curves.length ? 0 : undefined}
          aria-label={`Nifty 500 network, ${curves.length} stock curves. Use arrow keys to inspect and Enter to open a stock.`}
          aria-describedby={showTooltip ? tooltipId : undefined}
          onPointerMove={event => {
            if (event.pointerType === 'touch') return;
            highlight(pointedCurve(event), event.clientX, event.clientY);
          }}
          onPointerLeave={() => { if (document.activeElement !== svg.current) onHighlight(null); }}
          onClick={event => {
            const entry = pointedCurve(event);
            if (entry) {
              lastInspected.current = entry.row.id;
              onSelect(entry.row);
            }
          }}
          onFocus={event => {
            if (event.currentTarget.matches(':focus-visible')) {
              inspect(Math.max(0, curves.findIndex(curve => curve.row.id === lastInspected.current)));
            }
          }}
          onBlur={() => onHighlight(null)} onKeyDown={navigate}>
          <defs>
            <pattern id="flow-dots" width="14" height="16" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r=".65" fill="#786578" opacity=".27" />
            </pattern>
          </defs>
          <rect width={FLOW_WIDTH} height={FLOW_HEIGHT} fill="url(#flow-dots)" />
          <path d="M98 24 V576 M196 24 V576 M294 24 V576 M6 300 H390" stroke="#85718d" strokeWidth=".7"
            vectorEffect="non-scaling-stroke" fill="none" strokeDasharray="2 3" opacity=".55" />
          <FlowLines curves={curves} reduced={reduced} />
          {highlighted && <g className={`flow-highlight ${highlighted.side}`} aria-hidden="true">
            <path d={highlighted.path} className="flow-halo" />
            <path d={highlighted.path} className="flow-highlight-line" />
            <line x1="386" x2="390" y1={highlighted.y} y2={highlighted.y} stroke="currentColor"
              strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </g>}
        </svg>
      </div>
      {showTooltip && <FlowTooltip entry={active} sort={sort} id={tooltipId} position={position}
        formatPrice={formatPrice} formatPercent={formatPercent} />}
    </div>
  );
});
