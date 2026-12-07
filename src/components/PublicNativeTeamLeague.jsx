import React, { useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { buildTeamLeagueStandingsByPool, getTeamLeagueFixtureResult } from '../utils/nativeTeamLeagueStandings.js';
import TeamLeagueCaptainLineups from './TeamLeagueCaptainLineups.jsx';

const dateFormat = new Intl.DateTimeFormat('en-ZA', {
    timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
});
const card = 'rounded-2xl border border-gray-200 bg-white';
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-slate-900';

function LeagueTeams({ teams }) {
    return <section aria-labelledby="league-teams-heading" className="space-y-4">
        <h2 id="league-teams-heading" className="text-xl font-semibold text-slate-950">League teams</h2>
        <div className="grid gap-4 sm:grid-cols-2">{teams.map(team => <div key={team.id} className={`${card} px-5 py-4`}>
            <h3 className="text-base font-semibold text-slate-950">{team.name}</h3>
            <ul className="mt-3 divide-y divide-slate-100">
                {team.players.map(player => <li key={player.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm text-slate-700">
                    <span>{player.name}</span>
                    {String(player.id) === String(team.captainId) && <span className="text-xs font-medium text-slate-600">Captain</span>}
                </li>)}
            </ul>
        </div>)}</div>
    </section>;
}

function LeagueStandings({ season, pool }) {
    const standings = buildTeamLeagueStandingsByPool(season).find(group => group.poolId === (pool?.id ?? null))?.rows ?? [];
    const columns = [
        ['played', 'Played'], ['wins', 'Won'], ['draws', 'Drawn'], ['losses', 'Lost'], ['points', 'Points'],
    ];
    return <section aria-labelledby="league-standings-heading" className="space-y-4">
        <h2 id="league-standings-heading" className="text-xl font-semibold text-slate-950">{season.state === 'completed' ? 'Final standings' : 'League standings'}</h2>
        <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[29rem] text-left text-sm tabular-nums text-slate-700" aria-label={pool ? `${pool.name} standings` : 'League standings'}>
                <thead className="bg-slate-50 text-xs text-slate-700">
                    <tr><th scope="col" className="px-4 py-3">Rank</th><th scope="col" className="px-4 py-3">Team</th>
                        {columns.map(([key, label]) => <th key={key} scope="col" className="px-3 py-3 text-right">{label}</th>)}
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                    {standings.map(row => <tr key={row.teamId}>
                        <td className="px-4 py-3">{row.tied && <span className="sr-only">Tied for </span>}{row.position}</td>
                        <th scope="row" className="px-4 py-3 font-semibold text-slate-950">{row.teamName}</th>
                        {columns.map(([key]) => <td key={key} className={`px-3 py-3 text-right ${key === 'points' ? 'font-bold text-slate-950' : ''}`}>{row[key]}</td>)}
                    </tr>)}
                </tbody>
            </table>
        </div>
    </section>;
}

function Fixture({ fixture, teams, rules, highlighted }) {
    const home = teams.get(fixture.homeTeamId);
    const away = teams.get(fixture.awayTeamId);
    if (!home || !away) return null;
    const result = getTeamLeagueFixtureResult(fixture, rules);
    const date = Date.parse(fixture.startsAt);
    const schedule = Number.isFinite(date) ? <time dateTime={fixture.startsAt}>{dateFormat.format(date)} SAST</time> : null;
    const headline = <span className="block min-w-0 flex-1 space-y-1">
        <span className="block font-semibold text-slate-950">{home.name}<span className="mx-2 font-normal text-slate-500">vs</span>{away.name}</span>
        {(schedule || fixture.court) && <span className="flex flex-wrap gap-x-3 text-sm text-slate-600">{schedule}{fixture.court && <span>{fixture.court}</span>}</span>}
    </span>;
    const currentCard = `${card}${highlighted ? ' ring-2 ring-inset ring-slate-700' : ''}`;
    if (!result) return <li className={`${currentCard} flex items-center gap-3 px-4 py-3`} aria-current={highlighted === true ? 'true' : undefined}>{headline}</li>;
    const playerNames = new Map([...home.players, ...away.players].map(player => [String(player.id), player.name]));
    const pair = ids => ids.map(id => playerNames.get(String(id))).filter(Boolean).join(' / ');
    return <li className={currentCard} aria-current={highlighted === true ? 'true' : undefined}>
        <details className="group">
            <summary className={`flex cursor-pointer list-none items-center gap-3 rounded-2xl px-4 py-3 [&::-webkit-details-marker]:hidden ${focus}`}>
                {headline}
                <span aria-label={`Result ${result.homeGames} to ${result.awayGames}`} className="shrink-0 rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-bold tabular-nums text-slate-950">
                    {result.homeGames}–{result.awayGames}
                </span>
                <ChevronDown aria-hidden="true" size={16} className="shrink-0 text-slate-600 group-open:rotate-180" />
            </summary>
            <ol aria-label="Doubles games" className="divide-y divide-slate-100 border-t border-slate-100">
                {fixture.games.map((game, index) => <li key={index} className="grid gap-1 px-4 py-3 text-sm text-slate-700 sm:grid-cols-[1fr_auto_1fr] sm:gap-3">
                    <span>{pair(game.homePlayerIds)}</span>
                    <span className="font-semibold tabular-nums text-slate-950" aria-label={game.sets.map(([a, b]) => `${a} to ${b}`).join(', ')}>
                        {game.sets.map(([a, b]) => `${a}–${b}`).join(' · ')}
                    </span>
                    <span className="sm:text-right">{pair(game.awayPlayerIds)}</span>
                </li>)}
            </ol>
        </details>
    </li>;
}

function LeagueFixtures({ season, client, actorId, pool, matchId, onRefreshSeason }) {
    const rounds = useMemo(() => {
        const grouped = new Map();
        for (const fixture of season.fixtures) {
            if (pool && fixture.poolId !== pool.id) continue;
            if (!grouped.has(fixture.round)) grouped.set(fixture.round, []);
            grouped.get(fixture.round).push(fixture);
        }
        return new Map([...grouped].sort(([a], [b]) => a - b));
    }, [season.fixtures, pool]);
    const [round, setRound] = useState(null);
    const exact = season.fixtures.find(fixture => fixture.id === matchId && (!pool || fixture.poolId === pool.id));
    const opened = rounds.has(round) ? round : exact?.round ?? [...rounds].find(([, fixtures]) => fixtures.some(fixture => !getTeamLeagueFixtureResult(fixture, season.rules)))?.[0]
        ?? [...rounds.keys()].at(-1);
    const teams = new Map(season.teams.map(team => [team.id, team]));
    return <section aria-labelledby="league-fixtures-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 id="league-fixtures-heading" className="text-xl font-semibold text-slate-950">League fixtures</h2>
            {rounds.size > 1 && <label className="flex items-center gap-2 text-sm font-medium text-slate-700">Round
                <select className={`min-h-10 rounded-lg border border-gray-300 bg-white px-2 ${focus}`} value={opened} onChange={event => setRound(Number(event.target.value))}>
                    {[...rounds.keys()].map(value => <option key={value} value={value}>{value}</option>)}
                </select>
            </label>}
        </div>
        {client && actorId && season.state === 'published' && <TeamLeagueCaptainLineups
            key={`${season.eventId}:${actorId}`} client={client} season={season} actorId={actorId}
            matchId={matchId} onRefreshSeason={onRefreshSeason} />}
        <ul className="space-y-2">{(rounds.get(opened) || []).map(fixture => <Fixture key={fixture.id} {...{ fixture, teams, rules: season.rules }}
            highlighted={fixture.id === exact?.id} />)}</ul>
    </section>;
}

export default function PublicNativeTeamLeague({ season, tab, client, actorId, matchId, selectedPoolId, onSelectPool, onRefreshSeason }) {
    const [choice, setChoice] = useState(null);
    const pools = season.pools ?? [];
    const requested = selectedPoolId ?? (choice?.eventId === season.eventId ? choice.id : null);
    const matchPool = season.fixtures.find(fixture => fixture.id === matchId)?.poolId;
    const pool = pools.find(item => item.id === requested) ?? pools.find(item => item.id === matchPool) ?? pools[0];
    let content;
    if (tab === 'league-teams') content = <LeagueTeams teams={pool ? season.teams.filter(team => team.poolId === pool.id) : season.teams} />;
    else if (tab === 'league-standings') content = <LeagueStandings season={season} pool={pool} />;
    else if (tab === 'league-fixtures') content = <LeagueFixtures key={`${season.eventId}:${pool?.id ?? ''}:${matchId ?? ''}`} {...{ season, client, actorId, pool, matchId, onRefreshSeason }} />;
    else return null;
    if (!pool) return content;
    return <div className="space-y-4">
        <label className="grid max-w-full gap-1 text-sm font-medium text-slate-700 sm:w-fit">Pool
            <select aria-label="League pool" className={`min-h-10 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 ${focus}`} value={pool.id}
                onChange={event => {
                    const id = event.target.value;
                    if (onSelectPool) onSelectPool(id);
                    else setChoice({ eventId: season.eventId, id });
                }}>
                {pools.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
        </label>
        {content}
    </div>;
}
