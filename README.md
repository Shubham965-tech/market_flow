# ProfNITT Market Flow V24 — Nifty 500, Dhan only

Nifty 500 dashboard with live rankings, market depth, analytics and one-minute order-block signals. Only official Nifty 500 NSE equity constituents are eligible for the bullish/bearish lists, breadth and stock scanners. Benchmarks and sector indices remain as context; their index returns are not calculated from the restricted stock universe.

## Setup (Mac/Linux)

Stop older frontend/backend processes and other Dhan probes before starting. Run one backend process per Dhan account. Python 3.11+ and Node 20+.

```sh
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
```

Enter your fresh `DHAN_CLIENT_ID` and `DHAN_ACCESS_TOKEN` in `backend/.env`. If upgrading, copy your existing `.env` and set `NIFTY500_BROADCAST_SECONDS=0.05` to use the new default. You can copy the old `backend/data_cache/` to reuse the Dhan instrument master; The backend ignores the old all-market session snapshot. Do not commit credentials or caches. No credentials are bundled.

### Nifty 500 membership

The backend loads the official index constituent CSV at startup and caches it for one day. It downloads **membership metadata only**, not market quotes, from the official NSE/Nifty Indices static CSV:

- https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv
- https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv

It matches NSE symbols and series to Dhan security IDs and selects one listing per constituent, including official members in the `RR` series. When matches are missing, it checks Dhan's detailed NSE instrument master and resolves a series mismatch only if the symbol and ISIN agree. Temporary corporate-action membership counts can vary slightly from 500. The count is validated and partial/invalid files are rejected. Unmatched securities are omitted and reported in `/api/dhan/status`; they are never replaced with non-constituents. A previously validated local membership file can be reused if the download fails (diagnostics mark it stale). Restart the backend to refresh membership after index changes. If no valid list is available, startup retries and does not subscribe to the unrestricted market.

Open **Browse Nifty 500 stocks** to search the full official list by symbol, company name, or ISIN. Every constituent can be opened, including listings whose NSE quote is unavailable. Movers and breadth use listings with rankable quotes. HFCL's detail view includes its company profile and NSE and BSE listing links. Quotes for the dashboard use the NSE listing.

After hours, if a few NSE constituents are missing from an otherwise usable Dhan quote snapshot, the app can use Dhan's completed daily close and prior daily close for those constituents. Stock details label the source and session date.

If automatic download fails, download the official CSV from one of the above URLs in your browser, and add the following to `.env` with your actual path:

```env
NIFTY500_CSV=/Users/yourname/Downloads/ind_nifty500list.csv
```

A manual CSV is trusted as supplied and should be replaced when index membership changes. If Dhan's compact instrument master download fails, download https://images.dhan.co/api-data/api-scrip-master.csv and set `DHAN_MASTER_CSV` to its absolute path. No index list or market prices were fabricated or bundled.

### Run

```sh
python app.py
```

In another terminal, from the project root:

```sh
cd frontend
npm install
npm run dev
```

Open http://127.0.0.1:5173. The backend listens on 127.0.0.1:3000. `python check_dhan.py` is an optional sequential NSE Quote, Full and depth probe; stop it before running the backend. It tests one representative instrument, not coverage of the full universe.

## Data and latency

- One shared Dhan market WebSocket, using Full mode 21 for eligible NSE equities and ticker mode 15 for the matched indices. Batches are limited to 100 instruments. Previous-close packets (code 6) are preferred; the existing intraday quote-close fallback and REST net-change recovery remain. Validate field semantics with your account.
- One persistent NSE 20-level depth connection. Quick five-level books arrive in the equity Full packets by default. The depth worker warms up to 18 movers per side based on the selected ranking and prioritizes the currently opened stock. Cached books and rate-limited Dhan REST recovery remain. No BSE equity subscriptions in this version.
- Changed quotes wake the ranking worker immediately. The worker coalesces bursts to one run every 50 ms by default and reuses analytics and mini-charts for unchanged symbols. Set `NIFTY500_BROADCAST_SECONDS=0.05` in an existing `.env` to adopt the new default.
- Ranking publications wake market WebSockets directly. The dashboard requests `/ws/market?delta=1&compact=1` for an initial snapshot followed by field changes and changed sparkline samples. Full snapshots and the original delta format are still available. The selected-stock stream checks for updates every 50 ms. JSON encoding runs off the async event loop.
- Concurrent requests for the same instrument and day share a Dhan candle fetch. The stock detail refreshes around minute boundaries so newly completed candles can be evaluated promptly. Broker publication and network timing still affect when the data arrives.
- A single startup Dhan quote request seeds eligible equities during trading (after-hours bootstrap also includes the index IDs). It runs concurrently with streaming. The recovery worker retries missing prior closes/quotes and stale books within the existing shared REST rate limit; newer WebSocket data is protected.
- Full-market scans and subscriptions are eliminated. Each equity is ranked in its positive/negative group using Change %, Traded value or Volume. Only leading rows needed by ranking modes/scanners are transmitted with mini-chart histories. Breadth counts only rankable constituents, not every member irrespective of quote availability.
- Market status uses the regular IST session, configured 2026 closures and optional `MARKET_HOLIDAYS`/`MARKET_SPECIAL_SESSIONS` overrides. Session snapshots are saved to `data_cache/dhan_nifty500_last_session.json`; membership fingerprints prevent an old universe snapshot from appearing after reconstitution. The old unrestricted session snapshot is not used.
- Dhan historical API supplies completed one-minute candles on demand. Live chart observations are sampled in 10-second buckets; price hover shows nearest actual stored observation, not fabricated ticks. Momentum and volume surge require history; no synthetic market data.
- Actual price changes depend on trades and upstream publication. Depth can be unchanged even with a healthy socket. REST recovery confirms only the five levels returned by Dhan. Official stock links remain navigation only.

## Order-block signals

The chart shows a dashed forming candle from the WebSocket trades received so far this minute. Order-block levels and retest confirmation use completed Dhan candles.

When a retest confirms, the trade plan shows the current qualifying price as the entry reference, the zone's far edge as invalidation, and up to two observed targets from completed session candles. Each ratio divides the distance from entry to that target by the distance from entry to invalidation. A candle-close invalidation can produce a different exit price.

Order-book evidence is shown beside the candle signal. The panel tracks Dhan WebSocket bids for a bullish zone and asks for a bearish zone. It looks for visible quantity at least twice the median for that side, within half a zone width of the zone. A level is marked persistent after three distinct snapshots spanning at least three seconds while the panel is open. Stale snapshots, disappeared levels, and depth-source changes reset the observation.

Open a stock from the movers grid or a scanner and look for **Order block** below the price chart. The panel shows **Buy**, **Sell**, or **Wait**, plus the zone and the closing price that invalidates it when a setup is available. The signal uses completed one-minute Dhan OHLC candles for that listing and IST trading date.

- A bullish block uses the full range of the last down candle within the previous four minutes. It requires an up candle that closes above the prior five highs with a body at least 1.25 times the average candle range over the prior ten minutes. The bearish rule mirrors it.
- A later completed candle must touch the zone and close back beyond the near edge in the breakout direction. The suggestion lasts up to three completed candles including the retest, provided a recent quote is on the breakout side and within one zone width of that edge.
- A completed close through the opposite edge invalidates the block. Unconfirmed zones expire after 60 candles. Missing candles, stale quotes and closed sessions cause the panel to wait when the setup cannot be verified.

These are rule-based suggestions. The app has no order execution, and the strategy has not been evaluated for profitability.

## Company info

Expand **Company info** in an eligible stock's detail view to see the company overview, return ratios and shareholding pattern that Dhan provides. The backend requests these sections on demand with the existing Dhan credentials and caches successful results for 15 minutes. Access depends on your account's Dhan API entitlement. See the [DhanHQ Company Info API](https://docs.dhanhq.co/markdown/api/v2/market-analytics/company-info.md).

## Diagnostics

http://127.0.0.1:3000/api/dhan/status exposes `constituentCount`, `matchedConstituents`, `unmatchedSymbols`, `membership`, `rankableStocks`, `subscribed` (includes indices), `connectedSockets`, `depthConnected`, `lastRankingMs`, `medianTradeAgeMs` (not pure network delay), recovery and packet counters. The membership CSV is independent of market-data credentials. No secrets are logged.

## Tests

```sh
cd backend
python -m unittest discover -s tests -v
cd ../frontend
node --test tests/*.test.js
```

Tests use synthetic fixtures only, not live prices. Live streaming and historical candles require an active Dhan market-data subscription and credentials. Keep the service private until data redistribution permissions and appropriate authentication are in place.
