import React from 'react';
import { depthQuantities } from './depth-utils.js';
const fmt=x=>x==null?'—':Number(x).toLocaleString('en-IN',{maximumFractionDigits:2});
export function OrderBook({row,book}){
  const eligible=['NSE_EQ','BSE_EQ'].includes(row.exchangeSegment)&&row.securityId!=null;
  const complete=Array.isArray(book?.bids)&&Array.isArray(book?.asks);
  const bids=book?.bids?.slice(0,5)||[],asks=book?.asks?.slice(0,5)||[];
  const max=Math.max(1,...bids.map(x=>x.quantity),...asks.map(x=>x.quantity));
  const {bid,ask,buyPct,sellPct,imbalance,full}=depthQuantities({ ...book, bids, asks });
  const basis=full?'Total pending quantities reported by Dhan':'Visible five-level quantities';
  const pct=x=>x==null?'—':`${x.toFixed(2)}%`;
  const status=({delayed:'Delayed',quiet:'Unchanged',closed:'Market closed',waiting:'Connecting',unavailable:'Unavailable'})[book?.status];
  return <section className="depth-panel">
    <div className="depth-heading"><h2>Order book <small>5 levels</small></h2>{status&&<span title={book?.reason}>{status}</span>}</div>
    {!eligible?<p className="depth-empty">Order book unavailable</p>:!complete?<p className="depth-empty" title={book?.reason}>{book?.status==='closed'?'No saved order book':book?.status==='unavailable'?'Order book unavailable':'Waiting for orders…'}</p>:<>
      <div className="depth-meta"><div><small>Spread</small><b>{book.spread==null?'—':`₹${fmt(book.spread)}`}</b></div><div title={`(Buy quantity − sell quantity) / combined quantity · ${basis}`}><small>Imbalance</small><b>{book.spread==null&&bids.length&&asks.length?'—':imbalance==null?'—':imbalance.toFixed(3)}</b></div></div>
      <div className="depth-ratio" title={basis}>
        <div className="depth-ratio-labels"><div><small>Buy quantity</small><b className="up">{pct(buyPct)}</b></div><div><small>Sell quantity</small><b className="down">{pct(sellPct)}</b></div></div>
        <div className="depth-imbalance" role="img" aria-label={`Buy quantity ${pct(buyPct)}, sell quantity ${pct(sellPct)}. ${basis}`}>
          {buyPct!==null&&<><i style={{width:`${buyPct}%`}}/><i style={{width:`${sellPct}%`}}/></>}
        </div>
      </div>
      <div className="depth-blocks">{[['Largest bid',book.bidBlock,'up'],['Largest ask',book.askBlock,'down']].map(([label,x,tone])=><div key={label} className={tone}><small>{label}</small><b>{x?`₹${fmt(x.price)}`:'—'}</b><span>{fmt(x?.quantity)} shares</span></div>)}</div>
      <div className="depth-columns">{[['Bids',bids,'up'],['Asks',asks,'down']].map(([label,levels,tone])=><div key={label} className={`depth-side ${tone}`}><h3>{label}</h3><div className="depth-row depth-row-head"><span>Price</span><span>Qty</span><span>Orders</span></div>{levels.map((x,i)=><div key={`${x.price}:${i}`} className="depth-row"><i style={{width:`${x.quantity/max*100}%`}}/><span>{fmt(x.price)}</span><span>{fmt(x.quantity)}</span><span>{fmt(x.orders)}</span></div>)}</div>)}</div>
      <div className="depth-totals" title={basis}><div><small>{full?'Bid total':'Visible bid total'}</small><b className="up">{fmt(bid)}</b></div><div><small>{full?'Ask total':'Visible ask total'}</small><b className="down">{fmt(ask)}</b></div></div>
      {!bids.length&&!asks.length&&<p className="depth-empty">No resting orders</p>}
    </>}
  </section>
}
