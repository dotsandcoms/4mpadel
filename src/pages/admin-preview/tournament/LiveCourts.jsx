import React, { useId, useState } from 'react';
import { matchScoreText } from '../../../utils/matchResult.js';

// An illustration only. Saved matches have no ball or player coordinates.
function CourtIllustration() {
    const id = useId();
    const paint = name => 'url(#' + id + name + ')';
    return <svg className="tm-court-graphic" viewBox="0 0 680 270" aria-hidden="true">
        <defs>
            <linearGradient id={id + 'grass'} x2="0" y2="1">
                <stop stopColor="#548dbb" /><stop offset="1" stopColor="#5ea5cb" />
            </linearGradient>
            <linearGradient id={id + 'wall'} x2="0" y2="1">
                <stop stopColor="#689dbd" stopOpacity=".32" /><stop offset="1" stopColor="#b5d8ee" stopOpacity=".04" />
            </linearGradient>
            <pattern id={id + 'lines'} width="42" height="100" patternUnits="userSpaceOnUse" patternTransform="rotate(17)">
                <rect width="21" height="100" fill="#e4f5ff" opacity=".055" />
            </pattern>
            <g id={id + 'side'} stroke="#467da1" strokeOpacity=".48">
                <path d="M146 66V22L69 177V236Z" fill={paint('wall')} />
                <path d="M123 67V117M97 121V174" fill="none" /><path d="M146 22L69 177" strokeWidth="2" />
            </g>
        </defs>
        <path d="M146 71H534L623 237L613 247H67L57 237Z" fill="#bfd4e5" />
        <path d="M146 66H534L611 236H69Z" fill={paint('grass')} />
        <path d="M146 66H534L611 236H69Z" fill={paint('lines')} />
        <g fill={paint('wall')} stroke="#43789e" strokeOpacity=".64">
            <path d="M146 66V22H534V66Z" /><path d="M198 22V66M245 22V66M292 22V66M340 22V66M388 22V66M435 22V66M482 22V66" />
            <path d="M146 22H534" strokeWidth="2" />
        </g>
        <text x="340" y="51" textAnchor="middle" fontWeight="800" fontSize="20" fontStyle="italic" fill="var(--tm-accent)">4M</text>
        <path d="M146 66H534L611 236H69ZM195 66L138 236M485 66L542 236M164 136H516" stroke="#f9fdff" fill="none" strokeWidth="1.7" />
        <use href={'#' + id + 'side'} /><use href={'#' + id + 'side'} transform="translate(680 0)scale(-1 1)" />
        <path d="M340 65L345 233V209L340 47Z" fill="#194971" />
        <path d="M340 66V47Q352 115 345 210V236" fill="none" stroke="#fff" strokeWidth="2.4" />
        <g fill={paint('wall')} stroke="#416988" strokeOpacity=".39">
            <path d="M69 236V177H107V236ZM573 236V177H611V236Z" />
            <path d="M107 236V205H300V236ZM380 236V205H573V236Z" />
            <path d="M166 205V236M235 205V236M445 205V236M514 205V236" />
        </g>
    </svg>;
}

function pairNames(match, teams) {
    const names = [teams.get(match.entry_one_id), teams.get(match.entry_two_id)];
    return !match.americano_fixture_key && names.every(Boolean) ? names : null;
}

function savedSets(match, sets) {
    return sets.filter(set => set.match_id === match.id).sort((a, b) => a.set_number - b.set_number);
}

export function LiveCourtScore({ match, teams, sets, children }) {
    const names = pairNames(match, teams);
    const rows = savedSets(match, sets);
    const summary = !match.americano_fixture_key && matchScoreText(match, names ? [] : sets);
    return <>
        <CourtIllustration />
        {names ? <div className="tm-court-scores" style={{
            gridTemplateColumns: rows.length ? `minmax(0, 1fr) repeat(${rows.length}, minmax(34px, 9%))` : undefined,
        }}>
            <small>{children}</small>
            {rows.map(set => <small key={set.set_number}>Set {set.set_number}</small>)}
            {['one', 'two'].map((side, i) => <React.Fragment key={side}>
                <strong>{names[i]}</strong>
                {rows.map(set => <b key={set.set_number}>
                    <span className="tm-sr-only">Set {set.set_number}, </span>
                    {set['entry_' + side + '_games']}<sup>{set['entry_' + side + '_tiebreak']}</sup>
                </b>)}
            </React.Fragment>)}
        </div> : <div><small>{children}</small><h3>{match.label}</h3></div>}
        {summary && <strong>{summary}</strong>}
    </>;
}

export default function LiveCourts({ matches, teams, sets, renderMatch }) {
    const [pickedId, pick] = useState(null);
    const panel = useId();
    const active = matches.find(match => match.id === pickedId) || matches[0];
    if (!active) return <section className="tm-panel"><h3>Now playing · 0</h3><p className="muted">No matches are marked live.</p></section>;
    return <section className="tm-court-board">
        <div className="tm-court-list">
            <h3>Now playing <span className="tm-status done">{matches.length} live</span></h3>
            <div role="group" aria-label="Live courts">
                {matches.map(match => {
                    const names = pairNames(match, teams);
                    const rows = savedSets(match, sets);
                    return <button key={match.id} type="button" aria-pressed={match === active}
                        aria-controls={panel} onClick={() => pick(match.id)}>
                        <strong>{match.court_name || 'Court TBC'}</strong>
                        {names ? names.map((name, i) => <span key={i}>
                            <span>{name}</span>
                            <b>{rows.map(set => set[i === 0 ? 'entry_one_games' : 'entry_two_games']).join('  ')}</b>
                        </span>) : <span>{match.label}</span>}
                    </button>;
                })}
            </div>
        </div>
        <div id={panel} className="tm-court-detail">{renderMatch(active)}</div>
    </section>;
}
