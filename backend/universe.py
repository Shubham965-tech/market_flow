"""Nifty 500 membership metadata only. All quotes remain Dhan sourced."""
import csv, hashlib, io, os, time
from pathlib import Path
from urllib.request import Request, urlopen
from identity import valid_isin

URLS=(
    'https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv',
    'https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv',
)

def parse_constituents(text):
    reader=csv.DictReader(io.StringIO(text.lstrip('\ufeff')))
    cols={str(c).strip().lower():c for c in reader.fieldnames or []}
    if 'symbol' not in cols or 'series' not in cols or 'isin code' not in cols:
        raise ValueError('Expected official Nifty 500 CSV with Symbol, Series and ISIN Code')
    rows={}
    for r in reader:
        sym=(r.get(cols['symbol']) or '').strip().upper()
        series=(r.get(cols['series']) or '').strip().upper()
        isin=valid_isin(r.get(cols['isin code']))
        if not sym or not series or not isin:raise ValueError('Invalid constituent row')
        if (sym,series) in rows:raise ValueError('Duplicate constituent')
        rows[sym,series]=isin
    # The index may temporarily contain extra constituents after corporate actions.
    if not 490<=len(rows)<=510:raise ValueError('Incomplete Nifty 500 constituent CSV')
    if len(set(rows.values()))!=len(rows):raise ValueError('Duplicate constituent ISIN')
    return rows

def fingerprint(rows):
    return hashlib.sha256('\n'.join(f'{s},{series},{isin}' for (s,series),isin in sorted(rows.items())).encode()).hexdigest()

def load_constituents(root,context):
    override=os.getenv('NIFTY500_CSV')
    path=Path(override).expanduser() if override else Path(root)/'data_cache'/'nifty500_constituents.csv'
    def read_local():return parse_constituents(path.read_text(encoding='utf-8-sig'))
    if override:return read_local(),{'source':'local CSV','stale':False}
    if path.exists() and time.time()-path.stat().st_mtime<86400:
        try:return read_local(),{'source':'official cached CSV','stale':False}
        except (OSError,ValueError):pass
    for url in URLS:
        try:
            req=Request(url,headers={'User-Agent':'Mozilla/5.0','Accept':'text/csv,*/*'})
            with urlopen(req,timeout=8,context=context) as f:raw=f.read(1_000_000)
            rows=parse_constituents(raw.decode('utf-8-sig'))
            path.parent.mkdir(parents=True,exist_ok=True);tmp=path.with_suffix('.tmp');tmp.write_bytes(raw);os.replace(tmp,path)
            return rows,{'source':url,'stale':False}
        except (OSError,ValueError):continue
    if path.exists():return read_local(),{'source':'official cached CSV','stale':True}
    raise ValueError('Download the official Nifty 500 CSV and set NIFTY500_CSV in backend/.env')

def restrict_master(master,members):
    """One NSE listing per official constituent. Never include BSE or extras."""
    eligible={k:m for k,m in master.items() if k[0]=='IDX_I'}
    matched={}
    for k,m in master.items():
        if k[0]!='NSE_EQ':continue
        sym=str(m.get('symbol') or '').strip().upper();series=str(m.get('series') or '').strip().upper()
        if not series:
            choices=[x for x in members if x[0]==sym]
            if len(choices)!=1:continue
            ident=choices[0]
        else:ident=(sym,series)
        if ident not in members:continue
        isin=members[ident];known=valid_isin(m.get('isin'))
        if known and known!=isin:continue
        # Prefer the master row that explicitly matches the official series and ISIN.
        priority=(bool(series),bool(known),-k[1])
        if ident not in matched or priority>matched[ident][0]:matched[ident]=(priority,k,{**m,'isin':isin,'series':ident[1]})
    for _,k,m in matched.values():eligible[k]=m
    return eligible,sorted(s for s,series in members if (s,series) not in matched)
