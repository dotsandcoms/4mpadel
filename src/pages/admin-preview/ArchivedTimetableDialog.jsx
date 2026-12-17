import { useTableSort } from './useTableSort.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { Dialog } from './PlayersWorkspace.jsx';
import RecordLoading from './RecordLoading.jsx';
import { loadArchivedTimetable, makeArchivedTimetableCsv, parseArchivedTimetableCsv, reviewArchivedTimetable,
    saveArchivedTimetable } from './archivedTimetable.js';

const pageSize = 20;

function download(event, matches, bookings, label) {
    const url = URL.createObjectURL(new Blob([makeArchivedTimetableCsv(matches, bookings)], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `4m-${event.eventId}-${label}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function BookingTable({ bookings, matches }) {
    const table = useTableSort([
      ['Division', row => label.get(`${row.classId}:${row.matchId}`) || row.classId], ['Match', 'matchId'],
      ['Start (SAST)', 'startSast'], ['Court', 'court'],
    ], { onChange: () => setPage(0) });
    const [page, setPage] = useState(0);
    const start = page * pageSize;
    const label = new Map(matches.map(match => [`${match.classId}:${match.matchId}`, match.division]));
    return <>
        <div className="emr-timetable-table" role="region" aria-label="Timetable bookings" tabIndex={0}>
            <table><thead><tr>{table.headers}</tr></thead>
                <tbody>{table.order(bookings).slice(start, start + pageSize).map(booking => {
                    const slot = `${booking.classId}:${booking.matchId}`;
                    return <tr key={slot}><td>{label.get(slot) || booking.classId}</td><td>{booking.matchId}</td>
                        <td>{booking.startSast}</td><td>{booking.court}</td></tr>;
                })}</tbody>
            </table>
        </div>
        {bookings.length > pageSize && <nav className="emr-pagination" aria-label="Timetable pages">
            <span role="status">{start + 1}–{Math.min(start + pageSize, bookings.length)} of {bookings.length} bookings</span>
            <div className="emr-row-actions">
                <button type="button" className="ap-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous bookings</button>
                <button type="button" className="ap-secondary" disabled={start + pageSize >= bookings.length} onClick={() => setPage(page + 1)}>Next bookings</button>
            </div>
        </nav>}
    </>;
}

export default function ArchivedTimetableDialog({ client, event, expectedUserId, scopeId, onClose }) {
    const [timetable, setTimetable] = useState(null);
    const [reviewed, setReviewed] = useState(null);
    const [reference, setReference] = useState('');
    const [csv, setCsv] = useState('');
    const [issue, setIssue] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [reload, setReload] = useState(0);
    const lock = useRef(false);
    const live = useRef(null);
    const activeUpload = useRef(null);
    const reviewHeading = useRef(null);
    const reviewTrigger = useRef(null);
    const instructions = useId();

    useEffect(() => {
        const controller = new AbortController();
        live.current = controller;
        loadArchivedTimetable(client, event, controller.signal).then(loaded => {
            if (!controller.signal.aborted) setTimetable(loaded);
        }).catch(error => {
            if (!controller.signal.aborted) setIssue(error.message);
        });
        return () => { controller.abort(); };
    }, [client, event, reload]);

    useEffect(() => { if (reviewed) reviewHeading.current?.focus(); }, [reviewed]);

    function refresh() {
        setIssue('');
        setNotice('');
        setTimetable(null);
        setReviewed(null);
        setReload(value => value + 1);
    }

    async function importFile(change) {
        const file = change.target.files?.[0];
        if (!file) return;
        change.target.value = '';
        if (file.size > 512_000) { setIssue('Choose a CSV up to 512 KB.'); return; }
        const controller = live.current;
        const upload = {};
        activeUpload.current = upload;
        try {
            const text = await file.text();
            if (!controller.signal.aborted && activeUpload.current === upload) { setCsv(text); setIssue(''); }
        } catch {
            if (!controller.signal.aborted && activeUpload.current === upload) setIssue('Could not read that CSV.');
        }
    }

    async function run(work, confirmed) {
        if (lock.current) return;
        const controller = live.current;
        const isCurrent = () => live.current === controller && !controller.signal.aborted;
        lock.current = true;
        setBusy(true);
        setIssue('');
        setNotice('');
        try {
            const receipt = await work(isCurrent);
            if (isCurrent()) confirmed(receipt);
        } catch (error) {
            if (isCurrent()) setIssue(error.message);
        } finally {
            lock.current = false;
            if (isCurrent()) setBusy(false);
        }
    }

    function review(submit) {
        submit.preventDefault();
        if (!timetable) return;
        return run(() => reviewArchivedTimetable(client, event, timetable, reference.trim(), parseArchivedTimetableCsv(csv)), setReviewed);
    }

    function save() {
        if (!reviewed) return;
        return run(isCurrent => saveArchivedTimetable({ client, event, reviewed, expectedUserId, scopeId, isCurrent }), saved => {
            setTimetable(saved);
            setReviewed(null);
            setReference('');
            setCsv('');
            const count = saved.saved.bookings.length;
            setNotice(`Private timetable saved for ${count} played ${count === 1 ? 'match' : 'matches'}.`);
            requestAnimationFrame(() => reviewTrigger.current?.focus());
        });
    }

    return <Dialog title="Private archive timetable" kicker={`Calendar · ${event.eventName}`} className="emr-dialog"
        busy={busy} onClose={() => { if (!lock.current) onClose(); }}>
        <div className="emr-body">
            <p>Save the organiser’s verified timetable for staff to consult in 4M. It stays private and the public archive keeps its existing schedule.</p>
            {notice && <p role="status" className="emr-notice">{notice}</p>}
            {issue && <div className="emr-warning"><p role="alert">{issue}</p>
                <button type="button" className="ap-secondary" onClick={refresh} disabled={busy}>Refresh timetable evidence</button></div>}
            {!timetable && !issue && <RecordLoading label="Loading exact archived matches…" />}
            {timetable && (reviewed ? <section className="emr-confirm" aria-label="Review private timetable bookings">
                <h3 ref={reviewHeading} tabIndex={-1}>Review {reviewed.bookings.length} private {reviewed.bookings.length === 1 ? 'booking' : 'bookings'}</h3>
                <p>{reviewed.reference}</p>
                <BookingTable bookings={reviewed.bookings} matches={timetable.matches} />
                <div className="emr-row-actions">
                    <button type="button" className="ap-secondary" disabled={busy} onClick={() => {
                        setReviewed(null); setIssue(''); requestAnimationFrame(() => reviewTrigger.current?.focus());
                    }}>Back to timetable entry</button>
                    <button type="button" className="ap-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Confirm private timetable'}</button>
                </div>
            </section> : <>
                {timetable.saved && <details className="emr-confirm">
                    <summary>Saved timetable · {timetable.saved.bookings.length} bookings</summary>
                    <p>{timetable.saved.reference}</p>
                    {timetable.saved.stale && <p className="emr-warning">The archive changed since this revision. Review the updated matches before relying on it.</p>}
                    <BookingTable key={timetable.revision} bookings={timetable.saved.bookings} matches={timetable.matches} />
                    <button type="button" className="ap-secondary" onClick={() => download(event, timetable.saved.bookings,
                        timetable.saved.bookings, 'private-timetable')}>Download saved private timetable</button>
                </details>}
                <form className="emr-confirm emr-timetable-form" onSubmit={review}>
                    <h3>{timetable.saved ? 'Review a replacement' : 'Add an organiser timetable'}</h3>
                    <p id={instructions}>{timetable.matches.length} played {timetable.matches.length === 1 ? 'match' : 'matches'}. Use one row per match and enter starts as YYYY-MM-DD HH:mm in SAST.</p>
                    <button type="button" className="ap-secondary" onClick={() => download(event, timetable.matches, [], 'timetable-template')}>Download match template</button>
                    <label>Organiser source reference<input required value={reference} maxLength={180} disabled={busy}
                        onChange={change => setReference(change.target.value)} /></label>
                    <label>Upload timetable CSV<input type="file" accept=".csv,text/csv" aria-describedby={instructions} onChange={importFile} disabled={busy} /></label>
                    <label>Timetable CSV<textarea rows={5} required maxLength={512_000} value={csv} disabled={busy}
                        aria-describedby={instructions} onChange={change => { activeUpload.current = null; setCsv(change.target.value); }} /></label>
                    <button type="submit" ref={reviewTrigger} className="ap-primary" disabled={busy || !reference.trim() || !csv.trim()}>
                        {busy ? 'Checking…' : 'Review private timetable'}
                    </button>
                </form>
            </>)}
        </div>
        <footer className="emr-footer"><button type="button" className="ap-secondary emr-done" disabled={busy} onClick={onClose}>Close timetable</button></footer>
    </Dialog>;
}
