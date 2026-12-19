import { courtNames, venueDays } from '../../../utils/timedRoundRobin.js';
import { isTimedRoundRobin, TIMED_GAMES } from '../../../utils/matchFormat.js';
import { useAdminMobile } from '../useAdminMobile';
import SearchableDropdown from '../../../components/SearchableDropdown';
import React, { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, LockKeyhole, MessageSquare, Send, CalendarX, Maximize2, Minimize2 } from 'lucide-react';
import { canMoveBooking, canShiftPublishedBookings, generateTournamentSchedule, matchMinutes, publishedBookingEvidence, reviewBookingShift, tournamentFixtures, tournamentPlanningRounds, tournamentRestMinutes, scheduleIssues, localDay, localTime, localStamp } from './utils/tournament/scheduling';
import { DrawPublication, useDrawPublications } from '../DrawPublication.jsx';
import { RESOLVED, defaultSettings, tournamentWorkflow } from './utils/tournament/workflow';
import { tournamentDivisionColors as divisionColorMap, divisionTextColor } from './utils/tournament/colors';
import { canEditCourtAvailability } from './utils/tournament/permissions';
import RoundPlanning from './RoundPlanning.jsx';
import './Schedule.css';

const dateLabel = date => new Date(`${date}T12:00:00`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
function savedScheduleSettings(data) {
    const saved = data.schedule?.settings;
    const active = data.draws.filter(draw => draw.status !== 'archived');
    const timed = !saved && active.length === 1 && isTimedRoundRobin(active[0]);
    // The timetable stores its own settings. An omitted finals time there records automatic scheduling.
    return { ...defaultSettings(data.divisions), ...data.settings, ...saved,
        ...(timed && { stageDurations: { group: TIMED_GAMES.minutes },
            backToBackGroups: canEditCourtAvailability(data.capabilities) }),
        finalsTime: (saved ? saved.finalsTime : data.settings?.finalsTime) ?? '' };
}
function mergeRoundPlan(rounds, plan) {
    const available = new Map(rounds.map(round => [round.key, { ...round, playDate: '', earliestTime: '' }]));
    const ordered = [];
    for (const choice of plan) {
        const round = available.get(choice.key);
        if (!round) continue;
        ordered.push({ ...round, ...choice });
        available.delete(choice.key);
    }
    return [...ordered, ...available.values()];
}
const roundChoices = rounds => rounds.map(({ key, playDate, earliestTime }) => ({ key, playDate, earliestTime }));
const scheduleMatchesSource = data => data.schedule.source_fingerprint === data.sourceFingerprint;
const eventAllowsPublication = data => data.hostSchedule ? data.event.is_visible === true : data.event.is_visible !== false;
// Only an explicit, valid finish receipt closes schedule editing. A past date
// or a resolved match alone does not mean the organiser has finished the event.
const isFinished = data => typeof data?.tournamentFinish?.finishedAt === 'string'
    && Number.isFinite(Date.parse(data.tournamentFinish.finishedAt));
const canReviewPublication = data => !isFinished(data) && data?.schedule?.status === 'draft' && Number.isSafeInteger(data.schedule.revision)
    && data.schedule.revision > 0 && Boolean(data.sourceFingerprint) && scheduleMatchesSource(data)
    && data.capabilities?.includes('schedule') && eventAllowsPublication(data) && tournamentWorkflow(data).ready;
const matchesPublicationReview = (data, review) => canReviewPublication(data)
    && String(data.event.id) === review.eventId && data.organisationId === review.organisationId
    && data.schedule.revision === review.revision && data.sourceFingerprint === review.sourceFingerprint
    && data.settingsRevision === review.settingsRevision;
const canReviewShift = (data, fixtures) => !isFinished(data) && Number.isInteger(data?.schedule?.revision) && data.schedule.revision > 0
    && data.capabilities?.includes('schedule') && Boolean(data.sourceFingerprint)
    && (scheduleMatchesSource(data) || data.schedule.status === 'published' && tournamentWorkflow(data).ready
        && canShiftPublishedBookings(fixtures, data.schedule.assignments));
const matchesShiftReview = (data, fixtures, review) => canReviewShift(data, fixtures)
    && String(data.event?.id) === String(review.eventId) && data.schedule.revision === review.revision
    && data.organisationId === review.organisationId && data.settingsRevision === review.settingsRevision
    && data.sourceFingerprint === review.fingerprint && data.schedule.source_fingerprint === review.savedFingerprint
    && data.schedule.status === review.savedStatus
    && data.playDays?.some(day => day.is_active && day.play_date === review.scope.playDate);
const bookingReview = (data, scope, moves) => ({
    scope, moves, eventId: data.event.id, organisationId: data.organisationId, settingsRevision: data.settingsRevision,
    revision: data.schedule.revision, fingerprint: data.sourceFingerprint,
    savedFingerprint: data.schedule.source_fingerprint, savedStatus: data.schedule.status,
});

function validateAgainstCurrentTimetable(data, fixtures, assignments) {
    if (!scheduleMatchesSource(data)) {
        const [issue] = scheduleIssues({ fixtures, assignments, playDays: data.playDays, settings: data.settings });
        if (issue) throw new Error(issue);
    }
}

function planBookingShift(data, fixtures, scope) {
    const settings = savedScheduleSettings(data);
    const plan = reviewBookingShift({ ...scope, fixtures, settings, assignments: data.schedule.assignments, playDays: data.playDays });
    validateAgainstCurrentTimetable(data, fixtures, plan.assignments);
    return { ...plan, settings };
}

function planBookingMove({ fixtures, assignments, playDays, settings }, { id, playDate, court, time, divisionId }) {
    const match = fixtures.find(f => f.id === id);
    const existing = assignments[id];
    if (!existing || !canMoveBooking(match) || (divisionId != null && String(match.division_id) !== String(divisionId))) {
        throw new Error('This booking is no longer available to move.');
    }
    const start = localStamp(playDate, time);
    const target = playDays.find(d => d.is_active && d.play_date === playDate);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !Number.isFinite(start) || !courtNames(target).includes(court)) {
        throw new Error('Choose an available playing day, court and start time.');
    }
    const duration = Date.parse(existing.scheduled_end) - Date.parse(existing.scheduled_start);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Refresh the schedule to check this booking’s duration.');
    if (court === existing.court_name && start === Date.parse(existing.scheduled_start)) return null;
    const moved = { ...existing, court_name: court, scheduled_start: new Date(start).toISOString(), scheduled_end: new Date(start + duration).toISOString(), pinned: true };
    const next = { ...assignments, [id]: moved };
    const [issue] = scheduleIssues({ fixtures, assignments: next, playDays, settings });
    if (issue) throw new Error(issue);
    return { assignments: next, moves: [{ id, label: match.label, before: existing, after: moved }], settings };
}

function planReviewedBookingMove(data, fixtures, scope) {
    const plan = planBookingMove({ fixtures, assignments: data.schedule.assignments, playDays: data.playDays,
        settings: savedScheduleSettings(data) }, scope);
    if (plan) validateAgainstCurrentTimetable(data, fixtures, plan.assignments);
    return plan;
}

function PublishedBookingDialog({ review, current, busy, onClose, onConfirm }) {
    const dialog = useRef(null);
    const id = useId();
    useEffect(() => {
        const node = dialog.current;
        const previous = document.activeElement;
        node.showModal();
        return () => { node.close(); previous?.isConnected && previous.focus(); };
    }, []);
    const removing = review.booking === null;
    const slot = removing ? review.evidence.booking : review.booking;
    return <dialog ref={dialog} className="tm-dialog" aria-labelledby={id} onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
    }}>
        <form className="tm-stack" onSubmit={event => {
            event.preventDefault();
            if (current && !busy) onConfirm();
        }}>
            <h3 id={id}>{removing ? 'Remove published booking?' : 'Review new court booking'}</h3>
            <p><strong>{review.label}</strong><br />{slot.court_name} · {dateLabel(localDay(slot.scheduled_start))} · {localTime(slot.scheduled_start)}–{localTime(slot.scheduled_end)} SAST</p>
            <p>{removing ? 'The match stays in the draw. Its time and court will be marked as pending.'
                : 'The new court and time will be published immediately.'} Players with schedule alerts enabled receive an update.</p>
            {!current && <p role="alert" className="tm-notice">The timetable changed. Close this review and select the match again.</p>}
            <div className="tm-actions">
                <button type="button" className="tm-button quiet" autoFocus disabled={busy} onClick={onClose}>Cancel</button>
                <button className={removing ? 'ap-danger-button' : 'tm-button primary'} disabled={busy || !current}>
                    {busy ? 'Saving…' : removing ? 'Remove booking' : 'Publish new booking'}
                </button>
            </div>
        </form>
    </dialog>;
}

function MoveBookingDialog({ review, current, busy, onClose, onSave }) {
    const dialog = useRef(null);
    const title = useId();
    const description = useId();
    useEffect(() => {
        const node = dialog.current;
        const trigger = document.activeElement;
        node.showModal();
        return () => { node.close(); if (trigger?.isConnected) trigger.focus(); };
    }, []);
    const [{ label, before, after }] = review.moves;
    const bookingTime = booking => `${booking.court_name} · ${dateLabel(localDay(booking.scheduled_start))} · ${localTime(booking.scheduled_start)}–${localTime(booking.scheduled_end)} SAST`;
    return <dialog ref={dialog} className="tm-dialog" aria-labelledby={title} aria-describedby={description} onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
    }}>
        <form className="tm-stack" onSubmit={event => { event.preventDefault(); if (current && !busy) onSave(); }}>
            <h3 id={title}>Review booking move</h3>
            <p id={description}><strong>{label}</strong><br />From {bookingTime(before)}<br />To {bookingTime(after)}</p>
            <p>The public timetable changes when you publish the draft.</p>
            {!current && <p role="alert" className="tm-notice">The timetable changed. Review this move against the current timetable.</p>}
            <div className="tm-actions">
                <button type="button" className="tm-button" autoFocus disabled={busy} onClick={onClose}>Cancel</button>
                <button className="tm-button primary" disabled={busy || !current}>{busy ? 'Saving…' : 'Save move as draft'}</button>
            </div>
        </form>
    </dialog>;
}

function PublishScheduleDialog({ review, current, busy, trigger, onClose, onPublish }) {
    const dialog = useRef(null);
    const title = useId();
    const summary = useId();
    useEffect(() => {
        const node = dialog.current;
        node.showModal();
        return () => { node.close(); if (trigger?.isConnected) trigger.focus(); };
    }, [trigger]);
    return <dialog ref={dialog} className="tm-dialog" aria-labelledby={title} aria-describedby={summary} onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
    }}>
        <form className="tm-stack" onSubmit={event => {
            event.preventDefault();
            if (!busy && current) onPublish();
        }}>
            <h3 id={title}>Review schedule publication</h3>
            <div id={summary}>
                <p><strong>{review.bookingCount} {review.bookingCount === 1 ? 'booking' : 'bookings'}</strong> across {review.dayCount} {review.dayCount === 1 ? 'playing day' : 'playing days'}.</p>
                <p>This makes the full timetable for {review.eventName} visible on the public court calendar.</p>
            </div>
            {!current && <p role="alert" className="tm-notice">The timetable changed. Close this review and check the current draft.</p>}
            <div className="tm-actions">
                <button type="button" className="tm-button" autoFocus disabled={busy} onClick={onClose}>Keep private</button>
                <button className="tm-button primary" disabled={busy || !current}>{busy ? 'Publishing…' : 'Publish timetable'}</button>
            </div>
        </form>
    </dialog>;
}

function ShiftBookingsDialog({ data, fixtures, day, divisionId, busy, onClose, onSave }) {
    const dialog = useRef(null);
    const heading = useRef(null);
    const title = useId();
    const [form, setForm] = useState({ court: '', from: String(day.start_time).slice(0, 5), minutes: '' });
    const [review, setReview] = useState(null);
    const [error, setError] = useState('');
    const current = review ? matchesShiftReview(data, fixtures, review) : canReviewShift(data, fixtures);
    useEffect(() => {
        const node = dialog.current;
        const trigger = document.activeElement;
        node.showModal();
        return () => { node.close(); if (trigger?.isConnected) trigger.focus(); };
    }, []);
    useEffect(() => { heading.current?.focus(); }, [review]);
    const change = event => {
        const { name, value } = event.target;
        setForm(current => ({ ...current, [name]: value }));
        setError('');
    };
    const submit = event => {
        event.preventDefault();
        if (busy || !current) return;
        if (review) return onSave(review);
        const scope = { ...form, playDate: day.play_date, divisionId };
        try {
            const { moves } = planBookingShift(data, fixtures, scope);
            setReview(bookingReview(data, scope, moves));
        } catch (issue) { setError(issue.message); }
    };
    const division = data.divisions.find(row => String(row.id) === String(divisionId));
    return <dialog ref={dialog} className="tm-dialog" aria-labelledby={title} onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
    }}>
        <form className="tm-stack" onSubmit={submit}>
            <div><h3 id={title} ref={heading} tabIndex={-1}>{review ? 'Review booking shift' : 'Shift bookings'}</h3>
                <p className="muted">{dateLabel(day.play_date)} · {division?.name || 'All divisions'} · SAST</p></div>
            {review ? <>
                <p>{review.moves.length} {review.moves.length === 1 ? 'booking moves' : 'bookings move'} in the private draft. The public timetable changes when you publish it.</p>
                <ul className="tm-list">{review.moves.map(move => <li className="tm-list-item" key={move.id}><div>
                    <strong>{move.label}</strong><br /><small>{move.court} · {move.before.map(localTime).join('–')} → {move.after.map(localTime).join('–')}</small>
                </div></li>)}</ul>
            </> : <>
                <p>Move upcoming bookings together while keeping their courts and durations.</p>
                <label className="tm-field">Court<select name="court" className="tm-input" value={form.court} onChange={change}>
                    <option value="">All courts</option>{courtNames(day).map(court => <option key={court}>{court}</option>)}
                </select></label>
                <label className="tm-field">Bookings starting at or after (SAST)<input name="from" className="tm-input" type="time" required value={form.from} onChange={change} /></label>
                <label className="tm-field">Shift minutes<input name="minutes" className="tm-input" type="number" step="1" required value={form.minutes} onChange={change} />
                    <small>Use a positive number to delay bookings or a negative number to bring them forward.</small></label>
            </>}
            {(!current || error) && <p role="alert" className="tm-notice">
                {!current ? 'The timetable changed. Review the shift using the current timetable.' : error}</p>}
            <div className="tm-actions">
                <button type="button" className="tm-button" disabled={busy} onClick={onClose}>Cancel</button>
                {review && <button type="button" className="tm-button" disabled={busy} onClick={() => setReview(null)}>Back to settings</button>}
                <button className="tm-button primary" disabled={busy || !current}>{busy ? 'Saving…' : review ? 'Save shift as draft' : 'Review shift'}</button>
            </div>
        </form>
    </dialog>;
}

// A native modal keeps the rest of Admin inert and lets the browser dismiss
// nested booking dialogs and dropdowns before it dismisses the schedule.
function useScheduleScreen(available) {
    const [inlineHeight, setInlineHeight] = useState(null);
    const expanded = available && inlineHeight !== null;
    const frame = useRef(null);
    const toggleButton = useRef(null);
    const calendar = useRef(null);
    const position = useRef(null);

    const toggle = () => {
        if (!frame.current || !calendar.current) return;
        const { scrollTop, scrollLeft } = calendar.current;
        position.current = { scrollTop, scrollLeft };
        setInlineHeight(expanded ? null : frame.current.getBoundingClientRect().height);
    };

    useLayoutEffect(() => {
        const container = frame.current;
        if (!container) return;
        if (expanded) container.showModal();
        if (position.current) {
            toggleButton.current.focus({ preventScroll: true });
            Object.assign(calendar.current, position.current);
            position.current = null;
        }
        if (expanded) return () => container.close();
    }, [expanded]);

    return { expanded, inlineHeight, frame, calendar, toggleButton, toggle };
}

function StageEstimates({ timed, fixtures, settings, setSettings, days, busy, groups, canEditAvailability }) {
    const maxCourts = Math.max(...days.map(d => d.courts_count));
    const chooseCourt = (id, court) => setSettings(previous => {
        const groupCourts = { ...previous.groupCourts };
        if (court) groupCourts[id] = court;
        else delete groupCourts[id];
        return { ...previous, groupCourts };
    });
    const stages = new Map();
    for (const match of fixtures) {
        if (match.stage === 'group') stages.set('group', 'Groups');
        if (match.stage === 'knockout' && /^r\d+$/.test(match.round_code)) stages.set(match.round_code, match.round_label);
    }
    const change = patch => setSettings(previous => ({ ...previous, stageDurations: { ...previous.stageDurations, ...patch } }));
    const estimates = { group: 15, r3: 20, r2: 35, r1: 40 };
    const canSuggest = stages.size === 4 && Object.keys(estimates).every(key => stages.has(key));
    const capacity = days.reduce((sum, d) => sum + d.courts_count *
        (localStamp(d.play_date, d.end_time) - localStamp(d.play_date, d.start_time)) / 60000, 0);
    const games = fixtures.filter(match => !RESOLVED.includes(match.status) && !match.automatic_placement);
    const total = games.reduce((sum, match) => sum + matchMinutes(match, settings), 0);
    const invalid = Object.values(settings.stageDurations || {}).some(value => !Number.isInteger(value) || value < 1 || value > 1440);
    return <section className="tm-stack" aria-label="Match time estimates">
        <div className="tm-between">
            <div><h3>Minutes per match</h3><p className="muted">{timed ? 'Timed games last 30 minutes each.' : <>Allow {tournamentRestMinutes(days, settings)} minutes between stages. These estimates don’t change the scoring rules.</>}</p></div>
            {canSuggest && <button type="button" className="tm-button" disabled={busy} onClick={() => change(estimates)}>Use short match estimates</button>}
        </div>
        <div className="tm-field-row tm-stage-times">{[...stages].map(([key, label]) =>
            <label className="tm-field" key={key}>{label}
                <input className="tm-input" type="number" min={1} max={1440} step={1} disabled={busy || timed}
                    value={timed ? TIMED_GAMES.minutes : settings.stageDurations?.[key] ?? settings.divisionDurations?.[fixtures[0].division_id] ?? settings.duration}
                    onChange={event => change({ [key]: event.target.value === '' ? '' : Number(event.target.value) })} />
            </label>)}</div>
        {groups.length > 0 && <>
            {!timed && <><div className="tm-between">
                <h3>Group courts</h3>
                {groups.length <= maxCourts && <button type="button" className="tm-button" disabled={busy}
                    onClick={() => setSettings(previous => ({ ...previous, groupCourts: Object.fromEntries(groups.map((g, i) => [g.id, 'Court ' + (i + 1)])) }))}>
                    Assign one court per group
                </button>}
            </div>
            <div className="tm-field-row tm-stage-times">{groups.map(group => <label key={group.id} className="tm-field">{group.name}
                <select className="tm-input" value={settings.groupCourts?.[group.id] ?? ''} disabled={busy}
                    onChange={e => chooseCourt(group.id, e.target.value)}>
                    <option value="">Any available court</option>
                    {Array.from({ length: maxCourts }, (_, i) => <option key={i}>Court {i + 1}</option>)}
                </select>
            </label>)}</div></>}
            <label className="tm-check">
                <input type="checkbox" checked={!!settings.backToBackGroups} disabled={busy || !canEditAvailability}
                    onChange={e => setSettings(previous => ({ ...previous, backToBackGroups: e.target.checked }))} />
                Allow back-to-back matches within a group
            </label>
            {settings.backToBackGroups && <p className="tm-notice" role="status">Some pairs may play twice in a row. The {tournamentRestMinutes(days, settings)} minute break still applies between stages.</p>}
        </>}
        {invalid ? <p className="tm-notice" role="alert">Enter 1 to 1,440 whole minutes for every stage.</p>
            : total > capacity ? <p className="tm-notice" role="alert">These {games.length} matches need {total} court minutes. Only {capacity} are available. Shorten the estimates, add courts or extend playing hours.</p>
            : <p className="muted" role="status">{games.length} matches use {total} of {capacity} court minutes. Generate the schedule to check rest and round times.</p>}
    </section>;
}

function DrawReleaseReview({ data, rows, client, act, busy, go }) {
    const publication = useDrawPublications(client.drawPublication, data.event.id);
    const [checked, setChecked] = useState(null);
    if (publication.notice) return publication.notice;
    const result = publication.result;
    if (result?.scheduleRequired && (!result.scheduleReady || result.scheduleRevision !== data.schedule.revision)) {
        return <p role="alert" className="tm-notice">Refresh and review the current court schedule before publishing.</p>;
    }
    return <details className="tm-panel tm-stack">
        <summary>Final review · Publish draws and choose player alerts</summary>
        <p>Leave this step for later to keep the remaining draws private. Publish each draw when ready, then publish the timetable separately.</p>
        {rows.filter(row => !row.published).map(({ main, division }) => {
            const saved = result?.draws.find(draw => draw.id === main.id && draw.division_id === division.id);
            return <section className="tm-stack" key={main.id}>
                <div className="tm-between"><h3>{division.name}</h3>
                    <button className="tm-button quiet" onClick={() => go('draws', division.id)}>Review draw</button></div>
                {client.drawPublication ? saved?.status === 'draft' && Date.parse(saved.updated_at) === Date.parse(main.updated_at)
                    ? <DrawPublication key={saved.review} draw={saved} division={division.name} publication={publication} busy={busy} act={act} />
                    : <p role="alert">Refresh the tournament to review the current draw.</p>
                    : <>
                        <label className="tm-check"><input type="checkbox" checked={checked === main.id}
                            onChange={event => setChecked(event.target.checked ? main.id : null)} />I have checked the players and matchups.</label>
                        <div><button className="tm-button primary" disabled={busy || checked !== main.id || !eventAllowsPublication(data)}
                            onClick={() => act(() => client.publishDraw(data, main), 'Draw published')}>Publish draw</button></div>
                    </>}
            </section>;
        })}
    </details>;
}

function DayList({ fixtures, assignments, divisions, colours, selected, select, centreCourt }) {
    const ordered = [...fixtures].sort((a, b) => {
        const first = assignments[a.id];
        const second = assignments[b.id];
        return Date.parse(first.scheduled_start) - Date.parse(second.scheduled_start)
            || String(first.court_name).localeCompare(String(second.court_name), 'en', { numeric: true });
    });
    if (!ordered.length) return <p className="tm-panel muted">No bookings for this day and division.</p>;
    return ordered.map(match => {
        const slot = assignments[match.id];
        const division = divisions.find(d => d.id === match.division_id);
        return <button type="button" key={match.id} aria-pressed={selected === match.id}
            style={{ '--division-color': colours.get(match.division_id)?.color }} onClick={() => select(match.id)}>
            <span className="tm-between">
                <strong>{localTime(slot.scheduled_start)}–{localTime(slot.scheduled_end)}</strong>
                <strong>{slot.court_name}{centreCourt === slot.court_name && ' · Centre'}</strong>
            </span>
            <span className="muted">{[division?.name, match.groupName, match.round_label, slot.pinned && 'Pinned'].filter(Boolean).join(' · ')}</span>
            <span>{match.label === match.round_label ? 'Teams to be confirmed' : match.label}</span>
        </button>;
    });
}

export default function Schedule({ data: source, client, act, busy, error, go, href, selectedDivision, hostResults, onOpenEventMessages }) {
    const data = useMemo(() => ({ ...source, playDays: venueDays(source.playDays, source.draws) }), [source]);
    const finished = isFinished(data);
    const [draftAssignments, setAssignments] = useState(data.schedule?.assignments || {});
    const assignments = finished
        ? data.schedule?.published_assignments ?? data.schedule?.assignments ?? {}
        : draftAssignments;
    const [settings, updateSettings] = useState(() => savedScheduleSettings(data));
    const setSettings = value => { updateSettings(value); setNotice(null); };
    const [date, setDate] = useState(data.playDays.find(d => d.is_active)?.play_date || '');
    const [selected, setSelected] = useState('');
    const [bookingEdit, setBookingEdit] = useState(null);
    const [dirty, setDirty] = useState(false);
    const [notice, setNotice] = useState(null);
    const [advanced, setAdvanced] = useState(false);
    const [roundPlan, setRoundPlan] = useState([]);
    const [shiftScope, setShiftScope] = useState(null);
    const [moveReview, setMoveReview] = useState(null);
    const [publication, setPublication] = useState(null);
    const [publishedReview, setPublishedReview] = useState(null);
    const [bookingChanges, setBookingChanges] = useState({ key: null, allowed: false });
    const bookingChangesKey = data.schedule?.status === 'published' && !data.tournamentFinish?.finishedAt
        && data.capabilities?.includes('schedule') && data.event.is_visible === true
        ? JSON.stringify([data.event.id, data.organisationId ?? null]) : null;
    const readBookingChanges = useEffectEvent(() => client.discoverPublishedBookingChanges(data));
    useEffect(() => {
        if (!bookingChangesKey || typeof client.discoverPublishedBookingChanges !== 'function') return;
        let active = true;
        readBookingChanges().then(allowed => {
            if (active) setBookingChanges({ key: bookingChangesKey, allowed });
        }).catch(() => { if (active) setBookingChanges({ key: bookingChangesKey, allowed: false }); });
        return () => { active = false; };
    }, [bookingChangesKey, client]);
    const canChangePublishedBooking = bookingChanges.key === bookingChangesKey && bookingChanges.allowed;

    const workflow = tournamentWorkflow(data);
    const hasBoard = finished ? Boolean(data.schedule) : workflow.canPlanSchedule;
    const fixtures = hasBoard ? tournamentFixtures(data) : [];
    const colours = divisionColorMap(data.divisions, data.settings.divisionColors);
    const days = data.playDays.filter(d => d.is_active);
    const pinnedBookings = Object.fromEntries(Object.entries(assignments).filter(([, booking]) => booking.pinned));
    const initialBookings = data.schedule ? {} : Object.fromEntries(fixtures.filter(f => f.scheduled_start && f.scheduled_end)
        .map(f => [f.id, { court_name: f.court_name, scheduled_start: f.scheduled_start, scheduled_end: f.scheduled_end, pinned: true }]));
    const canPlanRounds = workflow.canPlanSchedule && data.capabilities.includes('schedule')
        && (!data.schedule || data.schedule.status === 'draft') && !data.tournamentFinish?.finishedAt;
    const planningRounds = canPlanRounds ? tournamentPlanningRounds(fixtures, data.divisions, data.schedule ? pinnedBookings : initialBookings) : [];
    const plannedRounds = mergeRoundPlan(planningRounds, roundPlan);
    const hasRoundPlan = plannedRounds.some((round, index) => round.key !== planningRounds[index].key || round.playDate || round.earliestTime);
    const generationRoundPlan = hasRoundPlan ? roundChoices(plannedRounds) : [];
    const day = days.find(d => d.play_date === date) || days[0];
    const { expanded, inlineHeight, frame, calendar, toggleButton, toggle } =
        useScheduleScreen(hasBoard && Boolean(day));
    const mobile = useAdminMobile();
    const [showGrid, setShowGrid] = useState(false);
    const bookingPanel = useRef(null);
    const mobileSchedule = mobile && !expanded && Boolean(data.schedule);
    const shiftDay = !finished && workflow.canPlanSchedule && days.find(d => d.play_date === shiftScope?.playDate);
    if (shiftScope && !shiftDay) setShiftScope(null);
    const selectedMatch = fixtures.find(f => f.id === selected);
    const selectedBooking = assignments[selected];
    const issues = scheduleIssues({ fixtures, assignments, playDays: days, settings });
    const stale = Boolean(data.schedule && !scheduleMatchesSource(data));
    const canShift = canReviewShift(data, fixtures);
    const showScheduleWarning = !finished && stale && workflow.rows.some(row => !row.complete);
    const pinsForReview = showScheduleWarning ? Object.entries(data.schedule.assignments || {}).filter(([, booking]) => booking.pinned) : [];
    const hasPublicEvent = eventAllowsPublication(data);
    const settingsChanged = Boolean(data.schedule) && JSON.stringify(settings) !== JSON.stringify(savedScheduleSettings(data));
    const cleanPlan = !dirty && !issues.length && !stale && !settingsChanged && !hasRoundPlan;
    const canPublish = cleanPlan && canReviewPublication(data);
    const canEditAvailability = canEditCourtAvailability(data.capabilities);
    const stageEstimates = canPlanRounds && workflow.privatePlanning && workflow.rows.length === 1
        && ['group_knockout', 'group_only'].includes(workflow.rows[0].main?.format) && fixtures.length > 0
        ? <StageEstimates timed={isTimedRoundRobin(workflow.rows[0].main)} groups={(data.scheduleGroups || []).filter(group => group.draw_id === workflow.rows[0].main.id)}
            {...{ fixtures, settings, setSettings, days, busy, canEditAvailability }} /> : null;
    const canMessagePlayers = onOpenEventMessages && data.capabilities.includes('schedule') && workflow.ready
        && data.schedule?.status === 'published' && !dirty && !stale && !issues.length
        && data.event.is_visible === true && data.event.event_status !== 'cancelled';
    const canMove = match => !finished && !busy && (!stale || canShift && !dirty) && data.capabilities.includes('schedule')
        && canMoveBooking(match) && Boolean(assignments[match.id]);
    const inSelectedDivision = fixture => selectedDivision == null || String(fixture.division_id) === String(selectedDivision);
    const canMoveSelection = canMove(selectedMatch) && inSelectedDivision(selectedMatch);
    const selectedEvidence = canChangePublishedBooking && selectedMatch && inSelectedDivision(selectedMatch)
        ? publishedBookingEvidence(data, selected) : null;
    const canRebookSelection = Boolean(selectedEvidence && !selectedEvidence.booking && !selectedBooking);
    const editableSelection = canMoveSelection || canRebookSelection && !busy && !dirty;
    const currentPublishedReview = Boolean(publishedReview && !dirty && canChangePublishedBooking
        && JSON.stringify(publishedBookingEvidence(data, publishedReview.evidence.matchId)) === JSON.stringify(publishedReview.evidence));

    const editDay = days.find(d => d.play_date === bookingEdit?.day);
    const reviewPublication = event => {
        if (!canPublish) return;
        const bookings = Object.values(data.schedule.assignments || {});
        setPublication({
            eventId: String(data.event.id), eventName: data.event.event_name, organisationId: data.organisationId,
            revision: data.schedule.revision, sourceFingerprint: data.sourceFingerprint, settingsRevision: data.settingsRevision,
            trigger: event.currentTarget,
            bookingCount: bookings.length,
            dayCount: new Set(bookings.filter(booking => Number.isFinite(Date.parse(booking?.scheduled_start)))
                .map(booking => localDay(booking.scheduled_start))).size,
        });
    };
    const publish = async () => {
        if (!canPublish) return;
        await act(async () => {
            const fresh = await client.load(publication.eventId);
            if (!matchesPublicationReview(fresh, publication)) throw new Error('The saved timetable changed. Review the current draft before publishing.');
            await client.publishSchedule(fresh);
        }, 'Schedule published to the public court calendar');
        setPublication(null);
    };
    const saveReviewedBooking = async (review, planBooking, success) => {
        if (finished || busy || dirty) return;
        const changed = 'The timetable changed. Review the booking again.';
        await act(async () => {
            if (!matchesShiftReview(data, fixtures, review)) throw new Error(changed);
            const fresh = await client.load(review.eventId);
            const freshFixtures = tournamentFixtures(fresh || {});
            if (!matchesShiftReview(fresh, freshFixtures, review)) throw new Error(changed);
            const confirmed = planBooking(fresh, freshFixtures, review.scope);
            if (!confirmed || JSON.stringify(confirmed.moves) !== JSON.stringify(review.moves)) throw new Error(changed);
            await client.saveSchedule(fresh, { assignments: confirmed.assignments, fixtures: freshFixtures, settings: confirmed.settings });
        }, success);
    };
    const saveShift = async review => {
        await saveReviewedBooking(review, planBookingShift, 'Booking shift saved as a private draft.');
        setShiftScope(null);
    };
    const saveMove = async () => {
        await saveReviewedBooking(moveReview, planReviewedBookingMove, 'Booking moved in the private draft.');
        setMoveReview(null);
    };
    const reviewPublishedBooking = (remove = false) => {
        if (!selectedEvidence || dirty || busy) return;
        let booking = null;
        if (!remove) {
            const start = localStamp(bookingEdit.day, bookingEdit.time);
            const duration = Number(selectedMatch.match_duration_minutes || editDay?.match_duration_minutes);
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(bookingEdit.time) || !Number.isFinite(start)
                || !courtNames(editDay).includes(bookingEdit.court) || !Number.isInteger(duration) || duration < 1) {
                setNotice({ error: true, message: 'Choose an available playing day, court and start time.' });
                return;
            }
            booking = { court_name: bookingEdit.court, scheduled_start: new Date(start).toISOString(),
                scheduled_end: new Date(start + duration * 60000).toISOString() };
        }
        setPublishedReview({ label: selectedMatch.label, evidence: selectedEvidence, booking });
    };
    const changePublishedBooking = async () => {
        if (!currentPublishedReview || busy) return;
        const { evidence, booking } = publishedReview;
        await act(async () => {
            const fresh = await client.load(evidence.eventId);
            if (isFinished(fresh)) throw new Error('This tournament has finished.');
            await client.changePublishedBooking(fresh, evidence, booking);
        }, booking ? 'New court booking published' : 'Booking removed from the public timetable');
        setPublishedReview(null);
    };
    const generateInitial = () => {
        if (finished || !workflow.canPlanSchedule || data.schedule || !days.length || busy) return;
        let plan;
        try { plan = generateTournamentSchedule(data, settings, initialBookings, generationRoundPlan); }
        catch (error) { setNotice({ message: error.message, error: true }); return; }
        setNotice(null);
        return act(() => client.saveSchedule(data, plan), 'Private schedule saved for review.');
    };
    const setPin = (id, pinned) => {
        if (finished) return;
        setAssignments(current => ({ ...current, [id]: { ...current[id], pinned } }));
        setDirty(true);
        setNotice(null);
    };
    const rebuild = () => {
        if (finished) return;
        let plan;
        const { finalsTime, divisionFinalTimes, divisionRoles } = savedScheduleSettings(data);
        const rebuildSettings = { ...data.settings, finalsTime, divisionFinalTimes, divisionRoles,
            stageDurations: settings.stageDurations, groupCourts: settings.groupCourts, backToBackGroups: settings.backToBackGroups };
        try { plan = generateTournamentSchedule(data, rebuildSettings, pinnedBookings, generationRoundPlan); }
        catch (error) { setNotice({ message: error.message, error: true }); return; }
        if (!window.confirm('Rebuild the private draft around its existing pinned bookings?')) return;
        setNotice(null);
        act(() => client.saveSchedule(data, plan), 'Private schedule rebuilt for review.');
    };
    useEffect(() => {
        if (finished || !dirty) return;
        const warn = event => { event.preventDefault(); event.returnValue = ''; };
        const guard = event => { if (event.target.closest('a[href]') && !window.confirm('Leave without saving your schedule moves?')) { event.preventDefault(); event.stopPropagation(); } };
        window.addEventListener('beforeunload', warn); document.addEventListener('click', guard, true);
        return () => { window.removeEventListener('beforeunload', warn); document.removeEventListener('click', guard, true); };
    }, [dirty, finished]);
    const selectBooking = id => {
        const saved = assignments[id];
        const unscheduled = !saved && canChangePublishedBooking && publishedBookingEvidence(data, id);
        setSelected(saved || unscheduled ? id : '');
        setNotice(null);
        if (saved) {
            const playDate = localDay(saved.scheduled_start);
            setBookingEdit({ day: playDate, court: saved.court_name, time: localTime(saved.scheduled_start) });
            setDate(playDate);
        } else if (unscheduled && day) {
            setBookingEdit({ day: day.play_date, court: '', time: String(day.start_time).slice(0, 5) });
        } else {
            setBookingEdit(null);
        }
    };
    const move = (id, playDate, court, time) => {
        const match = fixtures.find(f => f.id === id);
        if (!canMove(match) || !inSelectedDivision(match)) return;
        const scope = { id, playDate, court, time, divisionId: selectedDivision };
        try {
            const plan = stale ? planReviewedBookingMove(data, fixtures, scope)
                : planBookingMove({ fixtures, assignments, playDays: days, settings }, scope);
            if (!plan) return;
            if (stale) {
                setNotice(null);
                setMoveReview(bookingReview(data, scope, plan.moves));
                return;
            }
            setNotice({ message: 'Match moved in the private draft. Save changes when ready.' });
            setAssignments(plan.assignments); setDirty(true); setSelected(id); setDate(playDate);
            setBookingEdit({ day: playDate, court, time });
        } catch (error) {
            setNotice({ message: error.message, error: true });
        }
    };
    const regenerate = () => {
        if (finished) return;
        if (data.schedule && !window.confirm('Rebuild unpinned bookings with these settings? Manually pinned and started matches will stay in place.')) return;
        const updatedDays = data.playDays.map(d => ({ ...d, match_duration_minutes: Number(settings.duration), minimum_break_minutes: Number(settings.rest) }));
        const pins = data.schedule ? pinnedBookings : initialBookings;
        try { generateTournamentSchedule({ ...data, playDays: updatedDays }, settings, pins, generationRoundPlan); }
        catch (error) { setNotice({ message: error.message, error: true }); return; }
        setNotice(null);
        return act(async () => {
            const eventSettings = { ...settings, divisionColors: data.settings.divisionColors };
            // Group IDs belong to this draw only. Never carry them to replacement draws.
            delete eventSettings.groupCourts;
            delete eventSettings.backToBackGroups;
            delete eventSettings.stageDurations;
            await client.saveSettings(data, eventSettings, updatedDays);
            try {
                const fresh = await client.load(data.event.id);
                if (isFinished(fresh)) throw new Error('This tournament has finished.');
                await client.saveSchedule(fresh, generateTournamentSchedule(fresh, settings, pins, generationRoundPlan));
            } catch (error) { throw new Error('Availability settings were saved, but the schedule was not regenerated. Refresh and review before retrying. ' + error.message); }
        }, 'Schedule regenerated. Review the private draft before publishing.');
    };
    const resultsLink = (hostResults || data.capabilities.some(c => ['results', 'corrections'].includes(c)))
        && <button type="button" className="tm-button primary" onClick={() => go('results')}>Open results</button>;
    if (finished && (!hasBoard || !day)) return <section className="tm-panel tm-between">
        <div><h2>Tournament finished</h2><p className="muted">No court timetable is available for this tournament.</p></div>
        {resultsLink}
    </section>;
    const availability = !day && <div className="tm-stack">
        <p className="tm-notice" role="alert">{data.playDays.length
            ? 'Court hours are saved, but no playing day is active. Select “Use this day” in Playing days & courts and save availability.'
            : 'Add court hours before generating the tournament schedule.'}</p>
        {canEditAvailability && <div><button className={hasBoard ? 'tm-button primary' : 'tm-button'} onClick={() => go('details')}>Set court availability</button></div>}
    </div>;
    if (!hasBoard) return <section className="tm-panel tm-stack">
        <div className="tm-notice" role="alert">
            <h2>{workflow.rows.length ? 'Waiting for division draws' : 'Add a division first'}</h2>
            <p>{!workflow.rows.length ? 'Create an active division, then confirm the players and match format.'
                : workflow.privatePlanning ? 'Save a current draw for every active division. You can plan courts without publishing to 4M.'
                    : 'Complete the division draws below before generating the court schedule.'}</p>
        </div>
        {workflow.planningBlockers.map(blocker => <div className="tm-list-item" key={blocker.divisionId}>
            <span>{blocker.message}</span>
            {data.capabilities.includes('draws') && <button className="tm-button" onClick={() => go('draws', blocker.divisionId)}>Open draw</button>}
        </div>)}
        {!workflow.rows.length && data.capabilities.includes('settings') && <div><button className="tm-button primary" onClick={() => go('details')}>Add a division</button></div>}
        {availability}
    </section>;
    if (!day) return <section className="tm-panel tm-stack">
        <h2>Set playing days and courts</h2>
        {availability}
    </section>;
    const startHour = Number(day.start_time.slice(0, 2));
    const firstMinute = startHour * 60 + Number(day.start_time.slice(3, 5));
    const lastMinute = Number(day.end_time.slice(0, 2)) * 60 + Number(day.end_time.slice(3, 5));
    // Keep 15-minute bookings readable and their hit areas separate.
    const shortest = Math.min(60, ...Object.values(assignments).map(booking =>
        (Date.parse(booking.scheduled_end) - Date.parse(booking.scheduled_start)) / 60000).filter(n => n > 0));
    const scale = Math.max(4 / 3, 66 / shortest);
    const height = (lastMinute - firstMinute) * scale;
    const slots = Array.from({ length: Math.ceil((lastMinute - firstMinute) / 30) }, (_, i) => {
        const m = firstMinute + i * 30; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    });
    const dayFixtures = fixtures.filter(f => inSelectedDivision(f) && assignments[f.id]
        && localDay(assignments[f.id].scheduled_start) === day.play_date);
    const Frame = expanded ? 'dialog' : 'div';
    return <div style={expanded ? { height: inlineHeight } : undefined}>
        <Frame ref={frame} className={expanded ? 'tm-schedule-screen' : 'tm-stack'}
            aria-label={expanded ? 'Tournament schedule' : undefined} onCancel={event => {
                if (event.target !== event.currentTarget || event.defaultPrevented) return;
                event.preventDefault();
                toggle();
            }}>
        <div className="tm-between tm-schedule-heading">
            <div className={expanded ? 'tm-sr-only' : undefined}><h2>Tournament schedule</h2><p className="muted">{settings.stageDurations ? 'Match times by stage' : settings.duration + ' min matches'} · {tournamentRestMinutes(days, settings)} min {settings.backToBackGroups ? 'between stages' : 'rest'} · SAST · all divisions included</p></div>
            <button type="button" className="tm-button tm-screen-toggle" ref={toggleButton} onClick={toggle}>
                {expanded ? <><Minimize2 size={16} aria-hidden="true" />Exit full screen</>
                    : <><Maximize2 size={16} aria-hidden="true" />Full screen</>}
            </button>
            <div className="tm-actions">
                {finished ? <span className="tm-status done">Tournament finished</span>
                    : data.schedule && <span className={'tm-status ' + (data.schedule.status === 'published' && !dirty ? 'done' : '')}>{dirty ? 'Unsaved moves' : data.schedule.status === 'published' ? 'Published' : 'Private draft'}</span>}
                {canShift && <button type="button" className="tm-button" disabled={busy || dirty}
                    onClick={() => setShiftScope({ playDate: day.play_date, divisionId: selectedDivision })}>Shift bookings</button>}
                {(finished || (data.schedule?.status === 'published' && !dirty)) && resultsLink}
                {canMessagePlayers && <button type="button" className="tm-button" disabled={busy}
                    onClick={() => onOpenEventMessages(data.event)}><MessageSquare size={14} />Message players</button>}
                {!finished && dirty && <button className="tm-button" disabled={busy || stale || settingsChanged || issues.length > 0} onClick={() => act(() => client.saveSchedule(data, { assignments, fixtures, settings }), 'Private changes saved')}>Save draft</button>}
                {!finished && workflow.ready && data.schedule?.status === 'draft' && <button className="tm-button primary" disabled={busy || !canPublish} onClick={reviewPublication}><Send size={14} />Publish schedule</button>}
            </div>
        </div>
        {expanded && error && <div role="alert" className="tm-notice">{error}</div>}
        {!finished && publication && <PublishScheduleDialog review={publication} busy={busy} trigger={publication.trigger} current={canPublish && matchesPublicationReview(data, publication)}
            onClose={() => setPublication(null)} onPublish={publish} />}
        {shiftScope && shiftDay && <ShiftBookingsDialog {...{data, fixtures, busy}} day={shiftDay} divisionId={shiftScope.divisionId}
            onClose={() => setShiftScope(null)} onSave={saveShift} />}
        {!finished && publishedReview && <PublishedBookingDialog review={publishedReview} current={currentPublishedReview} busy={busy}
            onClose={() => setPublishedReview(null)} onConfirm={changePublishedBooking} />}
        {!finished && moveReview && <MoveBookingDialog review={moveReview} busy={busy}
            current={matchesShiftReview(data, fixtures, moveReview) && canMoveBooking(fixtures.find(f => f.id === moveReview.scope.id))}
            onClose={() => setMoveReview(null)} onSave={saveMove} />}
        {!finished && data.schedule?.status === 'draft' && (settingsChanged || hasRoundPlan) &&
            <p className="tm-notice" role="alert">Regenerate the draft to apply your planning changes before publishing.</p>}
        {!finished && !workflow.ready && cleanPlan && data.schedule?.status === 'draft' && !expanded &&
            (data.capabilities.includes('draws')
                ? <DrawReleaseReview key={data.sourceFingerprint} {...{ data, client, busy, act, go }} rows={workflow.rows} />
                : <p className="tm-notice info">The schedule is private. A draw manager can now review and publish the draws.</p>)}
        {!finished && workflow.ready && !hasPublicEvent && <p className="tm-notice">Make the event public before publishing its schedule.</p>}
        {showScheduleWarning && <div className="tm-notice tm-stack">
            <p role="status">{canShift
                ? 'Draws, results or court availability changed. Review upcoming booking moves against the current timetable.'
                : 'Draws, results or court availability changed. Rebuild the draft before publishing.'}</p>
            {pinsForReview.length > 0 && <details><summary>Review pinned bookings</summary>
                <p>Playable matches keep valid pins. Matches that advance automatically release their court.</p>
                <ul className="tm-list">{pinsForReview.map(([id, booking]) => {
                    const match = fixtures.find(f => f.id === id);
                    const pinned = assignments[id]?.pinned;
                    return <li className="tm-list-item" key={id}><div><strong>{match?.label || 'Saved match'}</strong>
                        <small>{booking.court_name} · {localDay(booking.scheduled_start)} · {localTime(booking.scheduled_start)} SAST</small></div>
                        <button type="button" className="tm-button quiet" disabled={busy} onClick={() => setPin(id, !pinned)}
                            aria-label={`${pinned ? 'Unpin' : 'Restore pin for'} ${match?.label || 'saved match'}`}>{pinned ? 'Unpin' : 'Restore pin'}</button></li>;
                })}</ul></details>}
            <div><button className="tm-button" disabled={busy} onClick={rebuild}>Rebuild schedule draft</button></div>
        </div>}
        {!finished && notice && <div className={'tm-notice' + (notice.error ? '' : ' info')} role={notice.error ? 'alert' : 'status'}>{notice.message}</div>}
        {!finished && issues.length > 0 && <div className="tm-notice" role="alert">{issues[0]}</div>}
        {!finished && !data.schedule && <section className="tm-panel tm-stack">
            <div><h3>Plan courts privately</h3>
                <p className="muted">Generate a draft to review and move matches. Nothing is published or sent to players.</p></div>
            {stageEstimates}
            <div className="tm-actions">
                <button className="tm-button primary" disabled={busy} onClick={generateInitial}>Generate private schedule</button>
                {canEditAvailability && <button className="tm-button" onClick={() => go('details')}>Edit playing hours & courts</button>}
            </div>
        </section>}
        {!expanded && !!plannedRounds.length && <RoundPlanning rounds={plannedRounds} days={[...days].sort((a, b) => a.play_date.localeCompare(b.play_date))}
            busy={busy} onChange={rounds => setRoundPlan(roundChoices(rounds))}
            onRegenerate={data.schedule ? rebuild : undefined} canRegenerate={hasRoundPlan} />}
        <div className="tm-schedule-controls">
            <div className="tm-between tm-schedule-filters">
            {expanded
                ? <select className="tm-input" aria-label="Schedule day" value={day.play_date} onChange={event => setDate(event.target.value)}>
                    {days.map(d => <option key={d.play_date} value={d.play_date}>{dateLabel(d.play_date)}</option>)}
                </select>
                : <div className="tm-actions">{days.map(d => <button key={d.play_date} aria-pressed={d.play_date === day.play_date} className={'tm-button ' + (d.play_date === day.play_date ? 'primary' : 'quiet')} onClick={() => setDate(d.play_date)}><CalendarDays size={13} />{dateLabel(d.play_date)}</button>)}</div>}
            <label className="tm-field"><span className={expanded ? 'tm-sr-only' : undefined}>Show division</span><SearchableDropdown className="tm-input" value={selectedDivision == null ? 'all' : String(selectedDivision)} onChange={e => go('schedule', e.target.value === 'all' ? null : e.target.value)}><option value="all">All divisions</option>{data.divisions.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</SearchableDropdown></label>
        </div>
        {data.schedule && <section className="tm-panel tm-stack tm-schedule-booking" aria-label="Court booking" ref={bookingPanel} tabIndex={-1}>
            <label className="tm-field"><span className={expanded ? 'tm-sr-only' : undefined}>{canChangePublishedBooking ? 'Find a match' : 'Find a scheduled match'}</span><SearchableDropdown className="tm-input" value={selectedMatch && inSelectedDivision(selectedMatch) ? selected : ''}
                onChange={e => selectBooking(e.target.value)}>
                <option value="">{expanded ? 'Find a match' : canChangePublishedBooking ? 'Choose a match' : 'Choose a booking'}</option>
                {fixtures.filter(f => inSelectedDivision(f) && (assignments[f.id]
                    || canChangePublishedBooking && publishedBookingEvidence(data, f.id))).map(f => {
                    const slot = assignments[f.id];
                    const timing = slot ? `${dateLabel(localDay(slot.scheduled_start))} ${localTime(slot.scheduled_start)} · ${slot.court_name}`
                        : 'Court and time pending';
                    return <option key={f.id} value={f.id}>{f.label} · {data.divisions.find(d => d.id === f.division_id)?.name} · {timing}</option>;
                })}
            </SearchableDropdown></label>
            {selectedMatch && (selectedBooking || canRebookSelection) && bookingEdit && inSelectedDivision(selectedMatch) && <>
                <div><h3>{selectedMatch.label}</h3><p className="muted">{selectedBooking
                    ? `${selectedBooking.court_name} · ${dateLabel(localDay(selectedBooking.scheduled_start))} · ${localTime(selectedBooking.scheduled_start)}–${localTime(selectedBooking.scheduled_end)} SAST`
                    : 'Court and time to be confirmed'}</p></div>
                {finished ? null : !canMoveBooking(selectedMatch) ? <p className="muted">This booking is locked because the match has started, been resolved or advances automatically.</p>
                    : <form className="tm-stack" onSubmit={e => {
                        e.preventDefault();
                        if (canRebookSelection) reviewPublishedBooking();
                        else move(selected, bookingEdit.day, bookingEdit.court, bookingEdit.time);
                    }}>
                        <div className="tm-field-row">
                            <label className="tm-field">Playing day<select required className="tm-input" value={bookingEdit.day} disabled={!editableSelection} onChange={e => {
                                const playDate = e.target.value;
                                const courts = courtNames(days.find(d => d.play_date === playDate));
                                setBookingEdit(current => ({ ...current, day: playDate, court: courts.includes(current.court) ? current.court : '' }));
                            }}>{days.map(d => <option key={d.play_date} value={d.play_date}>{dateLabel(d.play_date)}</option>)}</select></label>
                            <label className="tm-field">Court<select required className="tm-input" value={bookingEdit.court} disabled={!editableSelection}
                                onChange={e => setBookingEdit({ ...bookingEdit, court: e.target.value })}>
                                <option value="" disabled>Choose a court</option>{courtNames(editDay).map(court => <option key={court}>{court}</option>)}
                            </select></label>
                            <label className="tm-field">Start time (SAST)<input required className="tm-input" type="time" step="60" value={bookingEdit.time} disabled={!editableSelection}
                                onChange={e => setBookingEdit({ ...bookingEdit, time: e.target.value })} /></label>
                        </div>
                        <div className="tm-actions"><button type="submit" className="tm-button primary" disabled={!editableSelection}>{canRebookSelection ? 'Review new booking' : stale && canShift ? 'Review booking move' : 'Move booking in draft'}</button>
                            {selectedBooking?.pinned && !stale && <button type="button" className="tm-button" disabled={!canMoveSelection} onClick={() => setPin(selected, false)}><LockKeyhole size={13} />Unpin booking</button>}
                            {selectedEvidence?.booking && <button type="button" className="tm-button quiet" disabled={busy || dirty}
                                onClick={() => reviewPublishedBooking(true)}><CalendarX size={14} />Remove published booking</button>}
                        </div>
                    </form>}
            </>}
        </section>}
        </div>
        {mobileSchedule && <div className="tm-schedule-view" role="group" aria-label="Schedule view">
            <button type="button" className={'tm-button' + (!showGrid ? ' primary' : '')} aria-pressed={!showGrid} data-tour-tab="Day list"
                onClick={() => setShowGrid(false)}>Day list</button>
            <button type="button" className={'tm-button' + (showGrid ? ' primary' : '')} aria-pressed={showGrid} data-tour-tab="Court grid"
                onClick={() => setShowGrid(true)}>Court grid</button>
        </div>}
        {mobileSchedule && !showGrid ? <section ref={calendar} className="tm-day-list" aria-label="Bookings in time order">
            <DayList fixtures={dayFixtures} assignments={assignments} divisions={data.divisions} colours={colours}
                selected={selected} centreCourt={settings.centreCourt} select={id => {
                    selectBooking(id);
                    bookingPanel.current?.focus({ preventScroll: true });
                    bookingPanel.current?.scrollIntoView({ block: 'start' });
                }} />
        </section> : <div ref={calendar} className="tm-calendar-scroll" role="region" aria-label="Court timetable" tabIndex={0}><div style={{ display: 'grid', gridTemplateColumns: '70px repeat(' + day.courts_count + ', minmax(var(--tm-court-width, 190px), 1fr))', minWidth: 70 + day.courts_count * 190 }}>
            <div className="tm-court-head">SAST</div>{courtNames(day).map(court => <div className="tm-court-head" key={court}>{court}{settings.centreCourt === court && <small> · Centre</small>}</div>)}
            <div className="tm-schedule-hours" style={{ height }}>{slots.map(time => <div key={time} style={{ height: 30 * scale, fontSize: 11, color: 'var(--tm-muted)', padding: '5px 10px', borderBottom: '1px solid var(--tm-border)' }}>{time}</div>)}</div>
            {courtNames(day).map(court => <div key={court} style={{ position: 'relative', height }}>
                {slots.map(time => finished ? <div key={time} className="tm-slot" style={{ height: 30 * scale }} aria-hidden="true" />
                    : <button type="button" className="tm-slot" key={time} style={{ height: 30 * scale }} aria-label={`Move selected match to ${court} at ${time}`}
                    tabIndex={canMoveSelection ? undefined : -1} aria-disabled={!canMoveSelection}
                    onClick={() => move(selected, day.play_date, court, time)} onDragOver={e => e.preventDefault()}
                    onDrop={e => { e.preventDefault(); move(e.dataTransfer.getData('text/plain'), day.play_date, court, time); }} />)}
                {dayFixtures.filter(f => assignments[f.id].court_name === court).map(f => {
                    const booking = assignments[f.id]; const top = (Date.parse(booking.scheduled_start) - localStamp(day.play_date, day.start_time)) / 60000 * scale;
                    const duration = (Date.parse(booking.scheduled_end) - Date.parse(booking.scheduled_start)) / 60000 * scale;
                    const cardHeight = Math.max(24, duration - 4);
                    const lines = Math.floor((cardHeight - 8) / 14); // Allow for the card padding and border.
                    const round = [f.groupName || data.divisions.find(d => d.id === f.division_id)?.name, f.round_label].filter(Boolean).join(' · ');
                    const time = localTime(booking.scheduled_start) + '–' + localTime(booking.scheduled_end) + (booking.pinned ? ' · Pinned' : '');
                    const description = [round, f.label, time].filter(Boolean).join(' · ');
                    return <button key={f.id} className={'tm-match-card ' + (selected === f.id ? 'selected' : '')}
                        draggable={canMove(f)} onDragStart={e => { e.dataTransfer.setData('text/plain', f.id); selectBooking(f.id); }}
                        onClick={() => selectBooking(f.id)} aria-pressed={selected === f.id} aria-label={description} title={description}
                        style={{ top: top + 2, height: cardHeight, '--tm-name-lines': Math.max(1, lines - 2),
                            '--division-color': colours.get(f.division_id)?.color, '--division-ink': divisionTextColor(colours.get(f.division_id)?.color) }}>
                        {lines >= 2 && <strong>{round}</strong>}
                        {lines >= 3 && <span>{f.label}</span>}
                        <small>{time}</small>
                    </button>;
                })}
            </div>)}
        </div></div>}
        {!finished && !expanded && <details className="tm-panel" open={advanced} onToggle={e => setAdvanced(e.currentTarget.open)}><summary>Advanced settings</summary><div className="tm-stack"><p className="muted">Defaults work for most tournaments. Changes here affect the complete tournament schedule.</p>{data.schedule && stageEstimates}<div className="tm-field-row">
            <label className="tm-field">Finals start · last day<input className="tm-input" type="time" value={settings.finalsTime} onChange={e => setSettings(s => ({ ...s, finalsTime: e.target.value }))} /><small>Leave blank to schedule finals automatically after earlier rounds.</small></label>
            <label className="tm-field">Centre court<SearchableDropdown className="tm-input" value={settings.centreCourt} onChange={e => setSettings(s => ({ ...s, centreCourt: e.target.value }))}>{Array.from({ length: Math.max(...days.map(d => d.courts_count)) }, (_, i) => <option key={i}>Court {i + 1}</option>)}</SearchableDropdown></label>
            {[['duration', 'Default match minutes'], ['rest', 'Minimum rest minutes']].map(([key, label]) => <label className="tm-field" key={key}>{label}<input className="tm-input" type="number" min={key === 'rest' ? 0 : 1} value={settings[key]} onChange={e => setSettings(s => ({ ...s, [key]: Number(e.target.value) }))} /></label>)}
        </div>{settings.finalsTime && <div className="tm-notice info">Ladies Open starts on centre court. Men’s Open follows. Men’s Advanced starts at the same time as Ladies Open on another court. Scheduling flags conflicts with these times.</div>}
        <div className="tm-field-row">{data.divisions.map(d => <label key={d.id} className="tm-field">{d.name} · match minutes<input className="tm-input" type="number" min="1" placeholder={String(settings.duration)} value={settings.divisionDurations?.[d.id] || ''} onChange={e => setSettings(s => ({ ...s, divisionDurations: { ...s.divisionDurations, [d.id]: e.target.value ? Number(e.target.value) : null } }))} /><small>Blank uses the default. Individual match minimums still apply.</small></label>)}</div>
        <div className="tm-field-row">{data.divisions.map(d => <label key={d.id} className="tm-field">{d.name} · final time override<input className="tm-input" type="time" value={settings.divisionFinalTimes?.[d.id] || ''} onChange={e => setSettings(s => ({ ...s, divisionFinalTimes: { ...s.divisionFinalTimes, [d.id]: e.target.value } }))} /><small>Set a last-day time for this division. Use separate times when divisions share players.</small></label>)}</div>
        <div className="tm-field-row">{data.divisions.map(d => <label key={d.id} className="tm-field">{d.name} · finals role<SearchableDropdown className="tm-input" value={settings.divisionRoles[d.id] || 'other'} onChange={e => setSettings(s => ({ ...s, divisionRoles: { ...s.divisionRoles, [d.id]: e.target.value } }))}><option value="other">Other division</option><option value="ladies_open">Ladies Open</option><option value="mens_open">Men’s Open</option><option value="mens_advanced">Men’s Advanced</option></SearchableDropdown></label>)}</div>
        <div className="tm-grid">{data.divisions.map(d => <fieldset key={d.id} className="tm-panel"><legend>{d.name} · playing days</legend><p className="muted">No selection allows every playing day.</p>{days.map(day => <label className="tm-check" key={day.play_date}><input type="checkbox" checked={settings.divisionDays?.[d.id]?.includes(day.play_date) || false} onChange={e => setSettings(s => ({ ...s, divisionDays: { ...s.divisionDays, [d.id]: e.target.checked ? [...(s.divisionDays?.[d.id] || []), day.play_date] : (s.divisionDays?.[d.id] || []).filter(date => date !== day.play_date) } }))} />{day.play_date}</label>)}</fieldset>)}</div>
        <div className="tm-actions"><button className="tm-button primary" disabled={busy || !canEditAvailability} onClick={regenerate}>Apply & regenerate unpinned matches</button>{canEditAvailability && <button className="tm-button" onClick={() => go('details')}>Edit courts & playing hours</button>}</div>
        </div></details>}
        </Frame>
    </div>;
}
