import React, { memo, useMemo } from 'react';
import { ORDER_BLOCK_INTERVAL, orderBlockChartData } from './order-blocks.js';

const WIDTH = 680;
const HEIGHT = 328;
const LEFT = 10;
const RIGHT = WIDTH - 73;

export const OrderBlockChart = memo(function OrderBlockChart({
  analysis, formingCandle, highlightedBlock, symbol, price, tradeAt, targets, dailyClose, liveQuote, formatPrice, formatTime,
}) {
  const chart = useMemo(() => orderBlockChartData(analysis, price, formingCandle),
    [analysis, price, formingCandle]);
  if (!chart) return null;

  const { visible, blocks, sessionStart, sessionEnd, support, resistance, min, max } = chart;
  const last = visible.at(-1);
  const x = timestamp => LEFT + (timestamp - sessionStart) / (sessionEnd - sessionStart) * (RIGHT - LEFT);
  const candleX = candle => x(candle.ms - ORDER_BLOCK_INTERVAL / 2);
  const ticks = Array.from({ length: 6 }, (_, index) => sessionStart + index * (sessionEnd - sessionStart) / 5);
  const volumeMax = Math.max(0, ...visible.map(candle => candle.volume ?? 0));
  const plotBottom = HEIGHT - (volumeMax ? 61 : 22);
  const levels = new Map();
  if (support !== null) levels.set(support, 'swing');
  if (resistance !== null) levels.set(resistance, 'swing');
  for (const target of targets ?? []) levels.set(target.price, 'target');
  const low = Math.min(min, ...levels.keys());
  const high = Math.max(max, ...levels.keys());
  const padding = Math.max((high - low) * .12, high * .0001, .01);
  const y = value => 7 + (high + padding - value) / (high - low + 2 * padding) * (plotBottom - 7);
  const priceTicks = new Map(Array.from({ length: 4 }, (_, index) => {
    const value = low - padding + (index + .5) * (high - low + 2 * padding) / 4;
    return [formatPrice(value), value];
  }));
  const candleWidth = (x(sessionStart + ORDER_BLOCK_INTERVAL) - LEFT) * .7;
  const hasQuote = Number.isFinite(price) && price > 0;
  const priceLabel = hasQuote ? dailyClose ? 'Daily close' : 'Last price' : 'Last candle close';
  const zoneLabel = block => `${block.side === 'buy' ? 'Bullish' : 'Bearish'} order block ₹${formatPrice(block.low)}–₹${formatPrice(block.high)}`;
  const priceY = y(chart.price);
  const tradeMs = Date.parse(tradeAt);
  const priceX = liveQuote && hasQuote && !dailyClose && tradeMs >= sessionStart && tradeMs <= sessionEnd
    ? x(tradeMs) : candleX(last);

  return (
    <figure className="order-block-chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img"
        aria-label={`${symbol} five-minute candlesticks, 09:15 to 15:30 IST${blocks.length ? ` with ${blocks.length} order-block ${blocks.length === 1 ? 'zone' : 'zones'}` : ''}`}>
        {ticks.map(tick => <line key={tick} className="ob-session-guide"
          x1={x(tick)} x2={x(tick)} y1="7" y2={HEIGHT - 20} />)}
        {Array.from(levels, ([value, kind]) => (
          <line key={value} className={`ob-guide ob-guide--${kind}`}
            x1={LEFT} x2={RIGHT} y1={y(value)} y2={y(value)} />
        ))}
        {blocks.map(block => {
          const origin = Math.max(LEFT, x(Date.parse(block.originAt) - ORDER_BLOCK_INTERVAL));
          const edge = y(block.side === 'buy' ? block.low : block.high);
          const highlight = block === highlightedBlock ? ' ob-zone--highlighted' : '';
          return (
            <g key={`${block.originAt}-${block.side}`} className={`ob-zone ob-zone--${block.side}${highlight}`}>
              <title>{zoneLabel(block)}</title>
              <rect x={origin} y={y(block.high)} width={RIGHT - origin} height={y(block.low) - y(block.high)} />
              <line x1={origin} x2={RIGHT} y1={edge} y2={edge} />
            </g>
          );
        })}
        {visible.map((candle, index) => {
          const center = candleX(candle);
          const top = y(Math.max(candle.open, candle.close));
          const body = Math.max(1, y(Math.min(candle.open, candle.close)) - top);
          const direction = candle.close >= candle.open ? 'up' : 'down';
          return (
            <g key={candle.ms} className={`ob-candle ob-candle--${direction}${candle.forming ? ' ob-candle--forming' : ''}`}
              style={{ '--candle-delay': `${Math.min(index, 18) * 15}ms` }}>
              <title>{candle.forming ? 'Forming until ' : ''}{formatTime(candle.t)} IST · O ₹{formatPrice(candle.open)} · H ₹{formatPrice(candle.high)} · L ₹{formatPrice(candle.low)} · {candle.forming ? 'Last' : 'C'} ₹{formatPrice(candle.close)}</title>
              <line x1={center} x2={center} y1={y(candle.high)} y2={y(candle.low)} />
              <rect x={center - candleWidth / 2} y={top} width={candleWidth} height={body} />
            </g>
          );
        })}
        {volumeMax > 0 && <g role="img" aria-label="Completed candle volume">
          {visible.filter(candle => candle.volume > 0).map(candle => {
            const height = 28 * candle.volume / volumeMax;
            return <rect key={candle.ms} className={`ob-volume ob-candle--${candle.close >= candle.open ? 'up' : 'down'}`}
              x={candleX(candle) - candleWidth / 2} y={HEIGHT - 20 - height} width={candleWidth} height={height} />;
          })}
          <text className="ob-time" x={RIGHT} y={HEIGHT - 23} textAnchor="end">Vol</text>
        </g>}
        <g className={liveQuote && hasQuote && !dailyClose ? 'ob-price-marker ob-price-marker--live' : 'ob-price-marker'}>
          <line className="ob-last-line" x1={priceX} x2={RIGHT} y1={priceY} y2={priceY} />
          <circle className="ob-last-ripple" cx={priceX} cy={priceY} r="8" />
          <circle className="ob-last-ring" cx={priceX} cy={priceY} r="8" />
          <circle className="ob-last-dot" cx={priceX} cy={priceY} r="4" />
        </g>
        {Array.from(priceTicks, ([label, value]) => (
          <text key={label} className="ob-axis-price" x={WIDTH - 4} y={y(value)}
            textAnchor="end" dominantBaseline="middle">{label}</text>
        ))}
        {ticks.map(tick => <text key={tick} className="ob-time" x={x(tick)} y={HEIGHT - 3}
          textAnchor={tick === sessionStart ? 'start' : tick === sessionEnd ? 'end' : 'middle'}>
          {formatTime(tick).slice(0, 5)}{tick === sessionEnd && ' IST'}
        </text>)}
      </svg>
      <figcaption>
        {priceLabel} ₹{formatPrice(chart.price)}. {blocks.map(zoneLabel).join('. ')}
      </figcaption>
    </figure>
  );
});
