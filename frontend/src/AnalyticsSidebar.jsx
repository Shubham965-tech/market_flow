import React, {useMemo} from 'react';
const pct=x=>x==null?'—':`${x>0?'+':''}${x.toFixed(2)}%`;
const fmt=x=>x==null?'—':Number(x).toLocaleString('en-IN',{maximumFractionDigits:2});
const turnover=x=>x==null?'—':x>=1e7?`₹${fmt(x/1e7)} Cr`:x>=1e5?`₹${fmt(x/1e5)} L`:`₹${fmt(x)}`;
const tone=x=>x>0?'up':x<0?'down':'neutral';
const ranked=(rows,key)=>rows.filter(r=>Number.isFinite(key(r))).sort((a,b)=>key(b)-key(a)||a.symbol.localeCompare(b.symbol));
function Panel({title, meta, tone:color='neutral', children, footer}){return <section className={`analytics-panel ${color}`}><div className="analytics-heading"><h2>{title}</h2><span>{meta}</span></div><div className="analytics-content">{children}</div>{footer&&<div className="analytics-footer">{footer}</div>}</section>}
function Link({row}){return row.url?<a href={row.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${row.symbol} official stock page`} title="Open official stock page">↗</a>:<span/>}
function Empty({children}){return <div className="analytics-empty"><span className="collect-dot"/>{children}</div>}
function Rows({rows,onSelect,Chart,metric,format,chart=true}){return <div className="analytics-rows">{rows.map((r,i)=><div className={`analytics-row ${tone(metric(r))}`} key={r.id}><button type="button" onClick={()=>onSelect(r)} title={r.symbol} className="analytics-row-button"><span className="analytics-rank">{String(i+1).padStart(2,'0')}</span><b>{r.symbol}</b>{chart&&<div className="analytics-spark"><Chart row={r}/></div>}<strong>{format(r)}</strong></button><Link row={r}/></div>)}</div>}
function Gauge({score}){const a=score==null?0:Math.PI*score/100;return <svg className="sentiment-gauge" viewBox="0 0 174 91" role="img" aria-label={score==null?'Market sentiment unavailable':`Breadth sentiment ${Math.round(score)} out of 100`}><path d="M16 78 A71 71 0 0 1 87 7" fill="none" stroke="var(--purple)" strokeWidth="9" strokeLinecap="round"/><path d="M87 7 A71 71 0 0 1 158 78" fill="none" stroke="var(--pink)" strokeWidth="9" strokeLinecap="round"/><path d="M87 7 V17" stroke="var(--panel)" strokeWidth="3"/>{score!=null&&<><line x1="87" y1="78" x2={87-58*Math.cos(a)} y2={78-58*Math.sin(a)} stroke="#f2edf6" strokeWidth="2.5" strokeLinecap="round"/><circle cx="87" cy="78" r="4" fill="#f2edf6"/></>}<text x="16" y="90" fontSize="8" fill="var(--purple)">BEAR</text><text x="158" y="90" fontSize="8" fill="var(--pink)" textAnchor="end">BULL</text></svg>}
function Sentiment({breadth,sectors,benchmarks}){const total=breadth.Total||0, score=total?100*((breadth.Advances||0)+.5*(breadth.Unchange||0))/total:null;const label=score==null?'Awaiting market data':score>=60?'Bullish':score<=40?'Bearish':'Mixed';const valid=(sectors||[]).filter(s=>s.pct!=null);const ratio=breadth.Declines?fmt(breadth.Advances/breadth.Declines):breadth.Advances?'∞':'—';return <Panel title="Market sentiment" meta="Breadth score" tone={tone(score==null?0:score-50)} footer={<><span>A/D <b>{ratio}</b></span><span>Sectors up <b>{valid.length?`${valid.filter(s=>s.pct>0).length}/${valid.length}`:'—'}</b></span><span>VIX <b>{fmt(benchmarks?.find(b=>b.index==='INDIA VIX')?.last)}</b></span></>}><div className="sentiment-body"><div><strong className="analytics-number">{score==null?'—':Math.round(score)}<small>/100</small></strong><div className="sentiment-label">{label}</div><div className="sentiment-bar" aria-label="Advancing, unchanged and declining proportions">{['Advances','Unchange','Declines'].map((k,i)=><i key={k} style={{width:`${total?(breadth[k]||0)/total*100:0}%`,background:['var(--pink)','#68646c','var(--purple)'][i]}}/>)}</div></div><Gauge score={score}/></div></Panel>}
function RangeRow({row,side,onSelect}){return <div className={`range-row ${side}`}><div className="range-row-header"><span>{side==='up'?'NEAR HIGH':'NEAR LOW'}</span>{row&&<Link row={row}/>}</div>{row?<><button onClick={()=>onSelect(row)} className="range-symbol"><b>{row.symbol}</b><span>{pct(row.pct)}</span></button><div className="range-track" title={`Low ₹${fmt(row.low)} · Last ₹${fmt(row.price)} · High ₹${fmt(row.high)}`}><i style={{left:`${row.rangePosition*100}%`}}/></div><div className="range-labels"><span>{fmt(row.low)}</span><span>{fmt(row.high)}</span></div></>:<span className="range-none">No qualifying stock</span>}</div>}
export function AnalyticsSidebar({rows,breadth,sectors,benchmarks,timestamp,onSelect,Chart}){
  const {active,momentum,surges,high,low,mReady,vReady}=useMemo(()=>{
    const fresh=rows.filter(r=>timestamp&&Date.parse(timestamp)-Date.parse(r.timestamp)<=180000);
    const range=fresh.filter(r=>Number.isFinite(r.rangePosition));
    const hi=ranked(range.filter(r=>r.rangePosition>=.9&&r.pct>0),r=>r.rangePosition)[0];
    const lo=ranked(range.filter(r=>r.rangePosition<=.1&&r.pct<0),r=>-r.rangePosition)[0];
    return {active:ranked(rows,r=>r.value).slice(0,3),momentum:ranked(fresh,r=>r.momentum==null?NaN:Math.abs(r.momentum)).filter(r=>r.momentum!==0).slice(0,3),surges:ranked(fresh.filter(r=>r.surge>=1.5),r=>r.surge).slice(0,3),high:hi,low:lo,mReady:fresh.some(r=>Number.isFinite(r.momentum)),vReady:fresh.some(r=>Number.isFinite(r.surge))};
  },[rows,timestamp]);
  return <aside className="signals insights-grid analytics-sidebar">
    <Sentiment breadth={breadth} sectors={sectors} benchmarks={benchmarks}/>
    <Panel title="Most active stocks" meta="Traded value" tone="up">
      {active.length?<Rows rows={active} onSelect={onSelect} Chart={Chart} metric={r=>r.pct} format={r=>turnover(r.value)}/>:<Empty>Waiting for quotes</Empty>}
    </Panel>
    <Panel title="Momentum scanner" meta="~5 min change" tone="up">
      {momentum.length?<Rows rows={momentum} onSelect={onSelect} Chart={Chart} metric={r=>r.momentum} format={r=>pct(r.momentum)}/>:<Empty>{mReady?'No recent price moves':'Building price history'}</Empty>}
    </Panel>
    <Panel title="Breakout & breakdown" meta="Day range" tone="down">
      <div className="analytics-ranges"><RangeRow row={high} side="up" onSelect={onSelect}/><RangeRow row={low} side="down" onSelect={onSelect}/></div>
    </Panel>
    <Panel title="Volume surge" meta="1m / 5m" tone="down">
      {surges.length?<div className="analytics-rows">{surges.map((r,i)=><div className={`analytics-row ${tone(r.pct)}`} key={r.id}><button className="analytics-row-button" onClick={()=>onSelect(r)} title={`${fmt(r.volumeRate)} shares/min vs ${fmt(r.baselineRate)} shares/min`}><span className="analytics-rank">{String(i+1).padStart(2,'0')}</span><b>{r.symbol}</b><div className="surge-track"><i style={{width:`${Math.min(100,r.surge/Math.max(...surges.map(s=>s.surge))*100)}%`}}/></div><strong>{fmt(r.surge)}×</strong></button><Link row={r}/></div>)}</div>:<Empty>{vReady?'No surges above 1.5×':'Building volume history'}</Empty>}
    </Panel>
  </aside>
}
