import React, { useEffect, useId, useRef, useState } from 'react';
import { canCheckClubLeagueFee, clubLeagueFeeLabel, formatClubLeagueFee } from '../../mobile/src/lib/club-league-fee.ts';
import { useClubLeagueFee } from '../../mobile/src/lib/use-club-league-fee.ts';
import {
    clubRegistrationActions, clubRegistrationStatus, findClubRegistrationPartners, readMyClubRegistration,
    readPublicClubRegistration, saveClubRegistration,
} from '../../mobile/src/lib/club-league-registration.ts';

const primary = 'min-h-11 rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-900 disabled:opacity-50';

export function ClubLeagueEntryFee({ client, eventId, actorId, cancelledOnly = false }) {
    const { fee, error, busy, refresh, submit } = useClubLeagueFee(React, client, eventId, actorId);
    if (cancelledOnly ? !fee?.cancelled : !fee && !error) return null;
    return <section aria-label="Club League entry fee" className="grid gap-3 rounded-xl border border-slate-200 px-3 py-3">
        {fee && <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-950" role="status">
            <p className="font-semibold">{clubLeagueFeeLabel(fee)}</p>
            {!fee.cancelled && <p className="tabular-nums">{formatClubLeagueFee(fee.amountCents)}</p>}
        </div>}
        {(fee?.status === 'review' || fee?.refundStatus === 'needs_review') && <p className="text-sm text-slate-700">Contact the organiser to check {fee.cancelled ? 'your refund' : 'your payment'}.</p>}
        {error ? <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-red-800">{error}</p>
            <button type="button" className={secondary} onClick={refresh}>Reload payment</button>
        </div> : <div className="flex flex-wrap gap-2">
            {!cancelledOnly && fee?.canPay && !fee.cancelled && <button type="button" className={primary} disabled={Boolean(busy)}
                onClick={() => void submit('start', 'web', url => window.location.assign(url))}>
                {busy === 'start' ? 'Opening Paystack…' : fee.status === 'due' ? 'Pay entry fee' : 'Resume checkout'}
            </button>}
            {canCheckClubLeagueFee(fee) && <button type="button" className={secondary} disabled={Boolean(busy)}
                onClick={() => void submit('verify', 'web')}>
                {busy === 'verify' ? 'Checking…' : 'Check payment'}
            </button>}
        </div>}
    </section>;
}

function PartnerPicker({ client, registration, actorId, selected, select, disabled }) {
    const [query, setQuery] = useState('');
    const [result, setResult] = useState(null);
    const searchLabel = useId();
    const term = query.trim();
    useEffect(() => {
        if (term.length < 2 || selected) return;
        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            try {
                const players = await findClubRegistrationPartners(client, registration, actorId, term, controller.signal);
                if (!controller.signal.aborted) setResult({ term, players });
            } catch {
                if (!controller.signal.aborted) setResult({ term, failed: true });
            }
        }, 250);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [client, registration, actorId, term, selected]);
    const current = result?.term === term ? result : null;
    if (selected) return <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
        <p>Partner <strong className="ml-1 text-slate-950">{selected.name}</strong>
            {selected.sharedName && <span className="ml-2 text-slate-600">4M player {selected.id}</span>}</p>
        <button type="button" className={secondary} disabled={disabled} onClick={() => { setQuery(''); setResult(null); select(null); }}>
            Change partner
        </button>
    </div>;
    return <div className="grid gap-2">
        <label htmlFor={searchLabel} className="text-sm font-medium text-slate-800">Partner name</label>
        <input id={searchLabel} type="search" autoComplete="off" maxLength={80} value={query} disabled={disabled}
            onChange={event => setQuery(event.target.value)}
            className="min-h-11 min-w-0 rounded-xl border border-slate-300 px-3 text-sm" />
        {term.length >= 2 && (!current ? <p role="status" className="text-sm text-slate-600">Searching…</p>
            : current.failed ? <p role="alert" className="text-sm text-red-800">Partner search could not be loaded. Try another search.</p>
                : current.players.length === 0 ? <p role="status" className="text-sm text-slate-600">No available players match that name.</p>
                    : <ul aria-label="Matching players" className="max-h-60 divide-y divide-slate-100 overflow-auto rounded-xl border border-slate-200">
                        {current.players.map(person => {
                            const sharedName = current.players.some(other => other.id !== person.id && other.name.toLowerCase() === person.name.toLowerCase());
                            return <li key={person.id}>
                                <button type="button" className="min-h-11 w-full px-3 py-2 text-left text-sm font-medium hover:bg-slate-50"
                                    disabled={disabled} onClick={() => select({ ...person, sharedName })}>
                                    {person.name}{sharedName && <span className="block text-slate-600">4M player {person.id}</span>}
                                </button>
                            </li>;
                        })}
                    </ul>)}
    </div>;
}

function RequestActions({ client, registration, actorId, onRefresh, onChange }) {
    const [receipt, setReceipt] = useState(undefined);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [version, setVersion] = useState(0);
    const [searching, setSearching] = useState(false);
    const [partner, setPartner] = useState(null);
    const operation = useRef(null);
    const read = useRef(null);

    useEffect(() => {
        if (busy) return;
        const controller = new AbortController();
        read.current = controller;
        let pending = false;
        async function refresh() {
            if (pending || document.visibilityState === 'hidden' || operation.current) return;
            pending = true;
            try {
                const data = await readMyClubRegistration(client, registration.eventId, actorId, controller.signal);
                if (controller.signal.aborted) return;
                if (data && data.round !== registration.round) {
                    setReceipt(undefined);
                    setError('The round changed. Reload Club League registration.');
                    return;
                }
                setReceipt(data);
            } catch {
                if (!controller.signal.aborted) {
                    setReceipt(undefined);
                    setError('Your Club League request could not be loaded.');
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
    }, [client, registration.eventId, registration.round, actorId, version, busy]);
    useEffect(() => () => operation.current?.abort(), []);

    const available = error ? [] : clubRegistrationActions(receipt, registration);
    const message = clubRegistrationStatus(receipt, registration);
    const entry = receipt?.request;
    const executing = Boolean(busy);

    function refresh() {
        setReceipt(undefined);
        setError('');
        setPartner(null);
        setSearching(false);
        setVersion(value => value + 1);
        onRefresh();
    }

    async function save(action, partnerId = null) {
        if (!available.includes(action) || operation.current) return;
        read.current?.abort();
        const controller = new AbortController();
        operation.current = controller;
        setBusy(action);
        try {
            const saved = await saveClubRegistration(client, registration, receipt, actorId, action, partnerId, controller.signal);
            if (controller.signal.aborted) return;
            setReceipt(saved);
            setSearching(false);
            setPartner(null);
            onChange?.();
        } catch (failure) {
            if (!controller.signal.aborted) setError(failure.message);
        } finally {
            if (operation.current === controller) operation.current = null;
            if (!controller.signal.aborted) setBusy('');
        }
    }

    return <div className="grid gap-3">
        {receipt === undefined && !error && <p role="status" className="text-sm text-slate-600">Checking your entry…</p>}
        {receipt === null && <p className="text-sm text-slate-600">You need an approved 4M player profile to request a place.</p>}
        {message && <div role="status" className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-800">
            <p className="font-semibold">{message}</p>
            {entry && <p className="mt-1">{entry.players.map(person => person.name).join(' / ')}</p>}
        </div>}
        {error && <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-red-800">{error}</p>
            <button type="button" className={secondary} onClick={refresh}>Reload request</button>
        </div>}
        {available.includes('request') && (registration.entrySize === 1
            ? <div><button type="button" className={primary} disabled={executing} onClick={() => void save('request')}>
                {busy ? 'Sending…' : 'Request a singles place'}
            </button></div>
            : searching ? <>
                <PartnerPicker client={client} registration={registration} actorId={actorId} selected={partner} select={setPartner} disabled={executing} />
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={secondary} disabled={executing} onClick={() => { setPartner(null); setSearching(false); }}>Back</button>
                    <button type="button" className={primary} disabled={!partner || executing} onClick={() => void save('request', partner.id)}>
                        {busy ? 'Sending…' : 'Send partner invitation'}
                    </button>
                </div>
            </> : <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={executing} onClick={() => setSearching(true)}>Find and invite partner</button>
                <button type="button" className={secondary} disabled={executing} onClick={() => void save('request')}>
                    {busy ? 'Sending…' : 'Request a partner'}
                </button>
            </div>)}
        {available.includes('accept') && <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={executing} onClick={() => void save('accept')}>Accept invitation</button>
            <button type="button" className={secondary} disabled={executing} onClick={() => void save('decline')}>Decline invitation</button>
        </div>}
        {available.includes('withdraw') && <div><button type="button" className={secondary} disabled={executing}
            onClick={() => void save('withdraw')}>{busy ? 'Withdrawing…' : 'Withdraw request'}</button></div>}
    </div>;
}

export default function ClubLeagueRegistration({ client, eventId, actorId, onSignIn, onChange }) {
    const [read, setRead] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const refresh = () => setAttempt(value => value + 1);
    useEffect(() => {
        const controller = new AbortController();
        let pending = false;
        async function load() {
            if (pending || document.visibilityState === 'hidden') return;
            pending = true;
            try {
                const registration = await readPublicClubRegistration(client, eventId, controller.signal);
                if (!controller.signal.aborted) setRead({ eventId, registration });
            } catch {
                if (!controller.signal.aborted) setRead({ eventId, failed: true });
            } finally {
                pending = false;
            }
        }
        void load();
        const timer = window.setInterval(load, 60000);
        document.addEventListener('visibilitychange', load);
        return () => {
            controller.abort();
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', load);
        };
    }, [client, eventId, attempt]);

    const current = read?.eventId === eventId ? read : null;
    const registration = current?.registration;
    return <section id="league-registration" tabIndex={-1} aria-labelledby="club-league-registration-title"
        className="scroll-mt-28 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <header>
            <h2 id="club-league-registration-title" className="text-base font-semibold text-slate-950">Club League registration</h2>
            {registration && <p className="mt-1 text-sm text-slate-600">
                Round {registration.round} · {registration.entrySize === 2 ? 'Doubles' : 'Singles'} · {registration.open ? 'Entries open' : 'Entries closed'}
            </p>}
        </header>
        {!current ? <p role="status" className="text-sm text-slate-600">Checking registration…</p>
            : current.failed ? <div className="flex flex-wrap items-center gap-3">
                <p role="alert" className="text-sm text-red-800">Club League registration could not be loaded.</p>
                <button type="button" className={secondary} onClick={refresh}>Try again</button>
            </div> : !registration ? <p className="text-sm text-slate-700">Contact the organiser about entries.</p>
                : actorId ? <RequestActions key={`${eventId}:${actorId}:${registration.round}`} client={client} registration={registration}
                    actorId={actorId} onRefresh={refresh} onChange={onChange} />
                    : <button type="button" className={primary} onClick={onSignIn}>
                        {registration.open ? 'Sign in to request a place' : 'Sign in to check your entry'}
                    </button>}
        {current && !current.failed && actorId && <ClubLeagueEntryFee key={`${eventId}:${actorId}`}
            client={client} eventId={eventId} actorId={actorId} />}
    </section>;
}
