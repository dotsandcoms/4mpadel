import React, { useLayoutEffect, useRef, useState } from 'react';

const formatDay = date => new Date(`${date}T12:00:00`).toLocaleDateString('en-ZA', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
});

export default function RoundPlanning({ rounds, days, busy, onChange, onRegenerate, canRegenerate }) {
    const [announcement, setAnnouncement] = useState('');
    const focusAfterMove = useRef(null);

    useLayoutEffect(() => {
        focusAfterMove.current?.focus();
        focusAfterMove.current = null;
    }, [rounds]);

    const updateRound = (key, updates) => {
        onChange(rounds.map(round => round.key === key ? { ...round, ...updates } : round));
    };

    const moveRound = (event, index, direction) => {
        const target = index + direction;
        if (busy || target < 0 || target >= rounds.length) return;
        const next = [...rounds];
        const round = next[index];
        next[index] = next[target];
        next[target] = round;
        focusAfterMove.current = event.currentTarget;
        onChange(next);
        setAnnouncement(`${round.divisionName} · ${round.label} moved to position ${target + 1} of ${rounds.length}.`);
    };

    return <details className="tm-panel">
        <summary>Round planning</summary>
        <div className="tm-stack">
            <p className="muted">Set the order, playing day and earliest start for unpinned matches when you generate the next private draft. Court hours, player rest and earlier matches still apply.</p>
            <span className="tm-sr-only" role="status">{announcement}</span>
            {rounds.map(({ key, divisionName, label, matchCount, playDate, earliestTime }, index) => {
                const selectedDay = days.find(day => day.play_date === playDate);
                const unavailableDay = Boolean(playDate && !selectedDay);
                return <fieldset className="tm-panel tm-stack tm-round-planning-row" key={key} disabled={busy}>
                    <legend>{divisionName} · {label}</legend>
                    <div className="tm-between">
                        <span className="muted">{matchCount} {matchCount === 1 ? 'match' : 'matches'}</span>
                        <div className="tm-actions">
                            <button type="button" className="tm-button quiet" aria-disabled={index === 0}
                                onClick={event => moveRound(event, index, -1)}>Move up</button>
                            <button type="button" className="tm-button quiet" aria-disabled={index === rounds.length - 1}
                                onClick={event => moveRound(event, index, 1)}>Move down</button>
                        </div>
                    </div>
                    <div className="tm-field-row">
                        <label className="tm-field">Playing day
                            <select className="tm-input" value={playDate} aria-invalid={unavailableDay || undefined}
                                onChange={event => updateRound(key, { playDate: event.target.value })}>
                                <option value="">Any available day</option>
                                {unavailableDay && <option value={playDate} disabled>{formatDay(playDate)} · unavailable</option>}
                                {days.map(day => <option key={day.play_date} value={day.play_date}>{formatDay(day.play_date)}</option>)}
                            </select>
                        </label>
                        <label className="tm-field">Earliest start (SAST)
                            <input className="tm-input" type="time" value={earliestTime}
                                onChange={event => updateRound(key, { earliestTime: event.target.value })} />
                        </label>
                    </div>
                </fieldset>;
            })}
            {onRegenerate && <div className="tm-actions">
                <button type="button" className="tm-button primary" disabled={busy || !canRegenerate} onClick={onRegenerate}>Regenerate unpinned matches</button>
            </div>}
        </div>
    </details>;
}
