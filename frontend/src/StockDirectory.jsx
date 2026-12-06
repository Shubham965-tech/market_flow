import React, { memo, useEffect, useState } from 'react';

function DirectoryResults({ api, onSelect }) {
  const [query, setQuery] = useState('');
  const [stocks, setStocks] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`${api}/api/constituents`, { signal: controller.signal });
        if (!response.ok) throw new Error('Directory unavailable');
        const { stocks } = await response.json();
        if (!controller.signal.aborted) setStocks(stocks);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    load();
    return () => controller.abort();
  }, [api, attempt]);

  if (failed) {
    return (
      <p role="status">Stock directory unavailable.{' '}
        <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>Retry</button>
      </p>
    );
  }
  if (!stocks) return <p role="status">Loading Nifty 500 stocks…</p>;

  const term = query.trim().toLowerCase();
  const results = stocks.filter(stock => [stock.symbol, stock.name, stock.isin]
    .some(value => value?.toLowerCase().includes(term)));
  return (
    <>
      <div className="stock-directory-filter">
        <input type="search" aria-label="Search Nifty 500 stocks" placeholder="Search symbol, company or ISIN"
          value={query} onChange={event => setQuery(event.target.value)} />
        <span role="status">{term ? `${results.length} of ${stocks.length}` : stocks.length} stocks</span>
      </div>
      <ul aria-label="Nifty 500 constituents">
        {results.map(stock => (
          <li key={stock.id}>
            <button type="button" onClick={() => onSelect(stock)}>
              <strong>{stock.symbol}</strong>
              {stock.name && <span>{stock.name}</span>}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

export const StockDirectory = memo(function StockDirectory({ api, onSelect }) {
  const [requested, setRequested] = useState(false);
  return (
    <details className="stock-directory" onToggle={event => {
      if (event.currentTarget.open) setRequested(true);
    }}>
      <summary>Browse Nifty 500 stocks</summary>
      {requested && <DirectoryResults api={api} onSelect={onSelect} />}
    </details>
  );
});
