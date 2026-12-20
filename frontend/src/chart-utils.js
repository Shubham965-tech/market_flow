// Pure helpers shared by the dashboard and its tests.
export function sortSectors(rows) {
  return [...rows].sort((a, b) => {
    const av = Number.isFinite(a.pct), bv = Number.isFinite(b.pct);
    if (av !== bv) return av ? -1 : 1;
    if (!av) return 0;
    return b.pct - a.pct;
  });
}

export function summarizeSectors(stocks) {
  const sectors = new Map();
  for (const { sector, pct } of stocks) {
    if (!sector) continue;
    if (!sectors.has(sector)) sectors.set(sector, { name: sector, count: 0, quoted: 0, changeSum: 0 });
    const summary = sectors.get(sector);
    summary.count++;
    if (Number.isFinite(pct)) {
      summary.quoted++;
      summary.changeSum += pct;
    }
  }
  return sortSectors([...sectors.values()].map(({ name, count, quoted, changeSum }) => ({
    name, count, pct: quoted ? changeSum / quoted : null,
  })));
}

export function observedPoints(history = []) {
  const unique = new Map();
  for (const p of history) {
    const ms = Date.parse(p.t);
    if (Number.isFinite(ms) && Number.isFinite(p.price)) unique.set(ms, {...p, ms});
  }
  return [...unique.values()].sort((a,b) => a.ms-b.ms);
}

// Shape-preserving cubic Hermite interpolation. Each segment stays between
// its two observed prices; no overshoot or synthetic observations are added.
export function smoothPath(points) {
  if (!points.length) return '';
  const first = points[0];
  let path = `M ${first.x} ${first.y}`;
  if (points.length === 1) return path;
  const dx = points.slice(1).map((p,i) => p.x-points[i].x);
  const slope = points.slice(1).map((p,i) => (p.y-points[i].y)/dx[i]);
  const tangent = points.map((_,i) => {
    if (i === 0) return slope[0];
    if (i === points.length-1) return slope.at(-1);
    const a=slope[i-1], b=slope[i];
    if (!a || !b || Math.sign(a)!==Math.sign(b)) return 0;
    const w1=2*dx[i]+dx[i-1], w2=dx[i]+2*dx[i-1];
    return (w1+w2)/(w1/a+w2/b);
  });
  // Limit endpoint tangents to avoid crossing either observed price.
  for (let i=0;i<slope.length;i++) {
    if (!slope[i]) { tangent[i]=0; tangent[i+1]=0; continue; }
    const a=tangent[i]/slope[i], b=tangent[i+1]/slope[i];
    const radius=Math.hypot(a,b);
    if (radius>3) { const scale=3/radius; tangent[i]*=scale; tangent[i+1]*=scale; }
  }
  for (let i=0;i<dx.length;i++) {
    const a=points[i], b=points[i+1], step=dx[i]/3;
    // Clamp control-point heights to the endpoint interval as an extra bound.
    const lo=Math.min(a.y,b.y), hi=Math.max(a.y,b.y);
    const limit=y=>Math.max(lo,Math.min(hi,y));
    path+=` C ${a.x+step} ${limit(a.y+step*tangent[i])} ${b.x-step} ${limit(b.y-step*tangent[i+1])} ${b.x} ${b.y}`;
  }
  return path;
}

// Displacement follows the session open. Other rankings use the previous close.
export function rankMovers(rows, side, limit = 18, metric = 'pct') {
  const tie = (a, b) => String(a.symbol).localeCompare(String(b.symbol)) || String(a.id).localeCompare(String(b.id));
  if (metric === 'displacement') {
    return rows.filter(row => Number.isFinite(row.fromOpen) && Number.isFinite(row.displacement)
      && (side === 'up' ? row.fromOpen > 0 : row.fromOpen <= 0))
      .sort((a, b) => (side === 'up' ? b.displacement - a.displacement : a.displacement - b.displacement) || tie(a, b))
      .slice(0, limit);
  }
  const change = (a,b) => side === 'up' ? b.pct-a.pct : a.pct-b.pct;
  const direction = { up: 1, down: -1, flat: 0 }[side];
  return rows.filter(r => Math.sign(r.pct) === direction && Number.isFinite(r.pct) && (metric === 'pct' || Number.isFinite(r[metric])))
    .sort((a,b) => (metric === 'pct' ? change(a,b) : b[metric]-a[metric]) || change(a,b) || tie(a,b))
    .slice(0,limit);
}

// Binary search for the nearest actual observation, never a fabricated price.
// On an exact midpoint prefer the earlier observation.
export function nearestPointIndex(points, ms) {
  if (!points.length || !Number.isFinite(ms)) return -1;
  let lo=0, hi=points.length-1;
  while (lo<hi) {
    const mid=Math.floor((lo+hi)/2);
    if (points[mid].ms<ms) lo=mid+1; else hi=mid;
  }
  return lo>0 && ms-points[lo-1].ms<=points[lo].ms-ms ? lo-1 : lo;
}

// Merge all completed candles and live observations, preferring actual ticks
// at identical timestamps. Never discard a candle just because an older tick exists.
export function mergeSessionHistory(candles, ticks, day) {
  return observedPoints([...(candles || []), ...(ticks || [])].filter(p => !day || p.t?.slice(0,10) === day));
}
