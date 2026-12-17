import { Fragment } from 'react';
import { DrawPublication, useDrawPublications } from './DrawPublication.jsx';
import { ChevronRight, ExternalLink, RefreshCw, Trophy } from 'lucide-react';
import { eventRankedinId } from './rankedinSync.js';
import { publishedNativeDrawUrl } from './publicNativeDrawLink.js';

export function currentDrawForDivision(draws, division) {
  const current = draws.filter(draw => String(draw.division_id) === String(division.id) && draw.status !== 'archived');
  return current.find(draw => draw.draw_kind === 'main') || current[0];
}

export default function EventDrawWorkspace({
  event, divisions, draws, registrationCount, tournamentWorkspaces = [], onOpenTournament, onDrawDetails,
  onGroupDraw, onNativeOperations, nativeOperationsLabel = 'Manage native draw', onRehearsal, onRankedinSync,
  publicationRequest, onRefresh,
}) {
  const canOpen = workspace => onOpenTournament && tournamentWorkspaces.includes(workspace);
  const publication = useDrawPublications(publicationRequest, event.id, onRefresh);
  const releases = publication.result?.draws || [];
  // Assigned managers can review a scoped draft without general access to private draw tables.
  const records = [...draws.filter(d => !releases.some(row => row.id === d.id)), ...releases.map(row => ({
    ...draws.find(d => d.id === row.id), ...row, event_id: event.id, draw_kind: 'main',
  }))];
  const findDraw = division => currentDrawForDivision(records, division);
  const firstPending = divisions.find(division => division.is_active !== false && !findDraw(division));
  const publicDrawUrl = publishedNativeDrawUrl(event, records, divisions);
  const rankedinId = eventRankedinId(event);
  const linkedRankedin = Boolean(rankedinId || event.rankedin_url);
  const hasPublishedDraw = divisions.some(division => ['published', 'in_progress', 'completed'].includes(findDraw(division)?.status));

  return <>
    <div className="ap-tab-heading">
      <div><h2>Draws</h2><p>Choose a division to generate a draft or manage its saved draw.</p></div>
      <div className="ap-heading-actions">
        {canOpen('draws') && <button className="ap-primary" onClick={() => onOpenTournament(firstPending, 'draws')}><Trophy size={16} /> Draw generator</button>}
        {canOpen('schedule') && <button className="ap-secondary" onClick={() => onOpenTournament(undefined, 'schedule')}>Open court schedule</button>}
        {canOpen('results') && <button className="ap-secondary" onClick={() => onOpenTournament(undefined, 'results')}>Open results</button>}
        {onNativeOperations && <button className="ap-secondary" onClick={onNativeOperations}>{nativeOperationsLabel}</button>}
        {publicDrawUrl && <a className="ap-secondary" href={publicDrawUrl} target="_blank" rel="noreferrer">View public draw <ExternalLink size={15} /></a>}
        {onRehearsal && <button className="ap-secondary" onClick={onRehearsal}>Private rehearsal</button>}
      </div>
    </div>
    <div className="ap-draw-layout">
      <section className="ap-section">
        <div className="ap-section-heading"><h2>Competition draws</h2><span className="ap-section-count">{records.length} {records.length === 1 ? 'record' : 'records'}</span></div>
        {publication.notice}
        <div className="ap-draw-list">{divisions.map(division => {
          const draw = findDraw(division);
          const name = division.name || division.division_name;
          const canGenerate = !draw && division.is_active !== false && canOpen('draws');
          const open = () => {
            if (onGroupDraw && ['group_only', 'group_knockout'].includes(draw?.format)) onGroupDraw(division, draw);
            else if (canGenerate || (draw && canOpen('draws'))) onOpenTournament(division, 'draws');
            else onDrawDetails(division, draw);
          };
          return <Fragment key={division.id}><button type="button" onClick={open}>
            <span className="ap-row-icon"><Trophy size={16} /></span>
            <span><b>{name}</b><small>{canGenerate ? 'Generate draw' : draw?.format || division.format || 'Tournament draw'} · {registrationCount(division)} entries</small></span>
            <span className={'ap-status ap-status--' + (['published', 'in_progress', 'completed'].includes(draw?.status) ? 'positive' : draw ? 'warning' : 'neutral')}>{draw?.status || 'Not generated'}</span>
            <ChevronRight size={16} />
          </button>
          {draw?.review && (draw.status === 'draft' && publication.result?.scheduleRequired && (canOpen('schedule') || !publication.result.scheduleReady)
            ? <p className="draw-release-note" role="status">{publication.result.scheduleReady
              ? 'Schedule saved. Open the court schedule for final review and player alerts.'
              : 'Private draw saved. Complete the court schedule before publishing to 4M.'}</p>
            : <DrawPublication key={draw.review} draw={draw} division={name} publication={publication} />)}
          </Fragment>;
        })}</div>
        {divisions.length === 0 && <p className="ap-empty-inline">Add a division in Tournament Manager before generating a draw.</p>}
      </section>
      <aside className="ap-section ap-draw-source">
        <div className="ap-section-heading"><h2>Competition records</h2></div>
        <dl className="ap-details-list">
          <div><dt>4M draws</dt><dd>{hasPublishedDraw ? 'Published' : divisions.some(findDraw) ? 'Private draft' : 'No draw saved'}</dd></div>
          {linkedRankedin && <div><dt>Linked RankedIn tournament</dt><dd>{rankedinId ? `#${rankedinId}` : 'Linked'}</dd></div>}
        </dl>
        {linkedRankedin && <div className="ap-heading-actions">
          {event.rankedin_url && <a className="ap-secondary" href={event.rankedin_url} target="_blank" rel="noreferrer">Open RankedIn <ExternalLink size={15} /></a>}
          {onRankedinSync && <button className="ap-secondary" onClick={onRankedinSync}><RefreshCw size={16} /> Sync to RankedIn</button>}
        </div>}
      </aside>
    </div>
  </>;
}
