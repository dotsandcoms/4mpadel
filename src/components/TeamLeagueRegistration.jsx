import { useEffect, useId, useRef, useState } from 'react';
import { readMyTeamLeagueRegistration, saveTeamLeagueRegistration } from '../utils/teamLeagueRegistration.js';

const button = 'min-h-11 rounded-xl px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50';
const primary = `${button} bg-slate-950 text-white hover:bg-slate-800`;
const secondary = `${button} border border-slate-200 bg-white text-slate-800 hover:bg-slate-50`;

function requestMessage(request, teams) {
    const team = teams.find(item => item.id === request.teamId)?.name;
    if (request.status === 'pending') return team ? `Your request to join ${team} is awaiting review.` : 'Your team request is awaiting review.';
    if (['approved', 'rostered'].includes(request.status)) return team ? `You’re on ${team}.` : 'You’re on the league roster.';
    if (request.status === 'declined') return team ? `Your request to join ${team} was declined.` : 'Your team request was declined.';
    if (request.status === 'withdrawn') return 'You withdrew your team request.';
    return '';
}

function PlayerRequest({ client, registration, actorId, onChange }) {
    const [request, setRequest] = useState(undefined);
    const [teamId, chooseTeam] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState('');
    const requestTask = useRef(null);
    const latestWrite = useRef(0);
    const teamLabel = useId();
    const eventId = registration.eventId;

    useEffect(() => {
        const controller = new AbortController();
        let loading = false;
        const refresh = async () => {
            if (loading || requestTask.current || document.visibilityState === 'hidden') return;
            loading = true;
            const lastWrite = latestWrite.current;
            try {
                const current = await readMyTeamLeagueRegistration(client, { eventId }, actorId, controller.signal);
                if (!controller.signal.aborted && lastWrite === latestWrite.current) {
                    setRequest(current);
                    setError('');
                }
            } catch {
                if (!controller.signal.aborted && lastWrite === latestWrite.current) setError('Your team request couldn’t be loaded. Try again.');
            } finally {
                loading = false;
            }
        };
        void refresh();
        const timer = window.setInterval(refresh, 60000);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            controller.abort();
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [client, eventId, actorId, attempt]);

    useEffect(() => () => requestTask.current?.abort(), []);

    const save = async action => {
        if (requestTask.current) return;
        const controller = new AbortController();
        requestTask.current = controller;
        latestWrite.current += 1;
        setBusy(action);
        setError('');
        try {
            const next = await saveTeamLeagueRegistration(client, registration, request, actorId, action, teamId, controller.signal);
            if (!controller.signal.aborted) {
                setRequest(next);
                chooseTeam('');
                onChange?.();
            }
        } catch (failure) {
            if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Try reloading your team request.');
        } finally {
            requestTask.current = null;
            if (!controller.signal.aborted) setBusy(null);
        }
    };

    const message = request && requestMessage(request, registration.teams);
    const showOptions = registration.open && request && ['none', 'declined', 'withdrawn'].includes(request.status);

    return <div className="space-y-3">
        {request === undefined && !error && <p role="status" className="text-sm text-slate-600">Checking your team registration…</p>}
        {request === null && <p className="text-sm text-slate-600">You need an approved 4M player profile to request a place.</p>}
        {message && <p role="status" className="text-sm font-medium text-slate-800">{message}</p>}
        {error && <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-red-800">{error}</p>
            <button type="button" className={secondary} onClick={() => { setError(''); setAttempt(value => value + 1); }}>Reload request</button>
        </div>}
        {!error && request?.status === 'pending' && <button type="button" className={secondary}
            disabled={busy !== null} onClick={() => void save('withdraw')}>{busy === 'withdraw' ? 'Withdrawing…' : 'Withdraw request'}</button>}
        {!error && showOptions && <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void save('request'); }}>
            <div className="flex min-w-0 basis-64 grow flex-col gap-1.5 sm:grow-0">
                <label htmlFor={teamLabel} className="text-sm font-semibold text-slate-800">Team</label>
                <select id={teamLabel} className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    value={teamId} onChange={event => chooseTeam(event.target.value)} disabled={busy !== null} required>
                    <option value="">Choose a team</option>
                    {registration.teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
                </select>
            </div>
            <button type="submit" className={primary} disabled={busy !== null || !registration.teams.some(team => team.id === teamId)}>
                {busy === 'request' ? 'Sending…' : 'Request a place'}
            </button>
        </form>}
    </div>;
}

export default function TeamLeagueRegistration({ client, registration, actorId, onSignIn, onChange }) {
    return <section id="league-registration" tabIndex={-1} aria-labelledby="league-registration-title"
        className="scroll-mt-28 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div>
            <h2 id="league-registration-title" className="text-base font-semibold text-slate-950">League registration</h2>
            <p className="mt-1 text-sm text-slate-600">{registration.open
                ? 'Choose a team and send a request to the organiser.' : 'League registration is closed.'}</p>
        </div>
        {actorId ? <PlayerRequest key={`${registration.eventId}:${actorId}`} client={client} registration={registration} actorId={actorId} onChange={onChange} />
            : registration.open && <button type="button" className={primary} onClick={onSignIn}>Sign in to request a place</button>}
    </section>;
}
