import { rankMovers } from './chart-utils.js';

export const FLOW_WIDTH = 394;
export const FLOW_HEIGHT = 600;

const origin = FLOW_HEIGHT / 2;
const startX = 2;
const fanX = 265;
const endX = 390;
const spreadAtStart = .04;
const sideName = { up: 'Bullish', down: 'Bearish', flat: 'Unchanged', pending: 'Awaiting quote' };

export function flowRankLabel({ side, rank }) {
  if (side === 'pending') return sideName[side];
  return rank == null ? `${sideName[side]} · Unranked` : `${sideName[side]} #${rank}`;
}

export function rankFlowStocks(rows, sort) {
  const bySide = { up: [], down: [], flat: [], pending: [] };
  for (const row of rows) {
    const side = Number.isFinite(row.pct) ? row.pct > 0 ? 'up' : row.pct < 0 ? 'down' : 'flat' : 'pending';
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
    neutral: [...prepare('flat'), ...bySide.pending.map(row => ({ row, side: 'pending', rank: null }))],
  };
}

export function layoutFlow({ up, down, neutral }) {
  const total = up.length + down.length + neutral.length;
  const neutralHalf = neutral.length ? Math.max(23, Math.min(144, 260 * neutral.length / total)) : 12;
  const bands = [
    { entries: up, first: 45, last: origin - neutralHalf - 9 },
    { entries: neutral, first: origin - neutralHalf, last: origin + neutralHalf },
    { entries: [...down].reverse(), first: origin + neutralHalf + 9, last: 555 },
  ];
  const spacing = band => (band.last - band.first) / band.entries.length;
  const zoomHeight = Math.ceil(FLOW_HEIGHT * 14 / Math.min(...bands.map(spacing)));
  const curves = bands.flatMap(band => band.entries.map((entry, index) => {
    const y = band.first + (index + .5) * spacing(band);
    const start = origin + (y - origin) * spreadAtStart;
    return { ...entry, y, path: `M ${startX} ${start} C 90 ${start}, 145 ${y}, ${fanX} ${y} H ${endX}` };
  }));
  return { curves, zoomHeight };
}

// The fan uses identical x control points. Invert that cubic once, then
// binary-search its ordered y positions for the stock nearest the pointer.
export function nearestFlowCurve(curves, x, y, tolerance) {
  if (!curves.length || x < startX || x > endX) return null;
  let spread = 1;
  if (x < fanX) {
    let low = 0, high = 1;
    for (let index = 0; index < 15; index++) {
      const t = (low + high) / 2;
      const u = 1 - t;
      const projectedX = u ** 3 * startX + 3 * u ** 2 * t * 90 + 3 * u * t ** 2 * 145 + t ** 3 * fanX;
      if (projectedX < x) low = t;
      else high = t;
    }
    const t = (low + high) / 2;
    spread = spreadAtStart + (1 - spreadAtStart) * t ** 2 * (3 - 2 * t);
  }
  const endpoint = origin + (y - origin) / spread;
  let low = 0, high = curves.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (curves[middle].y < endpoint) low = middle + 1;
    else high = middle;
  }
  const above = curves[low - 1];
  const below = curves[low];
  const closest = above && endpoint - above.y <= below.y - endpoint ? above : below;
  return Math.abs(closest.y - endpoint) * spread <= tolerance ? closest : null;
}
