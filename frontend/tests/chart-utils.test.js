import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sortSectors, summarizeSectors, observedPoints, smoothPath} from '../src/chart-utils.js';

test('sectors descend from strongest to weakest, missing last; source unchanged',()=>{
 const rows=[{pct:-3},{pct:null},{pct:2},{pct:0},{pct:-1},{pct:4}];
 assert.deepEqual(sortSectors(rows).map(r=>r.pct),[4,2,0,-1,-3,null]);
 assert.equal(rows[0].pct,-3);
});
test('sector changes average quoted constituents, including flat stocks, and retain sectors awaiting quotes', () => {
  assert.deepEqual(summarizeSectors([
    {sector: 'Healthcare', pct: -2},
    {sector: 'Textiles', pct: null},
    {sector: 'Financial Services', pct: 6},
    {sector: 'Financial Services', pct: 0},
    {sector: 'Financial Services'},
    {pct: 99},
  ]), [
    {name: 'Financial Services', count: 3, pct: 3},
    {name: 'Healthcare', count: 1, pct: -2},
    {name: 'Textiles', count: 1, pct: null},
  ]);
});
test('timestamp deduplication, sorting, and bad data rejection',()=>{
 const t='2026-12-03T10:00:00+05:30', t2='2026-12-03T10:01:00+05:30';
 assert.deepEqual(observedPoints([{t:t2,price:9},{t,price:2},{t,price:3},{t:'bad',price:4},{t:t2,price:null}]).map(r=>r.price),[3,9]);
});
test('curves preserve endpoints, flat segments, local price bounds and irregular spacing',()=>{
 const p=[{x:0,y:4},{x:1,y:9},{x:8,y:9},{x:9,y:2},{x:20,y:5}];
 const path=smoothPath(p);
 assert.ok(path.startsWith('M 0 4'));
 const segments=path.split(' C ').slice(1).map(s=>s.split(' ').map(Number));
 segments.forEach(([x1,y1,x2,y2,x,y],i)=>{
   const a=p[i], b=p[i+1]; assert.equal(x,b.x); assert.equal(y,b.y);
   assert.ok(x1>=a.x&&x2<=b.x&&x1<=x2);
   assert.ok([y1,y2].every(v=>v>=Math.min(a.y,b.y)&&v<=Math.max(a.y,b.y)));
 });
 assert.equal(smoothPath([]),''); assert.equal(smoothPath([{x:2,y:3}]),'M 2 3');
});
