import React, { useEffect, useId, useState } from 'react';
import { ArrowRight, Maximize2, Minimize2 } from 'lucide-react';
import { localDay, localTime } from './utils/tournament/scheduling';
import { RESOLVED } from './utils/tournament/workflow';
import { venueDays } from '../../../utils/timedRoundRobin.js';
import { courtBoard } from './courtBoard';
import { matchScoreText } from '../../../utils/matchResult.admin.js';

// An illustration only. Saved matches have no ball or player coordinates.
function CourtIllustration({ occupied }) {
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
        {occupied && <g>
            <path d="M225 102 Q322 83 422 102 L465 181" fill="none" stroke="#fff" opacity=".88" strokeWidth="2" strokeDasharray="5 7"/>
            {[[225,102],[162,182],[422,102],[465,181]].map(([x,y],i) => <g key={i} transform={'translate(' + x + ' ' + y + ')'}>
                <ellipse cy="6" rx="15" ry="7" fill="#093d6a" opacity=".25"/>
                <ellipse rx="10" ry="7" stroke="#fff" strokeWidth="1.8" fill={i < 2 ? 'var(--tm-accent)' : 'var(--tm-positive)'}/>
            </g>)}
            <circle cx="365" cy="94" r="5" fill="white" />
        </g>}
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

function Team({ entry, name, onPlayer }) {
    const sides = ['one', 'two'].filter(side => entry?.['player_' + side + '_name']);
    if (!onPlayer || !sides.length || !sides.some(side => entry['player_' + side + '_id'])) return name;
    return sides.map((side, i) => {
        const id = entry['player_' + side + '_id'];
        const label = entry['player_' + side + '_name'];
        return <React.Fragment key={side}>{i > 0 && ' / '}
            {id ? <button type="button" aria-haspopup="dialog" onClick={() => onPlayer(id)}>{label}</button> : label}
        </React.Fragment>;
    });
}

export function LiveCourtScore({ match, teams, sets, entries, onPlayer, children }) {
    const names = pairNames(match, teams);
    const rows = savedSets(match, sets);
    const summary = !match.americano_fixture_key && matchScoreText(match, names ? [] : sets, match.timedGames);
    return <>
        <CourtIllustration occupied={match.status === 'in_progress'} />
        {names ? <div className="tm-court-scores" style={{
            gridTemplateColumns: rows.length ? `minmax(0, 1fr) repeat(${rows.length}, minmax(34px, 9%))` : undefined,
        }}>
            <small>{children}</small>
            {rows.map(set => <small key={set.set_number}>{match.timedGames ? 'Games' : 'Set ' + set.set_number}</small>)}
            {['one', 'two'].map((side, i) => <React.Fragment key={side}>
                <strong><Team entry={entries.find(entry => entry.id === match['entry_' + side + '_id'])}
                    name={names[i]} onPlayer={onPlayer}/></strong>
                {rows.map(set => <b key={set.set_number}>
                    <span className="tm-sr-only">{match.timedGames ? 'Games' : 'Set ' + set.set_number}, </span>
                    {set['entry_' + side + '_games']}<sup>{set['entry_' + side + '_tiebreak']}</sup>
                </b>)}
            </React.Fragment>)}
        </div> : <div><small>{children}</small><h3>{match.label}</h3></div>}
        {summary && <strong>{summary}</strong>}
    </>;
}

function CourtRow({ court, teams, sets, divisions, panel, selected, onSelect }) {
    const { name, match } = court;
    const number = /^Court (\d+)$/i.exec(name)?.[1];
    const names = match && pairNames(match, teams);
    const rows = match ? savedSets(match, sets) : [];
    const live = match?.status === 'in_progress';
    const done = match && RESOLVED.includes(match.status);
    const label = !match ? 'Idle' : live ? 'Live' : done ? 'Finished' : 'Next';
    return <button type="button" aria-pressed={selected} aria-controls={panel} onClick={onSelect}>
        {number && <strong><span className="tm-sr-only">Court </span>{number.padStart(2, '0')}</strong>}
        <span className="tm-court-info">
            {!number && <b>{name}</b>}
            <span className="tm-court-meta">
                <span className={live ? 'is-live' : ''}>{label}</span>
                <span>{divisions.find(d => d.id === match?.division_id)?.name}</span>
            </span>
            {!match ? <span className="muted">No listed match</span>
                : !live && !done ? <span>{match.scheduled_start ? localTime(match.scheduled_start) + ' · ' : ''}{match.round_label || match.label}</span>
                    : names ? names.map((team, i) => <span key={i} className="tm-court-pair">
                        <span>{team}</span>
                        <b>{rows.length ? rows.map(set => set[i === 0 ? 'entry_one_games' : 'entry_two_games']).join('  ')
                            : match.result_summary?.[i]}</b>
                    </span>) : <span>{match.label}</span>}
        </span>
    </button>;
}

function useCourtTime() {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 10000);
        return () => clearInterval(timer);
    }, []);
    return now;
}

export default function LiveCourts({ matches, teams, data, renderMatch, selection, select, expanded, toggle, onSchedule, children }) {
    const panel = useId();
    const now = useCourtTime();
    const { courts, active, total, completed, liveCount } = courtBoard(matches, venueDays(data.playDays || [], data.draws || []), selection, localDay(now.toISOString()));
    const event = data.event;
    const days = [...new Set((data.playDays || []).filter(day => day.is_active).map(day => day.play_date))].sort();
    const today = localDay(now.toISOString());
    const day = days.find(date => date >= today) || days.at(-1) || event.start_date;
    const date = day && new Date(day.slice(0, 10) + 'T12:00:00+02:00');
    const start = date && Number.isFinite(date.getTime()) &&
        date.toLocaleDateString('en-GB', { timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'short', year: 'numeric' });
    const pairs = new Set(matches.filter(m => !m.americano_fixture_key && m.status !== 'cancelled')
        .flatMap(m => [m.entry_one_id, m.entry_two_id]).filter(Boolean));
    const detail = [expanded ? event.venue : event.event_name, start, days.length > 1 && 'Day ' + (days.indexOf(day) + 1) + ' of ' + days.length,
        pairs.size > 0 && pairs.size + (pairs.size === 1 ? ' pair' : ' pairs')];
    return <>
        <header className="tm-control-heading">
            <div>
                <h2>{expanded ? event.event_name : 'Court control'}</h2>
                <p>{detail.filter(Boolean).join(' · ')}</p>
            </div>
            <div className="tm-court-progress">
                <span>Matches finished <b>{completed} <span>/ {total}</span></b></span>
                <div aria-hidden="true"><i style={{ width: (total ? completed / total * 100 : 0) + '%' }}/></div>
            </div>
            <div className="tm-actions">
                <time dateTime={now.toISOString()}>{localTime(now.toISOString())} <small>SAST</small></time>
                <button type="button" className="tm-button" onClick={toggle} data-court-screen="">
                    {expanded ? <><Minimize2 size={16}/>Exit full screen</> : <><Maximize2 size={16}/>Full screen</>}
                </button>
                {onSchedule && <button type="button" className="tm-button primary" onClick={onSchedule}>Schedule <ArrowRight size={16}/></button>}
            </div>
        </header>
        {active ? <section className="tm-court-board">
            <div className="tm-court-list">
                <h3>Courts <span className={liveCount ? 'is-live' : 'muted'}>{liveCount} live</span></h3>
                <div role="group" aria-label="Live courts">
                    {courts.map(court => <CourtRow key={court.key} court={court} teams={teams}
                        sets={data.sets} divisions={data.divisions} panel={panel}
                        selected={court === active} onSelect={() => select(court.key)}/>)}
                </div>
            </div>
            <div id={panel} className="tm-court-detail">{active.match ? renderMatch(active.match, { now })
                : <article className="tm-live-card">
                    <div className="tm-between"><strong>{active.name}</strong><span className="tm-status">Idle</span></div>
                    <CourtIllustration />
                    <p className="muted">No match listed for this court in the current view.</p>
                </article>}
            </div>
        </section> : <section className="tm-panel"><h3>Now playing · 0</h3><p className="muted">No matches are marked live.</p></section>}
        {children(active?.match)}
    </>;
}
