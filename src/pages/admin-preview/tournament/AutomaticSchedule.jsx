import React, { useMemo, useState } from 'react';
import { localDay, localStamp, localTime, planAutomaticSchedule } from './utils/tournament/scheduling';
import { canEditCourtAvailability } from './utils/tournament/permissions';

const dateLabel = date => new Date(date + 'T12:00:00').toLocaleDateString('en-ZA', {
    weekday: 'short', day: 'numeric', month: 'short',
});
const booking = slot => dateLabel(localDay(slot.scheduled_start)) + ' · ' + localTime(slot.scheduled_start)
    + '–' + localTime(slot.scheduled_end) + ' · ' + slot.court_name;

export default function AutomaticSchedule({ data, settings, pins, roundPlan, busy, go, save, children }) {
    const [approved, setApproved] = useState(null);
    const preview = useMemo(() => {
        try { return planAutomaticSchedule(data, settings, pins, roundPlan); }
        catch (error) { return { error: error.message }; }
    }, [data, settings, pins, roundPlan]);
    const { plan, count, finish, changes, error } = preview;
    const extra = Object.entries(plan?.extensions || {}).sort(([a], [b]) => a.localeCompare(b));
    const canEdit = canEditCourtAvailability(data.capabilities);
    const canExtend = canEdit && data.supportsCourtExtensions === true;
    const needsHours = extra.length > 0;
    const canSave = !busy && count > 0 && (!needsHours || (canExtend && approved === preview));
    const rebuild = Boolean(data.schedule);
    return <section className="tm-panel tm-stack tm-auto-schedule" aria-label="Automatic scheduling">
        <div aria-live="polite">
            <h3>{rebuild ? 'Auto-fix schedule' : 'Automatic schedule'}</h3>
            {error ? <p role="alert" className="tm-notice">{error}</p>
                : !count ? <p>No upcoming matches to schedule.</p>
                : <p>{count} {count === 1 ? 'match' : 'matches'} · Finish by <strong>{localTime(finish)} SAST</strong> on {dateLabel(localDay(finish))}
                    {!needsHours && ' · Within court hours'}</p>}
        </div>
        {needsHours && <div className="tm-notice">
            <strong>Confirm extra court time</strong>
            {extra.map(([date, end]) => {
                const day = data.playDays.find(row => row.play_date === date);
                const minutes = (localStamp(date, end) - localStamp(date, day.end_time)) / 60000;
                return <p key={date}>{dateLabel(date)} · {day.courts_count} {day.courts_count === 1 ? 'court' : 'courts'} until <strong>{end}</strong> instead of {day.end_time.slice(0, 5)} (+{minutes} min)</p>;
            })}
            {canExtend ? <label className="tm-check">
                <input type="checkbox" disabled={busy} checked={approved === preview}
                    onChange={e => setApproved(e.target.checked ? preview : null)} />
                I’ve confirmed the extra court time with the venue.
            </label> : <p>{canEdit ? 'Update the closing time in Playing days & courts to use this plan.'
                : 'Ask an event manager with court access to confirm these hours.'}</p>}
        </div>}
        {children}
        {count > 0 && <>
            {rebuild && !changes.length ? <p>The existing bookings still fit. Save to bring the draft up to date.</p>
                : <details><summary>{rebuild ? 'Review booking changes' : 'Preview court bookings'} ({changes.length})</summary>
                    <ul className="tm-list">{changes.map(({ id, label, before, after }) => <li className="tm-list-item" key={id}>
                        <div><strong>{label}</strong><br />{before && <small>From {booking(before)}<br /></small>}
                            <small>{before && 'To '}{booking(after)}</small></div>
                    </li>)}</ul>
                </details>}
            <p className="muted">{rebuild && 'Pinned and started matches stay in place. '}Players see changes only after you publish.</p>
        </>}
        <div className="tm-actions">
            {count > 0 && (!needsHours || canExtend) && <button type="button" className="tm-button primary" disabled={!canSave}
                onClick={() => canSave && save(plan)}>{needsHours ? 'Extend hours & save draft'
                    : rebuild ? 'Rebuild schedule draft' : 'Generate private schedule'}</button>}
            {canEdit && <button type="button" className="tm-button" disabled={busy} onClick={() => go('details')}>Edit playing hours & courts</button>}
        </div>
    </section>;
}
