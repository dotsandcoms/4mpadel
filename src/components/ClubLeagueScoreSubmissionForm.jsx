import React, { useEffect, useId, useRef, useState } from 'react';
import { clubScoreSets, confirmClubScoreSubmission, saveOwnClubScoreSubmission } from '../../mobile/src/lib/club-league-score-submissions.ts';

const primary = 'min-h-11 rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50';
const dialogStyle = 'fixed inset-0 m-auto max-h-[min(90dvh,48rem)] w-[calc(100vw_-_2rem)] max-w-[33rem] overflow-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-950 shadow-xl backdrop:bg-slate-950/45 sm:p-6';
const errorStyle = 'rounded-xl bg-red-50 px-3 py-2 text-sm text-red-900';

function useScoreDialog() {
    const dialog = useRef(null);
    const lifetime = useRef(null);
    useEffect(() => {
        const current = dialog.current;
        const trigger = document.activeElement;
        const controller = new AbortController();
        lifetime.current = controller;
        current.showModal();
        return () => {
            controller.abort();
            current.close();
            if (trigger?.isConnected) trigger.focus();
        };
    }, []);
    return { dialog, lifetime };
}

export default function ClubLeagueScoreSubmissionForm({ access, fixture, names, submission, onClose, onReload, onSaved }) {
    const title = useId();
    const { dialog, lifetime } = useScoreDialog();
    const saving = useRef(false);
    const [values, setValues] = useState(() => Array.from({ length: 3 }, (_, index) =>
        submission?.sets[index]?.map(String) ?? ['', '']));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [needsReload, setNeedsReload] = useState(false);

    async function submit(event) {
        event.preventDefault();
        if (saving.current || needsReload) return;
        let sets;
        try { sets = clubScoreSets(values); }
        catch (problem) { setError(problem.message); return; }
        const signal = lifetime.current.signal;
        saving.current = true;
        setBusy(true);
        setError('');
        try {
            const saved = await saveOwnClubScoreSubmission(access.client, access.eventId, access.actorId,
                fixture.id, submission?.revision ?? 0, sets, signal);
            if (!signal.aborted) onSaved(saved);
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

    function updateScore(setIndex, side, value) {
        if (!/^\d{0,5}$/.test(value)) return;
        setValues(current => current.map((set, index) => index === setIndex
            ? set.map((score, position) => position === side ? value : score) : set));
        setError('');
    }

    return <dialog ref={dialog} aria-labelledby={title} className={dialogStyle}
        onCancel={event => { event.preventDefault(); if (!saving.current) onClose(); }}>
        <form onSubmit={submit} className="space-y-4">
            <header>
                <h3 id={title} className="text-lg font-semibold">{submission ? 'Update match score' : 'Submit match score'}</h3>
                <p className="mt-1 break-words text-sm text-slate-700">{names[0]} vs {names[1]}</p>
                <p className="mt-1 text-sm text-slate-600">Your score appears in Results after it is confirmed.</p>
            </header>
            {values.map((set, index) => <fieldset key={index} className="min-w-0 rounded-xl border border-slate-200 px-3 pb-3" disabled={busy || needsReload}>
                <legend className="px-1 text-sm font-semibold">Set {index + 1}{index === 2 ? ' if played' : ''}</legend>
                <div className="grid grid-cols-2 gap-3">
                    {names.map((name, side) => <label key={side} className="grid content-end gap-1 text-sm [overflow-wrap:anywhere]">
                        <span>{side === 0 ? 'Home' : 'Away'} · {name}</span>
                        <input type="text" inputMode="numeric" autoComplete="off" maxLength={5} value={set[side]}
                            aria-label={`Set ${index + 1}, ${side === 0 ? 'home' : 'away'} score for ${name}`}
                            className="min-h-11 w-full rounded-lg border border-slate-300 px-3 tabular-nums"
                            onChange={event => updateScore(index, side, event.target.value)} />
                    </label>)}
                </div>
            </fieldset>)}
            {error && <p role="alert" className={errorStyle}>{error}</p>}
            <footer className="flex flex-wrap justify-end gap-2">
                <button type="button" className={secondary} disabled={busy} onClick={onClose}>Cancel</button>
                {needsReload ? <button type="button" className={primary} onClick={onReload}>Reload score</button>
                    : <button type="submit" className={primary} disabled={busy}>{busy ? 'Submitting…' : 'Send score'}</button>}
            </footer>
        </form>
    </dialog>;
}

export function ClubLeagueOpponentScoreDialog({ access, fixture, names, proposals, onClose, onReload, onConfirmed }) {
    const title = useId();
    const { dialog, lifetime } = useScoreDialog();
    const saving = useRef(false);
    const [selectedId, setSelectedId] = useState(() => proposals.length === 1 ? proposals[0].id : '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const proposal = proposals.find(item => item.id === selectedId && item.fixtureId === fixture.id);

    async function submit(event) {
        event.preventDefault();
        if (!proposal || saving.current || error) return;
        const signal = lifetime.current.signal;
        saving.current = true;
        setBusy(true);
        try {
            const receipt = await confirmClubScoreSubmission(access.client, access.eventId, access.actorId, access.round, proposal, signal);
            if (!signal.aborted) onConfirmed(receipt);
        } catch (problem) {
            if (!signal.aborted) setError(problem.message);
        } finally {
            saving.current = false;
            if (!signal.aborted) setBusy(false);
        }
    }

    const close = error ? onReload : onClose;
    return <dialog ref={dialog} aria-labelledby={title} className={dialogStyle}
        onCancel={event => { event.preventDefault(); if (!saving.current) close(); }}>
        <form onSubmit={submit} className="space-y-4">
            <header>
                <h3 id={title} className="text-lg font-semibold">Review reported score</h3>
                <p className="mt-1 break-words text-sm text-slate-700">{names[0]} vs {names[1]}</p>
            </header>
            {proposals.length > 1 && <fieldset className="grid min-w-0 gap-2" disabled={busy || Boolean(error)}>
                <legend className="mb-2 text-sm font-semibold">Choose the score to confirm</legend>
                {proposals.map((item, index) => <label key={item.id}
                    className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-300 px-3 py-2 text-sm">
                    <input type="radio" name="reported-score" value={item.id} checked={item.id === selectedId}
                        onChange={() => setSelectedId(item.id)} />
                    <span>Report {index + 1} · {item.sets.map(set => set.join('–')).join(' · ')}</span>
                </label>)}
            </fieldset>}
            {proposal && <table aria-label="Reported sets" className="w-full table-fixed text-left text-sm tabular-nums text-slate-950">
                <thead><tr className="border-b border-slate-200">
                    <th scope="col" className="w-12 px-1 pb-2 text-slate-950">Set</th>
                    {names.map((name, side) => <th key={side} scope="col" className="px-2 pb-2 align-bottom text-slate-950 [overflow-wrap:anywhere]">
                        <span className="block font-medium text-slate-600">{side === 0 ? 'Home' : 'Away'}</span>{' '}{name}
                    </th>)}
                </tr></thead>
                <tbody className="divide-y divide-slate-200">{proposal.sets.map(([home, away], index) =>
                    <tr key={index}><th scope="row" className="px-1 py-2 font-medium text-slate-950">{index + 1}</th>
                        <td className="px-2 py-2 text-slate-950">{home}</td><td className="px-2 py-2 text-slate-950">{away}</td></tr>)}</tbody>
            </table>}
            <p className="text-sm text-slate-700">Confirming publishes this score in Results and updates the standings.
                To send a correction, close this review and submit your score.</p>
            {error && <p role="alert" className={errorStyle}>{error}</p>}
            <footer className="flex flex-wrap justify-end gap-2">
                <button type="button" className={secondary} disabled={busy} onClick={close}>Cancel</button>
                {error ? <button type="button" className={primary} onClick={onReload}>Reload scores</button>
                    : <button type="submit" className={primary} disabled={!proposal || busy}>{busy ? 'Confirming…' : 'Confirm and publish score'}</button>}
            </footer>
        </form>
    </dialog>;
}
