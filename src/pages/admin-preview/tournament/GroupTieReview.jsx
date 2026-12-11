import { useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';

export function GroupTieReview({ data, draw, client, act, busy, divisionName }) {
    if (!draw || !client.reviewGroupTies || draw.draw_kind !== 'main'
        || !['published', 'in_progress'].includes(draw.status)
        || (draw.format !== 'group_only' && (draw.format !== 'group_knockout'
            || (draw.scoring_rules?.qualification?.mode || 'fixed') !== 'fixed'))
        || !data.standings.some(row => row.draw_id === draw.id && row.requires_manual_resolution)
        || data.matches.some(match => match.draw_id === draw.id && match.stage === 'knockout')
        || data.tournamentFinish?.finishedAt
        || data.finalisations?.some(row => row.division_id === draw.division_id && row.valid !== false)) return null;

    const version = JSON.stringify([
        draw.id, draw.updated_at,
        data.matches.filter(match => match.draw_id === draw.id && match.stage === 'group')
            .map(match => [match.id, match.updated_at, match.status]),
        data.standings.filter(row => row.draw_id === draw.id).map(row => [row.entry_id, row.position, row.requires_manual_resolution]),
    ]);
    return <TieReviewPanel key={version} {...{ data, draw, client, act, busy, divisionName }} />;
}

function TieReviewPanel({ data, draw, client, act, busy, divisionName }) {
    const [choices, setChoices] = useState(null);
    const [selection, setSelection] = useState(null);
    const [reason, setReason] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const title = divisionName ? divisionName + ' · Group ties' : 'Group ties';
    const entryName = id => data.entries.find(entry => entry.id === id && entry.draw_id === draw.id)?.team_name || 'Team';
    const review = async () => {
        setLoading(true); setError('');
        try { setChoices(await client.reviewGroupTies(data, draw)); }
        catch (failure) { setError(failure.message); }
        finally { setLoading(false); }
    };
    const move = (index, offset) => setSelection(previous => {
        const order = [...previous.order];
        [order[index], order[index + offset]] = [order[index + offset], order[index]];
        return { ...previous, order };
    });

    return <section className="tm-panel tm-stack" aria-label={title}>
        <h3>{title}</h3>
        {!choices && <>
            <p className="muted">Review tied positions after the group’s matches are complete.</p>
            <div><button type="button" className="tm-button" disabled={busy || loading} onClick={review}>
                {loading ? 'Checking group results…' : 'Review group ties'}</button></div>
        </>}
        {error && <p className="tm-notice" role="alert">{error}</p>}
        {choices?.length === 0 && <p className="muted">No completed group needs a tie decision yet.</p>}
        {choices?.length > 0 && !selection && <div className="tm-stack">
            {choices.map(choice => <div key={choice.token}>
                <button type="button" className="tm-button" disabled={busy} onClick={() => {
                    setReason('');
                    setSelection({ ...choice, order: choice.entryIds });
                }}>{choice.groupName || 'Group'} · Review positions {choice.firstPlace}–{choice.firstPlace + choice.entryIds.length - 1}</button>
            </div>)}
        </div>}
        {selection && <form className="tm-stack" onSubmit={async event => {
            event.preventDefault();
            if (!reason.trim() || busy) return;
            const saved = await act(() => client.resolveGroupTie(data, draw, selection, reason.trim()), 'Group tie resolved');
            if (saved) { setSelection(null); setChoices(null); }
        }}>
            <h4>{selection.groupName || 'Group'}</h4>
            <p className="muted">Set the order for these tied teams and record how you decided it.</p>
            <ol className="tm-stack" start={selection.firstPlace}>
                {selection.order.map((id, index) => <li key={id}>
                    <div className="tm-between">
                        <span>{entryName(id)}</span>
                        <span className="tm-actions">
                            <button type="button" className="tm-button quiet" aria-label={`Move ${entryName(id)} up`}
                                disabled={busy || index === 0} onClick={() => move(index, -1)}><ArrowUp size={16} aria-hidden="true" /></button>
                            <button type="button" className="tm-button quiet" aria-label={`Move ${entryName(id)} down`}
                                disabled={busy || index === selection.order.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16} aria-hidden="true" /></button>
                        </span>
                    </div>
                </li>)}
            </ol>
            <label className="tm-field">Reason for the tie decision
                <textarea className="tm-input" value={reason} onChange={event => setReason(event.target.value)}
                    maxLength={500} disabled={busy} required />
            </label>
            <div className="tm-actions">
                <button type="button" className="tm-button quiet" disabled={busy} onClick={() => setSelection(null)}>Cancel</button>
                <button className="tm-button primary" disabled={busy || !reason.trim()}>Save group order</button>
            </div>
        </form>}
    </section>;
}
