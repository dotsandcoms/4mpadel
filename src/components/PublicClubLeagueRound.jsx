import React, { useEffect, useState } from 'react';
import { clubLeagueFixtureBooking, clubLeagueFixtureScore, clubLeaguePointsLabel, clubLeagueSelection } from '../../mobile/src/lib/club-league-publication.ts';
import { clubScoreSubmissionStatus, readOwnClubScoreSubmissions } from '../../mobile/src/lib/club-league-score-submissions.ts';
import ClubLeagueScoreSubmissionForm from './ClubLeagueScoreSubmissionForm.jsx';

const card = 'rounded-2xl border border-slate-200 bg-white';
const heading = 'text-xl font-semibold text-slate-950';

function Fixtures({ fixtures, entries, matchId, scoreAccess }) {
    const client = scoreAccess?.client, eventId = scoreAccess?.eventId, actorId = scoreAccess?.actorId, round = scoreAccess?.round;
    const [scores, setScores] = useState(null);
    const [error, setError] = useState(false);
    const [notice, setNotice] = useState('');
    const [editing, setEditing] = useState(null);
    const [reload, setReload] = useState(0);

    useEffect(() => {
        if (!client || editing) return;
        const controller = new AbortController();
        let pending = false;
        async function refresh() {
            if (pending || document.visibilityState === 'hidden') return;
            pending = true;
            try {
                const data = await readOwnClubScoreSubmissions(client, eventId, actorId, controller.signal);
                if (!controller.signal.aborted) {
                    setScores(data?.round === round ? data : null);
                    setError(false);
                }
            } catch {
                if (!controller.signal.aborted) { setScores(null); setError(true); }
            } finally { pending = false; }
        }
        void refresh();
        const timer = window.setInterval(refresh, 60000);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            controller.abort();
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [client, eventId, actorId, round, editing, reload]);

    if (!fixtures.length) return <p className="text-sm text-slate-600">No fixtures were published for this pool.</p>;
    const ownFixtures = new Map(scores?.fixtures.map(row => [row.fixtureId, row.submission]));
    const available = (fixture, submission) => scoreAccess?.editable && ownFixtures.has(fixture.id) && fixture.status === 'unplayed'
        && (!submission || ['pending', 'declined'].includes(submission.status));
    return <>
        {error && <p role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-700">
            Your score submissions could not be loaded.
            <button type="button" className="min-h-11 font-semibold underline" onClick={() => setReload(value => value + 1)}>Retry</button>
        </p>}
        {notice && <p role="status" className="text-sm font-semibold text-emerald-800">{notice}</p>}
        <ul className="space-y-2">{fixtures.map(fixture => {
            const score = clubLeagueFixtureScore(fixture);
            const submission = ownFixtures.get(fixture.id);
            const linked = matchId === fixture.id;
            const names = [entries.get(fixture.homeId), entries.get(fixture.awayId)];
            return <li key={fixture.id} aria-current={linked ? 'true' : undefined}
            className={`${card} flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${linked ? 'ring-2 ring-inset ring-slate-700' : ''}`}>
                <div className="min-w-0">
                    <p className="break-words font-semibold text-slate-950">{names[0]} vs {names[1]}</p>
                    <p className="mt-1 text-sm text-slate-600">{clubLeagueFixtureBooking(fixture)}</p>
                    {submission && <p className="mt-1 text-sm text-slate-700">{clubScoreSubmissionStatus(submission.status)}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-700">{fixture.status === 'played' ? score || 'Set scores not published' : 'No result published'}</span>
                    {available(fixture, submission) && <button type="button" className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-950"
                        aria-label={`${submission ? 'Update score' : 'Submit score'} for ${names.join(' vs ')}`}
                        onClick={() => { setNotice(''); setEditing({ fixture, names, submission }); }}>
                        {submission ? 'Update score' : 'Submit score'}
                    </button>}
                </div>
            </li>;
        })}</ul>
        {editing && <ClubLeagueScoreSubmissionForm access={scoreAccess} {...editing} onClose={() => setEditing(null)}
            onReload={() => { setEditing(null); setScores(null); setReload(value => value + 1); }}
            onSaved={saved => {
                setScores(data => data && { ...data, fixtures: data.fixtures.map(row => row.fixtureId === saved.fixtureId
                    ? { ...row, submission: saved } : row) });
                setNotice('Score sent to the organiser.');
                setEditing(null);
            }} />}
    </>;
}

export default function PublicClubLeagueRound({ round, tab, selectedPoolId, selectedRoundId, matchId, onSelectPool, onSelectRound, client, actorId }) {
    const { pool, pools, roundNumber } = clubLeagueSelection(round, { round: selectedRoundId, pool: selectedPoolId, match: matchId });
    const firstParty = round.source === 'native';
    const latest = firstParty ? round.rounds[0] : null;
    const scoreAccess = latest && client && actorId && roundNumber === latest.number
        ? { client, actorId, eventId: round.eventId, round: roundNumber, editable: latest.state === 'published' } : null;
    const fixtureScope = scoreAccess ? `${round.eventId}:${actorId}:${round.revision}:${roundNumber}` : null;
    const entries = new Map(pool.entries.map(entry => [entry.id, entry.name]));
    const columns = firstParty
        ? [['played', 'Played'], ['wins', 'Won'], ['losses', 'Lost'], ['sets', 'Sets'], ['games', 'Games']]
        : [['wins', 'Won'], ['draws', 'Drawn'], ['losses', 'Lost']].filter(([field]) => pool.standings.some(row => row[field] != null));
    const cell = (row, key) => key === 'sets' ? `${row.setsFor}–${row.setsAgainst}`
        : key === 'games' ? `${row.gamesFor}–${row.gamesAgainst}` : row[key] ?? '–';
    return <section aria-label="Club League" className="space-y-4">
        {(firstParty || pools.length > 1) && <div className="flex flex-wrap items-end gap-3">
            {firstParty && (round.rounds.length > 1
                ? <label className="grid max-w-full gap-1 text-sm font-medium text-slate-700">Round
                    <select aria-label="Club League round" value={roundNumber} onChange={event => onSelectRound(event.target.value)}
                        className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 focus-visible:outline-2 focus-visible:outline-offset-2">
                        {round.rounds.map(item => <option value={item.number} key={item.number}>Round {item.number}</option>)}
                    </select>
                </label> : <span className="text-sm font-medium text-slate-700">Round {roundNumber}</span>)}
            {pools.length > 1 ? <label className="grid max-w-full gap-1 text-sm font-medium text-slate-700">Pool
                <select aria-label="Club League pool" value={pool.id} onChange={event => onSelectPool(event.target.value, roundNumber)}
                    className="min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 focus-visible:outline-2 focus-visible:outline-offset-2">
                    {pools.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
                </select>
            </label> : firstParty && <span className="text-sm font-medium text-slate-700">{pool.name}</span>}
        </div>}
        {tab === 'players' && <>
            <h2 className={heading}>Players</h2>
            <div className="grid gap-3 sm:grid-cols-2">{pool.entries.map(entry => <article key={entry.id} className={`${card} px-4 py-3`}>
                <h3 className="font-semibold text-slate-950">{entry.name}</h3>
                <ul className="mt-1 text-sm text-slate-700">{entry.players.map((player, index) => <li key={player.id ?? player.providerId ?? index}>{player.name}</li>)}</ul>
            </article>)}</div>
        </>}
        {tab === 'draws' && <>
            <h2 className={heading}>Fixtures</h2>
            <Fixtures key={fixtureScope} fixtures={pool.fixtures} entries={entries} matchId={matchId} scoreAccess={scoreAccess} />
        </>}
        {tab === 'results' && <>
            <h2 className={heading}>Results</h2>
            <div className={`${card} overflow-x-auto`}>
                <table aria-label={`${pool.name} standings`} className="w-full text-left text-sm tabular-nums text-slate-700">
                    <thead><tr className="border-b border-slate-200"><th scope="col" className="px-3 py-2">Rank</th>
                        <th scope="col" className="px-3 py-2">Entry</th>
                        {columns.map(([key, label]) => <th key={key} scope="col" className="px-3 py-2">{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-slate-100">
                        {[...pool.standings].sort((a, b) => a.position - b.position).map(row => <tr key={row.entryId}>
                            <td className="px-3 py-2">{row.position}</td>
                            <th scope="row" className="px-3 py-2 font-medium text-slate-950">{entries.get(row.entryId)}</th>
                            {columns.map(([key]) => <td key={key} className="px-3 py-2">{cell(row, key)}</td>)}
                        </tr>)}
                    </tbody>
                </table>
            </div>
            {!firstParty && <p className="text-sm text-slate-600">{clubLeaguePointsLabel(round)}</p>}
            {pool.fixtures.some(fixture => fixture.status === 'played')
                ? <Fixtures key={fixtureScope} fixtures={pool.fixtures.filter(fixture => fixture.status === 'played')} entries={entries} matchId={matchId} scoreAccess={scoreAccess} />
                : <p className="text-sm text-slate-600">No match results were published for this pool.</p>}
        </>}
    </section>;
}
