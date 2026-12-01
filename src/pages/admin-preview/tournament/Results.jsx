import SearchableDropdown from '../../../components/SearchableDropdown';
import React, { useEffect, useRef, useState } from 'react';
import { Play, Plus, Trophy } from 'lucide-react';
import { tournamentFixtures, localDay, localTime } from './utils/tournament/scheduling';
import { PUBLISHED, RESOLVED, tournamentWorkflow } from './utils/tournament/workflow';
import { tournamentDivisionColors as divisionColorMap } from './utils/tournament/colors';
import { americanoStandings } from './utils/americano';
import { generateElimination } from './utils/tournament/draws';
import { teamAmericanoStandings } from './utils/teamAmericano';
import { canReviewNativeRanking } from '../nativeDrawRanking.js';
import { NativeDrawRankingDialog } from '../NativeDrawRankingReview.jsx';
import { canScoreNativeMatch, hasNativeMatchResult } from '../nativeDrawOperations.js';
import { canCompleteNativeDraw } from '../nativeDrawLifecycle.js';
import NativeMatchResult, { NativeMatchResultReview } from '../NativeMatchResult.jsx';
import { matchScoreText } from '../../../utils/matchResult.js';
import { drawKindLabel } from '../../../utils/publicTournament.js';
import '../EventPaymentDialog.css';

const MATCH_BATCH_SIZE = 24;
const drawLabel = draw => {
    if (draw?.format === 'americano') return draw.scoring_rules?.americano?.variant === 'team' ? 'Team Americano' : 'Americano';
    return draw?.draw_kind === 'consolation' ? 'Consolation draw' : drawKindLabel(draw?.draw_kind);
};
const searchWords = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export default function Results({ data, client, act, busy, saving, error, rankingAccess, selectedDivision, go, host = false }) {
    const includesDivision = id => selectedDivision == null || String(id) === String(selectedDivision);
    const workflow = tournamentWorkflow(data);
    const hostCompleted = host && workflow.rows.length > 0 && workflow.rows.every(({ main }) => main?.status === 'completed');
    const [mode, setMode] = useState(() => workflow.phase === 'Complete' || hostCompleted ? 'results' : 'live');
    const [selected, setSelected] = useState(null);
    const [ranking, setRanking] = useState(null);
    const activeDivisions = new Set(workflow.rows.map(({ division }) => division.id));
    const publicDraws = data.draws.filter(draw => PUBLISHED.includes(draw.status) && (!host
        || (String(draw.event_id) === String(data.event.id) && activeDivisions.has(draw.division_id))));
    const hostEditable = host && data.event.is_visible === true;
    const drawById = new Map(publicDraws.map(draw => [draw.id, draw]));
    const groupQualificationStarted = new Set(data.matches.filter(match => match.stage === 'knockout').map(match => match.draw_id));
    const fixtures = tournamentFixtures({ ...data, draws: publicDraws }).filter(f => !f.virtual && includesDivision(f.division_id));
    const colours = divisionColorMap(data.divisions, data.settings.divisionColors);
    const canEnter = data.capabilities.includes('results');
    const corrections = data.capabilities.includes('corrections');
    const hasPlayers = fixture => Boolean(fixture.americano_fixture_key || (fixture.entry_one_id && fixture.entry_two_id));
    const playable = fixtures.filter(hasPlayers)
        .sort((a, b) => String(a.scheduled_start || 'z').localeCompare(String(b.scheduled_start || 'z')));
    const upcoming = playable.filter(f => ['pending', 'scheduled'].includes(f.status)).slice(0, 12);
    const row = f => {
        const draw = drawById.get(f.draw_id);
        const correct = RESOLVED.includes(f.status);
        const lockedGroup = host && f.stage === 'group' && hasNativeMatchResult(f) && groupQualificationStarted.has(f.draw_id);
        const hostCanScore = hostEditable && canScoreNativeMatch(draw, f) && !lockedGroup;
        const canStart = (host ? hostCanScore : canEnter && hasPlayers(f)) && ['pending', 'scheduled'].includes(f.status);
        const canScore = host ? hostCanScore : hasPlayers(f) && (correct ? corrections : canEnter);
        return <article key={f.id} className="tm-live-card" style={{ '--division-color': colours.get(f.division_id)?.color }}>
            <div className="tm-between"><strong>{f.court_name || 'Court TBC'}</strong><span className={'tm-status ' + (f.status === 'in_progress' ? 'done' : '')}>{f.status === 'in_progress' ? 'Live' : f.status.replaceAll('_', ' ')}</span></div>
            <div><small>{data.divisions.find(d => d.id === f.division_id)?.name}{host && ' · ' + drawLabel(draw)} · {f.round_label}</small><h3 style={{ marginTop: 6 }}>{f.label}</h3></div>
            {host && !f.americano_fixture_key
                ? <strong>{matchScoreText(f, data.sets)}</strong>
                : correct && <strong>{data.sets.filter(s => s.match_id === f.id).sort((a, b) => a.set_number - b.set_number).map(s => `${s.entry_one_games}–${s.entry_two_games}`).join('  ·  ') || draw?.scoring_rules?.americano?.fixtures.find(m => m.id === f.americano_fixture_key)?.score?.join('–') || f.result_type}</strong>}
            {lockedGroup && <small>Group result locked after elimination qualification.</small>}
            <div className="tm-between"><small>{f.scheduled_start
                ? (mode === 'find' ? localDay(f.scheduled_start) + ' · ' : '') + localTime(f.scheduled_start) + ' SAST'
                : 'Time TBC'}</small><div className="tm-actions">
                {canStart && <button className="tm-button quiet" disabled={busy} onClick={() => act(() => host
                    ? client.startHostMatch(data, draw, f) : client.result(data, f, { kind: 'live' }), 'Match started')}><Play size={12} />Start</button>}
                {canScore && <button className="tm-button" disabled={busy} onClick={() => setSelected({ draw, match: f })}><Plus size={13} />{correct ? 'Correct result' : 'Enter result'}</button>}
                {hostEditable && f.americano_fixture_key && <button className="tm-button quiet" onClick={() => go('draws', f.division_id)}>Open rotation scores</button>}
            </div></div>
        </article>;
    };
    return <div className="tm-stack">
        <div className="tm-between"><div><h2>Tournament live & results</h2><p className="muted">Enter a result once. Brackets and standings update together. Refreshes every 15 seconds.</p></div><div className="tm-actions"><button className={'tm-button ' + (mode === 'live' ? 'primary' : '')} onClick={() => setMode('live')}>Live courts</button><button className={'tm-button ' + (mode === 'results' ? 'primary' : '')} onClick={() => setMode('results')}>Results & standings</button>{host && <button type="button" className={'tm-button ' + (mode === 'find' ? 'primary' : '')} aria-pressed={mode === 'find'} onClick={() => setMode('find')}>Find match</button>}<SearchableDropdown className="tm-input" aria-label="Filter results by division" value={selectedDivision ?? 'all'} onChange={e => go('results', e.target.value === 'all' ? null : e.target.value)}><option value="all">All divisions</option>{data.divisions.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</SearchableDropdown></div></div>
        {host && !hostEditable && <p className="tm-notice" role="status">Make the event public to record results.</p>}
        {host && mode === 'results' && <HostDrawCompletion data={data} draws={publicDraws.filter(draw => includesDivision(draw.division_id) && draw.draw_kind === 'main')}
            editable={hostEditable} busy={busy} onComplete={draw => act(() => client.completeHostDraw(data, draw), 'Draw marked complete')} />}
        {!host && mode === 'results' && corrections && <section className="tm-panel">
            <h3>Review & finalise divisions</h3>
            {workflow.rows.filter(row => row.published && includesDivision(row.division.id)).map(row => {
                const { division, main, games, resolved, complete, finalised } = row;
                const canAward = rankingAccess && finalised && main && canReviewNativeRanking(main);
                return <div className="tm-list-item" key={division.id}>
                    <div><strong>{division.name}</strong><p className="muted">{resolved} / {games.length} matches resolved</p></div>
                    <div className="tm-actions">
                        {finalised ? <span className="tm-status done">Finalised</span> : <button className="tm-button" disabled={busy || !complete} onClick={() => {
                            if (window.confirm('Confirm you have reviewed all results and placements for ' + division.name + '? Finalising locks this division.')) {
                                act(() => client.finalise(data, division.id), 'Division finalised');
                            }
                        }}><Trophy size={13} />Finalise division</button>}
                        {canAward && <button type="button" className="tm-button primary" disabled={busy}
                            aria-label={'Review ranking points for ' + division.name}
                            onClick={() => setRanking({ event: data.event, draw: main, division })}>Review ranking points</button>}
                    </div>
                </div>;
            })}
        </section>}
        {mode === 'find' && <HostMatchFinder key={selectedDivision || 'all'} matches={playable}
            draws={publicDraws.filter(draw => includesDivision(draw.division_id))} divisions={data.divisions} entries={data.entries} renderMatch={row} />}
        {mode === 'live' && <div className="tm-grid"><section className="tm-panel tm-stack"><h3>Now playing · {fixtures.filter(f => f.status === 'in_progress').length}</h3>{fixtures.filter(f => f.status === 'in_progress').map(row)}{!fixtures.some(f => f.status === 'in_progress') && <p className="muted">No matches are marked live.</p>}</section><section className="tm-panel tm-stack"><h3>Next up</h3>{upcoming.map(row)}{!upcoming.length && <p className="muted">No matches are ready to start.</p>}</section></div>}
        {mode === 'results' && <>
            <div className="tm-grid">{fixtures.filter(f => RESOLVED.includes(f.status) && f.status !== 'cancelled').map(row)}</div>
            {publicDraws.filter(d => includesDivision(d.division_id)).map(draw => {
                const rotation = draw.scoring_rules?.americano;
                const standings = rotation ? (rotation.variant === 'team' ? teamAmericanoStandings(rotation) : americanoStandings(rotation)) : data.standings.filter(s => s.draw_id === draw.id);
                return standings.length > 0 && <section key={draw.id} className="tm-panel"><h3>{data.divisions.find(d => d.id === draw.division_id)?.name} · Standings</h3><div className="tm-table-wrap"><table><thead><tr><th>Position</th><th>Player / team</th><th>Played</th><th>Points</th></tr></thead><tbody>{standings.map(s => <tr key={s.id || s.entry_id}><td>{s.position}{s.requires_manual_resolution ? ' · Review tie' : ''}</td><td>{s.name || data.entries.find(e => e.id === s.entry_id)?.team_name}</td><td>{s.played}</td><td>{s.points ?? s.standings_points}</td></tr>)}</tbody></table></div></section>;
            })}
            {data.capabilities.includes('draws') && publicDraws.filter(d => includesDivision(d.division_id) && d.format === 'group_knockout' && !data.matches.some(m => m.draw_id === d.id && m.stage === 'knockout')).map(draw => <section className="tm-panel tm-stack" key={draw.id}><h3>{data.divisions.find(d => d.id === draw.division_id)?.name} · Elimination phase</h3><p className="muted">When all group matches are resolved, create the elimination bracket from the final standings. Reserved court times carry over.</p><button className="tm-button primary" disabled={busy || !data.matches.filter(m => m.draw_id === draw.id).every(m => RESOLVED.includes(m.status))}
                onClick={() => host ? go('draws', draw.division_id) : act(() => client.qualify(data, draw, generateElimination(data, draw)), 'Elimination matches created from group standings')}>
                {host ? 'Review elimination qualification' : 'Create elimination phase'}</button></section>)}
        </>}
        {rankingAccess && ranking && <NativeDrawRankingDialog {...rankingAccess} {...ranking} onClose={() => setRanking(null)} />}
        {selected && (host
            ? <HostResultDialog data={data} {...selected} busy={busy} saving={saving} error={error} onClose={() => setSelected(null)}
                onConfirm={async score => {
                    const message = score.kind === 'live' ? 'Live score saved' : hasNativeMatchResult(selected.match) ? 'Result corrected' : 'Result saved';
                    const saved = await act(() => client.saveHostScore(data, selected.draw, selected.match, score), message);
                    if (saved) setSelected(null);
                    return saved;
                }} />
            : <ResultDialog error={error} data={data} match={selected.match} busy={busy} saving={saving} onClose={() => setSelected(null)}
                onSubmit={async result => { if (await act(() => client.result(data, selected.match, result), 'Result saved')) setSelected(null); }} />)}
    </div>;
}

function HostMatchFinder({ matches, draws, divisions, entries, renderMatch }) {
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

function HostDrawCompletion({ data, draws, editable, busy, onComplete }) {
    const fixedDraws = draws.filter(draw => ['knockout', 'group_only', 'group_knockout'].includes(draw.format));
    if (!fixedDraws.length) return null;
    return <section className="tm-panel"><h3>Review draw completion</h3>
        {fixedDraws.map(draw => {
            const division = data.divisions.find(row => row.id === draw.division_id);
            const matches = data.matches.filter(match => match.draw_id === draw.id);
            const resolved = matches.filter(match => RESOLVED.includes(match.status)).length;
            return <div className="tm-list-item" key={draw.id}>
                <div><strong>{division.name}</strong><p className="muted">{resolved} / {matches.length} matches resolved</p></div>
                {draw.status === 'completed' ? <span className="tm-status done">Draw complete</span>
                    : editable && <button className="tm-button" disabled={busy || !canCompleteNativeDraw(draw, matches)} onClick={() => {
                        if (window.confirm(`Mark the ${division.name} draw complete after reviewing all results?`)) onComplete(draw);
                    }}><Trophy size={13} />Mark draw complete</button>}
            </div>;
        })}
    </section>;
}

function HostResultDialog({ data, draw, match, busy, saving, error, onClose, onConfirm }) {
    const dialog = useRef(null);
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
    return <dialog className="ap-payment-dialog" ref={dialog} aria-labelledby="host-result-title"
        onCancel={event => { if (saving) event.preventDefault(); else onClose(); }}>
        <header><div><h2 id="host-result-title">{review?.heading || match.label}</h2>{review && <p>{match.label}</p>}</div>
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
            </> : <NativeMatchResult draw={draw} match={{ ...match, score_sets: savedSets }} entries={data.entries} previous={draft}
                onCancel={onClose} onReview={setReview} />}
        </form>
    </dialog>;
}

function ResultDialog({ data, match, busy, saving, error, onClose, onSubmit }) {
    const ref = useRef(null);
    const draw = data.draws.find(d => d.id === match.draw_id);
    const rotation = draw?.scoring_rules?.americano;
    const [kind, setKind] = useState('played');
    const [winner, setWinner] = useState(match.winner_entry_id || '');
    const [sets, setSets] = useState(() => {
        const saved = data.sets.filter(s => s.match_id === match.id).sort((a, b) => a.set_number - b.set_number).map(s => [s.entry_one_games, s.entry_two_games]);
        return Array.from({ length: Number(draw?.scoring_rules?.sets_to_win || 2) * 2 - 1 }, (_, i) => saved[i] || ['', '']);
    });
    const [score, setScore] = useState(['', '']);
    const [reason, setReason] = useState('');
    const [failed, setFailed] = useState(false);
    const correcting = RESOLVED.includes(match.status);
    useEffect(() => { const dialog = ref.current; const before = document.activeElement; dialog.showModal(); return () => { dialog.close(); before?.focus(); }; }, []);
    return <dialog ref={ref} className="tm-dialog" onCancel={event => { if (saving) event.preventDefault(); else onClose(); }} aria-labelledby="result-title"><form className="tm-stack" onSubmit={async e => { e.preventDefault(); setFailed(false); await onSubmit(rotation ? { kind: 'played', score: score.map(Number), reason } : { kind, winner, reason, sets: sets.filter(s => s.some(v => v !== '')).map(s => s.map(v => v === '' ? null : Number(v))) }); setFailed(true); }}>
        <div className="tm-between"><h2 id="result-title">{correcting ? 'Correct result' : 'Enter result'}</h2><button type="button" className="tm-button quiet" disabled={saving} onClick={onClose}>Close</button></div><p>{match.label}</p>
        {rotation ? <><p className="muted">Both scores must total {rotation.points} rally points.</p><div className="tm-score-fields">{[0, 1].map(i => <label key={i} className="tm-field">Pair {i + 1}<input className="tm-input" required type="number" min={0} max={rotation.points} value={score[i]} onChange={e => setScore(s => s.map((v, j) => j === i ? e.target.value : v))} /></label>)}</div></> : <>
            <label className="tm-field">Result type<SearchableDropdown className="tm-input" value={kind} onChange={e => setKind(e.target.value)}><option value="played">Played</option><option value="walkover">Walkover / no-show</option><option value="retirement">Retirement</option></SearchableDropdown></label>
            <label className="tm-field">Winner<SearchableDropdown className="tm-input" required value={winner} onChange={e => setWinner(e.target.value)}><option value="">Choose winner</option>{[match.entry_one_id, match.entry_two_id].map(id => <option key={id} value={id}>{data.entries.find(e => e.id === id)?.team_name}</option>)}</SearchableDropdown></label>
            {kind !== 'walkover' && sets.map((s, i) => <div className="tm-score-fields" key={i}><span style={{ alignSelf: 'end', paddingBottom: 10 }}>Set {i + 1}</span>{s.map((v, j) => <label className="tm-field" key={j}>Team {j + 1}<input className="tm-input" type="number" min={0} value={v} onChange={e => setSets(old => old.map((pair, k) => k === i ? pair.map((val, side) => side === j ? e.target.value : val) : pair))} /></label>)}</div>)}
        </>}
        {correcting && <label className="tm-field">Correction reason<input className="tm-input" required value={reason} onChange={e => setReason(e.target.value)} /></label>}
        {failed && <p role="alert" className="tm-notice">{error || 'The result was not saved. Check the scores and winner.'}</p>}
        <button className="tm-button primary" disabled={busy} type="submit">{busy ? 'Saving…' : 'Save result'}</button>
    </form></dialog>;
}
