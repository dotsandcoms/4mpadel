import React, { useEffect, useId, useRef, useState } from 'react';
import {
    ClubTimeProposalDateError, clubProposalFields, clubProposalStart, clubProposalTime, clubTimeProposalStatus, readClubTimeProposals, saveClubTimeProposal,
} from '../../mobile/src/lib/club-league-time-proposals.ts';

const primary = 'min-h-11 rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50';

export function useClubLeagueTimeProposals(access, enabled) {
    const client = access?.client;
    const eventId = access?.eventId;
    const actorId = access?.actorId;
    const round = access?.round;
    const seasonRevision = access?.seasonRevision;
    const [proposals, setProposals] = useState(null);
    const [error, setError] = useState(null);
    const [review, setReview] = useState(null);
    const [reload, setReload] = useState(0);

    useEffect(() => {
        if (!client || !enabled || review) return;
        const controller = new AbortController();
        let pending = false;
        async function refresh() {
            if (pending || document.visibilityState === 'hidden') return;
            pending = true;
            try {
                const data = await readClubTimeProposals(client, eventId, actorId, controller.signal);
                if (!controller.signal.aborted) {
                    setProposals(data?.round === round && data.seasonRevision === seasonRevision ? data : null);
                    setError(data?.round === round && data.seasonRevision !== seasonRevision ? 'stale' : null);
                }
            } catch {
                if (!controller.signal.aborted) {
                    setProposals(null);
                    setError('read');
                }
            } finally {
                pending = false;
            }
        }
        void refresh();
        const timer = window.setInterval(refresh, 60000);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            controller.abort();
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [client, eventId, actorId, round, seasonRevision, enabled, review, reload]);

    return {
        rows: new Map(proposals?.fixtures.map(row => [row.fixtureId, row])),
        review,
        error,
        setReview,
        refresh() {
            setProposals(null);
            setError(null);
            setReview(null);
            setReload(value => value + 1);
        },
        saved(receipt) {
            setProposals(data => data && { ...data, fixtures: data.fixtures.map(row => row.fixtureId === receipt.proposal.fixtureId
                ? { ...row, revision: receipt.proposal.revision, proposal: receipt.proposal } : row) });
            setReview(null);
        },
    };
}

export function ClubLeagueTimeProposalSummary({ proposal }) {
    return <p className="mt-2 text-sm text-slate-700" role="status">
        <span className="font-semibold text-slate-900">{clubTimeProposalStatus(proposal)}</span>
        <span className="block">{clubProposalTime(proposal.startsAt)}</span>
    </p>;
}

export function ClubLeagueTimeProposalDialog({ access, fixture, names, row, onClose, onReload, onSaved }) {
    const title = useId();
    const dialog = useRef(null);
    const lifetime = useRef(null);
    const saving = useRef(false);
    const { proposal } = row;
    const canAgree = proposal?.status === 'pending' && !proposal.fromMySide;
    const [editing, setEditing] = useState(!canAgree);
    const [values, setValues] = useState(() => clubProposalFields(proposal?.startsAt ?? fixture.startsAt ?? ''));
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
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

    function change(field, value) {
        setValues(current => ({ ...current, [field]: value }));
        setProblem('');
    }

    async function submit(event) {
        event.preventDefault();
        if (saving.current || needsReload || (!editing && !canAgree)) return;
        const startsAt = editing ? clubProposalStart(values.date, values.time) : null;
        if (editing && !startsAt) {
            setProblem('Enter a valid SAST match date and time.');
            return;
        }
        const signal = lifetime.current.signal;
        saving.current = true;
        setBusy(true);
        setProblem('');
        try {
            const receipt = await saveClubTimeProposal(access.client, access.eventId, access.actorId, access.round,
                access.seasonRevision, fixture.id, row.revision, editing ? 'propose' : 'agree', startsAt, signal);
            if (!editing && Date.parse(receipt.proposal.startsAt) !== Date.parse(proposal.startsAt)) {
                throw new Error('Reload the match time to verify your opponents’ proposed time.');
            }
            if (!signal.aborted) onSaved(receipt);
        } catch (error) {
            if (!signal.aborted) {
                setProblem(error.message);
                setNeedsReload(!(error instanceof ClubTimeProposalDateError));
            }
        } finally {
            saving.current = false;
            if (!signal.aborted) setBusy(false);
        }
    }

    const close = needsReload ? onReload : onClose;
    return <dialog ref={dialog} aria-labelledby={title}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100vw_-_2rem)] max-w-[30rem] overflow-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-950 shadow-xl backdrop:bg-slate-950/45 sm:p-6"
        onCancel={event => { event.preventDefault(); if (!saving.current) close(); }}>
        <form onSubmit={submit} className="space-y-4">
            <header>
                <h3 id={title} className="text-lg font-semibold">{editing ? 'Suggest a match time' : 'Review proposed match time'}</h3>
                <p className="mt-1 break-words text-sm text-slate-700">{names[0]} vs {names[1]}</p>
            </header>
            {editing ? <fieldset disabled={busy || needsReload} className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="grid min-w-0 gap-1 text-sm font-medium">Match date
                    <input type="date" required value={values.date} onChange={event => change('date', event.target.value)}
                        className="min-h-11 min-w-0 w-full rounded-lg border border-slate-300 px-3 font-normal" />
                </label>
                <label className="grid min-w-0 gap-1 text-sm font-medium">Start time (SAST)
                    <input type="time" required value={values.time} onChange={event => change('time', event.target.value)}
                        className="min-h-11 min-w-0 w-full rounded-lg border border-slate-300 px-3 font-normal" />
                </label>
            </fieldset> : <p className="rounded-xl bg-slate-50 px-4 py-3 text-sm font-semibold">{clubProposalTime(proposal.startsAt)}</p>}
            <p className="text-sm text-slate-700">The organiser confirms the court booking.</p>
            {problem && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-900">{problem}</p>}
            <footer className="flex flex-wrap justify-end gap-2">
                <button type="button" className={secondary} disabled={busy} onClick={close}>Cancel</button>
                {needsReload ? <button type="button" className={primary} onClick={onReload}>Reload match time</button> : <>
                    {!editing && <button type="button" className={secondary} disabled={busy} onClick={() => setEditing(true)}>Suggest another time</button>}
                    <button type="submit" className={primary} disabled={busy}>
                        {busy ? 'Saving…' : editing ? 'Send proposed time' : 'Agree to this time'}
                    </button>
                </>}
            </footer>
        </form>
    </dialog>;
}
