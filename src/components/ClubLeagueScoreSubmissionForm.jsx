import React, { useEffect, useId, useRef, useState } from 'react';
import { clubScoreSets, saveOwnClubScoreSubmission } from '../../mobile/src/lib/club-league-score-submissions.ts';

const primary = 'min-h-11 rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50';

export default function ClubLeagueScoreSubmissionForm({ access, fixture, names, submission, onClose, onReload, onSaved }) {
    const title = useId();
    const dialog = useRef(null);
    const lifetime = useRef(null);
    const saving = useRef(false);
    const [values, setValues] = useState(() => Array.from({ length: 3 }, (_, index) =>
        submission?.sets[index]?.map(String) ?? ['', '']));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [needsReload, setNeedsReload] = useState(false);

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

    return <dialog ref={dialog} aria-labelledby={title}
        className="fixed inset-0 m-auto max-h-[min(90dvh,48rem)] w-[calc(100vw_-_2rem)] max-w-[33rem] overflow-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-950 shadow-xl backdrop:bg-slate-950/45 sm:p-6"
        onCancel={event => { event.preventDefault(); if (!saving.current) onClose(); }}>
        <form onSubmit={submit} className="space-y-4">
            <header>
                <h3 id={title} className="text-lg font-semibold">{submission ? 'Update match score' : 'Submit match score'}</h3>
                <p className="mt-1 break-words text-sm text-slate-700">{names[0]} vs {names[1]}</p>
                <p className="mt-1 text-sm text-slate-600">The organiser will review your score before it appears in Results.</p>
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
            {error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-900">{error}</p>}
            <footer className="flex flex-wrap justify-end gap-2">
                <button type="button" className={secondary} disabled={busy} onClick={onClose}>Cancel</button>
                {needsReload ? <button type="button" className={primary} onClick={onReload}>Reload score</button>
                    : <button type="submit" className={primary} disabled={busy}>{busy ? 'Submitting…' : 'Send to organiser'}</button>}
            </footer>
        </form>
    </dialog>;
}
