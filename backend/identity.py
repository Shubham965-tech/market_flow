"""One security per dashboard, with NSE preferred over its BSE listing."""
import re
from collections import defaultdict


def valid_isin(value):
    value=str(value or '').strip().upper()
    return value if re.fullmatch(r'[A-Z]{2}[A-Z0-9]{9}[0-9]',value) else None


def symbol_key(row):
    return str(row.get('symbol') or '').strip().upper()


def unique_rows(rows):
    # An ISIN is authoritative. Exact symbols bridge missing ISINs only when
    # there is no conflicting known identity. No fuzzy company-name matching.
    rows=list(rows)
    known=defaultdict(set)
    for r in rows:
        isin=valid_isin(r.get('isin'))
        if isin and symbol_key(r):known[symbol_key(r)].add(isin)
    groups={}
    for r in rows:
        sym=symbol_key(r);isin=valid_isin(r.get('isin'))
        if not isin and len(known[sym])==1:isin=next(iter(known[sym]))
        key=('isin',isin) if isin else ('symbol',sym) if sym and len(known[sym])<=1 else ('id',r['id'])
        old=groups.get(key)
        def preference(x):
            return (x.get('exchangeSegment')=='NSE_EQ',x.get('series')=='EQ',x.get('tradeTime',0),str(x.get('id','')))
        if old is None or preference(r)>preference(old):groups[key]=r
    return list(groups.values())
