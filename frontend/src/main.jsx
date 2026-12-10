import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { sortSectors, observedPoints, smoothPath, mergeSessionHistory, rankMovers, nearestPointIndex } from './chart-utils.js';
import { OrderBook } from './OrderBook.jsx';
import { connectStream } from './stream.js';
import { applyMarketFrame, applyStockFrame } from './market-state.js';
import { expectedCandleClose, findOrderBlocks, orderBlockSetup } from './order-blocks.js';
import { OrderBlockPanel } from './OrderBlockPanel.jsx';
import { CompanyInfo } from './CompanyInfo.jsx';
import { StockDirectory } from './StockDirectory.jsx';
import { AnalyticsSidebar } from './AnalyticsSidebar.jsx';
import logoUrl from './assets/profnitt-logo.webp';

const API = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const moneyFormatter = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const countFormatter = new Intl.NumberFormat('en-IN');
const money = x => x == null ? '—' : moneyFormatter.format(x);
const count = x => x == null ? '—' : countFormatter.format(x);
const percent = x => x == null ? '—' : `${x > 0 ? '+' : ''}${Number(x).toFixed(2)}%`;
const timeFormatter = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const time = x => x ? timeFormatter.format(new Date(x)) : '—';
const date = x => x ? new Date(x).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const fallbackSectors = [
  { name: 'BANKING', index: 'NIFTY BANK', icon: '▤', pct: null },
  { name: 'IT', index: 'NIFTY IT', icon: '⌘', pct: null },
  { name: 'AUTO', index: 'NIFTY AUTO', icon: '◈', pct: null },
  { name: 'PHARMA', index: 'NIFTY PHARMA', icon: '✚', pct: null },
  { name: 'FMCG', index: 'NIFTY FMCG', icon: '◇', pct: null },
  { name: 'METAL', index: 'NIFTY METAL', icon: '⬡', pct: null },
  { name: 'REALTY', index: 'NIFTY REALTY', icon: '▥', pct: null },
  { name: 'ENERGY', index: 'NIFTY ENERGY', icon: 'ϟ', pct: null },
  { name: 'MANUFACTURING', index: 'NIFTY INDIA MANUFACTURING', icon: '⚙', pct: null },
  { name: 'CONSUMER DUR.', index: 'NIFTY CONSUMER DURABLES', icon: '▣', pct: null },
  { name: 'MIDSMALL IT & TEL', index: 'NIFTY MIDSMALL IT & TELECOM', icon: '⌁', pct: null },
  { name: 'PSU BANK', index: 'NIFTY PSU BANK', icon: '♙', pct: null },
  { name: 'DEFENCE', index: 'NIFTY INDIA DEFENCE', icon: '✧', pct: null },
  { name: 'OIL & GAS', index: 'NIFTY OIL & GAS', icon: 'ϟ', pct: null },
  { name: 'CEMENT', index: 'NIFTY CEMENT', icon: '▧', pct: null },
  { name: 'CHEMICALS', index: 'NIFTY CHEMICALS', icon: '⚗', pct: null },
  { name: 'PRIVATE BANK', index: 'NIFTY PRIVATE BANK', icon: '▦', pct: null },
  { name: 'INFRA', index: 'NIFTY INFRASTRUCTURE', icon: '▥', pct: null },
  { name: 'MEDIA', index: 'NIFTY MEDIA', icon: '▣', pct: null },
  { name: 'HEALTHCARE', index: 'NIFTY HEALTHCARE INDEX', icon: '✚', pct: null },
  { name: 'FIN. SERVICES', index: 'NIFTY FINANCIAL SERVICES', icon: '◎', pct: null },
];

function Logo() {
  return <div className="logo"><img src={logoUrl} alt="ProfNITT Tools" /></div>;
}

export const Chart = React.memo(function Chart({ row, big = false }) {
  const fillId = `price-fill-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const points = useMemo(() => observedPoints(row?.history || []), [row?.history]);
  const [cursorTime, setCursorTime] = useState(null);
  const w = big ? 420 : 100, ht = big ? 140 : 32;
  const l = big ? 46 : 4, r = big ? 12 : 4, top = 8, bottom = big ? 24 : 5;
  if (!points.length) return <div className={`chart ${big ? 'big' : ''}`}><span className="chart-wait">Collecting prices</span></div>;
  const lo = Math.min(...points.map(p => p.price)), hi = Math.max(...points.map(p => p.price));
  const start = points[0].ms, end = points.at(-1).ms, duration = end - start;
  const plotted = points.map(p => ({
    x: duration ? l + (p.ms - start) / duration * (w-l-r) : (l+w-r)/2,
    y: hi === lo ? (top+ht-bottom)/2 : top+(hi-p.price)/(hi-lo)*(ht-bottom-top),
  }));
  const curve = smoothPath(plotted);
  const first = plotted[0], last = plotted.at(-1);
  const area = `${curve} L ${last.x} ${ht-bottom} L ${first.x} ${ht-bottom} Z`;
  const cursorIndex = big && cursorTime != null ? nearestPointIndex(points, cursorTime) : -1;
  const cursor = cursorIndex >= 0 ? points[cursorIndex] : null;
  const marker = cursorIndex >= 0 ? plotted[cursorIndex] : null;
  const tooltipWidth = 164;
  const tooltipX = marker ? clamp(marker.x + 9, l, w-r-tooltipWidth) : l;
  const tooltipY = marker && marker.y < top+40 ? ht-bottom-37 : top+3;
  const moveCursor = event => {
    const svg = event.currentTarget.ownerSVGElement;
    const matrix = svg?.getScreenCTM();
    if (!matrix) return;
    const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const fraction = clamp((local.x-l)/(w-l-r),0,1);
    setCursorTime(start+fraction*duration);
  };
  const moveWithKeys = event => {
    if (!['ArrowLeft','ArrowRight','Home','End','Escape'].includes(event.key)) return;
    if (event.key==='Escape') { setCursorTime(null); return; }
    event.preventDefault();
    const i = cursorIndex<0 ? points.length-1 : cursorIndex;
    const next = event.key==='Home'?0:event.key==='End'?points.length-1:clamp(i+(event.key==='ArrowLeft'?-1:1),0,points.length-1);
    setCursorTime(points[next].ms);
  };
  const priceTone = row?.pct > 0 ? 'up' : row?.pct < 0 ? 'down' : 'flat';
  return <div className={`chart ${big ? 'big interactive-chart' : ''}`} data-price-tone={big ? priceTone : undefined}>
    <svg viewBox={`0 0 ${w} ${ht}`} preserveAspectRatio={big ? 'xMidYMid meet' : 'none'} role="img" aria-label={`Price history for ${row?.symbol||'stock'}${big?'. Hover, tap or use arrow keys to inspect recorded prices.':''}`}>
      <defs><linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop offset="0%" stopColor="currentColor" stopOpacity={big ? .26 : .32}/><stop offset="100%" stopColor="currentColor" stopOpacity=".025"/></linearGradient></defs>
      {big && (hi===lo?[.5]:[0,.5,1]).map(n => <g key={n}><line x1={l} x2={w-r} y1={top+n*(ht-bottom-top)} y2={top+n*(ht-bottom-top)} stroke="currentColor" strokeOpacity=".15" strokeDasharray="3 4"/><text x={l-5} y={top+n*(ht-bottom-top)+3} textAnchor="end" fill="#98a4b5" fontSize="9">{money(hi-n*(hi-lo))}</text></g>)}
      {points.length>1 && <>
        <path className="chart-price-area" d={area} fill={`url(#${fillId})`}/>
        <path className="chart-price-line" d={curve} fill="none" stroke="currentColor"
          strokeWidth={big?2.1:1.35} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
      </>}
      {big && <circle className="chart-price-halo" cx={last.x} cy={last.y} r="6.5" />}
      <circle className="chart-price-dot" cx={last.x} cy={last.y} r={big?3:2} fill="currentColor"/>
      {big && <><text x={l} y={ht-5} fill="#98a4b5" fontSize="9">{time(points[0].t)}</text>{duration>0&&<text x={w-r} y={ht-5} fill="#98a4b5" fontSize="9" textAnchor="end">{time(points.at(-1).t)}</text>}</>}
      {big && marker && cursor && <g className="chart-crosshair" pointerEvents="none">
        <line x1={marker.x} x2={marker.x} y1={top} y2={ht-bottom} stroke="#bcb5c5" strokeWidth=".9" strokeDasharray="3 3"/>
        <circle cx={marker.x} cy={marker.y} r="3.6" fill="currentColor" stroke="#151517" strokeWidth="1.4"/>
        <rect x={tooltipX} y={tooltipY} width={tooltipWidth} height="34" rx="4" fill="#212124" stroke="#55525c" strokeWidth=".7"/>
        <text x={tooltipX+8} y={tooltipY+13} fill="#f5f2f6" fontSize="11" fontWeight="600">₹{money(cursor.price)}</text>
        <text x={tooltipX+8} y={tooltipY+26} fill="#b9b4c0" fontSize="9">{time(cursor.t)} IST{cursor.kind==='minuteClose'?' · 1m close':''}</text>
      </g>}
      {big && <rect className="chart-hit-area" x={l} y={top} width={w-l-r} height={ht-bottom-top} fill="transparent" pointerEvents="all" tabIndex={0} aria-label="Inspect recorded prices with left and right arrow keys" onPointerMove={moveCursor} onPointerDown={moveCursor} onPointerLeave={e=>{if(e.pointerType==='mouse')setCursorTime(null)}} onKeyDown={moveWithKeys} onBlur={()=>setCursorTime(null)}/>}
    </svg>
    {points.length===1&&<span className="chart-wait">1 price point</span>}
  </div>;
}, (prev, next) => prev.big === next.big && prev.row?.symbol === next.row?.symbol
  && prev.row?.history === next.row?.history
  && (!next.big || Math.sign(prev.row?.pct || 0) === Math.sign(next.row?.pct || 0)));

const Flow = React.memo(function Flow({ active, positive, negative, reduced }) {
  const topPaths = useMemo(() => Array.from({ length: 88 }, (_, j) => {
    const target = 48 + j * 2.95;
    const y = 300 + Math.sin(j * 9.5) * 5;
    const c1 = 44 + (j * 67 % 150);
    const c2 = 166 + (j * 31 % 86);
    return {
      d: `M 2 ${y} C ${c1} ${y - 154}, ${c2} ${target}, 265 ${target} L 318 ${target} C 344 ${target}, 355 ${target}, 390 ${46 + (j % 18) * 13}`,
      j,
    };
  }), []);

  return (
    <div className="flow">
      <div className="flow-legend"><span><i /> BULLISH FLOW</span><span><i /> BEARISH FLOW</span></div>
      <svg className="flow-svg" viewBox="0 0 394 600" preserveAspectRatio="none" aria-label="Decorative visualization of advancing and declining stocks">
        <defs>
          <linearGradient id="pink"><stop stopColor="#e34b97" /><stop offset=".7" stopColor="#e34b97" /><stop offset="1" stopColor="#ff7cca" /></linearGradient>
          <linearGradient id="purple"><stop stopColor="#7854bd" /><stop offset=".7" stopColor="#9667d8" /><stop offset="1" stopColor="#d199ff" /></linearGradient>
          <filter id="glow"><feGaussianBlur stdDeviation="3" /></filter>
          <pattern id="dots" width="14" height="16" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".65" fill="#786578" opacity=".27" /></pattern>
        </defs>
        <rect width="394" height="600" fill="url(#dots)" />
        <path d="M0 25 H238 L265 50 M265 50 V566 M318 50 V566 M2 300 H394" stroke="#85718d" strokeWidth=".7" fill="none" strokeDasharray="2 3" opacity=".55" />
        {topPaths.map(({ d, j }, i) => (
          <path
            key={`up-${i}`}
            d={d}
            stroke="url(#pink)"
            strokeWidth={j % 11 === 0 ? 1.05 : 0.53}
            opacity={active ? (positive > 0 ? 0.16 + (j % 7) * 0.065 : 0.025) : 0.035}
            fill="none"
          />
        ))}
        <g transform="translate(0,600) scale(1,-1)">
          {topPaths.map(({ d, j }, i) => (
            <path
              key={`down-${i}`}
              d={d}
              stroke="url(#purple)"
              strokeWidth={j % 11 === 0 ? 1.05 : 0.53}
              opacity={active ? (negative > 0 ? 0.16 + (j % 7) * 0.065 : 0.025) : 0.035}
              fill="none"
            />
          ))}
        </g>
        {active && !reduced && topPaths.filter(p => p.j % 8 === 0).map((p, i) => (
          <path key={`pulse-up-${i}`} d={p.d} stroke="#ff8bc8" strokeWidth="1.1" strokeDasharray="4 220" fill="none" className="flow-pulse" style={{ animationDelay: `-${i * 0.67}s` }} opacity=".85" />
        ))}
        {active && !reduced && topPaths.filter(p => p.j % 8 === 0).map((p, i) => (
          <path key={`pulse-down-${i}`} d={p.d} transform="translate(0,600) scale(1,-1)" stroke="#cf91ff" strokeWidth="1.1" strokeDasharray="4 220" fill="none" className="flow-pulse" style={{ animationDelay: `-${i * 0.67}s` }} opacity=".85" />
        ))}
        {[50, 300, 566].map((y, i) => (
          <g key={y} fill={i === 1 ? '#efe6ff' : i === 0 ? '#ff63b2' : '#bc79ff'}>
            <circle cx="265" cy={y} r="5" filter="url(#glow)" />
            <circle cx="265" cy={y} r="2.2" />
            <circle cx="318" cy={y} r="2" />
          </g>
        ))}
        <circle cx="2" cy="300" r="13" fill="#fda6ff" filter="url(#glow)" opacity=".9" />
        <circle cx="2" cy="300" r="3.5" fill="white" />
        {Array.from({ length: 60 }, (_, i) => (
          <circle key={i} cx={8 + i * 3.9} cy={25 + Math.sin(i * 7.61) * (2 + i / 6)} r={i % 3 === 0 ? 1.5 : 0.7} fill={i % 4 === 0 ? '#b34bff' : '#ff4a9b'} opacity={active ? 0.55 : 0.08} />
        ))}
      </svg>
      <div className="flow-caption">MARKET FLOW</div>
    </div>
  );
});

function StatusDot({ status }) {
  const cls = status === 'connected' ? 'connected' : status === 'closed' ? 'closed' : status === 'sample' ? 'sample' : status === 'partial' ? 'partial' : 'offline';
  return <div className={`connection dot-only ${cls}`} title={status === 'connected' ? 'Live market data' : status === 'closed' ? 'Market closed' : status === 'sample' ? 'Preview data' : status === 'partial' ? 'Partial data' : 'Market data unavailable'} aria-label={status}><i /></div>;
}

const Card = React.memo(function Card({ row, i, side, onClick }) {
  const quoteTime = row?.timestamp && (row.priceSource === 'dailyClose'
    ? `Dhan daily close ${date(row.timestamp)}`
    : `Dhan last trade ${time(row.timestamp)} IST`);
  return (
    <div className="stock-wrap">
      <button
        type="button"
        className={`stock ${side}`}
        onClick={() => row && onClick(row)}
        disabled={!row}
        title={row ? `${row.symbol} · ₹${money(row.price)}${quoteTime ? ` · ${quoteTime}` : ''}` : 'Awaiting market data'}
      >
        <div className="stock-top"><strong>{row?.symbol || '—'}</strong><span>{String(i + 1).padStart(2, '0')}</span></div>
        <div className="stock-mid"><b>{percent(row?.pct)}</b><Chart row={row} /></div>
        <div className="stock-bottom"><span>{row ? `₹${money(row.price)}` : '—'}</span></div>
      </button>
      {row?.url && <a className="stock-external" href={row.url} target="_blank" rel="noopener noreferrer" title="Open official stock page" aria-label={`Open ${row.symbol} official stock page (new tab)`}>↗</a>}
    </div>
  );
});

const Group = React.memo(function Group({ side, rows, onClick, sort }) {
  return (
    <section className={`group ${side}`} aria-label={`${side==='up'?'Bullish':'Bearish'} stocks ranked by ${{pct:'percentage change',value:'traded value',volume:'volume'}[sort]}`}>
      <div className="stock-grid">{Array.from({ length: 18 }, (_, i) => <Card key={rows[i]?.id || i} row={rows[i]} i={i} side={side} onClick={onClick} />)}</div>
    </section>
  );
});

const Detail = React.memo(function Detail({ row: initialRow, onClose, breadth }) {
  const [detail,setDetail]=useState(null);
  const [detailConnection,setDetailConnection]=useState('connecting');
  useEffect(()=>{
    if (!initialRow.securityId) return;
    setDetail(null);
    let previous = null;
    const stream=connectStream(API,`/ws/stock?segment=${encodeURIComponent(initialRow.exchangeSegment)}&id=${initialRow.securityId}&compact=1`,frame=>{
      previous = applyStockFrame(previous, frame);
      setDetail(previous);
    },state=>{
      if (state === 'connecting') previous = null;
      setDetailConnection(state);
    });
    return ()=>stream.close();
  },[initialRow.exchangeSegment,initialRow.securityId]);
  const row=detail?.row||initialRow;
  const feedStatus=detailConnection==='open' && detail ? detail.status : 'stale';
  const statusRef=useRef(feedStatus);
  statusRef.current=feedStatus;
  const book=detailConnection==='open'?detail?.book:detail?.book?{...detail.book,status:'delayed'}:{status:'waiting',reason:'Connecting…'};
  const [history,setHistory]=useState(null);
  const day=row.timestamp?.slice(0,10);
  const historyStatus=history?.day===day ? history?.status : 'loading';
  const backfill=history?.day===day ? history?.points : undefined;
  useEffect(()=>{
    if(!row.securityId||!day)return;
    const controller=new AbortController();
    let timer;
    let failures=0;
    async function refresh(){
      let delay=60000;
      try{
        const response=await fetch(`${API}/api/history?segment=${encodeURIComponent(row.exchangeSegment)}&id=${row.securityId}&day=${day}`,{signal:controller.signal});
        if(!response.ok)throw new Error('History request failed');
        const result=await response.json();
        if(controller.signal.aborted)return;
        if(result.status!=='updated'||!result.history?.length)throw new Error('History unavailable');
        setHistory(old=>({day,status:'updated',
          points:mergeSessionHistory(old?.day===day ? old.points : [],result.history,day)}));
        failures=0;
        if(statusRef.current!=='closed'){
          // Check just after the next minute closes. Retry sooner if publication is late.
          const now=Date.now();
          const expected=expectedCandleClose(now);
          const last=Date.parse(result.history.at(-1).t);
          const nextMinute=expected+63000-now;
          delay=last<expected ? Math.min(nextMinute,10000) : nextMinute;
        }
      }catch(e){
        if(controller.signal.aborted)return;
        setHistory(old=>({day,status:'unavailable',points:old?.day===day ? old.points : undefined}));
        delay=Math.min(30000,3000*2**Math.min(failures++,4));
      }
      if(!controller.signal.aborted)timer=setTimeout(refresh,delay);
    }
    refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[row.securityId,row.exchangeSegment,day]);
  const [orderContext, setOrderContext] = useState(null);
  useEffect(() => {
    if (!row.securityId || !day) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ segment: row.exchangeSegment, id: row.securityId, day });
    fetch(`${API}/api/order-block-context?${params}`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(result => {
        if (!controller.signal.aborted) setOrderContext({ day, averageRange: result?.averageRange });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [row.exchangeSegment, row.securityId, day]);
  const combined=useMemo(()=>mergeSessionHistory(backfill,row.history,day),[row.history,backfill,day]);
  const blockAnalysis=useMemo(()=>findOrderBlocks(backfill||[],day),[backfill,day]);
  const setup=orderBlockSetup(blockAnalysis,{
    price:row.price, tradeMs:Date.parse(row.timestamp), feedStatus:historyStatus==='unavailable' && feedStatus!=='closed' ? 'stale' : feedStatus,
  });
  const chartRow={...row,history:combined};
  useEffect(() => {
    const key = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const isHfcl = row.isin === 'INE548A01028';
  return (
    <div className="overlay" onClick={onClose}>
      <section role="dialog" aria-modal="true" aria-label={`${row.symbol} details`} className={`detail ${row.pct > 0 ? 'up' : 'down'}`} onClick={e => e.stopPropagation()}>
        <button className="close" onClick={onClose} aria-label="Close stock details">×</button>
        <p className="eyebrow">{isHfcl ? 'HFCL Limited (Himachal Futuristic Communications Limited)' : row.name || 'Stock overview'}</p>
        {isHfcl && <p className="stock-profile">Telecom infrastructure and networking technology company based in Gurugram, India.</p>}
        <OrderBlockPanel setup={setup} analysis={blockAnalysis} row={row} book={book} feedStatus={feedStatus}
          historyStatus={historyStatus} breadth={breadth} averageRange={orderContext?.day === day ? orderContext?.averageRange : undefined}
          formatPrice={money} formatTime={time} formatPercent={percent} />
        {row.priceSource === 'dailyClose'
          ? <p className="muted">Dhan daily close · {date(row.timestamp)}</p>
          : row.timestamp && <p className="muted">Last trade {time(row.timestamp)} IST {detailConnection!=='open'?'· Reconnecting':detail?.status==='closed'?'· Market closed':detail?.status==='stale'?'· Quote delayed':detail?.status==='quiet'?'· No recent trades':''}</p>}
        {day&&combined.length<=1&&historyStatus&&historyStatus!=='updated'&&<p className="muted">{historyStatus==='loading'?'Loading chart…':'History unavailable · retrying'}</p>}
        <details className="detail-price-history" open>
          <summary>Price history</summary>
          <div className="detail-chart"><Chart row={chartRow} big /></div>
        </details>
        <div className="detail-grid">
          {[
            ['Previous close', `₹${money(row.previousClose)}`],
            ['Price change', `₹${money(row.change)}`],
            ['Traded volume', row.volumeText],
            ['Traded value', row.valueText],
            ['Market cap', row.marketCap],
            ['Day open', row.open == null ? '—' : `₹${money(row.open)}`],
            ['Day high', row.high == null ? '—' : `₹${money(row.high)}`],
            ['Day low', row.low == null ? '—' : `₹${money(row.low)}`],
          ].filter(([, value]) => value != null && value !== '—' && value !== '₹—').map(([key, value]) => <div key={key}><small>{key}</small><b>{value}</b></div>)}
        </div>
        {row.securityId && <OrderBook row={row} book={book}/>}
        {row.securityId && <CompanyInfo api={API} segment={row.exchangeSegment} securityId={row.securityId} />}
        <div className="stock-exchange-links">
          {row.url && <a className="detail-external" href={row.url} target="_blank" rel="noopener noreferrer">{isHfcl ? 'NSE · HFCL' : 'View full stock details'} <span aria-hidden="true">↗</span></a>}
          {isHfcl && <a className="detail-external" href="https://www.bseindia.com/stock-share-price/hfcl-ltd/hfcl/500183/" target="_blank" rel="noopener noreferrer">BSE · 500183 <span aria-hidden="true">↗</span></a>}
        </div>
      </section>
    </div>
  );
});

const LiveClock = React.memo(function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <div className="clock"><span>{date(now)}</span><b>{time(now)} IST</b></div>;
});

function App() {
  const [response, setResponse] = useState(null);
  const [err, setErr] = useState('');
  const [sort, setSort] = useState('pct');
  const [selected, setSelected] = useState(null);
  const [reduced, setReduced] = useState(false);
  const streamRef=useRef(null);
  const rowsRef=useRef([]);
  const [transport,setTransport]=useState('connecting');
  const closeDetail=useCallback(()=>setSelected(null),[]);
  const openFromDirectory=useCallback(stock=>setSelected(rowsRef.current.find(row=>row.id===stock.id)||stock),[]);
  useEffect(()=>{
    let previous=null, paint=0;
    const stream=connectStream(API,'/ws/market?delta=1&compact=1',frame=>{
      previous=applyMarketFrame(previous,frame);
      if (!paint) paint=requestAnimationFrame(()=>{
        paint=0;
        setResponse(previous);
      });
    },(state,detail)=>{
      setTransport(state);
      if(state==='connecting'){
        previous=null;
        cancelAnimationFrame(paint);
        paint=0;
      }
      if(state==='open')setErr('');
      if(state==='disconnected')setErr(detail||'Browser WebSocket disconnected; reconnecting…');
    });
    streamRef.current=stream;
    return ()=>{cancelAnimationFrame(paint);stream.close();streamRef.current=null;};
  },[]);
  useEffect(()=>{if(transport==='open')streamRef.current?.send(`sort:${sort}`)},[transport,sort]);
  const data = response?.data;
  const sortedSectors = useMemo(() => {
    const liveSectors = (data?.sectors || []).filter(s => Number.isFinite(s?.pct));
    return sortSectors(liveSectors.length ? liveSectors : fallbackSectors.filter(s => Number.isFinite(s?.pct)));
  }, [data?.sectors]);
  const breadth = data?.breadth?.Total ? data.breadth : {};
  const status = err ? 'offline' : response?.status || 'waiting';
  const advances = useMemo(() => data?.advances || [], [data?.advances]);
  const declines = useMemo(() => data?.declines || [], [data?.declines]);
  const allRows = useMemo(() => [...advances, ...declines], [advances, declines]);
  rowsRef.current=allRows;

  const up = useMemo(() => rankMovers(advances,'up',18,sort), [advances,sort]);
  const down = useMemo(() => rankMovers(declines,'down',18,sort), [declines,sort]);

  const total = breadth.Total || 0;

  return (
    <main className={reduced ? 'dashboard reduce' : 'dashboard'}>
      <header>
        <Logo />
        <div className="header-title"><span>TRADING & ANALYTICS TOOLS</span><h1>Market <em>Flow</em></h1></div>
        <div className="toolbar minimal-toolbar">
          <StatusDot status={status} />
          <LiveClock />
        </div>
      </header>

      <div className="index-strip" aria-label="Benchmark indices">
        {((data?.benchmarks?.length ? data.benchmarks : null) || ['NIFTY 50', 'NIFTY BANK', 'NIFTY 500', 'NIFTY MIDCAP 100', 'NIFTY SMALLCAP 100', 'INDIA VIX'].map(index => ({ index }))).map(i => (
          <div className="index-tile" key={i.index}><span>{i.index}</span><div><strong>{money(i.last)}</strong><b className={i.pct == null ? 'unknown' : i.pct >= 0 ? 'up' : 'down'}>{percent(i.pct)}</b></div></div>
        ))}
      </div>

      <div className="controlbar">
        <div className="breadth">
          <span className="up">▲ {count(breadth.Advances)} ADV</span>
          <span className="down">▼ {count(breadth.Declines)} DEC</span>
          <span>{count(breadth.Unchange)} FLAT</span>
          <div className="breadth-bar"><i style={{ width: `${total ? breadth.Advances / total * 100 : 0}%` }} /><i style={{ width: `${total ? breadth.Unchange / total * 100 : 0}%` }} /><i style={{ width: `${total ? breadth.Declines / total * 100 : 0}%` }} /></div>
          <span className="total">{data?.constituentCount ? `${count(data.constituentCount)} CONSTITUENTS` : 'NIFTY 500'}</span>
        </div>
        <div className="controls"><label>RANK BY <select aria-label="Rank stocks by" value={sort} onChange={e=>setSort(e.target.value)}><option value="pct">Change %</option><option value="value">Traded value</option><option value="volume">Volume</option></select></label></div>
      </div>

      <StockDirectory api={API} onSelect={openFromDirectory} />

      {(!data?.breadth?.Total && (err || response?.error || status==='waiting' || status==='closed')) && (
        <div className="notice" title={response?.error || err || response?.stream?.stage}>{status==='closed'?'Market closed · waiting for last session':err||response?.error?(response?.error?.startsWith('Nifty 500 setup failed')?'Nifty 500 setup unavailable · see backend status':'Market data unavailable'):'Connecting to market data…'}</div>
      )}

      <div className="workspace">
        <aside className="sectors">
          <div className="section-title">SECTOR MOMENTUM <small>INDEX %</small></div>
          {sortedSectors.length ? sortedSectors.map(s => (
            <div className={`sector ${s.pct == null ? 'unknown' : s.pct >= 0 ? 'up' : 'down'}`} key={s.name} title={`${s.index} · ${money(s.last)}`}>
              <span className="sector-icon">{s.icon}</span>
              <div className="sector-content">
                <div><b>{s.name}</b><span>{percent(s.pct)}</span></div>
                <div className="sector-track"><i style={{ width: s.pct == null ? '0%' : `${Math.min(100, Math.abs(s.pct) * 22)}%` }} /></div>
              </div>
            </div>
          )) : <small className="sector-note">Sector data unavailable</small>}
          {response?.indicesError && <small className="sector-note">Sector data delayed</small>}
        </aside>

        <Flow active={!!data} positive={breadth.Advances > 0} negative={breadth.Declines > 0} reduced={reduced} />

        <div className="groups">
          <Group side="up" rows={up} onClick={setSelected} sort={sort} />
          <div className="midline"><i /><span>MARKET PULSE</span><i /></div>
          <Group side="down" rows={down} onClick={setSelected} sort={sort} />
        </div>

        <AnalyticsSidebar rows={allRows} breadth={breadth} sectors={data?.sectors} benchmarks={data?.benchmarks} timestamp={data?.stockTimestamp || data?.timestamp} onSelect={setSelected} Chart={Chart} />
      </div>

      {selected && <Detail key={selected.id} row={selected} onClose={closeDetail} breadth={status === 'connected' ? breadth : null} />}
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
