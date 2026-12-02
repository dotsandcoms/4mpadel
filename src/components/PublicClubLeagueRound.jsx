import React from 'react';
import { clubLeagueFixtureBooking, clubLeagueFixtureScore, clubLeaguePointsLabel, clubLeagueSelection } from '../../mobile/src/lib/club-league-publication.ts';

const card = 'rounded-2xl border border-slate-200 bg-white';
const heading = 'text-xl font-semibold text-slate-950';

function Fixtures({ fixtures, entries, matchId }) {
    if (!fixtures.length) return <p className="text-sm text-slate-600">No fixtures were published for this pool.</p>;
    return <ul className="space-y-2">{fixtures.map(fixture => {
        const score = clubLeagueFixtureScore(fixture);
        const linked = matchId === fixture.id;
        return <li key={fixture.id} aria-current={linked ? 'true' : undefined}
            className={`${card} flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${linked ? 'ring-2 ring-inset ring-slate-700' : ''}`}>
            <div className="min-w-0">
                <p className="font-semibold text-slate-950">{entries.get(fixture.homeId)} vs {entries.get(fixture.awayId)}</p>
                <p className="mt-1 text-sm text-slate-600">{clubLeagueFixtureBooking(fixture)}</p>
            </div>
            <span className="text-sm font-medium text-slate-700">{fixture.status === 'played' ? score || 'Set scores not published' : 'No result published'}</span>
        </li>;
    })}</ul>;
}

export default function PublicClubLeagueRound({ round, tab, selectedPoolId, selectedRoundId, matchId, onSelectPool, onSelectRound }) {
    const { pool, pools, roundNumber } = clubLeagueSelection(round, { round: selectedRoundId, pool: selectedPoolId, match: matchId });
    const firstParty = round.source === 'native';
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
            <Fixtures fixtures={pool.fixtures} entries={entries} matchId={matchId} />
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
                ? <Fixtures fixtures={pool.fixtures.filter(fixture => fixture.status === 'played')} entries={entries} matchId={matchId} />
                : <p className="text-sm text-slate-600">No match results were published for this pool.</p>}
        </>}
    </section>;
}
