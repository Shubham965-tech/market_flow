import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeSessionHistory} from '../src/chart-utils.js';
const p=(time,price,kind)=>({t:`2026-12-04T${time}+05:30`,price,kind});
test('a single stale tick must not truncate newer historical candles',()=>{
 const merged=mergeSessionHistory([p('11:22:00',17,'minuteClose'),p('11:24:00',18.1,'minuteClose'),p('12:04:00',18.5,'minuteClose')],[p('11:23:08',18)],'2026-12-04');
 assert.deepEqual(merged.map(p=>p.price),[17,18,18.1,18.5]);
});
test('actual ticks win duplicate timestamp; previous-session data excluded',()=>{
 const merged=mergeSessionHistory([p('11:22:00',17,'minuteClose'),{t:'2026-12-03T15:29:00+05:30',price:16}],[p('11:22:00',18)],'2026-12-04');
 assert.equal(merged.length,1);assert.equal(merged[0].price,18);assert.equal(merged[0].kind,undefined);
});
