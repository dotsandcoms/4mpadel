import React, { useEffect, useId, useRef, useState } from 'react';
import { readCaptainLineups, reviewCaptainPairs, saveCaptainLineup } from '../utils/teamLeagueCaptainLineups.js';
import TeamLeagueCaptainScoreReport from './TeamLeagueCaptainScoreReport.jsx';

const dateFormat = new Intl.DateTimeFormat('en-ZA', {
    timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
});
const primary = 'min-h-11 rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50';
const select = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-950';
const fixtureLabel = fixture => `Round ${fixture.round} · vs ${fixture.opponentName}`;

function CaptainReview({ client, captain, fixture, previousPairs, actorId, onClose, onReload, onSaved }) {
    const title = useId();
    const dialog = useRef(null);
    const mounted = useRef(null);
    const busyRef = useRef(false);
    const [pairs, setPairs] = useState(() => fixture.pairs ?? Array.from({ length: captain.gamesPerFixture }, () => ['', '']));
    const [reviewed, setReviewed] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [saveFailed, setSaveFailed] = useState(false);
    const names = new Map(captain.roster.map(player => [player.id, player.name]));
    useEffect(() => {
        const controller = new AbortController();
        const node = dialog.current;
        const trigger = document.activeElement;
        mounted.current = controller;
        node.showModal();
        return () => {
            controller.abort();
            node.close();
            if (trigger?.isConnected) trigger.focus();
        };
    }, []);

    const submit = async event => {
        event.preventDefault();
        if (busyRef.current || saveFailed) return;
        setError('');
        if (!reviewed) {
            try { setReviewed(reviewCaptainPairs(pairs, captain.roster, captain.gamesPerFixture)); }
            catch (problem) { setError(problem.message); }
            return;
        }
        const signal = mounted.current.signal;
        busyRef.current = true;
        setBusy(true);
        try {
            const saved = await saveCaptainLineup(client, captain, fixture, reviewed, actorId, signal);
            if (!signal.aborted) onSaved(saved);
        } catch (problem) {
            if (!signal.aborted) {
                setError(problem.message || 'The line-up could not be saved.');
                setSaveFailed(true);
            }
        } finally {
            busyRef.current = false;
            if (!signal.aborted) setBusy(false);
        }
    };

    return <dialog ref={dialog} aria-labelledby={title}
        className="fixed inset-0 m-auto max-h-[min(90dvh,48rem)] w-[calc(100vw_-_2rem)] max-w-[35rem] overflow-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-950 shadow-xl backdrop:bg-slate-950/45 sm:p-6"
        onCancel={event => { event.preventDefault(); if (!busyRef.current) onClose(); }}>
        <form onSubmit={submit} className="space-y-4">
            <header>
                <h3 id={title} className="text-lg font-semibold">{reviewed ? 'Review line-up' : 'Choose your line-up'}</h3>
                <p className="mt-1 text-sm text-slate-600">{captain.teamName} · {fixtureLabel(fixture)}</p>
                <p className="mt-1 text-sm text-slate-600">{dateFormat.format(new Date(fixture.startsAt))} SAST · {fixture.court}</p>
            </header>
            {reviewed ? <ol className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {reviewed.map(([first, second], index) => <li key={index} className="grid grid-cols-[4.5rem_1fr] gap-2 px-3 py-2 text-sm">
                    <strong>Game {index + 1}</strong><span>{names.get(first)} / {names.get(second)}</span>
                </li>)}
            </ol> : <>
                {previousPairs && <button type="button" className={secondary} onClick={() => { setPairs(previousPairs); setError(''); }}>Use previous line-up</button>}
                {pairs.map((pair, index) => <fieldset key={index} className="rounded-xl border border-slate-200 px-3 pb-3">
                    <legend className="px-1 text-sm font-semibold">Game {index + 1}</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                        {[0, 1].map(position => <label key={position} className="grid gap-1 text-sm text-slate-700">
                            <span>Player {position + 1}</span>
                            <select className={select} aria-label={`Game ${index + 1} player ${position + 1}`} value={pair[position]}
                                onChange={event => {
                                    const player = event.target.value;
                                    setPairs(current => current.map((savedPair, game) => game === index
                                        ? savedPair.map((value, slot) => slot === position ? player : value) : savedPair));
                                    setError('');
                                }}>
                                <option value="">Choose player</option>
                                {captain.roster.map(player => <option key={player.id} value={player.id} disabled={player.id === pair[1 - position]}>
                                    {player.name}
                                </option>)}
                            </select>
                        </label>)}
                    </div>
                </fieldset>)}
            </>}
            {error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-900">{error}</p>}
            <footer className="flex flex-wrap items-center justify-end gap-2">
                <button type="button" className={secondary} disabled={busy} onClick={onClose}>Cancel</button>
                {saveFailed ? <button type="button" className={primary} onClick={onReload}>Reload saved line-up</button> : <>
                    {reviewed && <button type="button" className={secondary} disabled={busy} onClick={() => setReviewed(null)}>Edit selection</button>}
                    <button type="submit" className={primary} disabled={busy}>{busy ? 'Submitting…' : reviewed ? 'Submit line-up' : 'Review line-up'}</button>
                </>}
            </footer>
        </form>
    </dialog>;
}

export default function TeamLeagueCaptainLineups({ client, season, actorId, matchId, onRefreshSeason }) {
    const [captain, setCaptain] = useState(null);
    const [chosenId, setChosenId] = useState(null);
    const [review, setReview] = useState(null);
    const [status, setStatus] = useState('');
    const [revision, refresh] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        void readCaptainLineups(client, season, actorId, controller.signal).then(value => {
            if (!controller.signal.aborted) setCaptain(value);
        });
        return () => controller.abort();
    }, [client, season, actorId, revision]);

    if (!captain?.fixtures.length) return null;
    const fixtures = captain.fixtures;
    const current = fixtures.find(fixture => fixture.id === chosenId)
        ?? fixtures.find(fixture => fixture.id === matchId)
        ?? fixtures.find(fixture => fixture.editable && !fixture.pairs) ?? fixtures.find(fixture => fixture.editable) ?? fixtures.at(-1);
    const scoreFixture = season.fixtures.find(fixture => fixture.id === current.id);
    const previous = review && [...fixtures]
        .filter(fixture => fixture.pairs && Date.parse(fixture.startsAt) < Date.parse(review.startsAt))
        .sort((first, second) => Date.parse(second.startsAt) - Date.parse(first.startsAt))[0];

    return <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4" aria-label="Captain line-ups and scores">
        <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h3 className="font-semibold text-slate-950">Your captain line-ups</h3>
                <p className="mt-0.5 text-sm text-slate-600">{captain.teamName}</p></div>
            {current.editable && <button type="button" className={primary} onClick={() => { setStatus(''); setReview(current); }}>
                {current.pairs ? 'Edit line-up' : 'Set line-up'}
            </button>}
        </div>
        <label className="grid gap-1 text-sm font-medium text-slate-700">Your fixture
            <select className={select} value={current.id} onChange={event => { setChosenId(event.target.value); setStatus(''); }}>
                {fixtures.map(fixture => <option key={fixture.id} value={fixture.id}>{fixtureLabel(fixture)}</option>)}
            </select>
        </label>
        <p className="text-sm text-slate-600">
            {current.pairs ? 'Line-up submitted' : current.editable ? 'Line-up needed' : 'Line-up closed'} · {dateFormat.format(new Date(current.startsAt))} SAST
        </p>
        {status && <p role="status" className="text-sm font-semibold text-emerald-800">{status}</p>}
        {scoreFixture && <TeamLeagueCaptainScoreReport key={`${actorId}:${season.eventId}:${season.revision}:${scoreFixture.id}`}
            client={client} season={season} actorId={actorId} fixture={scoreFixture} ownTeamId={captain.teamId}
            ownPairs={current.pairs} onRefreshSeason={onRefreshSeason} />}
        {review && <CaptainReview client={client} captain={captain} fixture={review} actorId={actorId} previousPairs={previous?.pairs}
            onClose={() => setReview(null)}
            onReload={() => { setReview(null); refresh(value => value + 1); }}
            onSaved={saved => {
                setChosenId(saved.id);
                setCaptain(model => model && { ...model, fixtures: model.fixtures.map(fixture => fixture.id === saved.id
                    ? { ...fixture, pairs: saved.pairs, revision: saved.revision } : fixture) });
                setStatus('Line-up shared with your organiser.');
                setReview(null);
            }} />}
    </section>;
}
