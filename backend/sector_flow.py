"""Official sector index membership and compact Dhan observation series."""
import csv
import io
from functools import lru_cache
from urllib.request import Request, urlopen

from history import epoch, thin
from identity import valid_isin

SECTOR_FILES = {
    'NIFTY BANK': 'ind_niftybanklist.csv',
    'NIFTY IT': 'ind_niftyitlist.csv',
    'NIFTY AUTO': 'ind_niftyautolist.csv',
    'NIFTY PHARMA': 'ind_niftypharmalist.csv',
    'NIFTY FMCG': 'ind_niftyfmcglist.csv',
    'NIFTY METAL': 'ind_niftymetallist.csv',
    'NIFTY REALTY': 'ind_niftyrealtylist.csv',
    'NIFTY ENERGY': 'ind_niftyenergylist.csv',
    'NIFTY INDIA MANUFACTURING': 'ind_niftyindiamanufacturing_list.csv',
    'NIFTY CONSUMER DURABLES': 'ind_niftyconsumerdurableslist.csv',
    'NIFTY MIDSMALL IT & TELECOM': 'ind_niftymidsmallitAndtelecom_list.csv',
    'NIFTY PSU BANK': 'ind_niftypsubanklist.csv',
    'NIFTY INDIA DEFENCE': 'ind_niftyindiadefence_list.csv',
    'NIFTY OIL & GAS': 'ind_niftyoilgaslist.csv',
    'NIFTY CEMENT': 'ind_NiftyCement_list.csv',
    'NIFTY CHEMICALS': 'ind_niftyChemicals_list.csv',
    'NIFTY PRIVATE BANK': 'ind_nifty_privatebanklist.csv',
    'NIFTY INFRASTRUCTURE': 'ind_niftyinfralist.csv',
    'NIFTY MEDIA': 'ind_niftymedialist.csv',
    'NIFTY HEALTHCARE INDEX': 'ind_niftyhealthcarelist.csv',
    'NIFTY FINANCIAL SERVICES': 'ind_niftyfinancelist.csv',
}


@lru_cache(maxsize=42)
def sector_isins(index, day):
    """Cache the validated index membership for the trading date."""
    filename = SECTOR_FILES[index]
    primary = 'https://www.niftyindices.com/IndexConstituent/' + filename
    for url in (primary, primary + '?download=1', 'https://nsearchives.nseindia.com/content/indices/' + filename):
        try:
            req = Request(url, headers={'User-Agent': 'Mozilla/5.0', 'Accept': 'text/csv,*/*'})
            with urlopen(req, timeout=4) as response:
                reader = csv.DictReader(io.StringIO(response.read(200_000).decode('utf-8-sig')))
                isins = [valid_isin(row.get('ISIN Code')) for row in reader]
            if isins and all(isins) and len(set(isins)) == len(isins):
                return frozenset(isins)
        except (OSError, ValueError):
            continue
    raise ValueError('Sector membership could not be loaded')


def flow_row(stock, quote, history, day):
    price, base, traded = (quote.get(field) for field in ('price', 'previousClose', 'tradeTime'))
    if not price or not base or base <= 0 or not traded:
        return None
    points = [[int(epoch(point['t'])), round((point['price'] / base - 1) * 100, 3)]
              for point in thin([p for p in history if p['t'][:10] == day], 28)]
    pct = round((price / base - 1) * 100, 3)
    if not points or traded > points[-1][0]:
        points.append([traded, pct])
    elif traded == points[-1][0]:
        points[-1][1] = pct
    return {'symbol': stock['symbol'], 'name': stock.get('name') or stock['symbol'], 'points': points}
