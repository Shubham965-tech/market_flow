import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rankMovers} from '../src/chart-utils.js';
const rows=[{symbol:'A',pct:12,volume:10,value:100},{symbol:'B',pct:2,volume:900,value:50},{symbol:'C',pct:5,volume:100,value:1000},{symbol:'D',pct:-11,volume:20,value:100},{symbol:'E',pct:-1,volume:900,value:10},{symbol:'F',pct:-4,volume:100,value:1000},{symbol:'FLAT',pct:0,volume:10000,value:10000},{symbol:'UNKNOWN',pct:null,volume:10000,value:10000}];
test('three ranking options keep gainers and losers separate',()=>{
 for(const [metric,up,down] of [['pct',['A','C','B'],['D','F','E']],['value',['C','A','B'],['F','D','E']],['volume',['B','C','A'],['E','F','D']]]){
  assert.deepEqual(rankMovers(rows,'up',18,metric).map(r=>r.symbol),up);
  assert.deepEqual(rankMovers(rows,'down',18,metric).map(r=>r.symbol),down);
 }
});
test('missing metric is not ranked as a fake zero; tie breaks by change',()=>{
 const list=[{symbol:'X',pct:2,volume:null},{symbol:'Y',pct:1,volume:5},{symbol:'Z',pct:4,volume:5}];
 assert.deepEqual(rankMovers(list,'up',18,'volume').map(r=>r.symbol),['Z','Y']);
});
