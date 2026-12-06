"""Session observations, kept by listing; disk history is sampled once per minute."""
import sqlite3
from collections import defaultdict, deque
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo
IST=ZoneInfo('Asia/Kolkata')

@lru_cache(maxsize=4096)
def epoch(t): return datetime.fromisoformat(t).timestamp()

def thin(points, limit=180):
    if len(points)<=limit: return points
    # Preserve endpoints and within-bucket extremes instead of inventing prices.
    step=max(1,(len(points)-2 + (limit-2)//2-1)//((limit-2)//2))
    out=[points[0]]
    for i in range(1,len(points)-1,step):
        chunk=points[i:min(i+step,len(points)-1)]
        pair={p['t']:p for p in (min(chunk,key=lambda p:p['price']),max(chunk,key=lambda p:p['price']))}
        out.extend(sorted(pair.values(),key=lambda p:epoch(p['t'])))
    return out+[points[-1]]

class ObservationStore:
    def __init__(self,path=None):
        self.day=None; self.recent=defaultdict(lambda:deque(maxlen=180)); self.db=None
        if path:
            Path(path).parent.mkdir(parents=True,exist_ok=True)
            self.db=sqlite3.connect(path); self.db.execute('PRAGMA journal_mode=WAL')
            self.db.execute('CREATE TABLE IF NOT EXISTS observations (day TEXT, id TEXT, minute INTEGER, t TEXT, price REAL, volume REAL, PRIMARY KEY(day,id,minute)) WITHOUT ROWID')
            self.db.commit()
    def start(self,day):
        if self.day==day:return
        self.day=day; self.recent.clear()
        if self.db:
            # Retain the current session only; no simulated backfill.
            self.db.execute('DELETE FROM observations WHERE day<?',(day.isoformat(),)); self.db.commit()
            for id,t,p,v in self.db.execute('SELECT id,t,price,volume FROM observations WHERE day=? AND minute >= (SELECT COALESCE(MAX(minute),0)-180 FROM observations WHERE day=?) ORDER BY id,minute',(str(day),str(day))):
                self.recent[id].append(dict(t=t,price=p,volume=v))
    def record(self,rows):
        writes=[]
        for r in rows:
            h=self.recent[r['id']]; p=dict(t=r['timestamp'],price=r['price'],volume=r.get('volume'))
            if h and epoch(h[-1]['t'])>epoch(p['t']): continue
            if h and h[-1]==p: continue
            if h and epoch(h[-1]['t'])==epoch(p['t']): h[-1]=p
            else: h.append(p)
            if self.db: writes.append((str(self.day),r['id'],int(epoch(p['t'])//60),p['t'],p['price'],p['volume']))
        if writes:
            with self.db:
                self.db.executemany('INSERT INTO observations VALUES(?,?,?,?,?,?) ON CONFLICT(day,id,minute) DO UPDATE SET t=excluded.t,price=excluded.price,volume=excluded.volume WHERE excluded.t>=observations.t',writes)
    def series(self,id):
        current=list(self.recent[id]); older=[]
        if self.db:
            older=[dict(t=t,price=p,volume=v) for t,p,v in self.db.execute('SELECT t,price,volume FROM observations WHERE day=? AND id=? ORDER BY minute',(str(self.day),id))]
        merged={p['t']:p for p in older+current}
        return thin(sorted(merged.values(),key=lambda p:epoch(p['t'])))
    def close(self):
        if self.db:self.db.close()
