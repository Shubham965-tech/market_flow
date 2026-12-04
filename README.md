# ProfNITT Market Flow V22 — Dhan only

Original dashboard design and typography, live Dhan quote feed, live NSE 20-level and BSE 5-level books, sector sorting, continuous IST clock, smooth area charts. No direct exchange API requests, sample prices, or automatic fallback. The terms NSE_EQ and BSE_EQ are **Dhan instrument segments**, not direct exchange API endpoints. Existing external quote links are navigation only.

## Local setup (Mac/Linux)

Stop V11 and any other Dhan feed applications first. Run one backend process per account (no multi-worker/reload mode; it can consume extra Dhan connections). Use Python 3.11+ and Node 20+.

```sh
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
```

Edit `backend/.env` with your paid-plan client ID and fresh access token. Do not put credentials in frontend, Git, or chat. Existing process environment variables take precedence over `.env`. No credentials are bundled. Keep `backend/data_cache/` when moving between V16+ versions; it contains the Dhan instrument master and saved market snapshot. V15 did not save its equity rankings. If the compact Dhan CSV download fails, download https://images.dhan.co/api-data/api-scrip-master.csv in your browser and set `DHAN_MASTER_CSV` to the local absolute file path in `.env`. A cached instrument master is metadata only.

Run `python check_dhan.py` during market hours, before starting the server. The three sequential probes check NSE quote (1333), BSE Full (532540), and NSE 20-level depth (1333), first-packet time, disconnect code if supplied, and trade timestamp age. It exits nonzero if any probe does not return the necessary data. Close the probe before starting the app.

```sh
python app.py
```

In a separate terminal, from project root:

```sh
cd frontend
npm install
npm run dev
```

Visit http://127.0.0.1:5173. The backend listens at http://127.0.0.1:3000 by default. For deployment set VITE_API_URL to the HTTPS backend origin, configure CORS_ORIGINS to the exact frontend origin, and enable WebSocket upgrades on the reverse proxy. Keep the app private until market-data redistribution permissions and authentication are in place.

## Data flow

- `images.dhan.co` instrument master resolves equity identifiers and available index names. Missing indices are blank; no guessed prices.
- `wss://api-feed.dhan.co` version 2: Full mode 21 for NSE and BSE equities (response code 8), ticker mode 15 for matched indices. Previous-close packet 6 enables daily percentage changes. Up to 4 shared quote connections with 5,000 instruments each, batches of at most 100. One connection reserved for depth. Default limit includes indices. Set `DHAN_MAX_INSTRUMENTS` lower if testing on a constrained machine.
- `wss://depth-api-feed.dhan.co/twentydepth` keeps one persistent connection and subscribes code 23 for NSE movers and selected stocks; code 25 unsubscribes instruments no longer needed. Five-level quick depth comes from the same Full packets as equity quotes, with no additional connection. Bid and ask packets are separate; parser walks each length-prefixed packet. Up to 50 active NSE instruments: up to 18 NSE gainers and 18 NSE losers warmed every 5 seconds according to the dashboard sorting selection, with selected instruments prioritized and a 30-second idle lease. Cached books are returned immediately if present; missing data waits for Dhan. The largest visible bid/ask quantities are labeled order blocks, not verified institutional orders.
- FastAPI `/ws/market` pushes shared ranked snapshots; `/ws/stock?segment=NSE_EQ&id=1333` streams the selected instrument independently of rankings, including depth. Browser uses native WebSocket and reconnects on loss. Upstream library responds to server pings; upstream connections reconnect with backoff. No HTTP market quote polling or SSE in the frontend. Dhan postback/webhooks are for account order events, not public quote ticks; they are not used here. This is a read-only dashboard.
- Incoming ticks update the shared cache immediately; analytics snapshots target 250 ms and browser delivery checks every 250 ms. Selected stock/depth checks every 100 ms. This is a design target, not measured exchange-to-screen latency. The dashboard retains 10-second price samples in memory for scanners and mini charts, updates the latest sampled point with incoming ticks, and thins the transmitted mini charts. The popup backfills completed 1-minute intraday candles using `https://api.dhan.co/v2/charts/intraday`; historical backfill and a finite after-hours snapshot bootstrap use HTTP. It does not invent prices between observations. No historical chart endpoint is called for thousands of stocks at once.
- Breadth counts Dhan listings with both price and prior close; rankings deduplicate when ISIN is available. Volume surge and momentum need a warm-up; turnover is estimated from ATP times cumulative volume. The quote packet has no market cap, so that field is omitted. All eligible equity rows use the same universe; no derivative subscription is added.

## Diagnostics

Open http://127.0.0.1:3000/api/dhan/status and http://127.0.0.1:3000/api/market.

`DHAN LIVE` requires rankable Dhan prices, recent stock packets and active connections. `DHAN PARTIAL` indicates a connection issue; `DHAN DELAYED` indicates stale quotes; `DHAN ERROR` shows the sanitized reason. A quiet/closed market may have no fresh data; the dashboard never substitutes exchange snapshots. If Dhan sends no current prices, no stock cards are filled. Last received Dhan data may remain visible with delayed status. `stockPackets`, `rankableStocks`, `expectedSockets`, `connectedSockets`, `socketErrors`, `matchedIndices`, `depthStatus`, `lastStockPacketAgeMs`, `lastRankingMs`, `medianTradeAgeMs` and `p95TradeAgeMs` assist troubleshooting. Trade age includes trading inactivity and timestamp resolution; not pure network latency. The order book omits level-count labels and the visible last-receipt timestamp; delayed or closed status remains visible. Delayed/disconnected books are labeled as such. Market closed status follows the regular IST cash-market schedule, weekends and published 2026 holidays; configure future holidays and special sessions.

Common problems: check token expiry, active Data API entitlement, internet/DNS, correct .env location, other active Dhan sockets (disconnect code 805), and whether the market is open. Do not log the authenticated WebSocket URL. Share only sanitized diagnostic JSON, not credentials.

## Tests

```sh
cd backend
python -m pip install httpx
python -m unittest discover -s tests -v
cd ../frontend
node --test tests/*.test.js
```

Tests include binary packets, stacked depth, subscription batches, index exclusion from equity breadth, analytics, chart curves, simulated quote/stock WebSocket updates and missing-feed behavior. Synthetic tests are not live market tests. Authenticated connectivity, latency, index coverage against current master, and full browser build were not verified in the restricted execution environment.

## Troubleshooting blank dashboard

Stop any earlier Vite/backend instances and close old browser tabs. V17 uses `/ws/market`, not `/api/stream`. Run `curl http://127.0.0.1:3000/api/dhan/status` to see the instrument master stage, previous-close packet count, stock packet count, and rankable listings. A successful single-instrument probe does not prove that the instrument master or bulk subscriptions succeeded. If the Vite proxy is the problem, set `VITE_API_URL=http://127.0.0.1:3000` in frontend/.env.local and restart Vite. No external fallback quotes are used.

## V14 — quote-close processing fix
V13 ranked only stocks with standalone response code 6. V14 decodes all packets in a frame and retains the quote packet's close field. During the regular 09:15–15:30 IST session, for same-day ticks only, it can use a positive quote close as the prior close when code 6 is absent (reported behavior of Dhan equity feeds; validate with your account). Explicit code 6 overrides that value. After the session, the quote close can be today's close, so it is never used as a new prior-close baseline after 15:30. If started after market close, some stock rankings may therefore be unavailable until the next session. No other data provider is used. `/api/dhan/status` exposes packetCodes, quoteCloseCandidates, quoteCloseUsed, stockCloseSources, invalidFrames and exampleQuotes (no credentials). `check_dhan.py` now prints actual decoded quote close and LTP, in addition to the separate previous close. Index data is not discarded merely because there are no rankable stocks. Authenticated live validation is required locally; synthetic tests do not establish live field semantics.

## V15 — persistent depth and regular-session status
- BSE Full response code 8 decodes price, OHLC, volume and five bid/ask pairs. NSE quote code 17 and depth code 23 continue to operate. Both use the same book metrics, with missing/crossed books handled explicitly. The BSE feed is Full for all subscribed BSE stocks, so bandwidth is higher than V14.
- The NSE cache is in memory and bounded to 50 subscribed and up to 150 inactive snapshots. BSE cache covers subscribed BSE instruments. V16 persists available complete non-empty books for displayed movers together with the ranked snapshot; other books remain in memory. No new book is fabricated before Dhan sends both sides. Cache entries are marked delayed on disconnect or after 10 seconds; after reconnect NSE waits for both fresh sides. Regular-session closure labels retained data as closed, not live.
- `MARKET_HOLIDAYS` is a comma-separated set of additional ISO dates. `MARKET_SPECIAL_SESSIONS` is a semicolon-separated list of `YYYY-MM-DD,HH:MM,HH:MM` overrides in IST. The bundled 2026 holiday schedule uses NSE circular CMTR/71775 (https://nsearchives.nseindia.com/content/circulars/CMTR71775.pdf); future years and revised or special trading schedules need local updates. This is schedule-based, not detection of an unexpected exchange halt.
- Diagnostics: `bseFullPackets`, `depthPackets`, `cachedBseBooks`, `cachedNseBooks`, `depthConnected`, `depthSubscriptions`, `depthPrewarmed`, `marketOpen`. For a direct book check use `/api/depth?segment=BSE_EQ&id=532540`.
- No direct NSE/BSE market-data endpoints, no trading orders and no credentials bundled. Test authenticated market feed during regular trading hours.

## V16 — last available session

- Every 10 seconds, and on graceful shutdown, save the latest valid ranked Dhan dashboard to `backend/data_cache/dhan_last_session.json` using atomic replacement. The file contains quotes, mini-chart samples and available depth for displayed movers, not credentials. A later index-only or lower-coverage same-session update cannot erase the saved rankings.
- Restore the snapshot at backend startup, even before instrument-master loading. The last quote date and time are visible. Closed or stale cached prices are never marked as live. Keep the cache directory when upgrading.
- If launched outside the regular session, perform one finite Dhan `/v2/marketfeed/quote` sweep (up to 1,000 instruments per request, at least 1.05 seconds between requests). It uses the last traded timestamp and signed `net_change` to derive previous close. The after-hours OHLC close is not used as a prior-session baseline. Only quotes with valid prices, net changes and timestamps from the latest scheduled session are accepted. Existing WebSocket data takes priority when newer. No direct exchange endpoints or dummy data are used.
- First-ever startup after close depends on Dhan returning valid snapshot fields; historical momentum/volume scanners cannot be reconstructed from one quote per instrument. If no saved history or valid Dhan response exists, unavailable panels remain blank. A pre-existing V15 session cannot be recovered from its memory after it stops.
- `/api/dhan/status` includes `cacheTimestamp`, `cacheError`, `bootstrapStatus`, `bootstrapRows`; `/api/market` includes `cached` and `data.stockTimestamp`. Authenticated REST and WebSocket behavior must be verified locally.

## V17 — faster depth and one stock per security
- Both exchanges subscribe in Full mode (code 21), providing an immediate cached five-level book when available. NSE upgrades automatically to a fresh complete 20-level book. If deeper data becomes stale, it can use fresh five-level data; the API still exposes `levels` for diagnostics. No fabricated orders. Full mode increases bandwidth; set `DHAN_NSE_QUICK_BOOK=0` to revert NSE to Quote mode (slower uncached book). The separate persistent NSE depth connection uses 100 ms reads and subscription checks. The selected-stock WebSocket checks changes every 100 ms; this is a local scheduling target, not measured Dhan latency.
- Dhan segment master metadata enriches the compact master with ISINs; exact normalized symbol matching is used if identity is missing. Deduplicate before breadth, rankings, and scanners. Prefer a rankable NSE quote over BSE regardless of relative timestamps; BSE-only securities remain. Different known ISINs are not merged.
- A legacy V16 cache is deduplicated for visible rows on restore. Its aggregate historical listing counts cannot be reconstructed from the limited saved movers; they remain labelled LISTINGS until a fresh deduplicated snapshot replaces them. New snapshots count unique securities.
- V20 sends a fixed percentage-change selection over the browser WebSocket to the shared depth manager; clicked instruments always receive priority. The main cards are always ranked by signed percentage change, independently of the other analytics panels.
- Removed redundant card/status/technical labels and analytics footers. Essential unavailable, delayed, closed states and order-book timestamps remain. Largest bid/ask quantities are resting liquidity, not confirmed institutional orders (tooltip).
- Added `masterWithISIN`, `nseFullPackets`, and `cachedQuickNseBooks` to `/api/dhan/status`. Live depth latency and network behavior require authenticated testing during trading.

## V18 — Buy/sell quantity percentages

The stock popup shows buy/sell percentages and bid/ask totals, using Dhan Full-packet total buy and sell quantities where valid. For NSE deep books, totals are paired with a recent Full snapshot of the same security. If totals are missing or inconsistent with visible levels, percentages use the visible depth and the totals are labelled Visible bid/ask total. Imbalance in the popup uses the same quantity basis. Zero combined quantity displays no percentage. Existing cached books are compatible; older caches without totals use visible depth.

## V19–V20 — Streamlined UI and interactive price inspection

- All available securities are shown by default; missing sector percentages are hidden. Both flow paths use mirrored geometry. The header has only a status dot and an independent IST date/time display.
- V20 fixes the clock width and digit width and isolates the clock from market snapshot re-renders. Green indicates a connected live feed; red indicates another status (hover for details, including market closure).
- The main bullish cards are ordered by highest positive session return first; bearish cards are ordered by lowest negative return first. Each shows up to 18 securities. Section headings and the competing rank selector are removed. Most-active, momentum and other analytics retain their own metrics.
- Open any stock and hover or touch its price chart to inspect the nearest available historical observation. Focus the chart and use arrow keys, Home or End to navigate observations. The crosshair displays the actual observed price and IST timestamp. Dhan intraday candle closes and recorded live prices remain the inputs; a price at a time without data is not fabricated. The curve visually interpolates between observations.
- Backend, Dhan-only data sources, order-book quantity percentages and disk-cache compatibility are retained. The project contains no credentials.

Verification: `node --test frontend/tests/*.test.js` and `cd backend && python -m unittest discover -s tests` pass in the preparation environment. JSX syntax was checked with the TypeScript parser. A full Vite build and interactive browser/live Dhan verification require your local environment.

## V21 — stale-quote recovery and history repair
- The stock detail chart merges all available same-session completed one-minute Dhan candles and timestamped live observations; ticks win identical timestamps. No synthetic ticks are created. Failed or empty history responses are retried after 3 seconds with backoff; successful history refreshes every 30 seconds while the popup is open. Historical candle closes are identified in the crosshair.
- While the regular market is open, a background worker checks stale displayed/selected instruments via Dhan's market quote endpoint. Instruments with last trades older than 15 seconds are eligible for a check at most once per 10 seconds per instrument, in batches of at most 1000; the shared REST quote budget is at most one request per 1.10 seconds, including last-session bootstrap. WebSockets remain the primary live source. No additional upstream sockets are opened. A snapshot with an older or equal trade timestamp cannot replace a newer or equal WebSocket price.
- A quiet stock's actual last trade timestamp is retained, even after a fresh confirmation. The selected stock distinguishes recent contact, no recent trades, delayed quotes, and market closure. Dashboard layout and order books are unchanged.
- Diagnostics `/api/dhan/status`: `recoveryStatus`, `recoveryChecks`, `recoveryUpdates`. `recoveryUpdates` counts newer trades recovered via REST, not simulated trades.
- Stop previous backend/frontend instances before running. Copy your existing `backend/.env` and `backend/data_cache/` into the new folder. Never include credentials in Git.
- Real provider response times, illiquidity, entitlement, and network limits still apply; zero latency cannot be guaranteed.


## V22 — order-book recovery and ranking selector

- Restores the three ranking options (Change %, Traded value, Volume); Change % is the default. Positive and negative stocks remain separated. Change % ranks by signed return (strongest first); the other modes rank each side by descending selected liquidity metric. Missing metrics are excluded. The selected ranking is also sent to the shared NSE depth pre-subscription manager. Section headings remain hidden.
- Focused stock order books are checked independently of trade time. If no coherent recent book is available (8-second recovery threshold), the existing Dhan REST quote worker requests the five-level snapshot, within its shared 1.10-second request spacing and per-instrument cooldowns. A successful snapshot can show Unchanged when its visible levels match the previous book. Delayed remains visible if freshness cannot be confirmed. REST confirmation does not change the trade timestamp or manufacture new orders.
- A fresh coherent NSE deep book is preferred; otherwise the freshest coherent available book is selected from Full packets, REST snapshots and the last-session cache. BSE uses five-level books. REST snapshots cannot overwrite a newer Full packet received during a request. Local book timestamps describe reception/confirmation, not exchange-side timestamps; a REST snapshot confirms only the visible levels it returns, not the whole deep book.
- Focused stale or missing depth subscriptions can be renewed on the existing owner sockets, at most once per instrument per mode per minute, during the regular session. Confirmed unchanged shallow books do not trigger unnecessary retries. No extra Dhan connections. Recovery is targeted at opened stocks; the existing prewarming for ranked NSE movers remains.
- `/api/dhan/status` adds `bookRecoveryChecks`, `cachedRestBooks` and `bookResubscriptions`. `/api/depth` reports the source, age, status and depth levels for troubleshooting without adding technical labels to the dashboard. Last-session cache compatibility and existing chart interactions are retained.
- Verified with 50 backend tests, 13 frontend logic tests, and JSX parser checks. Authenticated Dhan REST/depth response behavior, actual latency, and full Vite/browser rendering need local verification. Dhan is event-driven; no new order events or guaranteed zero delay can be manufactured.
