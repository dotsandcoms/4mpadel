import { useTableSort } from '../useTableSort.jsx';
import { useEffect, useRef, useState } from 'react';
import { rankGroupQualifiers } from '../../../utils/drawQualification.admin.js';
import DrawBracketPreview from './DrawBracketPreview';
import { generateElimination, generateRankedElimination } from './utils/tournament/draws';
import { localTime } from './utils/tournament/scheduling';
import { groupStageReview } from './matchDay.js';

export default function HostGroupQualification({ data, draw, client, act, busy, divisionName, opening, future }) {
    const table = useTableSort([
      ['Team', 'team'], ['Group', 'group'], ['Wins', 'won'], ['Set difference', 'set_difference'], ['Game difference', 'game_difference'],
      ['Outcome', row => selection ? selection.ids.includes(row.entry_id) : row.qualified],
    ]);
    const [preview, setPreview] = useState(null);
    const [override, setOverride] = useState(null);
    const [reviewed, setReviewed] = useState(false);
    const [error, setError] = useState('');
    const { matches, entries, standings, groupIds, matchSets, rules, mode, rankedMode, places, extras,
        unsupportedQualification, hasPlacement, bookingReview, completeGroups, resolved, qualifiers, validFixed } = groupStageReview(data, draw);
    const latestReview = JSON.stringify([
        draw.id, draw.updated_at,
        rules.qualification, rules.plate_mode, rules.playoff_mode, places, bookingReview?.token,
        matches.map(match => [match.id, match.updated_at, match.group_id, match.entry_one_id, match.entry_two_id, match.winner_entry_id, match.status, match.result_summary]),
        matchSets.map(set => [set.id, set.set_number, set.entry_one_games, set.entry_two_games, set.is_match_tiebreak]),
        [...entries.values()].map(entry => [entry.id, entry.group_id, entry.seed_number, entry.team_name]),
        standings.map(standing => [standing.group_id, standing.entry_id, standing.position, standing.requires_manual_resolution]),
    ]);
    const planned = preview?.revision === latestReview ? preview : null;
    const reviewHeading = useRef(null);
    useEffect(() => { if (planned) reviewHeading.current?.focus(); }, [planned]);
    const rankingInput = {
        groups: groupIds.map((id, index) => ({ id, name: 'Group ' + (index + 1) })),
        entries: [...entries.values()], matches, matchSets, mode, places, extras,
        rules: rules.qualification?.rules, drawId: draw.id,
    };
    const automatic = resolved && rankedMode ? rankGroupQualifiers(rankingInput) : null;
    const selection = mode === 'best_placed' && override?.revision === latestReview ? override : null;
    const changed = selection && (selection.ids.length !== automatic?.autoIds.length
        || selection.ids.some(id => !automatic?.autoIds.includes(id)));
    const ranked = automatic && changed ? rankGroupQualifiers({ ...rankingInput, overrideIds: selection.ids }) : automatic;
    const reason = selection?.reason.trim() || '';
    const validSelection = !changed || Boolean(reason && ranked?.comparison.filter(row => row.qualified).length === extras);
    const validRanking = automatic && automatic.advancing.length >= 2
        && (mode === 'all' || (Number.isInteger(places) && places > 0 && Number.isInteger(extras) && extras > 0
            && automatic.autoIds.length === extras));
    const ready = resolved && (rankedMode ? validRanking : validFixed);
    const changeOverride = next => {
        setOverride(next);
        setPreview(null);
        setReviewed(false);
        setError('');
    };
    const makePreview = () => {
        if (!validSelection || (hasPlacement && !bookingReview?.token)) return;
        try {
            setPreview({ revision: latestReview,
                matches: rankedMode ? generateRankedElimination(ranked.advancing, draw) : generateElimination(data, draw),
                rankedQualifiers: rankedMode ? ranked.advancing.map(entry => entry.id) : undefined,
                bookingToken: bookingReview?.token,
                rankedOverride: changed ? {
                    candidate_ids: automatic.comparison.map(row => row.entry_id),
                    entry_ids: ranked.comparison.filter(row => row.qualified).map(row => row.entry_id),
                    reason,
                } : undefined,
            });
            setReviewed(false);
            setError('');
        } catch (failure) { setError(failure.message); }
    };

    const confirm = () => act(() => client.qualify(data, draw, planned.matches, planned.rankedQualifiers, planned.rankedOverride, planned.bookingToken),
        opening ? 'Bracket confirmed. Open Live courts to start the next matches.' : 'Elimination matches created from group standings');
    const confirmation = planned && <>
        <label className="tm-check"><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} />I have checked the qualifiers and opening matchups.</label>
        <div><button type="button" className="tm-button primary" disabled={busy || !reviewed}
            onClick={confirm}>{opening ? 'Confirm ' + opening : 'Create elimination phase'}</button></div>
    </>;
    const previewMatches = planned?.matches.map(match => ({ ...match, ...bookingReview?.fixtures?.[match.key],
        entry_one: entries.get(match.entry_one_id), entry_two: entries.get(match.entry_two_id),
    }));
    if (opening && ready && !rankedMode) {
        const groups = (data.scheduleGroups || []).filter(group => group.draw_id === draw.id);
        const display = groupIds.map((id, index) => ({ id, name: groups.find(g => g.id === id)?.name || 'Group ' + (index + 1),
            order: groups.findIndex(g => g.id === id), rows: qualifiers[index] })).sort((a, b) => a.order - b.order);
        const rounds = previewMatches?.filter(match => match.stage === 'knockout' && match.round_number === 1)
            .map(match => {
                const slot = future.find(item => item.key === match.key);
                // Mirror the schedule's Group A first labels without changing the bracket.
                if (slot?.displayOrder && match.entry_two?.group_id === display[0].id) {
                    return { ...match, slot, entry_one: match.entry_two, entry_two: match.entry_one };
                }
                return { ...match, slot };
            })
            .sort((a, b) => (a.slot?.displayOrder ?? a.bracket_position) - (b.slot?.displayOrder ?? b.bracket_position));
        return <div className="tm-day-review tm-stack">
            {!planned ? <>
                {preview && <p className="tm-notice" role="alert">The results or bookings changed. Check the latest bracket again.</p>}
                <div><button type="button" className="tm-button primary" disabled={busy} onClick={makePreview}>Review {opening}</button></div>
            </> : <>
                <h3 ref={reviewHeading} tabIndex={-1}>Check the qualifying positions</h3>
                <div className="tm-day-groups">{display.map(group => <div key={group.id}>
                    <strong>{group.name}</strong>
                    <ol>{group.rows.map(row => <li key={row.entry_id}>{entries.get(row.entry_id)?.team_name}</li>)}</ol>
                </div>)}</div>
                <h3>Check the opening matches</h3>
                <div className="tm-day-pairs">{rounds.map(match => <div key={match.id}>
                    <strong>{match.slot?.displayOrder ? 'QF' + match.slot.displayOrder : 'Match ' + match.bracket_position}
                        {match.scheduled_start && <> · {localTime(match.scheduled_start)} SAST</>}
                        {match.court_name && <> · {match.court_name}</>}
                        {match.published === false && ' · Private booking'}</strong>
                    <span>{match.entry_one?.team_name || 'Bye'} <b>vs</b> {match.entry_two?.team_name || 'Bye'}</span>
                </div>)}</div>
                <details><summary>View the full bracket</summary>
                    <DrawBracketPreview title="Elimination preview" matches={previewMatches} />
                </details>
                <p className="tm-notice">Confirming creates the knockout matches and locks the group scores. Correct any scores before you confirm.</p>
                {confirmation}
            </>}
            {error && <p role="alert" className="tm-notice">{error}</p>}
        </div>;
    }

    return <section className="tm-panel tm-stack" aria-label="Elimination phase">
        <h3>{divisionName ? `${divisionName} · Elimination phase` : 'Elimination phase'}</h3>
        {unsupportedQualification ? <p className="muted">Check the saved qualification method before creating elimination.</p>
            : !completeGroups ? <p className="tm-notice">Every pair in a group needs a saved match. Review the group fixtures before qualifying.</p>
                : !resolved ? <p className="muted">Finish all group matches to review their qualifiers.</p>
                : !ready ? <p className="muted">{rankedMode ? 'Check the saved qualification settings and refresh the group results.' : 'Resolve ties and refresh the final group standings to continue.'}</p>
                    : <>
                        <p className="muted">Review the qualifying teams and their bracket. Compatible reserved court times carry over.</p>
                        {rankedMode ? <>
                            <h4>{mode === 'all' ? 'All teams in ranked order' : 'Qualifiers, including best-placed teams'}</h4>
                            <ol>{ranked.advancing.map(entry => <li key={entry.id}>{entry.team_name}</li>)}</ol>
                            {ranked.comparison.length > 0 && <>
                                <div>
                                    <button className="tm-button" type="button" disabled={busy} onClick={() => changeOverride(selection ? null : {
                                        revision: latestReview, ids: automatic.autoIds, reason: '',
                                    })}>{selection ? 'Use automatic selection' : 'Override selection'}</button>
                                </div>
                                <div className="tm-table-wrap">
                                    <table aria-label="Best-placed comparison">
                                        <thead><tr>{table.headers}</tr></thead>
                                        <tbody>{table.order(ranked.comparison).map(row => <tr key={row.entry_id}>
                                            <td>{row.team}</td><td>{row.group}</td><td>{row.won}</td><td>{row.set_difference}</td><td>{row.game_difference}</td>
                                            <td>{selection ? <label className="tm-check"><input type="checkbox" checked={row.qualified} disabled={busy}
                                                aria-label={'Advance ' + row.team} onChange={event => changeOverride({ ...selection,
                                                    ids: event.target.checked ? [...selection.ids, row.entry_id] : selection.ids.filter(id => id !== row.entry_id),
                                                })} />Advance</label> : <>{row.qualified ? 'Qualified' : 'Did not qualify'}{row.decidedByLot ? ' · Draw lots' : ''}</>}</td>
                                        </tr>)}</tbody>
                                    </table>
                                    {ranked.comparison.some(row => row.excluded > 0) && <small>The comparison removes results against lower-placed teams so eligible groups are compared at the same size.</small>}
                                </div>
                                {selection && <>
                                    <p className="muted" aria-live="polite">{selection.ids.length} of {extras} extra {extras === 1 ? 'place' : 'places'} selected.</p>
                                    <label className="tm-field">Reason for overriding qualifiers
                                        <textarea className="tm-input" value={selection.reason} disabled={busy} maxLength={500} required={Boolean(changed)}
                                            onChange={event => changeOverride({ ...selection, reason: event.target.value })} />
                                    </label>
                                </>}
                            </>}
                        </> : <ul>{qualifiers.map((group, index) => <li key={groupIds[index]}>Group {index + 1} · {group.map(standing => entries.get(standing.entry_id)?.team_name).join(', ')}</li>)}</ul>}
                        {hasPlacement && !bookingReview?.token && <p className="tm-notice">Reload the draw to review its reserved courts.</p>}
                        <div><button className="tm-button" disabled={busy || !validSelection || (hasPlacement && !bookingReview?.token)}
                            onClick={makePreview}>Review elimination bracket</button></div>
                        {planned && <>
                            <DrawBracketPreview title="Elimination preview" matches={previewMatches} />
                            {planned.rankedOverride && <p><strong>Override reason</strong> {planned.rankedOverride.reason}</p>}
                            {confirmation}
                        </>}
                    </>}
        {error && <p role="alert" className="tm-notice">{error}</p>}
    </section>;
}
