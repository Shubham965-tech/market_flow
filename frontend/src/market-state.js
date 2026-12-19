const groups = ['advances', 'declines', 'otherStocks'];

function applyRowPatch(old, { fields, removed, historyTail }) {
  const row = { ...old, ...fields };
  for (const field of removed || []) delete row[field];
  if (historyTail) {
    const [prefix, tail] = historyTail;
    row.history = [...old.history.slice(0, prefix), ...tail];
  }
  return row;
}

export function applyStockFrame(previous, frame) {
  if (frame.type !== 'delta') return frame;
  if (!previous) throw new Error('Stock update arrived before its snapshot');
  const { rowPatch, book, bookAgeSeconds, status } = frame;
  if (rowPatch && previous.row?.id !== rowPatch.id) throw new Error('Stock patch references a different row');
  if (!rowPatch && !book && bookAgeSeconds === undefined && previous.status === status) return previous;
  const depth = bookAgeSeconds === undefined ? previous.book : { ...previous.book, ageSeconds: bookAgeSeconds };
  return { row: rowPatch ? applyRowPatch(previous.row, rowPatch) : previous.row, book: book || depth, status };
}

export function applyMarketFrame(previous, frame) {
  if (frame.type !== 'delta') return frame;
  if (!previous?.data) throw new Error('Market update arrived before its snapshot');
  const { rows, rowPatches, advances, declines, otherStocks, ...fields } = frame.data;
  let data = previous.data;
  if (Object.keys(frame.data).length) {
    data = { ...data, ...fields };
    if (rows || rowPatches || advances || declines || otherStocks) {
      const oldRows = new Map(groups.flatMap(group => (previous.data[group] || []).map(row => [row.id, row])));
      const updates = new Map();
      for (const row of rows || []) {
        const old = oldRows.get(row.id);
        updates.set(row.id, old && !Object.hasOwn(row, 'history')
          ? { ...row, history: old.history } : row);
      }
      for (const patch of rowPatches || []) {
        const old = oldRows.get(patch.id);
        if (!old) throw new Error('Market patch references a missing row');
        updates.set(patch.id, applyRowPatch(old, patch));
      }
      for (const group of groups) {
        const original = data[group] || [];
        if (!frame.data[group] && !original.some(row => updates.has(row.id))) continue;
        const ids = frame.data[group] || original.map(row => row.id);
        data[group] = ids.map(id => updates.get(id) || oldRows.get(id));
      }
    }
  }
  return { ...frame, data };
}
