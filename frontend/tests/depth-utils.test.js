import {test} from 'node:test';
import assert from 'node:assert/strict';
import {depthQuantities} from '../src/depth-utils.js';
const levels = (...quantities) => quantities.map(quantity=>({quantity,orders:999}));
test('exchange total quantities match Groww-style percentage, not visible rows',()=>{
  const r=depthQuantities({bids:levels(1,69,278,417,111),asks:levels(530,76,1526,1693,567),totalBuyQty:899838,totalSellQty:1146319});
  assert.equal(r.full,true);assert.equal(r.buyPct,43.98);assert.equal(r.sellPct,56.02);assert.equal(r.bid,899838);
});
test('visible quantity fallback ignores order counts and invalid totals',()=>{
  const r=depthQuantities({bids:levels(295,2145,36702,1220,1674),asks:levels(1339,3573,2889,5471,4730),totalBuyQty:10,totalSellQty:10});
  assert.equal(r.full,false);assert.equal(r.bid,42036);assert.equal(r.ask,18002);assert.equal(r.buyPct,70.02);assert.equal(r.sellPct,29.98);
});
test('empty and one-sided books',()=>{
  assert.equal(depthQuantities({bids:[],asks:[]}).buyPct,null);
  assert.equal(depthQuantities({bids:levels(3),asks:[]}).buyPct,100);
  assert.equal(depthQuantities({bids:[],asks:levels(3)}).sellPct,100);
});
