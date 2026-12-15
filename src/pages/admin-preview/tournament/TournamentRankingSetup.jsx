import { useEffect, useId, useRef, useState } from 'react';
import { dayKey } from '../calendarData.js';
import { loadUpcomingRankingSetup } from './rankingSetup.js';

const dateFormat = new Intl.DateTimeFormat('en-ZA', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg',
});

function EventDays({ event }) {
    const first = dayKey(event.start_date);
    const last = dayKey(event.end_date);
    if (!first) return null;
    const dateTime = date => <time dateTime={date}>{dateFormat.format(new Date(date + 'T12:00:00Z'))}</time>;
    return <>{dateTime(first)}{last && last !== first && <> – {dateTime(last)}</>}</>;
}

export default function TournamentRankingSetup({ rankingAccess, onBack, onEditEvent }) {
    const { client, session, scopeId } = rankingAccess;
    const headingId = useId();
    const heading = useRef(null);
    const [revision, setRevision] = useState(0);
    const [received, setReceived] = useState(null);
    const result = received?.revision === revision && received.client === client && received.session === session
        && received.scopeId === scopeId ? received : null;
    const events = result?.events;

    useEffect(() => { heading.current?.focus(); }, []);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        loadUpcomingRankingSetup({ client, session, scopeId, signal }).then(events => {
            if (!signal.aborted) setReceived({ revision, client, session, scopeId, events });
        }).catch(error => {
            if (!signal.aborted) setReceived({ revision, client, session, scopeId,
                error: error?.message || 'Ranking setup could not load.' });
        });
        return () => controller.abort();
    }, [client, session, scopeId, revision]);

    return <section className="tm-panel tm-stack tm-ranking-setup" aria-labelledby={headingId}>
        <div className="tm-between">
            <h2 id={headingId} ref={heading} tabIndex={-1}>Upcoming ranking setup</h2>
            <div className="tm-actions">
                <button type="button" className="tm-button quiet" onClick={onBack}>Back to tournaments</button>
                <button type="button" className="tm-button quiet" disabled={!result} onClick={() => setRevision(value => value + 1)}>
                    {result?.error ? 'Retry setup check' : 'Refresh setup'}
                </button>
            </div>
        </div>
        <p className="muted">Check the tier, category and points for the winner and runner-up of each upcoming or ongoing public 4M tournament. Review all placements after the draw is complete.</p>
        <p role="status" className={events?.length ? 'tm-sr-only' : 'muted'}>{!result ? 'Checking ranking setup…'
            : events?.length === 0 ? 'No ranking setup issues found in upcoming tournaments.'
                : events?.length === 1 ? '1 tournament needs ranking setup.'
                    : events ? `${events.length} tournaments need ranking setup.` : ''}</p>
        {result?.error && <p role="alert" className="tm-notice">{result.error}</p>}
        {events?.map(({ event, issues }) => <section key={event.id} className="tm-stack" aria-labelledby={headingId + '-' + event.id}>
            <div className="tm-between">
                <div className="tm-division-name">
                    <h3 id={headingId + '-' + event.id}>{event.event_name}</h3>
                    <p className="muted"><EventDays event={event} />{event.venue && <> · {event.venue}</>}</p>
                </div>
                {event.sapa_status && event.sapa_status !== 'None' && <span className="tm-status">{event.sapa_status}</span>}
            </div>
            <ul className="tm-list">
                {issues.map(issue => {
                    const label = issue.divisionId ? 'Set ranking points' : 'Add divisions';
                    return <li key={issue.divisionId ?? 'event'} className="tm-list-item">
                        <div>
                            {issue.divisionName && <strong>{issue.divisionName}</strong>}
                            <p className="muted">{issue.message}</p>
                        </div>
                        <button type="button" className="tm-button"
                            aria-label={`${label} for ${issue.divisionName ? issue.divisionName + ' at ' : ''}${event.event_name}`}
                            onClick={() => onEditEvent(event, { section: 'Divisions', divisionId: issue.divisionId })}>
                            {label}
                        </button>
                    </li>;
                })}
            </ul>
        </section>)}
    </section>;
}
