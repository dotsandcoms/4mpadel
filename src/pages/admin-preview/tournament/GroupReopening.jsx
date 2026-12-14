import { useEffect, useRef, useState } from 'react';

function canReviewEliminationMatch(match) {
    if (match.actual_start || match.actual_finish || match.result_summary || match.loser_entry_id) return false;
    if (['pending', 'scheduled'].includes(match.status)) return !match.result_type && !match.winner_entry_id;
    if (match.status === 'bye') return true;
    if (match.status === 'walkover' && match.result_type === 'walkover') {
        return Boolean(match.entry_one_id) !== Boolean(match.entry_two_id)
            && match.winner_entry_id === (match.entry_one_id || match.entry_two_id);
    }
    return match.status === 'cancelled' && match.result_type === 'cancelled'
        && !match.entry_one_id && !match.entry_two_id && !match.winner_entry_id;
}

export function GroupReopening({ data, draw, client, act, busy, divisionName }) {
    if (!draw || !client.canReviewGroupReopening?.(data, draw)
        || draw.draw_kind !== 'main' || draw.format !== 'group_knockout'
        || !['published', 'in_progress'].includes(draw.status)
        || data.tournamentFinish?.finishedAt
        || data.finalisations?.some(row => row.division_id === draw.division_id)
        || data.draws.some(row => row.id !== draw.id && (row.scoring_rules?.parent_draw_id === draw.id
            || (row.division_id === draw.division_id && ['silver', 'bronze'].includes(row.draw_kind))))) return null;

    const elimination = data.matches.filter(match => match.draw_id === draw.id
        && ['knockout', 'placement'].includes(match.stage));
    if (!elimination.some(match => match.stage === 'knockout')
        || !elimination.every(canReviewEliminationMatch)) return null;

    const version = JSON.stringify([data.event.id, draw.id, draw.updated_at, data.schedule?.revision,
        elimination.map(match => [match.id, match.updated_at, match.status])]);
    return <ReopeningPanel key={version} {...{ data, draw, client, act, busy, divisionName }} />;
}

function ReopeningPanel({ data, draw, client, act, busy, divisionName }) {
    const [review, setReview] = useState(null);
    const [reason, setReason] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const reviewButton = useRef(null);
    const reviewHeading = useRef(null);
    const title = divisionName ? divisionName + ' · Reopen group qualification' : 'Reopen group qualification';

    useEffect(() => {
        if (review) reviewHeading.current?.focus();
    }, [review]);

    const loadReview = async () => {
        setLoading(true);
        setError('');
        try {
            setReview(await client.reviewGroupReopening(data, draw));
        } catch (failure) {
            setError(failure.message);
        } finally {
            setLoading(false);
        }
    };

    const closeReview = () => {
        setReview(null);
        setReason('');
        requestAnimationFrame(() => reviewButton.current?.focus());
    };

    const confirm = async event => {
        event.preventDefault();
        if (busy || !reason.trim()) return;
        const saved = await act(() => client.reopenGroupQualification(data, draw, review, reason.trim()),
            'Group qualification reopened');
        if (saved) closeReview();
    };

    return <section className="tm-panel tm-stack" aria-label={title}>
        <h3>{title}</h3>
        {!review ? <>
            <p className="muted">Reopen qualification to correct group results or standings before elimination play starts.</p>
            <div><button ref={reviewButton} type="button" className="tm-button" disabled={busy || loading} onClick={loadReview}>
                {loading ? 'Checking elimination matches…' : 'Review reopening'}
            </button></div>
        </> : <form className="tm-stack" onSubmit={confirm}>
            <h4 tabIndex={-1} ref={reviewHeading}>Review elimination matches and court bookings</h4>
            <ul>
                <li>Elimination matches to remove · <strong>{review.matchCount}</strong></li>
                <li>Published court bookings to retain · <strong>{review.publishedBookingCount}</strong></li>
            </ul>
            <p className="muted">Correct the group results or standings, then create the elimination phase again.</p>
            <label className="tm-field">Reason for reopening
                <textarea className="tm-input" value={reason} onChange={event => setReason(event.target.value)}
                    disabled={busy} maxLength={500} required />
            </label>
            <div className="tm-actions">
                <button type="button" className="tm-button quiet" disabled={busy} onClick={closeReview}>Cancel</button>
                <button type="submit" className="tm-button primary" disabled={busy || !reason.trim()}>Reopen group qualification</button>
            </div>
        </form>}
        {error && <p className="tm-notice" role="alert">{error}</p>}
    </section>;
}
