import { useTableSort } from './useTableSort.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Download } from 'lucide-react';
import RecordLoading from './RecordLoading.jsx';
import { exportLeagueParticipationCsv, loadLeagueParticipationPage } from './nativeTeamLeagueParticipation.js';

const pageSize = 25;

function ParticipationPair({ team, players }) {
  return <div className="ap-league-participation-pair"><strong>{team}</strong><span>{players.map(player => player.name).join(' & ')}</span></div>;
}

export default function NativeTeamLeagueParticipation({ context, season, onBack }) {
  const table = useTableSort([
    ...(season.pools?.length ? [['Pool', 'poolName']] : []), ['Round', 'round'], ['Game', 'gameNumber'],
    ['Home team and players', row => [row.homeTeamName, row.homePlayers.map(player => player.name)]], ['Away team and players', row => [row.awayTeamName, row.awayPlayers.map(player => player.name)]],
    ['Sets (home–away)', 'sets'], ['Winner', row => row.winner === 'home' ? row.homeTeamName : row.awayTeamName],
  ], { pageOnly: true });
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const exportRequest = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const show = result => {
      if (!controller.signal.aborted) setView({ context, season, offset, retry, ...result });
    };
    loadLeagueParticipationPage(context, season, { offset, limit: pageSize, signal: controller.signal })
      .then(page => show({ page })).catch(error => show({ error: error.message || 'Player participation could not be loaded.' }));
    return () => controller.abort();
  }, [context, season, offset, retry]);

  useEffect(() => {
    setExporting(false);
    setExportError('');
    return () => {
      exportRequest.current?.abort();
      exportRequest.current = null;
    };
  }, [context, season]);

  const current = view?.context === context && view.season === season && view.offset === offset && view.retry === retry ? view : null;
  const page = current?.page;
  const pooled = season.pools?.length > 0;

  async function exportCsv() {
    if (exportRequest.current || !page?.totalGames) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    setExportError('');
    try {
      const { filename, blob } = await exportLeagueParticipationCsv(context, season, { signal: controller.signal });
      if (controller.signal.aborted || exportRequest.current !== controller) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (!controller.signal.aborted) setExportError(error.message || 'Player participation could not be exported.');
    } finally {
      if (exportRequest.current === controller) {
        exportRequest.current = null;
        setExporting(false);
      }
    }
  }

  return <section className="ap-section ap-league-panel" aria-label="Player participation report">
    <header><div><h3>Player participation</h3><p>Recorded doubles players and scores for each game in this completed league.</p></div>
      <div className="ap-league-filters">
        <button type="button" className="ap-secondary" onClick={onBack}><ArrowLeft size={15} /> Back to results</button>
        <button type="button" className="ap-primary" disabled={!page?.totalGames || exporting} onClick={exportCsv}>
          <Download size={15} /> {exporting ? 'Preparing CSV…' : 'Export all as CSV'}</button>
      </div>
    </header>
    {exportError && <p role="alert">{exportError}</p>}
    {!current && <RecordLoading label="Loading player participation…" detail="Checking recorded games for this league." />}
    {current?.error && <>
      <p role="alert">{current.error}</p>
      <button type="button" className="ap-secondary" onClick={() => setRetry(value => value + 1)}>Retry report</button>
    </>}
    {page && !page.rows.length && <p>No recorded games are available for this league.</p>}
    {page?.rows.length > 0 && <>
      <p role="status">Games {page.offset + 1}–{page.offset + page.rows.length} of {page.totalGames} · {page.fixtureCount} {page.fixtureCount === 1 ? 'fixture' : 'fixtures'}</p>
      <div className="ap-league-table"><table aria-label="Recorded doubles games">
        <thead><tr>{table.headers}</tr></thead>
        <tbody>{table.order(page.rows).map(row => <tr key={`${row.fixtureId}:${row.gameNumber}`}>
          {pooled && <td>{row.poolName}</td>}<td>{row.round}</td><td>{row.gameNumber}</td>
          <td><ParticipationPair team={row.homeTeamName} players={row.homePlayers} /></td>
          <td><ParticipationPair team={row.awayTeamName} players={row.awayPlayers} /></td>
          <td>{row.sets.map(set => set.join('–')).join(', ')}</td><td>{row.winner === 'home' ? row.homeTeamName : row.awayTeamName}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    {(offset > 0 || page?.totalGames > pageSize) && <footer aria-label="Report pages">
      <button type="button" className="ap-secondary" disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - pageSize))}>Previous page</button>
      <button type="button" className="ap-secondary" disabled={!page || offset + page.rows.length >= page.totalGames}
        onClick={() => setOffset(value => value + pageSize)}>Next page</button>
    </footer>}
  </section>;
}
