const groups = ['advances', 'declines'];

export function applyMarketFrame(previous, frame) {
  if (frame.type !== 'delta') return frame;
  if (!previous?.data) throw new Error('Market update arrived before its snapshot');
  const { rows, rowPatches, advances, declines, ...fields } = frame.data;
  let data = previous.data;
  if (Object.keys(frame.data).length) {
    data = { ...data, ...fields };
    if (rows || rowPatches || advances || declines) {
      const oldRows = new Map(groups.flatMap(group => previous.data[group].map(row => [row.id, row])));
      const updates = new Map();
      for (const row of rows || []) {
        const old = oldRows.get(row.id);
        updates.set(row.id, old && !Object.hasOwn(row, 'history')
          ? { ...row, history: old.history } : row);
      }
      for (const { id, fields: changes, removed, historyTail } of rowPatches || []) {
        const old = oldRows.get(id);
        if (!old) throw new Error('Market patch references a missing row');
        const row = { ...old, ...changes };
        for (const name of removed || []) delete row[name];
        if (historyTail) {
          const [prefix, tail] = historyTail;
          row.history = [...old.history.slice(0, prefix), ...tail];
        }
        updates.set(id, row);
      }
      for (const group of groups) {
        if (!frame.data[group] && !data[group].some(row => updates.has(row.id))) continue;
        const ids = frame.data[group] || data[group].map(row => row.id);
        data[group] = ids.map(id => updates.get(id) || oldRows.get(id));
      }
    }
  }
  return { ...frame, data };
}
