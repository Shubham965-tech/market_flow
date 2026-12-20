# ProfNITT Market Flow V24 — Nifty 500, Dhan only

Nifty 500 dashboard with live rankings, market depth, analytics and five-minute intraday order blocks. Only official Nifty 500 NSE equity constituents are eligible for the bullish/bearish lists, breadth and stock scanners. Sector momentum averages the daily percentage changes of quoted constituents in each sector. Benchmark returns come from their respective indices.

## Setup (Mac/Linux)

Stop older frontend/backend processes and other Dhan probes before starting. Run one backend process per Dhan account. Python 3.11+ and Node 20+.

```sh
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
```

Enter your fresh `DHAN_CLIENT_ID` and `DHAN_ACCESS_TOKEN` in `backend/.env`. If upgrading, copy your existing `.env` and set `NIFTY500_BROADCAST_SECONDS=0.033` to use the new default. You can copy the old `backend/data_cache/` to reuse the Dhan instrument master. The backend ignores the old all-market session snapshot. Do not commit credentials or caches. No credentials are bundled.

### Managed Dhan credentials on Render

Ask the ProfNITT admin for a project-specific key. Add these variables to the Render backend environment, or to `backend/.env` for a local backend.

```dotenv
PROFNITT_API_KEY=<your Market Flow key>
PROFNITT_TOKEN_URL=https://tools-website-m58b.vercel.app/api/dhan/token
```

The backend fetches a client ID and token at startup, keeps them in memory, and checks for a new token near expiry and after 07:30 IST each day. It reconnects the quote and order-book feeds when credentials change. The token service runs on ProfNITT's infrastructure, so the Render backend can use this on the free tier.

During setup, existing manual Dhan credentials remain available until the first usable ProfNITT token arrives. On `/api/feed/status`, check for `credentialSource: profnitt`, `tokenServiceStatus: Active`, and a future `tokenExpiresAt`. Verify the quote and order-book feeds during market hours before removing the old Dhan environment variables.

### Nifty 500 membership

The backend loads the official index constituent CSV at startup and caches it for one day. It downloads **membership metadata only**, not market quotes, from the official NSE/Nifty Indices static CSV:

- https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv
- https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv

It matches NSE symbols and series to Dhan security IDs and selects one listing per constituent, including official members in the `RR` series. When matches are missing, it checks Dhan's detailed NSE instrument master and resolves a series mismatch only if the symbol and ISIN agree. Temporary corporate-action membership counts can vary slightly from 500. The count is validated and partial/invalid files are rejected. Unmatched securities are omitted and reported in `/api/feed/status`; they are never replaced with non-constituents. A previously validated local membership file can be reused if the download fails (diagnostics mark it stale). Restart the backend to refresh membership after index changes. If no valid list is available, startup retries and does not subscribe to the unrestricted market.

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

- One shared Dhan v2 market WebSocket uses Quote mode request code 17 for eligible NSE equities and Ticker mode 15 for the matched indices. Subscription batches contain at most 100 instruments. The backend decodes the little-endian binary feed, responds to Dhan pings through the WebSocket library, and resubscribes after a connection loss. Individual equity subscriptions stay active while depth recovery runs. Previous-close packets (code 6) are preferred, with the existing intraday quote-close and REST net-change fallbacks.
- A separate Dhan Full-mode WebSocket subscribes to the native five bid and ask levels when an NSE stock is opened. The market-wide Quote socket stays independent. Cached five-level books and rate-limited five-level Dhan REST recovery are available while depth loads. If you want five-level books for every equity on the market socket, set `DHAN_NSE_FEED_MODE=full`. To prewarm leading movers, set `DHAN_DEPTH_PREWARM_PER_SIDE` to a value from 1 to 18. No BSE equity subscriptions in this version.
- Changed quotes wake the ranking worker immediately. Its minimum interval is 33 ms by default. It waits longer between runs when ranking is expensive, leaving CPU time for incoming ticks. It reuses history snapshots, analytics, and mini-charts for unchanged stocks. Ranking publications wake `/ws/market?delta=1&compact=1` directly. The dashboard applies every delta in order and renders the latest state on the next animation frame.
- Selected-stock quotes wake `/ws/stock?compact=1` directly, independently of the ranking worker. An initial snapshot is followed by changed quote fields and the changed part of the price history. Stock depth refreshes on a separate 100 ms cadence. The default non-compact stock stream and legacy market formats are available.
- Concurrent requests for the same instrument and day share a Dhan candle fetch. The stock detail refreshes around minute boundaries so newly completed candles can be evaluated promptly. Broker publication and network timing still affect when the data arrives.
- A single Dhan quote request seeds eligible equities and indices while the live feed connects. If the quote socket disconnects or stops delivering equity packets, the recovery worker polls the full set on a three-second cadence. When streaming resumes, REST recovery returns to missing or stale stock quotes and focused order books. Delayed data remains marked as delayed, and newer WebSocket quotes take precedence.
- Full-market scans and subscriptions are eliminated. Each equity is ranked in its positive/negative group using Change %, Traded value or Volume. Only leading rows needed by ranking modes/scanners are transmitted with mini-chart histories. Breadth counts only rankable constituents, not every member irrespective of quote availability.
- Market status uses the regular IST session, configured 2026 closures and optional `MARKET_HOLIDAYS`/`MARKET_SPECIAL_SESSIONS` overrides. Session snapshots are saved to `data_cache/dhan_nifty500_last_session.json`; membership fingerprints prevent an old universe snapshot from appearing after reconstitution. The old unrestricted session snapshot is not used.
- Dhan historical API supplies completed one-minute candles on demand. Live chart observations are sampled in 10-second buckets; price hover shows nearest actual stored observation, not fabricated ticks. Momentum and volume surge require history; no synthetic market data.
- Actual price changes depend on trades and Dhan publication. The app accepts distinct price changes within the same exchange second and discards older trades when the timestamp or cumulative volume identifies them. Depth can change while the last traded price stays the same. REST recovery confirms the five depth levels returned by Dhan. Buy/sell percentages use the same snapshot’s exchange-wide pending quantities when available, and fall back to the visible quantities otherwise. Cross-broker quotes can differ due to snapshot timing.

## Intraday ranking

The percentage on each stock card is `(last traded price - previous close) / previous close × 100`. Closed-market snapshots can use the prior trading session's daily candle to verify the previous close.

The dashboard ranks stocks by dividing the percentage move from the session open by the mean daily range percentage, calculated as `(high - low) / close × 100` for up to 20 completed sessions before the quote date. The historical baseline requires at least 15 valid sessions. The calculation uses 2% while the historical baseline is unavailable.

Scores are rounded to two decimals before ranking. Stocks above the open are ranked from highest to lowest, and stocks at or below the open are ranked from lowest to highest. Ties use symbol order. The dashboard displays 18 cards per side and highlights the top three. Historical bars refresh in the background through the shared history rate limiter, while incoming quotes update the numerator.

## Order-block chart

The stock detail shows one interactive chart with 1m, 5m, 15m, 1H, and 1D candles. **Order blocks** overlays zones calculated from completed candles in the selected timeframe. The crosshair shows the time in IST. Use **Load older candles** to browse earlier pages.

- After at least five baseline candles, a directionally aligned close through the most recent confirmed swing high or low can establish a zone. The full range of the last opposite candle within the preceding three candles is the zone. The move must leave a three-candle fair value gap or close away from the zone by at least the recent average candle range. A break through a wick alone does not qualify.
- The first later candle that trades into the zone and closes back on the breakout side records a retest. A close through the far edge invalidates the zone. A missing intraday candle resets the active structure, while complete sessions can carry zones across ordinary closures.
- The setup shows the zone edge as a reference while price is far away or inside the zone. It uses the live quote as a reference when it is on the breakout side within one zone width. Targets are the nearest verified swing levels that a completed candle has yet to close through. Risk-to-reward uses the distance to the invalidation level.
- The chart overlays active bullish and bearish zones from their origin candles and shows traded volume where available. Persistent five-level depth can provide additional live context.

The guide describes the method's concepts. The five-candle baseline, three-candle origin search and Nifty 500 breadth are Market Flow's implementation choices.

## Company info

Expand **Company info** in an eligible stock's detail view to see the company overview, return ratios and shareholding pattern that Dhan provides. The backend requests these sections on demand with the existing Dhan credentials and caches successful results for 15 minutes. Access depends on your account's Dhan API entitlement. See the [DhanHQ Company Info API](https://docs.dhanhq.co/markdown/api/v2/market-analytics/company-info.md).

## Diagnostics

http://127.0.0.1:3000/api/feed/status exposes membership coverage, connection and packet counters, `lastRankingMs`, and `medianTradeAgeMs`. Use `nseFeedMode` to confirm the subscription mode. `latestEquityTradeAgeMs` measures the age of the newest equity trade seen on the WebSocket, even when REST recovery already has a newer price. `lastStockPacketAgeMs` measures time since the last valid equity packet arrived. Trade age is measured from Dhan's second-resolution trade time to backend receipt of an equity trade update. Identical trade fields in depth updates are excluded. The quote field `quoteReceivedAt` records backend receipt in epoch milliseconds when the last price or trade time changes. Compare it with local receipt on a synchronized clock to measure the delay added after ingestion. No credentials are logged.

## Tests

```sh
cd backend
python -m unittest discover -s tests -v
cd ../frontend
node --test tests/*.test.js
```

Tests use synthetic fixtures only, not live prices. Live streaming and historical candles require an active Dhan market-data subscription and credentials. Keep the service private until data redistribution permissions and appropriate authentication are in place.
