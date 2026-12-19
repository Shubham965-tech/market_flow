"""Nifty 500 membership metadata only. All quotes remain Dhan sourced."""
import csv, hashlib, io, os, time
from pathlib import Path
from urllib.request import Request, urlopen
from identity import valid_isin

URLS=(
    'https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv',
    'https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv',
)

def parse_constituents(text, *, sectors=None):
    reader=csv.DictReader(io.StringIO(text.lstrip('\ufeff')))
    cols={str(c).strip().lower():c for c in reader.fieldnames or []}
    if 'symbol' not in cols or 'series' not in cols or 'isin code' not in cols:
        raise ValueError('Expected official Nifty 500 CSV with Symbol, Series and ISIN Code')
    rows={}
    classifications = {}
    sector_column = cols.get('sector') or cols.get('industry')
    for r in reader:
        sym=(r.get(cols['symbol']) or '').strip().upper()
        series=(r.get(cols['series']) or '').strip().upper()
        isin=valid_isin(r.get(cols['isin code']))
        if not sym or not series or not isin:raise ValueError('Invalid constituent row')
        if (sym,series) in rows:raise ValueError('Duplicate constituent')
        rows[sym,series]=isin
        if sectors is not None and sector_column:
            sector = (r.get(sector_column) or '').strip()
            if sector:
                classifications[isin] = sector
    # The index may temporarily contain extra constituents after corporate actions.
    if not 490<=len(rows)<=510:raise ValueError('Incomplete Nifty 500 constituent CSV')
    if len(set(rows.values()))!=len(rows):raise ValueError('Duplicate constituent ISIN')
    if sectors is not None:
        sectors.update(classifications)
    return rows

def fingerprint(rows):
    return hashlib.sha256('\n'.join(f'{s},{series},{isin}' for (s,series),isin in sorted(rows.items())).encode()).hexdigest()

def load_constituents(root,context, *, sectors=None):
    override=os.getenv('NIFTY500_CSV')
    path=Path(override).expanduser() if override else Path(root)/'data_cache'/'nifty500_constituents.csv'
    def read_local():return parse_constituents(path.read_text(encoding='utf-8-sig'), sectors=sectors)
    if override:return read_local(),{'source':'local CSV','stale':False}
    if path.exists() and time.time()-path.stat().st_mtime<86400:
        try:return read_local(),{'source':'official cached CSV','stale':False}
        except (OSError,ValueError):pass
    for url in URLS:
        try:
            req=Request(url,headers={'User-Agent':'Mozilla/5.0','Accept':'text/csv,*/*'})
            with urlopen(req,timeout=8,context=context) as f:raw=f.read(1_000_000)
            rows=parse_constituents(raw.decode('utf-8-sig'), sectors=sectors)
            path.parent.mkdir(parents=True,exist_ok=True);tmp=path.with_suffix('.tmp');tmp.write_bytes(raw);os.replace(tmp,path)
            return rows,{'source':url,'stale':False}
        except (OSError,ValueError):continue
    if path.exists():return read_local(),{'source':'official cached CSV','stale':True}
    raise ValueError('Download the official Nifty 500 CSV and set NIFTY500_CSV in backend/.env')

def restrict_master(master,members):
    """One NSE listing per official constituent. Never include BSE or extras."""
    eligible = {key: row for key, row in master.items() if key[0] == 'IDX_I'}
    members_by_isin = {isin: identity for identity, isin in members.items()}
    members_by_symbol = {}
    for identity in members:
        members_by_symbol.setdefault(identity[0], []).append(identity)

    matched = {}
    for key, row in master.items():
        if key[0] != 'NSE_EQ':
            continue
        symbol = str(row.get('symbol') or '').strip().upper()
        series = str(row.get('series') or '').strip().upper()
        identity = (symbol, series)
        known_isin = valid_isin(row.get('isin'))
        exact_series = identity in members
        if not exact_series and known_isin:
            # An identical ISIN verifies the security when NSE and Dhan disagree on series.
            official = members_by_isin.get(known_isin)
            if official and official[0] == symbol:
                identity = official
        if not series:
            choices = members_by_symbol.get(symbol, [])
            if len(choices) == 1:
                identity = choices[0]
        isin = members.get(identity)
        if not isin or (known_isin and known_isin != isin):
            continue
        # An exact series takes precedence when Dhan lists the same security twice.
        priority = (exact_series, bool(known_isin), -key[1])
        if identity not in matched or priority > matched[identity][0]:
            matched[identity] = (priority, key, {**row, 'isin': isin, 'series': identity[1]})

    for _, key, row in matched.values():
        eligible[key] = row
    return eligible, sorted(symbol for symbol, series in members if (symbol, series) not in matched)
