import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineStyle, TickMarkType, createChart } from 'lightweight-charts';
import { OrderBlockPanel } from './OrderBlockPanel.jsx';
import { orderBlockOverlay } from './order-block-overlay.js';
import { analyzeChartOrderBlocks, orderBlockSetup } from './order-blocks.js';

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
const up = '#37dbad', down = '#ff688e';

function Candles({ candles, blocks, symbol, interval, formatPrice, livePrice }) {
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
        attributionLogo: false,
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
    const series = chart.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, borderUpColor: up, borderDownColor: down,
      wickUpColor: up, wickDownColor: down, priceFormat: { type: 'price', precision: 2, minMove: .01 },
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: 'volume', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: .86, bottom: 0 } });
    const zones = orderBlockOverlay(chart, series);
    series.attachPrimitive(zones);
    const quote = series.createPriceLine({ price: 0, color: '#57d9ec', lineStyle: LineStyle.Dotted,
      lineVisible: false, axisLabelVisible: false });
    const inspect = event => setHover(typeof event.time === 'number' && event.seriesData.has(series) ? event.time : null);
    chart.subscribeCrosshairMove(inspect);
    chart.subscribeClick(inspect);
    plot.current = { chart, series, volume, zones, quote, first: null, count: 0 };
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
    instance.volume.setData(candles.filter(bar => Number.isFinite(bar.volume)).map(bar => ({
      time: bar.time, value: bar.volume, color: bar.close >= bar.open ? `${up}50` : `${down}50`,
    })));
    if (range && prepended >= 0) {
      const atLatest = range.to >= instance.count - 1;
      const shift = atLatest ? candles.length - instance.count : prepended;
      timeScale.setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
    } else {
      const last = candles.length - 1;
      const visible = Math.min(interval === '1D' ? 260 : 140, Math.max(25, Math.floor(container.current.clientWidth / 4)));
      timeScale.setVisibleLogicalRange({ from: Math.max(-.5, last - visible + 1), to: last + 3 });
    }
    instance.first = candles[0].time;
    instance.count = candles.length;
  }, [candles, interval, formatPrice]);

  useEffect(() => {
    plot.current.zones.setBlocks(blocks);
  }, [blocks, interval, formatPrice]);

  useEffect(() => {
    const { quote, series } = plot.current;
    const live = Number.isFinite(livePrice);
    quote.applyOptions({ price: livePrice ?? 0, lineVisible: live, axisLabelVisible: live });
    series.applyOptions({ priceLineVisible: !live, lastValueVisible: !live });
  }, [livePrice, interval, formatPrice]);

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
      <div className="historical-plot" ref={container} role="img" aria-label={`${symbol} ${interval} candlesticks`}
        data-order-blocks={blocks.length} />
    </>
  );
}

async function fetchPage(api, params, signal) {
  const response = await fetch(`${api}/api/chart-history?${params}`, { signal });
  if (!response.ok) throw new Error('History request failed');
  const page = await response.json();
  if (page.status !== 'updated') throw new Error('Candle history unavailable');
  return page;
}

function mergePage(previous, page, nextBefore = page.nextBefore) {
  const byTime = new Map((previous?.candles ?? []).map(bar => [bar.time, bar]));
  for (const bar of page.candles) byTime.set(bar.time, bar);
  return { candles: [...byTime.values()].sort((a, b) => a.time - b.time), nextBefore };
}

const EMPTY = [];

function HistorySeries({ api, row, interval, formatPrice, formatTime, book, feedStatus, showBlocks }) {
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
        const page = await fetchPage(api, params, controller.signal);
        if (controller.signal.aborted) return;
        setHistory(previous => mergePage(previous, page));
        setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      }
    }
    load();
    return () => controller.abort();
  }, [api, securityId, exchangeSegment, interval, request]);

  const loaded = history !== null;
  const marketClosed = feedStatus === 'closed';
  useEffect(() => {
    if (!loaded || marketClosed) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ segment: exchangeSegment, id: securityId, interval });
    let timer;
    async function refresh() {
      try {
        const page = await fetchPage(api, params, controller.signal);
        if (!controller.signal.aborted) {
          setHistory(previous => mergePage(previous, page, previous.nextBefore));
        }
      } catch {
        // Keep the most recent valid candles when a polling request fails.
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 30_000);
    }
    timer = setTimeout(refresh, 30_000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, exchangeSegment, securityId, interval, loaded, marketClosed]);

  const candles = history?.candles ?? EMPTY;
  const analysis = useMemo(() => analyzeChartOrderBlocks(candles, interval), [candles, interval]);
  const setup = showBlocks && orderBlockSetup(analysis, {
    price: row.price, tradeMs: Date.parse(row.timestamp), feedStatus,
    expectedStructure: analysis.expectedClose,
  });
  const isLoading = status === 'loading';
  return (
    <>
      {candles.length > 0
        ? <Candles candles={candles} blocks={showBlocks ? analysis.blocks : EMPTY} symbol={symbol}
          interval={interval} formatPrice={formatPrice}
          livePrice={feedStatus === 'connected' && row.priceSource !== 'dailyClose' ? row.price : undefined} />
        : <div className="historical-empty" role="status">{isLoading ? 'Loading candles…'
          : status === 'error' ? 'Candle history is temporarily unavailable.'
            : 'No candles are available for this date range.'}</div>}
      <div className="historical-footer">
        {candles.length > 0 && <span>{calendarDay.format(candles[0].time * 1000)} – {calendarDay.format(candles.at(-1).time * 1000)}</span>}
        {status === 'error'
          ? <button type="button" onClick={() => setRequest({ before: request.before })}>Retry{candles.length > 0 && ' loading older candles'}</button>
          : history?.nextBefore && <button type="button" disabled={isLoading}
            onClick={() => setRequest({ before: history.nextBefore })}>{isLoading ? 'Loading…' : 'Load older candles'}</button>}
      </div>
      {setup && candles.length > 0 && <OrderBlockPanel setup={setup} analysis={analysis} row={row} book={book}
        formatPrice={formatPrice} formatTime={formatTime} />}
    </>
  );
}

export default function HistoricalPriceChart({ api, row, formatPrice, formatTime, book, feedStatus }) {
  const [interval, setInterval] = useState('5m');
  const [showBlocks, setShowBlocks] = useState(true);
  return (
    <section className="historical-chart" aria-label="Candlestick chart">
      <div className="historical-toolbar">
        <div role="group" aria-label="Candle timeframe">
          {INTERVALS.map(value => <button type="button" key={value} aria-pressed={interval === value}
            onClick={() => setInterval(value)}>{value}</button>)}
        </div>
        <button type="button" aria-pressed={showBlocks} onClick={() => setShowBlocks(visible => !visible)}>
          Order blocks
        </button>
      </div>
      <HistorySeries key={interval} api={api} row={row} interval={interval} formatPrice={formatPrice}
        formatTime={formatTime} book={book} feedStatus={feedStatus} showBlocks={showBlocks} />
    </section>
  );
}
