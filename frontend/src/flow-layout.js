import { rankMovers } from './chart-utils.js';

export const FLOW_WIDTH = 394;
export const FLOW_HEIGHT = 600;
export const FLOW_ORIGIN_X = 6;
export const FLOW_ORIGIN_Y = FLOW_HEIGHT / 2;
export const formatDisplacement = value => Number.isFinite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(2)}×` : '—';

export const FLOW_WEAVE_END = 374;
export const FLOW_END_X = 390;
const steps = 16;
const stepWidth = (FLOW_WEAVE_END - FLOW_ORIGIN_X) / steps;
const sideName = { up: 'Bullish', down: 'Bearish', pending: 'Awaiting quote' };

export function flowRankLabel({ side, rank }) {
  if (side === 'pending') return sideName[side];
  return rank == null ? `${sideName[side]} · Unranked` : `${sideName[side]} #${rank}`;
}

export const FLOW_SIGNAL_PHASES = 12;

export function flowSignalPhases(curves) {
  // Space signals across the stock IDs so a ranking change preserves their timing.
  const ids = curves.map(({ row }) => row.id).sort();
  const selected = ids.filter((_, index) => Math.round((index + 1) * .7) > Math.round(index * .7));
  return new Map(selected.map((id, index) => [id, index % FLOW_SIGNAL_PHASES]));
}

export function rankFlowStocks(rows, sort) {
  const bySide = { up: [], down: [], pending: [] };
  for (const row of rows) {
    const change = sort === 'displacement' ? row.fromOpen : row.pct;
    if (sort !== 'displacement' && change === 0) continue;
    const side = Number.isFinite(change) ? change > 0 ? 'up' : 'down' : 'pending';
    bySide[side].push(row);
  }
  const prepare = side => {
    const ranked = rankMovers(bySide[side], side, Infinity, sort);
    const rankedIds = new Set(ranked.map(row => row.id));
    return [
      ...ranked.map((row, index) => ({ row, side, rank: index + 1 })),
      ...bySide[side].filter(row => !rankedIds.has(row.id))
        .sort((a, b) => a.symbol.localeCompare(b.symbol)).map(row => ({ row, side, rank: null })),
    ];
  };
  return {
    up: prepare('up'),
    down: prepare('down'),
    pending: bySide.pending.map(row => ({ row, side: 'pending', rank: null })),
  };
}

const limit = (value, low, high) => Math.max(low, Math.min(high, value));
const format = value => value.toFixed(2);
const smoothStep = value => value * value * (3 - 2 * value);

function weaveCurve(id, y, first, last, quiet, phaseShift = 0) {
  let seed = 0;
  for (const char of String(id)) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const phase = random() * 2 * Math.PI;
  const turns = 1.5 + random() * 2.2;
  const offset = random() * 2 * Math.PI;
  const launch = .03 + random() * .5;
  const travel = Math.min(.26 + random() * .38, .96 - launch);
  const sidePhase = y < FLOW_ORIGIN_Y ? .4 : 2.4;
  const points = Array.from({ length: steps }, (_, index) => {
    const progress = index / steps;
    const rise = smoothStep(limit((progress - launch) / travel, 0, 1));
    const spread = .16 * progress + .64 * rise + .2 * progress ** 2;
    const bend = Math.sin(phase + progress * turns * 2 * Math.PI + phaseShift) * .62
      + Math.sin(offset + progress * 39 - phaseShift * .5) * .23 + (random() - .5) * .29;
    const edge = bend < 0 ? first : last;
    const strength = Math.abs(bend) * (quiet ? .35 : .95) * (1 - progress) ** .62;
    const target = y + (edge - y) * strength;
    // Uneven rises and a rippled edge keep the silhouette from becoming a clean arc.
    const ripple = quiet ? 0 : Math.sin(progress * Math.PI)
      * (.15 * Math.sin(progress * 22 + sidePhase) + .055 * Math.sin(progress * 43 - sidePhase));
    const point = FLOW_ORIGIN_Y + (target - FLOW_ORIGIN_Y) * spread * (1 + ripple);
    return Number(format(limit(point, 10, FLOW_HEIGHT - 10)));
  });
  points.push(y);

  // Uniform x control points let drawing and pointer selection use the same cubics.
  const segments = [];
  for (let index = 0; index < steps; index++) {
    const a = points[index], b = points[index + 1];
    const before = points[index - 1] ?? a, after = points[index + 2] ?? b;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const c = Number(format(limit(a + (b - before) / 6, lo, hi)));
    const d = Number(format(limit(b - (after - a) / 6, lo, hi)));
    segments.push({ a, b, c, d });
  }
  return { segments, phase };
}

export function layoutFlow({ up, down, pending }, cache = new Map()) {
  const total = up.length + down.length + pending.length;
  const pendingHalf = limit((up.length || down.length ? 45 : 144) * pending.length / (total || 1), 4, 144);
  const bands = [
    { entries: up, first: 25, last: FLOW_ORIGIN_Y },
    { entries: pending, first: FLOW_ORIGIN_Y - pendingHalf, last: FLOW_ORIGIN_Y + pendingHalf },
    { entries: [...down].reverse(), first: FLOW_ORIGIN_Y, last: FLOW_HEIGHT - 25 },
  ];
  const spacing = band => (band.last - band.first) / band.entries.length;
  const curves = bands.flatMap(band => band.entries.map((entry, index) => {
    const y = Number(format(band.first + (index + .5) * spacing(band)));
    const quiet = entry.side === 'pending';
    const old = cache.get(entry.row.id);
    const { first, last } = band;
    let geometry = old;
    if (!old || old.y !== y || old.first !== first || old.last !== last || old.quiet !== quiet) {
      const { phase, ...rest } = weaveCurve(entry.row.id, y, first, last, quiet);
      const sway = weaveCurve(entry.row.id, y, first, last, quiet, 1.05);
      const duration = 11 + 2 * phase / Math.PI;
      geometry = { y, first, last, quiet, ...rest, sway, duration, offset: duration * phase / (2 * Math.PI) };
    }
    cache.set(entry.row.id, geometry);
    return { ...entry, ...geometry };
  }));
  const liveIds = new Set(curves.map(curve => curve.row.id));
  for (const id of cache.keys()) {
    if (!liveIds.has(id)) cache.delete(id);
  }
  return curves;
}

function interpolationAt(x) {
  const along = (x - FLOW_ORIGIN_X) / stepWidth;
  const index = Math.floor(along);
  const t = along - index, u = 1 - t;
  return { index, a: u ** 3, b: t ** 3, c: 3 * u ** 2 * t, d: 3 * u * t ** 2 };
}

export function flowSway(curve, seconds) {
  if (seconds == null) return 0;
  const cycle = (seconds + curve.offset) % curve.duration / curve.duration;
  const progress = 1 - Math.abs(2 * cycle - 1);
  return progress * progress * (3 - 2 * progress);
}

function ordinate(curve, at, seconds) {
  if (!at) return curve.y;
  const evaluate = ({ a, b, c, d }) => a * at.a + b * at.b + c * at.c + d * at.d;
  const rest = evaluate(curve.segments[at.index]);
  if (seconds == null) return rest;
  return rest + (evaluate(curve.sway.segments[at.index]) - rest) * flowSway(curve, seconds);
}

export function flowCurveY(curve, x, seconds) {
  return ordinate(curve, x < FLOW_WEAVE_END ? interpolationAt(Math.max(FLOW_ORIGIN_X, x)) : null, seconds);
}

export function nearestFlowCurve(curves, x, y, tolerance, preferredId, seconds) {
  if (x <= FLOW_ORIGIN_X || x > FLOW_END_X) return null;
  const at = x < FLOW_WEAVE_END ? interpolationAt(x) : null;
  let closest = null, distance = tolerance;
  for (const curve of curves) {
    const gap = Math.abs(ordinate(curve, at, seconds) - y);
    if (gap < distance || (gap === distance && (!closest || curve.row.id === preferredId))) {
      closest = curve;
      distance = gap;
    }
  }
  return closest;
}
