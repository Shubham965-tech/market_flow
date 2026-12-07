import React, { memo, useMemo } from 'react';
import { orderBlockChartData } from './order-blocks.js';

const MINUTE = 60_000;
const WIDTH = 680;
const HEIGHT = 288;
const LEFT = 10;
const RIGHT = WIDTH - 10;
const QUOTE_X = RIGHT - 31;

export const OrderBlockChart = memo(function OrderBlockChart({
  candles, block, symbol, price, dailyClose, formatPrice, formatTime,
}) {
  const chart = useMemo(() => orderBlockChartData(candles, block, price), [candles, block, price]);
  if (!chart) return null;

  const { visible, support, resistance, liquidity, min, max } = chart;
  const last = visible.at(-1);
  const end = last.ms + MINUTE;
  const start = Math.min(visible[0].ms - MINUTE, end - 12 * MINUTE);
  const x = timestamp => LEFT + (timestamp - start) / (end - start) * (QUOTE_X - LEFT);
  const padding = Math.max((max - min) * .12, max * .0001, .01);
  const y = value => 7 + (max + padding - value) / (max - min + 2 * padding) * (HEIGHT - 29);
  const candleWidth = Math.min(22, (x(start + MINUTE) - LEFT) * .64);
  const origin = block ? Math.max(LEFT, x(Date.parse(block.originAt)) - candleWidth / 2 - 3) : null;
  const levels = [
    { key: 'resistance', label: 'Resistance', value: resistance },
    { key: 'support', label: 'Support', value: support },
    { key: 'liquidity', label: 'Potential liquidity', value: liquidity },
  ].filter(level => level.value != null);
  const hasQuote = Number.isFinite(price) && price > 0;
  const priceLabel = hasQuote ? dailyClose ? 'Daily close' : 'Last price' : 'Last candle close';
  const chartTone = block?.side ?? 'neutral';

  return (
    <figure className={`order-block-chart order-block-chart--${chartTone}`}>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img"
        aria-label={`${symbol} one-minute candlesticks${block ? ` with a ${block.side === 'buy' ? 'bullish' : 'bearish'} order block` : ''}`}>
        {levels.map(level => (
          <line key={level.key} className={`ob-guide ob-guide--${level.key}`}
            x1={LEFT} x2={RIGHT} y1={y(level.value)} y2={y(level.value)} />
        ))}
        {block && (
          <rect className="ob-zone" x={origin} y={y(block.high)}
            width={RIGHT - origin} height={y(block.low) - y(block.high)} />
        )}
        {visible.map(candle => {
          const center = x(candle.ms);
          const top = y(Math.max(candle.open, candle.close));
          const body = Math.max(1, y(Math.min(candle.open, candle.close)) - top);
          const direction = candle.close >= candle.open ? 'up' : 'down';
          return (
            <g key={candle.ms} className={`ob-candle ob-candle--${direction}`}>
              <title>{formatTime(candle.t)} IST · O ₹{formatPrice(candle.open)} · H ₹{formatPrice(candle.high)} · L ₹{formatPrice(candle.low)} · C ₹{formatPrice(candle.close)}</title>
              <line x1={center} x2={center} y1={y(candle.high)} y2={y(candle.low)} />
              <rect x={center - candleWidth / 2} y={top} width={candleWidth} height={body} />
            </g>
          );
        })}
        <line className="ob-last-line" x1={QUOTE_X} x2={RIGHT} y1={y(chart.price)} y2={y(chart.price)} />
        <circle className="ob-last-ring" cx={QUOTE_X} cy={y(chart.price)} r="8" />
        <circle className="ob-last-dot" cx={QUOTE_X} cy={y(chart.price)} r="4" />
        <text className="ob-time" x={LEFT} y={HEIGHT - 3}>{formatTime(visible[0].t)}</text>
        <text className="ob-time" x={QUOTE_X} y={HEIGHT - 3} textAnchor="end">{formatTime(last.t)} IST</text>
      </svg>
      <figcaption>
        <dl className="ob-chart-legend">
          {block && <div className="ob-chart-key ob-chart-key--zone"><dt>Order block</dt><dd>₹{formatPrice(block.low)}–₹{formatPrice(block.high)}</dd></div>}
          {levels.map(({ key, label, value }) => (
            <div key={key} className={`ob-chart-key ob-chart-key--${key}`}
              title={key === 'liquidity' ? 'Outer high or low of the displayed candles beyond support or resistance' : undefined}>
              <dt>{label}</dt><dd>₹{formatPrice(value)}</dd>
            </div>
          ))}
          <div className="ob-chart-key ob-chart-key--price"><dt>{priceLabel}</dt><dd>₹{formatPrice(chart.price)}</dd></div>
        </dl>
      </figcaption>
    </figure>
  );
});
