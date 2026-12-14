import { useEffect, useRef, useState } from 'react';

export default function UnstartedDrawReopening({ data, draw, client, act, busy, onReopened }) {
    if (!draw || !client.canReviewUnstartedDrawReopening?.(data, draw)) return null;
    const version = JSON.stringify([data.event.id, draw.id, draw.updated_at, data.schedule?.revision,
        data.schedule?.published_revision, data.matches.filter(match => match.draw_id === draw.id)
            .map(match => [match.id, match.updated_at])]);
    return <ReopeningPanel key={version} {...{ data, draw, client, act, busy, onReopened }} />;
}

function ReopeningPanel({ data, draw, client, act, busy, onReopened }) {
    const [review, setReview] = useState(null);
    const [reason, setReason] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const reviewButton = useRef(null);
    const reviewHeading = useRef(null);
    const restoreFocus = useRef(false);

    useEffect(() => {
        if (review) reviewHeading.current?.focus();
        else if (restoreFocus.current) {
            restoreFocus.current = false;
            reviewButton.current?.focus();
        }
    }, [review]);

    const loadReview = async () => {
        setError('');
        setLoading(true);
        try {
            setReview(await client.reviewUnstartedDrawReopening(data, draw));
        } catch (issue) {
            setError(issue.message);
        } finally {
            setLoading(false);
        }
    };

    const cancelReview = () => {
        restoreFocus.current = true;
        setReview(null);
        setReason('');
    };

    const confirm = async event => {
        event.preventDefault();
        if (busy || !reason.trim()) return;
        const saved = await act(() => client.reopenUnstartedDraw(data, draw, review, reason.trim()),
            'Draw reopened as a private draft.');
        if (saved) onReopened(draw.id);
        cancelReview();
    };

    return <section className="tm-panel tm-stack" aria-label="Reopen published draw">
        <h3>Reopen published draw</h3>
        {!review ? <>
            <p className="muted">Correct the entrants, format or seeds before play begins.</p>
            <div><button ref={reviewButton} type="button" className="tm-button quiet" disabled={busy || loading} onClick={loadReview}>
                {loading ? 'Checking draw and bookings…' : 'Review draw reopening'}
            </button></div>
        </> : <form className="tm-stack" onSubmit={confirm}>
            <h4 tabIndex={-1} ref={reviewHeading}>Review draw and court bookings</h4>
            <p>The draw returns to a private draft.</p>
            <ul>
                <li>Matches in this draw · <strong>{review.matchCount}</strong></li>
                <li>Court bookings to clear · <strong>{review.bookingCount}</strong></li>
                <li>Published bookings included · <strong>{review.publishedBookingCount}</strong></li>
            </ul>
            {review.bookingCount > 0 && <p className="muted">Rebuild the affected bookings after saving a fresh draw, then publish the draw and schedule again.</p>}
            <label className="tm-field">Reason for reopening
                <textarea className="tm-input" value={reason} onChange={event => setReason(event.target.value)}
                    disabled={busy} maxLength={500} required />
            </label>
            <div className="tm-actions">
                <button type="button" className="tm-button quiet" disabled={busy} onClick={cancelReview}>Cancel review</button>
                <button type="submit" className="tm-button primary" disabled={busy || !reason.trim()}>Reopen as draft</button>
            </div>
        </form>}
        {error && <p className="tm-notice" role="alert">{error}</p>}
    </section>;
}
