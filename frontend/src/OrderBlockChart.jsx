import React, { memo, useMemo } from 'react';
import { ORDER_BLOCK_INTERVAL, orderBlockChartData } from './order-blocks.js';

const WIDTH = 680;
const HEIGHT = 328;
const LEFT = 10;
const RIGHT = WIDTH - 10;
const QUOTE_X = RIGHT - 31;

export const OrderBlockChart = memo(function OrderBlockChart({
  analysis, formingCandle, block, symbol, price, tradeAt, plan, dailyClose, liveQuote, formatPrice, formatTime,
}) {
  const chart = useMemo(() => orderBlockChartData(analysis, block, price, formingCandle),
    [analysis, block, price, formingCandle]);
  if (!chart) return null;

  const { visible, support, resistance, min, max } = chart;
  const last = visible.at(-1);
  const end = last.ms + ORDER_BLOCK_INTERVAL;
  const start = Math.min(visible[0].ms - ORDER_BLOCK_INTERVAL, end - 12 * ORDER_BLOCK_INTERVAL);
  const x = timestamp => LEFT + (timestamp - start) / (end - start) * (QUOTE_X - LEFT);
  const targets = plan?.targets ?? [];
  const volumeMax = Math.max(0, ...visible.map(candle => candle.volume ?? 0));
  const plotBottom = HEIGHT - (volumeMax ? 61 : 22);
  const levels = [
    { key: 'resistance', label: 'Swing high', value: plan?.side === 'buy' && targets.length ? null : resistance },
    { key: 'support', label: 'Swing low', value: plan?.side === 'sell' && targets.length ? null : support },
    { key: 'liquidity', label: 'Invalidation', value: block ? block.side === 'buy' ? block.low : block.high : null },
    ...targets.map(({ label, price }, i) => ({ key: `target-${i + 1}`, label, value: price })),
  ].filter(level => level.value != null);
  const low = Math.min(min, ...levels.map(level => level.value));
  const high = Math.max(max, ...levels.map(level => level.value));
  const padding = Math.max((high - low) * .12, high * .0001, .01);
  const y = value => 7 + (high + padding - value) / (high - low + 2 * padding) * (plotBottom - 7);
  const candleWidth = Math.min(22, (x(start + ORDER_BLOCK_INTERVAL) - LEFT) * .64);
  const origin = block ? Math.max(LEFT, x(Date.parse(block.originAt)) - candleWidth / 2 - 3) : null;
  const hasQuote = Number.isFinite(price) && price > 0;
  const priceLabel = plan?.atQuote ? 'Entry reference' : hasQuote ? dailyClose ? 'Daily close' : 'Last price' : 'Last candle close';
  const zoneLabel = block ? `Order block ₹${formatPrice(block.low)}–₹${formatPrice(block.high)}` : '';
  const zoneLabelRight = origin > WIDTH * .51;
  const zoneLabelY = block && y(block.low) > HEIGHT - 55 ? y(block.high) - 8 : block ? y(block.low) + 16 : 0;
  const priceY = y(chart.price);

  return (
    <figure className="order-block-chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img"
        aria-label={`${symbol} five-minute candlesticks${block ? ` with a ${block.side === 'buy' ? 'bullish' : 'bearish'} order block` : ''}`}>
        {levels.map(level => (
          <line key={level.key} className={`ob-guide ob-guide--${level.key}`}
            x1={LEFT} x2={RIGHT} y1={y(level.value)} y2={y(level.value)} />
        ))}
        {block && (
          <rect key={block.originAt} className="ob-zone" x={origin} y={y(block.high)}
            width={RIGHT - origin} height={y(block.low) - y(block.high)} />
        )}
        {visible.map((candle, index) => {
          const center = x(candle.ms);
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
        {levels.map(({ key, label, value }) => {
          const guideY = y(value);
          const nearZoneLabel = block && Math.abs(guideY + 16 - zoneLabelY) < 18;
          const alignRight = nearZoneLabel ? !zoneLabelRight : key === 'target-1';
          return (
            <text key={key} aria-hidden="true" className={`ob-annotation ob-annotation--${key}`}
              x={alignRight ? RIGHT - 6 : LEFT + 6} y={Math.min(HEIGHT - 21, guideY + 16)}
              textAnchor={alignRight ? 'end' : 'start'}>
              {label} ₹{formatPrice(value)}
            </text>
          );
        })}
        {block && <text aria-hidden="true" className="ob-annotation ob-annotation--zone"
          x={zoneLabelRight ? RIGHT - 6 : origin + 6} y={zoneLabelY}
          textAnchor={zoneLabelRight ? 'end' : 'start'}>{zoneLabel}</text>}
        {volumeMax > 0 && <g role="img" aria-label="Completed candle volume">
          {visible.filter(candle => candle.volume > 0).map(candle => {
            const height = 28 * candle.volume / volumeMax;
            return <rect key={candle.ms} className={`ob-volume ob-candle--${candle.close >= candle.open ? 'up' : 'down'}`}
              x={x(candle.ms) - candleWidth / 2} y={HEIGHT - 20 - height} width={candleWidth} height={height} />;
          })}
          <text className="ob-time" x={RIGHT} y={HEIGHT - 23} textAnchor="end">Vol</text>
        </g>}
        <g className={liveQuote && hasQuote && !dailyClose ? 'ob-price-marker ob-price-marker--live' : 'ob-price-marker'}>
          <line className="ob-last-line" x1={QUOTE_X} x2={RIGHT} y1={priceY} y2={priceY} />
          <circle className="ob-last-ripple" cx={QUOTE_X} cy={priceY} r="8" />
          <circle className="ob-last-ring" cx={QUOTE_X} cy={priceY} r="8" />
          <circle className="ob-last-dot" cx={QUOTE_X} cy={priceY} r="4" />
        </g>
        <text className="ob-time" x={LEFT} y={HEIGHT - 3}>{formatTime(visible[0].forming ? visible[0].ms - ORDER_BLOCK_INTERVAL : visible[0].t)}</text>
        <text className="ob-time" x={QUOTE_X} y={HEIGHT - 3} textAnchor="end">{formatTime(last.forming ? tradeAt : last.t)} IST</text>
      </svg>
      <figcaption>
        <dl className="ob-chart-legend">
          {block && <div className="ob-chart-key ob-chart-key--zone"><dt>Order block</dt><dd>₹{formatPrice(block.low)}–₹{formatPrice(block.high)}</dd></div>}
          {levels.map(({ key, label, value }) => (
            <div key={key} className={`ob-chart-key ob-chart-key--${key}`}>
              <dt>{label}</dt><dd>₹{formatPrice(value)}</dd>
            </div>
          ))}
          <div className="ob-chart-key ob-chart-key--price"><dt>{priceLabel}</dt><dd>₹{formatPrice(chart.price)}</dd></div>
        </dl>
      </figcaption>
    </figure>
  );
});
