import React, { useEffect, useId, useRef, useState } from 'react';
import {
    readOwnTeamLeagueScoreSubmission, reviewTeamLeagueScoreGames, saveOwnTeamLeagueScoreSubmission,
} from '../../mobile/src/lib/native-team-league-score-reports.ts';

const primary = 'min-h-11 rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50';
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-950';
const errorStyle = 'rounded-xl bg-red-50 px-3 py-2 text-sm text-red-900';
const reportStatuses = {
    pending: 'Awaiting organiser review', declined: 'Returned by the organiser',
    approved: 'Approved by the organiser', superseded: 'Previous report closed',
};
const sides = ['home', 'away'];

function ScoreReportDialog({ client, season, fixture, actorId, receipt, ownPairs, onClose, onReload, onSaved }) {
    const title = useId();
    const dialog = useRef(null);
    const heading = useRef(null);
    const lifetime = useRef(null);
    const saving = useRef(false);
    const home = season.teams.find(team => team.id === fixture.homeTeamId);
    const away = season.teams.find(team => team.id === fixture.awayTeamId);
    const teams = [home, away];
    const players = new Map(teams.flatMap(team => team.players.map(player => [player.id, player.name])));
    const [games, setGames] = useState(() => Array.from({ length: season.rules.gamesPerFixture }, (_, index) => {
        const saved = receipt.submission?.status === 'superseded' ? null : receipt.submission?.games[index];
        const own = ownPairs?.[index] ?? ['', ''];
        return {
            homePlayerIds: saved?.homePlayerIds ?? (receipt.teamId === home.id ? own : ['', '']),
            awayPlayerIds: saved?.awayPlayerIds ?? (receipt.teamId === away.id ? own : ['', '']),
            sets: Array.from({ length: 3 }, (_, position) => saved?.sets[position]?.map(String) ?? ['', '']),
        };
    }));
    const [reviewed, setReviewed] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [needsReload, setNeedsReload] = useState(false);

    useEffect(() => {
        const node = dialog.current;
        const trigger = document.activeElement;
        const controller = new AbortController();
        lifetime.current = controller;
        node.showModal();
        return () => {
            controller.abort();
            node.close();
            if (trigger?.isConnected) trigger.focus();
        };
    }, []);
    useEffect(() => { heading.current.focus(); }, [reviewed]);

    function updateGame(index, update) {
        setGames(current => current.map((game, position) => position === index ? update(game) : game));
        setError('');
    }

    async function submit(event) {
        event.preventDefault();
        if (saving.current || needsReload) return;
        setError('');
        if (!reviewed) {
            try {
                setReviewed(reviewTeamLeagueScoreGames(games, season, fixture));
            } catch (problem) { setError(problem.message); }
            return;
        }
        const signal = lifetime.current.signal;
        saving.current = true;
        setBusy(true);
        try {
            const result = await saveOwnTeamLeagueScoreSubmission(client, season, fixture, receipt, reviewed, actorId, signal);
            if (!signal.aborted) onSaved(result);
        } catch (problem) {
            if (!signal.aborted) {
                setError(problem.message);
                setNeedsReload(true);
            }
        } finally {
            saving.current = false;
            if (!signal.aborted) setBusy(false);
        }
    }

    const close = needsReload ? onReload : onClose;
    return <dialog ref={dialog} aria-labelledby={title}
        className="fixed inset-0 m-auto max-h-[min(90dvh,48rem)] w-[calc(100vw_-_2rem)] max-w-[36rem] overflow-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-950 shadow-xl backdrop:bg-slate-950/45 sm:p-6"
        onCancel={event => { event.preventDefault(); if (!saving.current) close(); }}>
        <form onSubmit={submit} className="space-y-4">
            <header>
                <h3 ref={heading} id={title} tabIndex={-1} className="text-lg font-semibold">{reviewed ? 'Review score report' : 'Enter fixture scores'}</h3>
                <p className="mt-1 text-sm text-slate-600 [overflow-wrap:anywhere]">Round {fixture.round} · {home.name} vs {away.name}</p>
            </header>
            {reviewed ? <>
                <ol className="divide-y divide-slate-200 rounded-xl border border-slate-200">
                    {reviewed.map((game, index) => <li key={index} className="space-y-1 px-3 py-2 text-sm [overflow-wrap:anywhere]">
                        <strong>Game {index + 1}</strong>
                        <p>{game.homePlayerIds.map(id => players.get(id)).join(' / ')} vs {game.awayPlayerIds.map(id => players.get(id)).join(' / ')}</p>
                        <p className="font-semibold tabular-nums">{game.sets.map(set => set.join('–')).join(' · ')}</p>
                    </li>)}
                </ol>
                <p className="text-sm text-slate-600">The organiser reviews this report before the result appears in the standings.</p>
            </> : games.map((game, index) => <fieldset key={index} className="min-w-0 space-y-3 rounded-xl border border-slate-200 px-3 pb-3">
                <legend className="px-1 text-sm font-semibold">Game {index + 1}</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                    {teams.map((team, side) => {
                        const key = `${sides[side]}PlayerIds`;
                        const pair = game[key];
                        return <div key={team.id} className="grid min-w-0 gap-2">
                            <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{team.name}</h4>
                            {pair.map((player, slot) => <select key={slot} className={field} value={player}
                                aria-label={`Game ${index + 1} ${sides[side]} player ${slot + 1}`}
                                onChange={event => {
                                    const value = event.target.value;
                                    updateGame(index, current => ({ ...current, [key]: current[key].map((id, position) => slot === position ? value : id) }));
                                }}>
                                <option value="">Choose player {slot + 1}</option>
                                {team.players.map(option => <option key={option.id} value={option.id} disabled={option.id === pair[1 - slot]}>{option.name}</option>)}
                            </select>)}
                        </div>;
                    })}
                </div>
                <table className="w-full table-fixed text-left text-sm" aria-label={`Game ${index + 1} set scores`}>
                    <thead><tr>
                        <th scope="col" className="w-24 pb-1">Set</th>
                        <th scope="col" className="px-1 pb-1">Home</th>
                        <th scope="col" className="px-1 pb-1">Away</th>
                    </tr></thead>
                    <tbody>{game.sets.map((set, setIndex) => <tr key={setIndex}>
                        <th scope="row" className="py-1 font-medium">{setIndex + 1}{setIndex === 2 && <span className="block text-xs font-normal text-slate-600">If played</span>}</th>
                        {set.map((score, side) => <td key={side} className="px-1 py-1">
                            <input value={score} type="text" inputMode="numeric" autoComplete="off" maxLength={5}
                                aria-label={`Game ${index + 1} set ${setIndex + 1} ${sides[side]} score`}
                                className={`${field} tabular-nums`} onChange={event => {
                                    const value = event.target.value;
                                    if (/^\d{0,5}$/.test(value)) updateGame(index, current => ({
                                        ...current, sets: current.sets.map((row, position) => position === setIndex
                                            ? row.map((entry, column) => column === side ? value : entry) : row),
                                    }));
                                }} />
                        </td>)}
                    </tr>)}</tbody>
                </table>
            </fieldset>)}
            {error && <p role="alert" className={errorStyle}>{error}</p>}
            <footer className="flex flex-wrap justify-end gap-2">
                <button type="button" className={secondary} disabled={busy} onClick={close}>Cancel</button>
                {needsReload ? <button type="button" className={primary} onClick={onReload}>Reload score report</button> : <>
                    {reviewed && <button type="button" className={secondary} disabled={busy} onClick={() => setReviewed(null)}>Edit report</button>}
                    <button type="submit" className={primary} disabled={busy}>{busy ? 'Sending…' : reviewed ? 'Send score report' : 'Review score report'}</button>
                </>}
            </footer>
        </form>
    </dialog>;
}

export default function TeamLeagueCaptainScoreReport({ client, season, fixture, actorId, ownTeamId, ownPairs, onRefreshSeason }) {
    const [loaded, setLoaded] = useState(null);
    const [review, setReview] = useState(null);
    const [notice, setNotice] = useState('');
    const [refresh, setRefresh] = useState(0);
    const saveVersion = useRef(0);

    useEffect(() => {
        const controller = new AbortController();
        const readVersion = saveVersion.current;
        const isCurrent = () => !controller.signal.aborted && readVersion === saveVersion.current;
        void readOwnTeamLeagueScoreSubmission(client, season, fixture, actorId, controller.signal).then(receipt => {
            if (isCurrent()) setLoaded({ revision: season.revision, receipt: receipt?.teamId === ownTeamId ? receipt : null });
        }).catch(problem => {
            if (isCurrent()) setLoaded({ revision: season.revision, error: problem.message });
        });
        return () => controller.abort();
    }, [actorId, client, fixture, ownTeamId, refresh, season]);

    function reload() {
        setLoaded(null);
        setReview(null);
        setNotice('');
        onRefreshSeason?.();
        setRefresh(value => value + 1);
    }

    const current = loaded?.revision === season.revision ? loaded : null;
    const receipt = current?.receipt;
    const status = receipt?.submission?.status;
    const canReport = receipt?.open && status !== 'approved';
    if (!canReport && !status && !current?.error) return null;
    return <div className="border-t border-slate-200 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
                <h4 className="text-sm font-semibold text-slate-950">Fixture score report</h4>
                {status && <p className="text-sm text-slate-600">{reportStatuses[status]}</p>}
            </div>
            {canReport && <button type="button" className={primary} onClick={() => { setNotice(''); setReview(receipt); }}>
                {status === 'pending' || status === 'declined' ? 'Edit score report' : 'Report fixture scores'}
            </button>}
            {current?.error && <button type="button" className={secondary} onClick={reload}>Reload score report</button>}
        </div>
        {current?.error && <p role="alert" className="mt-2 text-sm text-red-900">{current.error}</p>}
        {notice && <p role="status" className="mt-2 text-sm font-semibold text-emerald-800">{notice}</p>}
        {review && review.seasonRevision === season.revision && <ScoreReportDialog {...{ client, season, fixture, actorId, ownPairs }}
            receipt={review} onClose={() => setReview(null)} onReload={reload}
            onSaved={saved => {
                saveVersion.current += 1;
                setReview(null);
                setNotice('Score report sent for organiser review.');
                setLoaded({ revision: season.revision, receipt: saved });
            }} />}
    </div>;
}
