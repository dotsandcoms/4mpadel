import { useEffect, useRef, useState } from 'react';
import { ReviewDialog } from '../ReviewNavigationDialogs.jsx';
import '../EventPaymentDialog.css';

export default function TournamentScoringStaff({ client, eventName, disabled }) {
    const [email, setEmail] = useState('');
    const [staff, setStaff] = useState(null);
    const [review, setReview] = useState(null);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const [revision, setRevision] = useState(0);
    const mounted = useRef(false);
    const pending = useRef(false);
    const emailInput = useRef(null);
    const restoreFocus = useRef(false);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    useEffect(() => {
        let current = true;
        client.list().then(rows => {
            if (!current) return;
            setStaff(rows);
            if (restoreFocus.current) {
                restoreFocus.current = false;
                requestAnimationFrame(() => emailInput.current?.focus());
            }
        }).catch(failure => {
            if (current) {
                setStaff(null);
                setError(failure.message);
            }
        });
        return () => { current = false; };
    }, [client, revision]);

    const blocked = disabled || busy || !staff;
    async function run(operation) {
        if (pending.current || blocked) return;
        pending.current = true;
        setBusy(true);
        setError('');
        setMessage('');
        try { await operation(); }
        catch (failure) { if (mounted.current) setError(failure.message); }
        finally {
            pending.current = false;
            if (mounted.current) setBusy(false);
        }
    }

    function requestReview(action, account) {
        return run(async () => {
            const result = await client.review(action, account);
            if (mounted.current) setReview(result);
        });
    }

    function reloadStaff() {
        setStaff(null);
        setRevision(value => value + 1);
    }

    function applyReview() {
        return run(async () => {
            try {
                await client.confirm(review);
                if (!mounted.current) return;
                if (review.action === 'grant') setEmail('');
                setMessage(review.action === 'grant' ? `Scorer access granted to ${review.email}.` : `Scorer access removed for ${review.email}.`);
            } finally {
                if (mounted.current) {
                    setReview(null);
                    restoreFocus.current = true;
                    reloadStaff();
                }
            }
        });
    }

    const removing = review?.action === 'revoke';
    return <div className="tm-stack">
        <section className="tm-panel tm-stack" aria-label="Assign a scorer">
            <div><h2>Scoring staff</h2><p className="muted">Give an existing 4M account permission to enter scores for this tournament.</p></div>
            <form className="tm-scorer-form" onSubmit={event => {
                event.preventDefault();
                void requestReview('grant', email);
            }}>
                <label className="tm-field">Account email<input ref={emailInput} className="tm-input" type="email" required
                    autoComplete="off" maxLength={254} value={email} disabled={blocked} onChange={event => setEmail(event.target.value)} /></label>
                <button className="tm-button primary" type="submit" disabled={blocked || !email.trim()}>Review scorer access</button>
            </form>
            {error && <p className="tm-notice" role="alert">{error}</p>}
            {message && <p className="tm-notice info" role="status">{message}</p>}
            {staff === null && error && <div className="tm-actions"><button className="tm-button quiet" type="button" onClick={() => {
                setError('');
                reloadStaff();
            }}>Retry loading staff</button></div>}
        </section>
        <section className="tm-panel" aria-label="Scorers assigned by your organisation">
            <h3>Your organisation’s scorers</h3>
            {staff === null && !error && <p className="muted" role="status">Loading scoring staff…</p>}
            {staff?.length === 0 && <p className="muted">Your organisation hasn’t assigned any scorers to this tournament.</p>}
            {staff?.length > 0 && <ul className="tm-list tm-scorer-list">{staff.map(({ email: account }) => <li className="tm-list-item" key={account}>
                <strong>{account}</strong>
                <button type="button" className="tm-button quiet" disabled={blocked} aria-label={`Review removal for ${account}`}
                    onClick={() => requestReview('revoke', account)}>Remove access</button>
            </li>)}</ul>}
        </section>
        {review && <ReviewDialog title={removing ? 'Remove scorer access' : 'Review scorer access'} onClose={() => { if (!busy) setReview(null); }}>
            <form className="tm-scorer-review" onSubmit={event => { event.preventDefault(); void applyReview(); }}>
                <p><strong>{review.email}</strong> {removing ? 'will lose scoring access to' : 'will be able to enter scores for'} <strong>{eventName}</strong>.</p>
                <footer><button type="button" className="tm-button quiet" disabled={busy} onClick={() => setReview(null)}>Cancel</button>
                    <button type="submit" className="tm-button primary" disabled={blocked}>
                        {removing ? 'Remove scorer access' : 'Grant scorer access'}
                    </button></footer>
            </form>
        </ReviewDialog>}
    </div>;
}
