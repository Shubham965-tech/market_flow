import React, { memo, useEffect, useState } from 'react';

const sections = [
  ['CO', 'Company overview'],
  ['RATIOS', 'Return ratios'],
  ['SHP', 'Shareholding pattern'],
];
const number = new Intl.NumberFormat('en-IN', { maximumSignificantDigits: 15 });

function label(key) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Metrics({ value }) {
  if (value == null || value === '') return '—';
  if (Array.isArray(value)) {
    return value.length ? (
      <ul>{value.map((item, index) => <li key={index}><Metrics value={item} /></li>)}</ul>
    ) : '—';
  }
  if (typeof value === 'object') {
    const fields = Object.entries(value);
    return fields.length ? (
      <dl>{fields.map(([key, item]) => (
        <div key={key}><dt>{label(key)}</dt><dd><Metrics value={item} /></dd></div>
      ))}</dl>
    ) : '—';
  }
  return typeof value === 'number' ? number.format(value) : String(value);
}

function CompanyInfoContent({ url }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error('Company information unavailable');
        const data = await response.json();
        if (!controller.signal.aborted) setResult({ data });
      } catch {
        if (!controller.signal.aborted) setResult({ error: true });
      }
    }
    load();
    return () => controller.abort();
  }, [url, attempt]);

  if (!result) return <p role="status">Loading company information…</p>;
  if (result.error) {
    return (
      <div className="company-info-error">
        <p role="status">Company information is temporarily unavailable.</p>
        <button type="button" onClick={() => { setResult(null); setAttempt(value => value + 1); }}>Retry</button>
      </div>
    );
  }
  return sections.map(([key, title]) => result.data[key] != null && (
    <section key={key}><h2>{title}</h2><Metrics value={result.data[key]} /></section>
  ));
}

export const CompanyInfo = memo(function CompanyInfo({ api, segment, securityId }) {
  const [requested, setRequested] = useState(false);
  const query = new URLSearchParams({ segment, id: String(securityId) });
  const url = `${api}/api/company-info?${query}`;
  return (
    <details className="company-info" onToggle={event => {
      if (event.currentTarget.open) setRequested(true);
    }}>
      <summary>Company info</summary>
      {requested && <CompanyInfoContent key={url} url={url} />}
    </details>
  );
});
