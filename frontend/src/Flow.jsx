import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FlowCanvas } from './FlowCanvas.jsx';
import { FLOW_HEIGHT, FLOW_ORIGIN_X, FLOW_ORIGIN_Y, FLOW_WEAVE_END, FLOW_WIDTH, flowCurveY, flowRankLabel, formatDisplacement, layoutFlow, nearestFlowCurve } from './flow-layout.js';

function FlowTooltip({ entry, id, position, formatPrice, formatPercent }) {
  const { row, side } = entry;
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
        {row.sector && <><dt>Sector</dt><dd>{row.sector}</dd></>}
        {Number.isFinite(row.displacement) && <>
          <dt>Displacement</dt><dd>{formatDisplacement(row.displacement)}</dd>
        </>}
        {fromOpen !== null && <><dt>From open</dt><dd>{formatPercent(row.fromOpen ?? fromOpen)}</dd></>}
        {Number.isFinite(row.momentum) && momentumMinutes > 0 && <>
          <dt>~{momentumMinutes}m change</dt><dd>{formatPercent(row.momentum)}</dd>
        </>}
      </dl>
    </div>, document.body
  );
}

export const Flow = React.memo(function Flow({ groups, reduced, legendRef, activeId, gridHover, activeSector, sectorPinned, onHighlight, onSelect, formatPrice, formatPercent }) {
  const svg = useRef(null);
  const lastInspected = useRef(null);
  const rendered = useRef(null);
  const geometryCache = useRef(new Map());
  const tooltipId = useId();
  const [prefersReduced, setPrefersReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setPrefersReduced(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);
  const still = reduced || prefersReduced;
  const [position, setPosition] = useState({ x: 8, y: 8, follow: false });
  const curves = useMemo(() => layoutFlow(groups, geometryCache.current), [groups]);
  const sectorCurves = useMemo(() => activeSector ? curves.filter(curve => curve.row.sector === activeSector) : [], [curves, activeSector]);
  const inspectable = sectorPinned ? sectorCurves : curves;
  const active = activeId == null ? null : inspectable.find(curve => curve.row.id === activeId);
  const fromGrid = gridHover ? inspectable.find(curve => curve.row.id === gridHover.id) : null;
  const highlighted = activeSector && !sectorPinned ? null : fromGrid ?? active;
  const pending = groups.pending.length;
  const rails = [
    { side: 'up', first: curves[0], last: groups.up.length ? curves[groups.up.length - 1] : null },
    { side: 'down', first: curves[curves.length - groups.down.length], last: curves.at(-1) },
  ];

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
    const painted = rendered.current;
    const entries = painted?.curves ?? curves;
    const candidates = sectorPinned ? entries.filter(curve => curve.row.sector === activeSector) : entries;
    const pointed = nearestFlowCurve(candidates,
      (event.clientX - bounds.left) * FLOW_WIDTH / bounds.width,
      (event.clientY - bounds.top) * scaleY, 8 * scaleY, activeId,
      painted?.seconds);
    return pointed && inspectable.find(curve => curve.row.id === pointed.row.id);
  };

  const inspect = index => {
    const entry = inspectable[index];
    if (!entry) return;
    const labelX = 382;
    const labelY = flowCurveY(entry, labelX);
    const bounds = svg.current.getBoundingClientRect();
    highlight(entry, bounds.left + bounds.width * labelX / FLOW_WIDTH, bounds.top + labelY / FLOW_HEIGHT * bounds.height, false);
  };

  const navigate = event => {
    const current = active ? inspectable.indexOf(active) : -1;
    if (event.key === 'Escape') {
      onHighlight(null);
    } else if ((event.key === 'Enter' || event.key === ' ') && active) {
      event.preventDefault();
      onSelect(active.row);
    } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const last = inspectable.length - 1;
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? last
        : Math.max(0, Math.min(last, current + (event.key === 'ArrowUp' ? -1 : 1)));
      inspect(index);
    }
  };

  return (
    <div className="flow" data-flow-focused={Boolean(highlighted || activeSector) || undefined}>
      <div className="flow-counts" ref={legendRef}>
        <span className="up"><i /> Bullish <b>{groups.up.length}</b></span>
        <span className="down"><i /> Bearish <b>{groups.down.length}</b></span>
        {pending > 0 && <span><i /> Awaiting quote <b>{pending}</b></span>}
      </div>
      <div className="flow-viewport">
        <FlowCanvas curves={curves} sectorCurves={sectorCurves} highlighted={highlighted} still={still} rendered={rendered} />
        <svg ref={svg} className="flow-svg" viewBox={`0 0 ${FLOW_WIDTH} ${FLOW_HEIGHT}`} preserveAspectRatio="none"
          role="group" tabIndex={curves.length ? 0 : undefined}
          aria-label={`Nifty 500 network, ${curves.length} stock curves.${sectorPinned ? ` Inspecting ${activeSector}.` : ''} Use arrow keys to inspect and Enter to open a stock.`}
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
              inspect(Math.max(0, inspectable.findIndex(curve => curve.row.id === lastInspected.current)));
            }
          }}
          onBlur={() => onHighlight(null)} onKeyDown={navigate}>
          <defs>
            <pattern id="flow-dots" width="14" height="16" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r=".65" fill="#8456ab" opacity=".2" />
            </pattern>
          </defs>
          <rect width={FLOW_WIDTH} height={FLOW_HEIGHT} fill="url(#flow-dots)" />
          <path className="flow-grid" d="M98 24 V576 M196 24 V576 M294 24 V576 M6 100 H390 M6 200 H390 M6 400 H390 M6 500 H390" />
          <line className="flow-axis-glow" x1={FLOW_ORIGIN_X} x2={FLOW_WEAVE_END} y1={FLOW_ORIGIN_Y} y2={FLOW_ORIGIN_Y} />
          <line className="flow-axis" x1={FLOW_ORIGIN_X} x2={FLOW_WIDTH} y1={FLOW_ORIGIN_Y} y2={FLOW_ORIGIN_Y} />
          <g className="flow-rails" aria-hidden="true">
            {rails.filter(({ first, last }) => first && last && first.y !== last.y).map(({ side, first, last }) => {
              const end = side === 'up' ? first.y : last.y;
              const rail = `M${FLOW_WEAVE_END + 5} ${end} H${FLOW_WEAVE_END} V${FLOW_ORIGIN_Y}`;
              return <g className={`flow-rail ${side}`} key={side}>
                <path className="flow-rail-halo" d={rail} />
                <path d={rail} />
              </g>;
            })}
          </g>
          {curves.length > 0 && <g className="flow-origin" aria-hidden="true">
            <ellipse cx={FLOW_ORIGIN_X} cy={FLOW_ORIGIN_Y} rx="9" ry="5" />
            <line x1={FLOW_ORIGIN_X} x2={FLOW_ORIGIN_X} y1={FLOW_ORIGIN_Y} y2={FLOW_ORIGIN_Y} />
          </g>}
        </svg>
        {highlighted && <FlowTooltip entry={highlighted} id={tooltipId} position={fromGrid ? gridHover.position : position}
          formatPrice={formatPrice} formatPercent={formatPercent} />}
      </div>
    </div>
  );
});
