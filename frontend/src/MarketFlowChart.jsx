import React, { memo, useEffect, useMemo, useState } from 'react';

const WIDTH = 420;
const HEIGHT = 580;
const LEFT = 46;
const RIGHT = 406;
const TOP = 15;
const BOTTOM = 545;

function plotRows(rows) {
  if (!rows.length) return null;
  let start = Infinity, end = -Infinity, low = 0, high = 0;
  for (const row of rows) {
    for (const [time, change] of row.points) {
      start = Math.min(start, time);
      end = Math.max(end, time);
      low = Math.min(low, change);
      high = Math.max(high, change);
    }
  }
  const padding = Math.max(.25, (high - low) * .1);
  low -= padding;
  high += padding;
  const x = time => start === end ? (LEFT + RIGHT) / 2
    : LEFT + (time - start) * (RIGHT - LEFT) / (end - start);
  const y = change => BOTTOM - (change - low) * (BOTTOM - TOP) / (high - low);
  const lines = rows.map(row => {
    const points = row.points.map(([time, change]) => ({x: x(time), y: y(change)}));
    return { ...row, points, path: points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' '),
      change: row.points.at(-1)[1] };
  });
  return { lines, start, end, zero: y(0), ticks: [high, (high + low) / 2, low] };
}

function nearestLine(lines, x, y, scaleX, scaleY) {
  let closest = null, best = 8 ** 2;
  for (const line of lines) {
    const points = line.points;
    for (let i = points.length > 1 ? 1 : 0; i < points.length; i++) {
      const a = points[Math.max(0, i - 1)], b = points[i];
      if (x < a.x - 8 / scaleX || x > b.x + 8 / scaleX) continue;
      const dx = (b.x - a.x) * scaleX, dy = (b.y - a.y) * scaleY;
      const px = (x - a.x) * scaleX, py = (y - a.y) * scaleY;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      const distance = (px - dx * t) ** 2 + (py - dy * t) ** 2;
      if (distance < best) {
        best = distance;
        closest = line;
      }
    }
  }
  return closest;
}

function StockLine({ line, highlighted }) {
  const className = `flow-stock-line flow-stock-line--${line.change >= 0 ? 'up' : 'down'}${highlighted ? ' flow-stock-line--highlighted' : ''}`;
  return line.points.length === 1
    ? <circle className={className} cx={line.points[0].x} cy={line.points[0].y} r={highlighted ? 4 : 2} />
    : <path className={className} d={line.path} vectorEffect="non-scaling-stroke" />;
}

export const MarketFlowChart = memo(function MarketFlowChart({ api, sector, clearSector, formatTime, formatPercent }) {
  const index = sector?.index ?? null;
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    setHover(null);
    const controller = new AbortController();
    const url = `${api}/api/flow${index ? `?index=${encodeURIComponent(index)}` : ''}`;
    let timer;
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error('Stock lines unavailable');
        const data = await response.json();
        if (!controller.signal.aborted) {
          setResult({ index, data });
          setFailure(null);
        }
      } catch {
        if (!controller.signal.aborted) setFailure({ index });
      }
      if (!controller.signal.aborted) timer = setTimeout(load, 10_000);
    }
    timer = setTimeout(load, index ? 110 : 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, index]);

  const data = result?.index === index ? result.data : undefined;
  const chart = useMemo(() => plotRows(data?.rows ?? []), [data]);
  const paths = useMemo(() => chart?.lines.map(line => <StockLine key={line.symbol} line={line} />), [chart]);
  const highlighted = hover?.index === index && chart?.lines.find(line => line.symbol === hover.symbol);
  function inspect(event) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const scaleX = bounds.width / WIDTH, scaleY = bounds.height / HEIGHT;
    const x = (event.clientX - bounds.left) / scaleX, y = (event.clientY - bounds.top) / scaleY;
    const line = nearestLine(chart.lines, x, y, scaleX, scaleY);
    setHover(line ? { index, symbol: line.symbol, left: event.clientX - bounds.left, top: event.clientY - bounds.top } : null);
  }

  return (
    <section className={`flow market-flow-chart${sector ? ' market-flow-chart--sector' : ''}`} aria-label="Market flow">
      <header className="flow-chart-header">
        <div><h2>{sector?.name ?? 'Market flow'}</h2><span>Change vs previous close</span></div>
        {sector && <button className="flow-clear" type="button" onClick={clearSector}>All stocks</button>}
      </header>
      {!chart ? (
        <p className="flow-empty" role="status">{failure?.index === index ? 'Stock lines unavailable' : data ? 'No price observations yet' : 'Loading stock lines…'}</p>
      ) : (
        <div className="flow-chart-plot">
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img"
            aria-label={`${chart.lines.length} stock price paths for ${sector?.name ?? 'Nifty 500'}, change from previous close`}
            onPointerMove={inspect} onPointerDown={inspect}
            onPointerLeave={event => { if (event.pointerType !== 'touch') setHover(null); }}>
            {chart.ticks.map((_, i) => {
              const y = TOP + i * (BOTTOM - TOP) / 2;
              return <line key={i} className="flow-grid" x1={LEFT} x2={RIGHT} y1={y} y2={y} />;
            })}
            <line className="flow-zero" x1={LEFT} x2={RIGHT} y1={chart.zero} y2={chart.zero} />
            <g className={highlighted ? 'flow-chart-lines flow-chart-lines--dimmed' : 'flow-chart-lines'}>{paths}</g>
            {highlighted && <StockLine line={highlighted} highlighted />}
          </svg>
          {chart.ticks.map((tick, i) => (
            <span className="flow-axis flow-axis-value" key={i}
              style={{ top: `${(TOP + i * (BOTTOM - TOP) / 2) * 100 / HEIGHT}%` }}>{formatPercent(tick)}</span>
          ))}
          <span className="flow-axis flow-axis-start">{formatTime(chart.start * 1000).slice(0, 5)}</span>
          {chart.end !== chart.start && <span className="flow-axis flow-axis-end">{formatTime(chart.end * 1000).slice(0, 5)} IST</span>}
          {highlighted && <div className="flow-stock-tooltip" role="tooltip"
            style={{ left: `clamp(4px, ${hover.left + 10}px, calc(100% - 166px))`, top: `clamp(2px, ${hover.top - 54}px, calc(100% - 65px))` }}>
            <b>{highlighted.symbol}</b> <span>{formatPercent(highlighted.change)}</span>
            {highlighted.name !== highlighted.symbol && <small>{highlighted.name}</small>}
          </div>}
        </div>
      )}
      {data && <div className="flow-chart-footer">{data.rows.length} of {data.total} stocks with price observations</div>}
    </section>
  );
});
