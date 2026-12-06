"""Price/volume analytics calculated from actual timestamped listing observations."""
from history import epoch
MIN_TURNOVER=1_000_000  # Rs 10 lakh; reduces one-trade noise in scanners.

def before(points,target,tolerance):
    for p in reversed(points):
        delta=target-epoch(p['t'])
        if delta>tolerance:break
        if delta>=0:return p
    return None

def calculate(row,points,latest):
    out=dict(momentum=None,momentumSeconds=None,surge=None,volumeRate=None,baselineRate=None,rangePosition=None)
    if not points or not row.get('value') or row['value']<MIN_TURNOVER: return out
    end=points[-1]; t=epoch(end['t'])
    if latest-t>180 or epoch(row['timestamp'])!=t:return out
    # 5-minute return, with at most 90 seconds of timestamp tolerance.
    base=before(points,t-300,90)
    if base and base['price']>0:
        out.update(momentum=(end['price']/base['price']-1)*100,momentumSeconds=round(t-epoch(base['t'])))
    # Shares/min over latest ~1 min versus previous ~5 min; time-normalized.
    recent=before(points,t-60,60)
    baseline=before(points,epoch(recent['t'])-300,90) if recent else None
    if recent and baseline and all(p.get('volume') is not None for p in (end,recent,baseline)):
        rtime=(t-epoch(recent['t']))/60; btime=(epoch(recent['t'])-epoch(baseline['t']))/60
        v1=end['volume']-recent['volume']; v0=recent['volume']-baseline['volume']
        # Reject resets anywhere in the comparison window.
        vs=[];cutoff=epoch(baseline['t'])
        for point in reversed(points):
            if epoch(point['t'])<cutoff:break
            if point.get('volume') is not None:vs.append(point['volume'])
        vs.reverse()
        if rtime>0 and btime>0 and v1>=0 and v0>0 and all(x<=y for x,y in zip(vs,vs[1:])):
            rate=v1/rtime; normal=v0/btime
            out.update(surge=rate/normal,volumeRate=rate,baselineRate=normal)
    hi=row.get('high'); lo=row.get('low'); price=row['price']
    if hi is not None and lo is not None and hi>lo>0 and lo<=price<=hi:
        out['rangePosition']=(price-lo)/(hi-lo)
    return out
