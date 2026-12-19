import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FLOW_HEIGHT, FLOW_WIDTH, FLOW_RANKINGS, flowCurveY, flowRankLabel, formatDisplacement, layoutFlow, nearestFlowCurve } from './flow-layout.js';

function FlowTooltip({ entry, sort, id, position, formatPrice, formatPercent }) {
  const { row, side, rank } = entry;
  const fromOpen = row.open > 0 && Number.isFinite(row.price) ? (row.price / row.open - 1) * 100 : null;
  const momentumMinutes = Math.round(row.momentumSeconds / 60);
  const tooltip = useRef(null);

  useLayoutEffect(() => {
    const element = tooltip.current;
    const screen = document.documentElement;
    const gap = 12, inset = 8;
    let { x, y } = position;
    let width, height;
    const axis = (point, size, available) => {
      const near = point + gap;
      const offset = near + size <= available - inset ? near : point - size - gap;
      return Math.max(inset, Math.min(offset, available - size - inset));
    };
    const place = () => {
      const left = axis(x, width, screen.clientWidth);
      const top = axis(y, height, screen.clientHeight);
      element.style.transform = `translate(${left}px, ${top}px)`;
    };
    const measure = () => {
      width = element.offsetWidth;
      height = element.offsetHeight;
      place();
    };
    const follow = event => {
      if (event.pointerType === 'touch') return;
      x = event.clientX;
      y = event.clientY;
      place();
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    if (position.follow) window.addEventListener('pointermove', follow, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      if (position.follow) window.removeEventListener('pointermove', follow);
    };
  }, [position]);

  return createPortal(
    <div className="flow-tooltip" role="tooltip" id={id} ref={tooltip}>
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
        {rank != null && <><dt>Rank by</dt><dd>{FLOW_RANKINGS[sort]}</dd></>}
        {sort === 'displacement' && Number.isFinite(row.displacement) && <>
          <dt>Displacement</dt><dd>{formatDisplacement(row.displacement)}</dd>
          <dt>{row.adr20Fallback ? 'ADR fallback' : `ADR (${row.adr20Sessions} sessions)`}</dt>
          <dd>{formatPercent(row.adr20).replace(/^\+/, '')}</dd>
        </>}
        {sort === 'value' && row.valueText && <><dt>Traded value</dt><dd>₹{row.valueText}</dd></>}
        {sort === 'volume' && row.volumeText && <><dt>Volume</dt><dd>{row.volumeText}</dd></>}
        {fromOpen !== null && <><dt>From open</dt><dd>{formatPercent(row.fromOpen ?? fromOpen)}</dd></>}
        {Number.isFinite(row.momentum) && momentumMinutes > 0 && <>
          <dt>~{momentumMinutes}m change</dt><dd>{formatPercent(row.momentum)}</dd>
        </>}
      </dl>
    </div>, document.body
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

export const Flow = React.memo(function Flow({ groups, sort, reduced, activeId, gridHover, onHighlight, onSelect, formatPrice, formatPercent }) {
  const svg = useRef(null);
  const lastInspected = useRef(null);
  const geometryCache = useRef(new Map());
  const tooltipId = useId();
  const [position, setPosition] = useState({ x: 8, y: 8, follow: false });
  const curves = useMemo(() => layoutFlow(groups, geometryCache.current), [groups]);
  const active = activeId == null ? null : curves.find(curve => curve.row.id === activeId);
  const fromGrid = gridHover ? curves.find(curve => curve.row.id === gridHover.id) : null;
  const highlighted = fromGrid ?? active;
  const pending = groups.pending.length;

  const highlight = (entry, x, y, follow) => {
    if (entry ? entry.row.id === activeId && follow === position.follow : activeId == null) return;
    if (entry) {
      lastInspected.current = entry.row.id;
      setPosition({ x, y, follow });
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
    const bounds = svg.current.getBoundingClientRect();
    highlight(entry, bounds.left + bounds.width * labelX / FLOW_WIDTH, bounds.top + labelY / FLOW_HEIGHT * bounds.height, false);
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
    <div className="flow" data-flow-active={Boolean(highlighted) || undefined}>
      <div className="flow-counts">
        <span className="up"><i /> Bullish <b>{groups.up.length}</b></span>
        <span className="down"><i /> Bearish <b>{groups.down.length}</b></span>
        {pending > 0 && <span><i /> Awaiting quote <b>{pending}</b></span>}
      </div>
      <div className="flow-viewport">
        <svg ref={svg} className="flow-svg" viewBox={`0 0 ${FLOW_WIDTH} ${FLOW_HEIGHT}`} preserveAspectRatio="none"
          role="group" tabIndex={curves.length ? 0 : undefined}
          aria-label={`Nifty 500 network, ${curves.length} stock curves. Use arrow keys to inspect and Enter to open a stock.`}
          aria-describedby={highlighted ? tooltipId : undefined}
          onPointerMove={event => {
            if (event.pointerType === 'touch') return;
            highlight(pointedCurve(event), event.clientX, event.clientY, true);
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
        {highlighted && <FlowTooltip entry={highlighted} sort={sort} id={tooltipId} position={fromGrid ? gridHover.position : position}
          formatPrice={formatPrice} formatPercent={formatPercent} />}
      </div>
    </div>
  );
});
