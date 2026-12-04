import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rankMovers, nearestPointIndex} from '../src/chart-utils.js';

test('strongest bullish and bearish first independent of volume or turnover',()=>{
 const rows=[{symbol:'PCJEWELLER',pct:2.34,volume:1000000},{symbol:'SAKSOFT',pct:19.99,volume:100},{symbol:'SYNCOMF',pct:8.33,volume:50000},{symbol:'IDEA',pct:-1.60,volume:1000000},{symbol:'TATSILV',pct:-4.19,volume:50},{symbol:'SWIGGY',pct:-3.82,volume:5000},{symbol:'FLAT',pct:0},{symbol:'UNKNOWN',pct:null}];
 assert.deepEqual(rankMovers(rows,'up').map(r=>r.symbol),['SAKSOFT','SYNCOMF','PCJEWELLER']);
 assert.deepEqual(rankMovers(rows,'down').map(r=>r.symbol),['TATSILV','SWIGGY','IDEA']);
 assert.deepEqual(rankMovers(rows,'down',1).map(r=>r.symbol),['TATSILV']);
 assert.equal(rows[0].symbol,'PCJEWELLER');
});
test('rank is limited to eighteen cards and ties have stable symbol order',()=>{
 const rows=Array.from({length:25},(_,i)=>({symbol:`S${String(24-i).padStart(2,'0')}`,pct:1,id:i}));
 const ranked=rankMovers(rows,'up');assert.equal(ranked.length,18);assert.equal(ranked[0].symbol,'S00');assert.equal(ranked.at(-1).symbol,'S17');
});
test('crosshair uses nearest actual timestamp with irregular intervals and clamps endpoints',()=>{
 const points=[{ms:1000,price:12},{ms:2000,price:13},{ms:12000,price:9},{ms:13000,price:10}];
 for(const [time,index] of [[0,0],[1000,0],[1500,0],[1501,1],[7000,1],[7001,2],[12000,2],[13000,3],[99999,3]])assert.equal(nearestPointIndex(points,time),index);
 assert.equal(nearestPointIndex([],1000),-1);assert.equal(nearestPointIndex(points,NaN),-1);assert.equal(nearestPointIndex([points[0]],2000),0);
});
