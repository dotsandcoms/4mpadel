import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import { useState } from 'react';

const pageSize = 25;

export default function SapaEditionStandings({ rows: standings, busy, unknownMovement = false }) {
  const table = useTableSort([
    ['Rank', 'rank'], ['Player', 'name'], ['Points', 'points'], ['Movement', 'change'],
  ], { onChange: () => setPage(0) });
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const search = query.trim().toLowerCase();
  const rows = search ? standings.filter(row => `${row.name} ${row.playerId}`.toLowerCase().includes(search)) : standings;
  const start = page * pageSize;
  const visible = table.order(rows).slice(start, start + pageSize);
  return <>
    <label className="ap-sapa-search">Find a player<input type="search" value={query} disabled={busy}
      onChange={event => { setQuery(event.target.value); setPage(0); }} /></label>
    <div className="of-table ap-sapa-table"><RecordTable sort={table} caption={<caption className="ap-visually-hidden">Players in the reviewed edition</caption>}>{visible.map(row => <tr key={row.playerId}>
        <td>{row.rank}</td><th scope="row">{row.name}<small>{row.playerId}</small></th><td>{row.points}</td>
        <td>{row.change == null ? unknownMovement ? 'Unknown' : 'New' : row.change === 0 ? 'Unchanged' : `${Math.abs(row.change)} ${row.change > 0 ? 'up' : 'down'}`}</td>
      </tr>)}</RecordTable></div>
    {visible.length === 0 && <p>No players match this search.</p>}
    <div className="ap-sapa-pagination">
      <span role="status">{rows.length ? `${start + 1}–${start + visible.length} of ${rows.length.toLocaleString()} players` : '0 players'}</span>
      <button type="button" className="ap-secondary" disabled={busy || !page} onClick={() => setPage(page - 1)}>Previous</button>
      <button type="button" className="ap-secondary" disabled={busy || start + pageSize >= rows.length} onClick={() => setPage(page + 1)}>Next</button>
    </div>
  </>;
}
