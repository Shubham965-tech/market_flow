import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, CrosshairMode, TickMarkType, createChart } from 'lightweight-charts';

const INTERVALS = ['1m', '5m', '15m', '1H', '1D'];
const inIST = options => new Intl.DateTimeFormat('en-IN', { ...options, timeZone: 'Asia/Kolkata' });
const candleTime = inIST({ day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit',
  minute: '2-digit', hourCycle: 'h23' });
const calendarDay = inIST({ day: '2-digit', month: 'short', year: 'numeric' });
const tickFormats = {
  [TickMarkType.Year]: inIST({ year: 'numeric' }),
  [TickMarkType.Month]: inIST({ month: 'short' }),
  [TickMarkType.DayOfMonth]: inIST({ day: '2-digit', month: 'short' }),
  [TickMarkType.Time]: inIST({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
};
const stampLabel = stamp => `${candleTime.format(stamp * 1000)} IST`;

function Candles({ candles, symbol, interval, formatPrice }) {
  const container = useRef(null);
  const plot = useRef(null);
  const [hover, setHover] = useState(null);
  const byTime = useMemo(() => new Map(candles.map(bar => [bar.time, bar])), [candles]);
  const candle = byTime.get(hover) ?? candles.at(-1);

  useEffect(() => {
    const chart = createChart(container.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#10121a' },
        textColor: '#a5adbd',
        fontFamily: 'system-ui, sans-serif',
        attributionLogo: true,
      },
      crosshair: { mode: CrosshairMode.Normal },
      grid: { vertLines: { color: '#20242e' }, horzLines: { color: '#20242e' } },
      rightPriceScale: { borderColor: '#303746', scaleMargins: { top: .12, bottom: .12 } },
      timeScale: {
        borderColor: '#303746', timeVisible: interval !== '1D', secondsVisible: false, rightOffset: 3,
        tickMarkFormatter: (stamp, type) => (tickFormats[type] ?? tickFormats[TickMarkType.Time]).format(stamp * 1000),
      },
      localization: { priceFormatter: formatPrice, timeFormatter: stampLabel },
    });
    const up = '#37dbad', down = '#ff688e';
    const series = chart.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, borderUpColor: up, borderDownColor: down,
      wickUpColor: up, wickDownColor: down, priceFormat: { type: 'price', precision: 2, minMove: .01 },
    });
    const inspect = event => setHover(typeof event.time === 'number' && event.seriesData.has(series) ? event.time : null);
    chart.subscribeCrosshairMove(inspect);
    chart.subscribeClick(inspect);
    plot.current = { chart, series, first: null };
    return () => {
      chart.remove();
      plot.current = null;
    };
  }, [interval, formatPrice]);

  useEffect(() => {
    const instance = plot.current;
    const timeScale = instance.chart.timeScale();
    const range = instance.first !== null ? timeScale.getVisibleLogicalRange() : null;
    const prepended = candles.findIndex(bar => bar.time === instance.first);
    instance.series.setData(candles);
    if (range && prepended >= 0) {
      timeScale.setVisibleLogicalRange({ from: range.from + prepended, to: range.to + prepended });
    } else {
      const last = candles.length - 1;
      const visible = Math.min(interval === '1D' ? 260 : 140, Math.max(25, Math.floor(container.current.clientWidth / 4)));
      timeScale.setVisibleLogicalRange({ from: Math.max(-.5, last - visible + 1), to: last + 3 });
    }
    instance.first = candles[0].time;
  }, [candles, interval, formatPrice]);

  return (
    <>
      <div className="historical-readout" data-inspecting={byTime.has(hover)}>
        <time dateTime={new Date(candle.time * 1000).toISOString()}>{stampLabel(candle.time)}</time>
        <dl aria-label="Candle prices">
          {[['Open', candle.open], ['High', candle.high], ['Low', candle.low], ['Close', candle.close]].map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>₹{formatPrice(value)}</dd></div>
          ))}
        </dl>
      </div>
      <div className="historical-plot" ref={container} role="img" aria-label={`${symbol} ${interval} historical candlesticks`} />
    </>
  );
}

function HistorySeries({ api, row, interval, formatPrice }) {
  const [request, setRequest] = useState({ before: null });
  const [history, setHistory] = useState(null);
  const [status, setStatus] = useState('loading');
  const { securityId, exchangeSegment, symbol } = row;

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ segment: exchangeSegment, id: securityId, interval });
    if (request.before) params.set('before', request.before);
    setStatus('loading');
    async function load() {
      try {
        const response = await fetch(`${api}/api/chart-history?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error('History request failed');
        const page = await response.json();
        if (page.status !== 'updated') throw new Error('Dhan candle history unavailable');
        if (controller.signal.aborted) return;
        setHistory(previous => {
          const byTime = new Map((previous?.candles ?? []).map(bar => [bar.time, bar]));
          for (const bar of page.candles) byTime.set(bar.time, bar);
          return { candles: [...byTime.values()].sort((a, b) => a.time - b.time), nextBefore: page.nextBefore };
        });
        setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      }
    }
    load();
    return () => controller.abort();
  }, [api, securityId, exchangeSegment, interval, request]);

  const candles = history?.candles ?? [];
  const isLoading = status === 'loading';
  return (
    <>
      {candles.length > 0
        ? <Candles candles={candles} symbol={symbol} interval={interval} formatPrice={formatPrice} />
        : <div className="historical-empty" role="status">{isLoading ? 'Loading Dhan candles…'
          : status === 'error' ? 'Dhan candle history is temporarily unavailable.'
            : 'Dhan returned no candles for this date range.'}</div>}
      <div className="historical-footer">
        {candles.length > 0 && <span>{calendarDay.format(candles[0].time * 1000)} – {calendarDay.format(candles.at(-1).time * 1000)}</span>}
        {status === 'error'
          ? <button type="button" onClick={() => setRequest({ before: request.before })}>Retry{candles.length > 0 && ' loading older candles'}</button>
          : history?.nextBefore && <button type="button" disabled={isLoading}
            onClick={() => setRequest({ before: history.nextBefore })}>{isLoading ? 'Loading…' : 'Load older candles'}</button>}
      </div>
    </>
  );
}

export default function HistoricalPriceChart({ api, row, formatPrice }) {
  const [interval, setInterval] = useState('1D');
  return (
    <section className="historical-chart" aria-label="Price history">
      <div className="historical-toolbar">
        <h2>Price history</h2>
        <div role="group" aria-label="Candle timeframe">
          {INTERVALS.map(value => <button type="button" key={value} aria-pressed={interval === value}
            onClick={() => setInterval(value)}>{value}</button>)}
        </div>
      </div>
      <HistorySeries key={interval} api={api} row={row} interval={interval} formatPrice={formatPrice} />
      <small className="historical-attribution"><a href="/lightweight-charts.LICENSE.txt"
        target="_blank" rel="noopener">TradingView Lightweight Charts™</a> © 2025 TradingView, Inc.</small>
    </section>
  );
}
