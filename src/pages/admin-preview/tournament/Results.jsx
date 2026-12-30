import RecordTable from '../RecordTable.jsx';
import { useTableSort } from '../useTableSort.jsx';
import SearchableDropdown from '../../../components/SearchableDropdown';
import React, { useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, Play, Plus, SlidersHorizontal, Trophy } from 'lucide-react';
import { tournamentFixtures, localDay, localTime } from './utils/tournament/scheduling';
import { canReviewTournamentFinish, PUBLISHED, RESOLVED, tournamentWorkflow } from './utils/tournament/workflow';
import { tournamentDivisionColors as divisionColorMap } from './utils/tournament/colors';
import { americanoStandings } from './utils/americano';
import { canOpenGroupQualification, generateElimination, needsReviewedGroupQualification } from './utils/tournament/draws';
import HostGroupQualification from './HostGroupQualification';
import { GroupTieReview } from './GroupTieReview.jsx';
import { GroupReopening } from './GroupReopening.jsx';
import MatchDayGuide from './MatchDayGuide';
import LiveCourts, { LiveCourtScore } from './LiveCourts';
import HostRotationResults from './HostRotationResults';
import TournamentPublishedPoints from './TournamentPublishedPoints.jsx';
import { SapaReview } from '../SapaReview.jsx';
import TournamentRankingHandoff from './TournamentRankingHandoff.jsx';
import { teamAmericanoStandings } from './utils/teamAmericano';
import { canReviewNativeRanking } from '../nativeDrawRanking.js';
import { NativeDrawRankingDialog } from '../NativeDrawRankingReview.jsx';
import { canScoreNativeDraw, canScoreNativeMatch, canUpdateNativeMatches, hasNativeMatchResult } from '../nativeDrawOperations.js';
import { canCompleteNativeDraw } from '../nativeDrawLifecycle.js';
import { canEnableSilverPlate, prepareLinkedPlate } from '../nativeLinkedPlate.js';
import NativeMatchResult, { NativeMatchResultReview } from '../NativeMatchResult.jsx';
import { levelGames } from '../../../utils/timedRoundRobin.js';
import { isTimedRoundRobin, matchScoring } from '../../../utils/matchFormat.js';
import { matchScoreText } from '../../../utils/matchResult.admin.js';
import { drawKindLabel } from '../../../utils/publicTournament.js';
import { managedEventAllocationDate } from '../../../utils/eventManagementCompletion.js';
import '../EventPaymentDialog.css';
import './Results.css';

const MATCH_BATCH_SIZE = 24;
const FEATURED_MATCH_LIMIT = 4;
const allocationDateFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});
const isRotationDraw = draw => draw?.format === 'americano' && Boolean(draw.scoring_rules?.americano);
const drawLabel = draw => {
    if (draw?.format === 'americano') return draw.scoring_rules?.americano?.variant === 'team' ? 'Team Americano' : 'Americano';
    return draw?.draw_kind === 'consolation' ? 'Consolation draw' : drawKindLabel(draw?.draw_kind);
};
const searchWords = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// Use the saved main final only, never a plate, bye or placement match.
function finalWinner({ main, games }, teams) {
    if (!main || !['knockout', 'group_knockout'].includes(main.format)) return null;
    const finals = games.filter(game => game.draw_id === main.id && game.stage === 'knockout'
        && !game.winner_to_match_id && (game.round_code === 'r1' || game.round_label === 'Final'));
    const final = finals[0];
    if (finals.length !== 1 || !['completed', 'retired', 'walkover'].includes(final.status)
        || !final.winner_entry_id || ![final.entry_one_id, final.entry_two_id].includes(final.winner_entry_id)) return null;
    return teams.get(final.winner_entry_id);
}

function MatchOutcome({ match, teams, sets, division, draw }) {
    const rows = sets.filter(set => set.match_id === match.id).sort((a, b) => a.set_number - b.set_number);
    const timed = isTimedRoundRobin(draw);
    const totals = !timed && Array.isArray(match.result_summary) && match.result_summary.length === 2 ? match.result_summary : null;
    const reason = { walkover: 'Walkover', withdrawal: 'Withdrawal', retirement: 'Retirement', retired: 'Retirement' };
    const goldenPoint = timed && match.result_type === 'played' && rows.length === 1 && rows[0].entry_one_games === rows[0].entry_two_games;
    const outcome = goldenPoint ? 'Golden point' : reason[match.result_type] || reason[match.status];
    return <>
        <header className="tm-between">
            <h4>{division} · {draw?.draw_kind !== 'main' && drawLabel(draw) + ' · '}{match.round_label}</h4>
            {match.is_featured === true && <span className="tm-status">Featured</span>}
            {outcome && <span className="tm-status">{outcome}</span>}
        </header>
        <div className="tm-result-pair">
            {['one', 'two'].map((side, index) => {
                const id = match['entry_' + side + '_id'];
                const won = match.winner_entry_id === id;
                return <div key={side} className={won ? 'is-winner' : ''}>
                    <span>{teams.get(id)}{won && <strong className="tm-won"><Check size={13} aria-hidden="true" />Winner</strong>}</span>
                    {rows.map(set => {
                        const tie = set['entry_' + side + '_tiebreak'];
                        return <span key={set.set_number} className="tm-set-score">
                            <span className="tm-sr-only">{timed ? 'Games' : 'Set ' + set.set_number}</span>{' '}
                            {set['entry_' + side + '_games']}{tie != null && <sup>{tie}</sup>}
                        </span>;
                    })}
                    {totals && <span className="tm-set-total">{totals[index]} {totals[index] === 1 ? 'set' : 'sets'}</span>}
                </div>;
            })}
        </div>
    </>;
}

export default function Results({ data, client, act, busy, saving, error, rankingAccess, reviewAccess, selectedDivision, go, onSchedule, onPlayer, host = false, daySteps = [], needsRefresh }) {
    const timedTable = useTableSort([
        ['Position', 'position'], ['Team', row => data.entries.find(entry => entry.id === row.entry_id)?.team_name],
        ['Played', 'played'], ['Wins', 'won'], ['Games won', 'games_for'], ['Games lost', 'games_against'],
        ['Game difference', row => row.games_for - row.games_against],
    ]);
    const table = useTableSort([
      ['Position', 'position'], ['Player / team', row => row.name || data.entries.find(entry => entry.id === row.entry_id)?.team_name],
      ['Played', 'played'], ['Points', row => row.points ?? row.standings_points],
    ]);
    const includesDivision = id => selectedDivision == null || String(id) === String(selectedDivision);
    const workflow = tournamentWorkflow(data);
    const hostCompleted = host && workflow.rows.length > 0 && workflow.rows.every(({ main }) => main?.status === 'completed');
    const [mode, setMode] = useState(() => ['Finalise divisions', 'Review finish', 'Results', 'Complete'].includes(workflow.phase) || hostCompleted
        ? 'results' : 'live');
    const [court, selectCourt] = useState(null);
    const [expanded, expand] = useState(false);
    const frame = useRef(null);
    const restoreFocus = useRef(false);
    useLayoutEffect(() => {
        const node = frame.current;
        if (expanded) node.showModal();
        if (expanded || restoreFocus.current) node.querySelector('[data-court-screen]')?.focus();
        restoreFocus.current = expanded;
        if (expanded) return () => node.close();
    }, [expanded]);
    const [selected, setSelected] = useState(null);
    const [matchControls, setMatchControls] = useState(null);
    const [ranking, setRanking] = useState(null);
    const [reviewRevision, setReviewRevision] = useState(0);
    const [rankingReadbackRevision, setRankingReadbackRevision] = useState(0);
    const [finalisation, setFinalisation] = useState(null);
    const [tournamentFinish, setTournamentFinish] = useState(null);
    const [rotationSelection, setRotationSelection] = useState(null);
    const rotationPanelId = useId();
    const rotationHeading = useRef(null);
    const resultsHeading = useRef(null);
    const divisionsHeading = useRef(null);
    const finishHeading = useRef(null);
    const activeDivisions = new Set(workflow.rows.map(({ division }) => division.id));
    const eventDraws = host ? data.draws.filter(draw =>
        String(draw.event_id) === String(data.event.id) && activeDivisions.has(draw.division_id)) : data.draws;
    const publicDraws = eventDraws.filter(draw => PUBLISHED.includes(draw.status));
    const divisionDraws = publicDraws.filter(draw => includesDivision(draw.division_id));
    const hostEditable = host && data.event.is_visible === true;
    const rotationDraw = hostEditable && rotationSelection?.eventId === data.event.id
        ? divisionDraws.find(draw => draw.id === rotationSelection.drawId && isRotationDraw(draw))
        : undefined;
    const rotationDrawId = rotationDraw?.id;
    useEffect(() => { if (rotationDrawId) rotationHeading.current?.focus(); }, [rotationDrawId]);
    const closeRotation = () => {
        const trigger = rotationSelection?.trigger;
        setRotationSelection(null);
        (trigger?.isConnected ? trigger : resultsHeading.current)?.focus();
    };
    const closeRanking = ({ refresh }) => {
        if (refresh && String(ranking.event.id) === String(data.event.id)) {
            setRankingReadbackRevision(revision => revision + 1);
        }
        setRanking(null);
    };
    const changeMode = next => {
        if (next === mode) return;
        setRotationSelection(null);
        expand(false);
        setMode(next);
    };
    const changeDivision = division => {
        setRotationSelection(null);
        go('results', division);
    };
    const rotationButton = draw => {
        if (!hostEditable || !isRotationDraw(draw)) return null;
        const expanded = rotationDrawId === draw.id;
        return <button type="button" className="tm-button quiet" aria-expanded={expanded}
            aria-controls={expanded ? rotationPanelId : undefined}
            onClick={event => {
                setRotationSelection({ eventId: data.event.id, drawId: draw.id, trigger: event.currentTarget });
                if (expanded) rotationHeading.current?.focus();
            }}>Open rotation scores</button>;
    };
    const drawById = new Map(publicDraws.map(draw => [draw.id, draw]));
    const groupQualificationStarted = new Set(data.matches.filter(match => match.stage === 'knockout').map(match => match.draw_id));
    const visibleFixtures = tournamentFixtures({ ...data, draws: publicDraws }).filter(f => includesDivision(f.division_id));
    const fixtures = visibleFixtures.filter(f => !f.virtual);
    const guidedDraws = new Set(daySteps.map(step => step.draw.id));
    const completionDraws = divisionDraws.filter(draw => !guidedDraws.has(draw.id)
        || daySteps.some(step => step.draw.id === draw.id && ['finish', 'done'].includes(step.kind)));
    const awaitingBracket = daySteps.some(step => ['review', 'blocked', 'ties'].includes(step.kind));
    const teams = new Map(data.entries.map(entry => [entry.id, entry.team_name || [entry.player_one_name, entry.player_two_name].filter(Boolean).join(' / ')]));
    const completedMatches = fixtures.filter(f => RESOLVED.includes(f.status) && f.status !== 'cancelled')
        .sort((a, b) => Number(b.final === true) - Number(a.final === true));
    const colours = divisionColorMap(data.divisions, data.settings.divisionColors);
    const canEnter = data.capabilities.includes('results');
    const corrections = data.capabilities.includes('corrections');
    const finished = workflow.phase === 'Complete';
    const scoresComplete = workflow.rows.length > 0
        && workflow.rows.every(row => row.published && (row.complete || row.finalised));
    const canFinish = canReviewTournamentFinish(data, client, host) && (finished || data.tournamentFinish?.finishedAt === null);
    const canFinalise = (host || data.event.is_quick_event) ? canFinish : corrections;
    const finalisedCount = workflow.rows.filter(row => row.finalised).length;
    const hidesUnfinalised = workflow.rows.some(row => !row.finalised && !includesDivision(row.division.id));
    const canFindMatch = host || canEnter || corrections;
    const hasPlayers = fixture => Boolean(fixture.americano_fixture_key || (fixture.entry_one_id && fixture.entry_two_id));
    const playable = fixtures.filter(hasPlayers)
        .sort((a, b) => String(a.scheduled_start || 'z').localeCompare(String(b.scheduled_start || 'z')));
    const upcoming = playable.filter(f => ['pending', 'scheduled'].includes(f.status)).slice(0, 12);
    const row = (f, { now } = {}) => {
        const spotlight = Boolean(now);
        const started = spotlight && f.actual_start && Number.isFinite(Date.parse(f.actual_start));
        const elapsed = started && f.status === 'in_progress' ? Math.floor((now.getTime() - Date.parse(f.actual_start)) / 60000) : -1;
        const draw = drawById.get(f.draw_id);
        const scoring = matchScoring(draw, f);
        const correct = RESOLVED.includes(f.status);
        const recorded = hasNativeMatchResult(f);
        const lockedGroup = f.stage === 'group' && recorded && groupQualificationStarted.has(f.draw_id);
        const nativeMatch = canScoreNativeMatch(draw, f);
        const hostCanScore = hostEditable && nativeMatch && !lockedGroup;
        const ready = ['pending', 'scheduled'].includes(f.status);
        const reviewedFixedPair = nativeMatch && typeof client.reviewedScore === 'function';
        const completedCorrection = data.canCorrectCompletedResults === true && draw?.status === 'completed' && reviewedFixedPair
            && recorded && ['played', 'retirement'].includes(f.result_type);
        const canScoreTournament = draw && (canUpdateNativeMatches(draw) || completedCorrection) && hasPlayers(f) && !lockedGroup
            && (!canScoreNativeDraw(draw) || nativeMatch)
            && (recorded ? corrections : canEnter && (ready || f.status === 'in_progress'));
        const canScore = host ? hostCanScore : canScoreTournament;
        const canStart = canScore && ready;
        const canRecordLiveScore = f.status === 'in_progress' && nativeMatch && data.event.is_visible === true
            && (host ? hostCanScore && canUpdateNativeMatches(draw) && typeof client.saveHostScore === 'function'
                : canEnter && typeof client.liveScore === 'function');
        const canOpenControls = hostEditable && canScoreNativeMatch(draw, f) && canUpdateNativeMatches(draw)
            && (f.status === 'in_progress' || typeof f.is_featured === 'boolean');
        const hasResultTeams = Boolean(mode === 'results' && !f.americano_fixture_key && hasPlayers(f)
            && teams.get(f.entry_one_id) && teams.get(f.entry_two_id));
        const caption = <>{data.divisions.find(d => d.id === f.division_id)?.name}{(host || mode === 'find') && ' · ' + drawLabel(draw)} · {f.groupName && f.groupName + ' · '}{f.round_label}</>;
        return <article key={f.id} className="tm-live-card" style={{ '--division-color': colours.get(f.division_id)?.color }}>
            {hasResultTeams ? <MatchOutcome match={f} teams={teams} sets={data.sets}
                division={data.divisions.find(d => d.id === f.division_id)?.name} draw={draw} /> : <>
                <div className="tm-between"><strong>{f.court_name || 'Court TBC'}</strong><div className="tm-actions">
                    {elapsed >= 0 && <small>{elapsed} min played</small>}
                    {host && f.is_featured === true && <span className="tm-status">Featured</span>}
                    <span className={'tm-status ' + (f.status === 'in_progress' ? 'done' : '')}>{f.status === 'in_progress' ? 'Live' : f.status.replaceAll('_', ' ')}</span>
                </div></div>
                {spotlight
                    ? <>
                        <LiveCourtScore match={f} teams={teams} sets={data.sets} entries={data.entries} onPlayer={onPlayer}>{caption}</LiveCourtScore>
                        {f.americano_fixture_key && correct && <strong>{draw?.scoring_rules?.americano?.fixtures.find(m => m.id === f.americano_fixture_key)?.score?.join('–')}</strong>}
                    </>
                    : <>
                        <div><small>{caption}</small><h3 style={{ marginTop: 6 }}>{f.label}</h3></div>
                        {(host || reviewedFixedPair || f.status === 'in_progress') && !f.americano_fixture_key
                            ? <strong>{matchScoreText(f, data.sets, scoring.timedGames)}</strong>
                            : correct && <strong>{data.sets.filter(s => s.match_id === f.id).sort((a, b) => a.set_number - b.set_number).map(s => `${s.entry_one_games}–${s.entry_two_games}`).join('  ·  ') || draw?.scoring_rules?.americano?.fixtures.find(m => m.id === f.americano_fixture_key)?.score?.join('–') || f.result_type}</strong>}
                    </>}
            </>}
            {lockedGroup && <small>Group result locked after elimination qualification.</small>}
            <div className="tm-between"><small>{hasResultTeams && f.court_name}{hasResultTeams && f.court_name && f.scheduled_start && ' · '}
                {started ? 'Started ' + localTime(f.actual_start) + ' SAST' : f.scheduled_start
                ? (mode === 'find' || ((spotlight || hasResultTeams) && data.event.start_date !== data.event.end_date) ? localDay(f.scheduled_start) + ' · ' : '') + localTime(f.scheduled_start) + ' SAST'
                : !hasResultTeams && 'Time TBC'}
                {spotlight && !f.americano_fixture_key && draw?.scoring_rules?.sets_to_win && ' · ' + scoring.label}
            </small><div className="tm-actions">
                {canStart && <button className="tm-button quiet" disabled={busy} onClick={() => act(() => host
                    ? client.startHostMatch(data, draw, f) : client.result(data, f, { kind: 'live' }), 'Match started')}><Play size={12} />Start</button>}
                {canRecordLiveScore && <button type="button" className="tm-button primary" disabled={busy}
                    onClick={() => setSelected({ draw, match: f, liveOnly: true })}>Update live score</button>}
                {canScore && <button className={correct ? 'tm-button quiet' : 'tm-button'} disabled={busy}
                    onClick={() => setSelected({ draw, match: f, reviewedFixedPair, lockOutcome: !host && completedCorrection })}>
                    {!correct && <Plus size={13} />}{correct ? 'Edit result' : 'Enter result'}</button>}
                {canOpenControls && <button type="button" className="tm-button quiet" disabled={busy}
                    onClick={() => setMatchControls({ draw, match: f })}><SlidersHorizontal size={13} />Match controls</button>}
                {f.americano_fixture_key && rotationButton(draw)}
            </div></div>
        </article>;
    };
    const resultsKey = canFinish && finished ? JSON.stringify([data.event.id, data.tournamentFinish.finishedAt,
        data.finalisations?.map(item => [item.division_id, item.valid, item.fingerprint]).sort()]) : null;
    const visibleDivisions = workflow.rows.filter(row => includesDivision(row.division.id));
    const renderDivisions = statuses => visibleDivisions.map(row => {
        const { division, main, games, resolved, complete, published, finalised, rotationNeedsCompletion } = row;
        const finishRotation = host && rotationNeedsCompletion;
        const tiedStandings = main?.format === 'group_only'
            && data.standings.some(standing => standing.draw_id === main.id && standing.requires_manual_resolution);
        const canAward = rankingAccess && published && finalised && main && canReviewNativeRanking(main);
        const corrected = !finalised && data.finalisations?.some(item => item.division_id === division.id && item.valid === false);
        const points = statuses.get(String(division.id));
        const winner = finalised && finalWinner(row, teams);
        return <div className="tm-division-result" key={division.id}>
            <div className="tm-result-division"><strong>{division.name}</strong><p className="muted">{published ? `${resolved} of ${games.length} matches resolved` : 'Publish this division’s draws before finalising.'}</p>
                {published && tiedStandings && <p className="muted">Resolve group ties before finalising this division.</p>}
                {published && finishRotation && <p className="muted">Complete the rotation before finalising this division.</p>}
                {corrected && <p className="muted">Results changed after finalisation. Review the division again before awarding points.</p>}</div>
            {winner && <div className="tm-result-winner"><span>Winners</span><strong>{winner}</strong></div>}
            <div className="tm-actions">
                {published && rotationButton(main)}
                {finalised ? <span className="tm-status done"><Check size={14} aria-hidden="true" />Finalised</span> : published
                    ? <button type="button" className="tm-button" disabled={busy || !complete || finishRotation || tiedStandings}
                        onClick={event => setFinalisation({ division, resolved, snapshot: data, trigger: event.currentTarget })}>
                        <Trophy size={13} />Finalise division</button>
                    : data.capabilities.includes('draws') && <button type="button" className="tm-button quiet" disabled={busy} aria-label={'Open draws for ' + division.name}
                        onClick={() => go('draws', division.id)}>Open draws</button>}
                {points && <span className={'tm-status ' + points.tone}>{points.label}</span>}
                {canAward && <button type="button" className={points?.tone === 'done' ? 'tm-button quiet' : 'tm-button primary'} disabled={busy}
                    aria-label={'Review ranking points for ' + division.name}
                    onClick={() => setRanking({ event: data.event, draw: main, division })}>Review ranking points</button>}
            </div>
        </div>;
    });
    const Frame = expanded ? 'dialog' : 'div';
    return <Frame ref={frame} className={'tm-stack tm-results' + (expanded ? ' tm-control-screen' : '')}
        aria-label={expanded ? 'Court control' : undefined}
        onCancel={event => { if (event.target === frame.current) { event.preventDefault(); expand(false); } }}>
        {expanded && error && <div className="tm-notice" role="alert">{error}</div>}
        <div className="tm-result-tools">
            <h2 ref={resultsHeading} tabIndex={-1} className={mode === 'live' || (finished && canFinish) ? 'tm-sr-only' : ''}>Tournament live &amp; results</h2>
            <div className="tm-result-switch" role="group" aria-label="Results view">
                <button type="button" aria-pressed={mode === 'live'} data-tour-tab="Live courts" onClick={() => changeMode('live')}>Live courts</button>
                <button type="button" aria-pressed={mode === 'results'} data-tour-tab="Results & standings" onClick={() => changeMode('results')}>Results &amp; standings</button>
                {canFindMatch && <button type="button" aria-pressed={mode === 'find'} onClick={() => changeMode('find')}>Find match</button>}
            </div>
            <div className="tm-result-filter">
                <SearchableDropdown className="tm-input" aria-label="Filter results by division" value={selectedDivision ?? 'all'}
                    onChange={e => changeDivision(e.target.value === 'all' ? null : e.target.value)}>
                    <option value="all">All divisions</option>{data.divisions.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </SearchableDropdown>
            </div>
        </div>
        {!expanded && !needsRefresh && (scoresComplete || finished) && <EventAllocationNotice event={data.event} />}
        {!needsRefresh && daySteps.map(step => <MatchDayGuide key={step.draw.id}
            {...{ step, data, client, act, busy, mode, changeMode, go }} dialogOpen={Boolean(selected || matchControls)}
            future={visibleFixtures.filter(match => match.virtual && match.draw_id === step.draw.id)} />)}
        {host && !hostEditable && <p className="tm-notice" role="status">Make the event public to record results.</p>}
        {rotationDraw && <HostRotationResults key={rotationDraw.id} {...{ data, client, act, busy, saving, error }}
            draw={rotationDraw} panelId={rotationPanelId} headingRef={rotationHeading} onClose={closeRotation}
            title={data.divisions.find(division => division.id === rotationDraw.division_id)?.name + ' · ' + drawLabel(rotationDraw) + ' scores'} />}
        {host && mode === 'results' && !canFinalise && <HostDrawCompletion data={data} draws={completionDraws} editable={hostEditable} busy={busy}
                onComplete={draw => act(() => client.completeHostDraw(data, draw), 'Draw marked complete')} />}
        {mode === 'results' && canFinalise && <section className={'tm-panel tm-results-summary' + (finished ? ' is-finished' : '')}>
            {finished && canFinish ? <>
                <header className="tm-summary-heading">
                    <Trophy size={21} aria-hidden="true" />
                    <h2 ref={finishHeading} tabIndex={-1}>Tournament finished</h2>
                </header>
                {reviewAccess && <SapaReview key={resultsKey} event={data.event} access={reviewAccess} revision={rankingReadbackRevision + reviewRevision} />}
                <TournamentRankingHandoff key={'status-' + resultsKey} data={data} client={client}
                    onRefresh={() => setReviewRevision(value => value + 1)}
                    selectedDivision={selectedDivision} readbackRevision={rankingReadbackRevision}>
                    {renderDivisions}
                </TournamentRankingHandoff>
                <TournamentPublishedPoints key={'sheet-' + resultsKey} data={data} client={client} readbackRevision={rankingReadbackRevision} />
            </> : <>
                <h3 ref={divisionsHeading} tabIndex={-1}>Review &amp; finalise divisions</h3>
                {renderDivisions(new Map())}
            </>}
            {canFinish && !finished && <div className="tm-finish-row tm-between">
                <div><h3 ref={finishHeading} tabIndex={-1}>Tournament completion</h3>
                    <p className="muted">{workflow.rows.length
                        ? `${finalisedCount} of ${workflow.rows.length} ${workflow.rows.length === 1 ? 'division' : 'divisions'} finalised.` : 'Add a division before finishing the tournament.'}</p>
                </div>
                <div className="tm-actions">
                    {hidesUnfinalised && <button type="button" className="tm-button primary" disabled={busy} onClick={() => {
                        changeDivision(null);
                        requestAnimationFrame(() => divisionsHeading.current?.focus());
                    }}>Review all divisions</button>}
                    <button type="button" className={'tm-button ' + (hidesUnfinalised ? 'quiet' : 'primary')} disabled={busy}
                        onClick={event => setTournamentFinish({ snapshot: data, trigger: event.currentTarget })}>Finish tournament</button>
                </div>
            </div>}
        </section>}
        {canFindMatch && mode === 'find' && <MatchFinder key={selectedDivision || 'all'} matches={playable}
            draws={divisionDraws} divisions={data.divisions} entries={data.entries} renderMatch={row} />}
        {mode === 'live' && <LiveCourts matches={fixtures} teams={teams} data={data} renderMatch={row}
            selection={court} select={selectCourt} expanded={expanded} toggle={() => expand(value => !value)} onSchedule={onSchedule}>
            {current => {
                const next = upcoming.filter(f => f !== current);
                if (!upcoming.length && awaitingBracket) return null;
                return <section className="tm-result-matches tm-control-queue">
                    <h3>Next up</h3>
                    <div className="tm-grid">{next.map(f => row(f))}</div>
                    {!next.length && <p className="muted">{upcoming.length ? 'No other matches are ready to start.' : 'No matches are ready to start.'}</p>}
                </section>;
            }}
        </LiveCourts>}
        {mode === 'results' && <>
            {completedMatches.length > 0 && <section className="tm-result-matches">
                <h3>Match results <span className="muted">({completedMatches.length})</span></h3>
                <div className="tm-grid">{completedMatches.map(f => row(f))}</div>
            </section>}
            {divisionDraws.map(draw => {
                if (draw.id === rotationDrawId) return null;
                const rotation = draw.scoring_rules?.americano;
                const standings = rotation ? (rotation.variant === 'team' ? teamAmericanoStandings(rotation) : americanoStandings(rotation)) : data.standings.filter(s => s.draw_id === draw.id);
                if (isTimedRoundRobin(draw) && standings.length) {
                    return <section key={draw.id} className="tm-panel">
                        <h3>{data.divisions.find(d => d.id === draw.division_id)?.name} · Standings</h3>
                        <p className="muted">Wins, then game difference, then head-to-head.</p>
                        <div className="tm-table-wrap"><RecordTable sort={timedTable}>{timedTable.order(standings.sort((a, b) => a.position - b.position)).map(s => <tr key={s.entry_id}>
                                <td>{s.requires_manual_resolution ? 'Review tie' : s.position}</td>
                                <td>{teams.get(s.entry_id)}</td><td>{s.played}</td><td>{s.won}</td>
                                <td>{s.games_for}</td><td>{s.games_against}</td><td>{s.games_for - s.games_against}</td>
                            </tr>)}</RecordTable></div>
                    </section>;
                }
                return standings.length > 0 && <section key={draw.id} className="tm-panel"><h3>{data.divisions.find(d => d.id === draw.division_id)?.name} · Standings</h3><div className="tm-table-wrap"><RecordTable sort={table}>{table.order(standings).map(s => <tr key={s.id || s.entry_id}><td>{s.position}{s.requires_manual_resolution ? ' · Review tie' : ''}</td><td>{s.name || data.entries.find(e => e.id === s.entry_id)?.team_name}</td><td>{s.played}</td><td>{s.points ?? s.standings_points}</td></tr>)}</RecordTable></div></section>;
            })}
            {host && !finished && <HostLinkedPlates data={data} draws={divisionDraws} eventDraws={eventDraws}
                editable={hostEditable} busy={busy} saving={saving} error={error} go={go}
                onConfirm={(draw, review) => act(() => client.saveHostPlate(data, draw, review),
                    review.type === 'enable-silver' ? 'Silver plate enabled' : drawLabel({ draw_kind: review.plate.kind }) + ' available')} />}
            {canFinalise && divisionDraws.filter(draw => !guidedDraws.has(draw.id)).map(draw => <GroupTieReview key={draw.id} {...{ data, draw, client, act, busy }}
                divisionName={data.divisions.find(division => division.id === draw.division_id)?.name} />)}
            {divisionDraws.map(draw => <GroupReopening key={draw.id} {...{ data, draw, client, act, busy }}
                divisionName={data.divisions.find(division => division.id === draw.division_id)?.name} />)}
            {divisionDraws.filter(draw => !guidedDraws.has(draw.id) && canOpenGroupQualification(data, draw, host)).map(draw => {
                const divisionName = data.divisions.find(division => division.id === draw.division_id)?.name;
                if (host || needsReviewedGroupQualification(draw) || data.groupPlacementReservations?.[draw.id]?.token) {
                    return <HostGroupQualification key={draw.id} {...{ data, draw, client, act, busy, divisionName }} />;
                }
                return <section className="tm-panel tm-stack" key={draw.id}>
                    <h3>{divisionName} · Elimination phase</h3>
                    <p className="muted">When all group matches are resolved, create the elimination bracket from the final standings. Reserved court times carry over.</p>
                    <button className="tm-button primary" disabled={busy || !data.matches.filter(match => match.draw_id === draw.id).every(match => RESOLVED.includes(match.status))}
                        onClick={() => act(() => client.qualify(data, draw, generateElimination(data, draw)), 'Elimination matches created from group standings')}>
                        Create elimination phase</button>
                </section>;
            })}
        </>}
        {canFinalise && finalisation?.snapshot === data && <DivisionFinalisationDialog selection={finalisation} client={client} busy={busy} saving={saving} error={error}
            onClose={() => setFinalisation(null)} onConfirm={async proof => {
                const saved = await act(() => client.finalise(data, finalisation.division.id, proof), 'Division finalised');
                if (saved) setFinalisation(null);
                return saved;
            }} />}
        {canFinish && tournamentFinish?.snapshot === data && <TournamentFinishDialog selection={tournamentFinish} client={client} busy={busy} saving={saving} error={error}
            onClose={() => setTournamentFinish(null)} finishHeading={finishHeading} onConfirm={async review => {
                const saved = await act(() => client.finishTournament(data, review), 'Tournament finished');
                if (saved) setTournamentFinish(null);
                return saved;
            }} />}
        {rankingAccess && ranking && <NativeDrawRankingDialog {...rankingAccess} {...ranking} onClose={closeRanking} />}
        {host && matchControls && <HostMatchControls {...matchControls}
            division={data.divisions.find(division => division.id === matchControls.draw.division_id)?.name}
            featuredCount={data.matches.filter(match => match.draw_id === matchControls.draw.id && match.is_featured === true).length}
            busy={busy || !hostEditable} saving={saving} error={error} onClose={() => setMatchControls(null)}
            onConfirm={action => action === 'clear-live'
                ? act(() => client.clearHostMatchLive(data, matchControls.draw, matchControls.match), 'Live status cleared')
                : act(() => client.toggleHostMatchFeatured(data, matchControls.draw, matchControls.match),
                    matchControls.match.is_featured ? 'Match removed from featured list' : 'Match featured on the public draw')} />}
        {selected && (host || selected.liveOnly || selected.reviewedFixedPair
            ? <ReviewedResultDialog data={data} {...selected} busy={busy} saving={saving} error={error}
                allowLiveReview={host && selected.match.status !== 'in_progress'} onClose={() => setSelected(null)}
                onConfirm={async score => {
                    const message = score.kind === 'live' ? 'Live score saved' : hasNativeMatchResult(selected.match) ? 'Result corrected' : 'Result saved';
                    const saved = await act(() => host ? client.saveHostScore(data, selected.draw, selected.match, score)
                        : selected.liveOnly ? client.liveScore(data, selected.draw, selected.match, score)
                            : client.reviewedScore(data, selected.draw, selected.match, score), message);
                    if (saved) setSelected(null);
                    return saved;
                }} />
            : <ResultDialog error={error} data={data} match={selected.match} busy={busy} saving={saving} onClose={() => setSelected(null)}
                onSubmit={async result => { if (await act(() => client.result(data, selected.match, result), 'Result saved')) setSelected(null); }} />)}
    </Frame>;
}

function EventAllocationNotice({ event }) {
    const date = managedEventAllocationDate(event);
    return <p className="tm-notice info" role="status">
        Payouts and ranking points will be allocated on{' '}
        {date ? <time dateTime={date.toISOString().slice(0, 10)}><strong>{allocationDateFormat.format(date)}</strong></time>
            : <strong>the Wednesday following the event</strong>}.
    </p>;
}

const finishStateMessage = {
    'before-end-date': 'You can finish the tournament on or after its final day.',
    'no-divisions': 'Add and run at least one division before finishing.',
    'needs-finalisation': 'Resolve the remaining matches and finalise each division before finishing.',
    ready: 'Every division is finalised. A platform administrator reviews and confirms points for ranked divisions.',
    finished: 'This tournament is already finished.',
};

function TournamentFinishDialog({ selection, client, busy, saving, error, onClose, onConfirm, finishHeading }) {
    const dialog = useRef(null);
    const title = useId();
    const [check, setCheck] = useState(null);
    const [failed, setFailed] = useState(false);
    const { snapshot, trigger } = selection;
    useEffect(() => {
        const node = dialog.current;
        const heading = finishHeading.current;
        node.showModal();
        return () => {
            node.close();
            (trigger.isConnected ? trigger : heading)?.focus();
        };
    }, [finishHeading, trigger]);
    useEffect(() => {
        let current = true;
        client.reviewTournamentFinish(snapshot).then(review => {
            if (current) setCheck({ review });
        }).catch(issue => {
            if (current) setCheck({ error: issue.message });
        });
        return () => { current = false; };
    }, [client, snapshot]);
    const review = check?.review;
    const canConfirm = review?.state === 'ready' && !busy && !failed;
    return <dialog className="tm-dialog" ref={dialog} aria-labelledby={title} onCancel={event => {
        event.preventDefault();
        if (!saving) onClose();
    }}>
        <form className="tm-stack" onSubmit={async event => {
            event.preventDefault();
            if (canConfirm) setFailed(!await onConfirm(review));
        }}>
            <h3 id={title}>Review tournament finish</h3>
            <strong>{snapshot.event.event_name}</strong>
            {!check && <p role="status">Checking the finalised divisions…</p>}
            {review && <>
                <p role="status">{finishStateMessage[review.state]}</p>
                {review.state === 'ready' && <p>Confirming queues a thank-you email and a results notification for eligible players.</p>}
                {review.divisions.length > 0 && <ul className="tm-finish-divisions">
                    {review.divisions.map(division => <li className="tm-list-item" key={division.divisionId}>
                        <span>{division.name}</span><span className={'tm-status ' + (division.finalised ? 'done' : '')}>
                            {division.finalised ? 'Finalised' : 'Needs finalisation'}</span>
                    </li>)}
                </ul>}
            </>}
            {(check?.error || failed) && <p role="alert" className="tm-notice">{check?.error || error}</p>}
            <div className="tm-actions">
                <button type="button" className="tm-button" autoFocus disabled={saving} onClick={onClose}>Close</button>
                <button type="submit" className="tm-button primary" disabled={!canConfirm}>
                    {saving ? 'Finishing…' : 'Confirm tournament finish'}</button>
            </div>
        </form>
    </dialog>;
}

function DivisionFinalisationDialog({ selection, client, busy, saving, error, onClose, onConfirm }) {
    const dialog = useRef(null);
    const title = useId();
    const description = useId();
    const [review, setReview] = useState({ loading: true });
    const [failed, setFailed] = useState(false);
    const { division, resolved, snapshot, trigger } = selection;
    useEffect(() => {
        const node = dialog.current;
        node.showModal();
        return () => { node.close(); if (trigger?.isConnected) trigger.focus(); };
    }, [trigger]);
    useEffect(() => {
        let current = true;
        const load = async () => {
            try {
                const proof = await client.reviewFinalisation?.(snapshot, division.id);
                if (current) setReview({ proof });
            } catch (issue) {
                if (current) setReview({ error: issue.message });
            }
        };
        load();
        return () => { current = false; };
    }, [client, snapshot, division.id]);
    const canConfirm = !busy && !review.loading && !review.error && !failed;
    return <dialog className="tm-dialog" ref={dialog} aria-labelledby={title} aria-describedby={description} onCancel={event => {
        event.preventDefault();
        if (!saving) onClose();
    }}>
        <form className="tm-stack" onSubmit={async event => {
            event.preventDefault();
            if (canConfirm) setFailed(!await onConfirm(review.proof));
        }}>
            <h3 id={title}>Review division finalisation</h3>
            <div id={description}>
                <p><strong>{division.name}</strong> · {resolved} {resolved === 1 ? 'match' : 'matches'} resolved</p>
                <p>Finalise the saved results and placements before reviewing ranking points. A later correction requires a fresh review.</p>
            </div>
            {review.loading && <p role="status">Checking the saved division results…</p>}
            {(review.error || failed) && <p role="alert" className="tm-notice">{review.error || error}</p>}
            <div className="tm-actions">
                <button type="button" className="tm-button" autoFocus disabled={saving} onClick={onClose}>Cancel</button>
                <button type="submit" className="tm-button primary" disabled={!canConfirm}>{saving ? 'Finalising…' : 'Confirm finalisation'}</button>
            </div>
        </form>
    </dialog>;
}

function HostMatchControls({ draw, match, division, featuredCount, busy, saving, error, onClose, onConfirm }) {
    const dialog = useRef(null);
    const [failed, setFailed] = useState(false);
    const canFeature = typeof match.is_featured === 'boolean';
    const atLimit = match.is_featured === false && featuredCount >= FEATURED_MATCH_LIMIT;
    useEffect(() => {
        const node = dialog.current;
        const trigger = document.activeElement;
        node.showModal();
        return () => { node.close(); trigger?.focus(); };
    }, []);
    const confirm = async action => {
        if (busy) return;
        if (await onConfirm(action)) onClose();
        else setFailed(true);
    };
    return <dialog ref={dialog} className="tm-dialog" aria-labelledby="host-match-controls-title"
        onCancel={event => { if (saving) event.preventDefault(); else onClose(); }}>
        <div className="tm-stack">
            <div className="tm-between"><h2 id="host-match-controls-title">Match controls</h2>
                <button type="button" className="tm-button quiet" disabled={saving} onClick={onClose}>Cancel</button></div>
            <div><p className="muted">{division} · {drawLabel(draw)} · {match.round_label}</p><strong>{match.label}</strong></div>
            {match.status === 'in_progress' && <div className="tm-list-item">
                <p>Return this match to {match.scheduled_start ? 'Scheduled' : 'Pending'}. Saved scores and court bookings are kept.</p>
                <button type="button" className="tm-button" disabled={busy} onClick={() => confirm('clear-live')}>Clear live status</button>
            </div>}
            {canFeature && <div className="tm-list-item">
                <p>{atLimit ? 'Four matches are already featured in this draw.'
                    : match.is_featured ? 'Remove this match from the public featured list.' : 'Highlight this match on the public draw.'}</p>
                <button type="button" className="tm-button" disabled={busy || atLimit} onClick={() => confirm('feature')}>
                    {match.is_featured ? 'Remove featured match' : 'Feature match'}</button>
            </div>}
            {failed && <p role="alert">{error}</p>}
        </div>
    </dialog>;
}

function MatchFinder({ matches, draws, divisions, entries, renderMatch }) {
    const [query, setQuery] = useState('');
    const [drawId, setDrawId] = useState('all');
    const [limit, setLimit] = useState(MATCH_BATCH_SIZE);
    const queryWords = searchWords(query);
    const drawsById = new Map(draws.map(draw => [draw.id, draw]));
    const divisionsById = new Map(divisions.map(division => [division.id, division.name]));
    const entriesById = new Map(entries.map(entry => [entry.id, entry]));
    const activeDrawId = drawsById.has(drawId) ? drawId : 'all';
    const filtered = matches.filter(match => {
        if (activeDrawId !== 'all' && match.draw_id !== activeDrawId) return false;
        if (!queryWords.length) return true;
        const players = [match.entry_one_id, match.entry_two_id].flatMap(id => {
            const entry = entriesById.get(id);
            return [entry?.player_one_name, entry?.player_two_name];
        });
        const terms = searchWords([match.label, ...players, match.round_label, match.court_name, divisionsById.get(match.division_id),
            drawLabel(drawsById.get(match.draw_id))].join(' ')).join(' ');
        return queryWords.every(word => terms.includes(word));
    });
    const visible = filtered.slice(0, limit);
    return <section className="tm-panel tm-stack" aria-label="Find match">
        <div className="tm-actions">
            <label className="tm-field">Search matches<input type="search" className="tm-input" placeholder="Team, player, court or round"
                value={query} onChange={event => { setQuery(event.target.value); setLimit(MATCH_BATCH_SIZE); }} /></label>
            {draws.length > 1 && <label className="tm-field">Draw<SearchableDropdown className="tm-input" aria-label="Filter matches by draw"
                value={activeDrawId} onChange={event => { setDrawId(event.target.value); setLimit(MATCH_BATCH_SIZE); }}>
                <option value="all">All draws</option>
                {draws.map(draw => <option key={draw.id} value={draw.id}>{divisionsById.get(draw.division_id)} · {drawLabel(draw)}</option>)}
            </SearchableDropdown></label>}
        </div>
        <p className="muted" role="status">{visible.length
            ? `Showing ${visible.length} of ${filtered.length} ${filtered.length === 1 ? 'match' : 'matches'}`
            : 'No matches found.'}</p>
        {visible.length > 0 && <div className="tm-grid">{visible.map(renderMatch)}</div>}
        {visible.length < filtered.length && <button type="button" className="tm-button quiet"
            onClick={() => setLimit(count => count + MATCH_BATCH_SIZE)}>Show more matches</button>}
    </section>;
}

function HostLinkedPlates({ data, draws, eventDraws, editable, busy, saving, error, go, onConfirm }) {
    const [review, setReview] = useState(null);
    const choices = editable ? draws.flatMap(draw => {
        const matches = data.matches.filter(match => match.draw_id === draw.id);
        if (canEnableSilverPlate(draw, matches, eventDraws)) return [{ draw, type: 'enable-silver' }];
        const plate = prepareLinkedPlate(draw, matches, data.entries.filter(entry => entry.draw_id === draw.id));
        return plate && !eventDraws.some(item => item.division_id === draw.division_id && item.draw_kind === plate.kind)
            ? [{ draw, type: 'plate', plate }] : [];
    }) : [];
    const canSchedule = data.capabilities.includes('schedule');
    const unbooked = canSchedule ? draws.filter(draw => ['silver', 'bronze'].includes(draw.draw_kind)
        && data.matches.some(match => match.draw_id === draw.id && ['pending', 'scheduled'].includes(match.status)
            && !match.scheduled_start)) : [];
    const divisionName = draw => data.divisions.find(division => division.id === draw.division_id)?.name;
    if (!choices.length && !unbooked.length && !review) return null;

    return <details className="tm-panel tm-plates" open={unbooked.length > 0 || undefined}>
        <summary><ChevronDown size={16} aria-hidden="true" />{unbooked.length ? 'Plate matches need court times' : 'Optional consolation draws'}</summary>
        {choices.map(choice => {
            const { draw, plate } = choice;
            const name = drawLabel({ draw_kind: plate?.kind || 'silver' });
            return <div className="tm-list-item" key={draw.id}>
                <div><strong>{divisionName(draw)} · {name}</strong>
                    <p className="muted">{plate?.issue || (plate ? `Opening-round losers from the ${drawLabel(draw).toLowerCase()}`
                        : 'Make a separate Silver draw available to opening-round losers.')}</p></div>
                {!plate?.issue && <button type="button" className="tm-button" disabled={busy} onClick={() => setReview(choice)}>
                    {plate ? 'Review ' + name : 'Enable Silver plate'}</button>}
            </div>;
        })}
        {unbooked.map(draw => <div className="tm-list-item" key={draw.id}>
            <div><strong>{divisionName(draw)} · {drawLabel(draw)}</strong><p className="muted">Published fixtures need court times.</p></div>
            <button type="button" className="tm-button" onClick={() => go('schedule', draw.division_id)}>Review court schedule</button>
        </div>)}
        {review && <HostPlateReview {...{ review, saving, error }} busy={busy || !editable} division={divisionName(review.draw)}
            onClose={() => setReview(null)} onConfirm={async () => {
                const saved = await onConfirm(review.draw, review);
                if (saved) setReview(null);
                return saved;
            }} />}
    </details>;
}

function HostPlateReview({ review, division, busy, saving, error, onClose, onConfirm }) {
    const dialog = useRef(null);
    const [failed, setFailed] = useState(false);
    const plate = review.plate;
    const action = plate ? 'Publish ' + drawLabel({ draw_kind: plate.kind }) : 'Enable Silver plate';
    useEffect(() => {
        const node = dialog.current;
        const trigger = document.activeElement;
        node.showModal();
        return () => { node.close(); trigger?.focus(); };
    }, []);
    return <dialog ref={dialog} className="tm-dialog" aria-labelledby="host-plate-title"
        onCancel={event => { if (saving) event.preventDefault(); else onClose(); }}>
        <form className="tm-stack" onSubmit={async event => {
            event.preventDefault();
            if (!busy) setFailed(!await onConfirm());
        }}>
            <div className="tm-between"><h2 id="host-plate-title">{action}</h2>
                <button type="button" className="tm-button quiet" disabled={saving} onClick={onClose}>Cancel</button></div>
            <p>{division} · {drawLabel(review.draw)}</p>
            {plate ? <>
                <p>Confirm to publish a new draw for these opening-round losers. Review court times in Schedule after publishing.</p>
                <ul>{plate.teams.map((team, index) => <li key={index}>{team}</li>)}</ul>
            </> : <p>Allow a separate Silver draw for opening-round losers. Publishing that draw requires a separate review.</p>}
            {failed && <p role="alert">{error}</p>}
            <button type="submit" className="tm-button primary" disabled={busy}>{saving ? 'Saving…'
                : plate ? action : 'Confirm Silver setting'}</button>
        </form>
    </dialog>;
}

function HostDrawCompletion({ data, draws, editable, busy, onComplete }) {
    const fixedDraws = draws.filter(canScoreNativeDraw);
    if (!fixedDraws.length) return null;
    return <section className="tm-panel"><h3>Review draw completion</h3>
        {fixedDraws.map(draw => {
            const division = data.divisions.find(row => row.id === draw.division_id);
            const matches = data.matches.filter(match => match.draw_id === draw.id);
            const resolved = matches.filter(match => RESOLVED.includes(match.status)).length;
            const main = draw.draw_kind === 'main';
            const label = main ? 'draw' : drawLabel(draw);
            return <div className="tm-list-item" key={draw.id}>
                <div><strong>{division.name}{!main && ' · ' + label}</strong><p className="muted">{resolved} / {matches.length} matches resolved</p></div>
                {draw.status === 'completed' ? <span className="tm-status done">{main ? 'Draw' : label} complete</span>
                    : editable && <button className="tm-button" disabled={busy || !canCompleteNativeDraw(draw, matches)} onClick={() => {
                        if (window.confirm(`Mark the ${division.name} ${label} complete after reviewing all results?`)) onComplete(draw);
                    }}><Trophy size={13} />Mark {label} complete</button>}
            </div>;
        })}
    </section>;
}

function ReviewedResultDialog({ data, draw, match, busy, saving, error, onClose, onConfirm, liveOnly, allowLiveReview, lockOutcome }) {
    const dialog = useRef(null);
    const heading = useRef(null);
    const [review, setReview] = useState(null);
    const [draft, setDraft] = useState(null);
    const [failed, setFailed] = useState(false);
    const savedSets = data.sets.filter(set => set.match_id === match.id);
    useEffect(() => {
        const node = dialog.current;
        const trigger = document.activeElement;
        node.showModal();
        return () => { node.close(); trigger?.focus(); };
    }, []);
    useEffect(() => { if (review) heading.current?.focus(); }, [review]);
    return <dialog className="ap-payment-dialog" ref={dialog} aria-labelledby="reviewed-result-title"
        onCancel={event => { if (saving) event.preventDefault(); else onClose(); }}>
        <header><div><h2 id="reviewed-result-title" ref={heading} tabIndex={-1}>{review?.heading || match.label}</h2>{review && <p>{match.label}</p>}</div>
            <button type="button" className="tm-button quiet" disabled={saving} onClick={onClose}>Close</button></header>
        <form onSubmit={async event => {
            event.preventDefault();
            if (review && !busy) setFailed(!await onConfirm(review.score));
        }}>
            {review ? <>
                <NativeMatchResultReview action={review} entries={data.entries} />
                {failed && <p role="alert">{error}</p>}
                <footer>
                    <button type="button" className="tm-button quiet" disabled={saving} onClick={() => {
                        setDraft(review.draft); setReview(null); setFailed(false);
                    }}>Edit score</button>
                    <button className="tm-button primary" type="submit" disabled={busy}>{saving ? 'Saving…' : 'Save reviewed score'}</button>
                </footer>
            </> : <NativeMatchResult draw={draw} match={{ ...match, score_sets: savedSets }} entries={data.entries} previous={draft} liveOnly={liveOnly}
                allowLiveReview={allowLiveReview} lockOutcome={lockOutcome}
                onCancel={onClose} onReview={setReview} />}
        </form>
    </dialog>;
}

function ResultDialog({ data, match, busy, saving, error, onClose, onSubmit }) {
    const ref = useRef(null);
    const draw = data.draws.find(d => d.id === match.draw_id);
    const rotation = draw?.scoring_rules?.americano;
    const scoring = matchScoring(draw, match);
    const [kind, setKind] = useState('played');
    const [winner, setWinner] = useState(match.winner_entry_id || '');
    const [sets, setSets] = useState(() => {
        const saved = data.sets.filter(s => s.match_id === match.id).sort((a, b) => a.set_number - b.set_number).map(s => [s.entry_one_games, s.entry_two_games]);
        return Array.from({ length: scoring.setsToWin * 2 - 1 }, (_, i) => saved[i] || ['', '']);
    });
    const [score, setScore] = useState(['', '']);
    const [reason, setReason] = useState('');
    const [failed, setFailed] = useState(false);
    const correcting = RESOLVED.includes(match.status);
    useEffect(() => { const dialog = ref.current; const before = document.activeElement; dialog.showModal(); return () => { dialog.close(); before?.focus(); }; }, []);
    return <dialog ref={ref} className="tm-dialog" onCancel={event => { if (saving) event.preventDefault(); else onClose(); }} aria-labelledby="result-title"><form className="tm-stack" onSubmit={async e => { e.preventDefault(); setFailed(false); await onSubmit(rotation ? { kind: 'played', score: score.map(Number), reason } : { kind, winner, reason, sets: sets.filter(s => s.some(v => v !== '')).map(s => s.map(v => v === '' ? null : Number(v))) }); setFailed(true); }}>
        <div className="tm-between"><h2 id="result-title">{correcting ? 'Edit result' : 'Enter result'}</h2><button type="button" className="tm-button quiet" disabled={saving} onClick={onClose}>Close</button></div><p>{match.label}</p>
        {rotation ? <><p className="muted">Both scores must total {rotation.points} rally points.</p><div className="tm-score-fields">{[0, 1].map(i => <label key={i} className="tm-field">Pair {i + 1}<input className="tm-input" required type="number" min={0} max={rotation.points} value={score[i]} onChange={e => setScore(s => s.map((v, j) => j === i ? e.target.value : v))} /></label>)}</div></> : <>
            <p className="muted">{scoring.label}{scoring.timedGames && ' · If tied, leave games level and choose the golden point winner.'}</p>
            <label className="tm-field">Result type<SearchableDropdown className="tm-input" value={kind} onChange={e => setKind(e.target.value)}><option value="played">Played</option><option value="walkover">Walkover / no-show</option><option value="retirement">Retirement</option></SearchableDropdown></label>
            <label className="tm-field">{scoring.timedGames && kind === 'played' && levelGames(sets[0]) ? 'Golden point winner' : 'Winner'}<SearchableDropdown className="tm-input" required value={winner} onChange={e => setWinner(e.target.value)}><option value="">Choose winner</option>{[match.entry_one_id, match.entry_two_id].map(id => <option key={id} value={id}>{data.entries.find(e => e.id === id)?.team_name}</option>)}</SearchableDropdown></label>
            {kind !== 'walkover' && sets.map((s, i) => <div className="tm-score-fields" key={i}><span style={{ alignSelf: 'end', paddingBottom: 10 }}>{scoring.timedGames ? 'Games' : 'Set ' + (i + 1)}</span>{s.map((v, j) => <label className="tm-field" key={j}>Team {j + 1}<input className="tm-input" type="number" min={0} max={scoring.gamesToWin} value={v} onChange={e => setSets(old => old.map((pair, k) => k === i ? pair.map((val, side) => side === j ? e.target.value : val) : pair))} /></label>)}</div>)}
        </>}
        {correcting && <label className="tm-field">Correction reason<input className="tm-input" required value={reason} onChange={e => setReason(e.target.value)} /></label>}
        {failed && <p role="alert" className="tm-notice">{error || 'The result was not saved. Check the scores and winner.'}</p>}
        <button className="tm-button primary" disabled={busy} type="submit">{busy ? 'Saving…' : 'Save result'}</button>
    </form></dialog>;
}
