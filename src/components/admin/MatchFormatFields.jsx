import React from 'react';
import { fourTeamRounds, validCourtNumbers } from '../../utils/timedRoundRobin.js';
import SearchableDropdown from '../SearchableDropdown';
import { ROUND_FORMATS, TIMED_GAMES, isTimedRoundRobin, matchFormatValue, roundFields, roundFormats, selectMatchFormat } from '../../utils/matchFormat.js';

function FormatSelect({ label, value, onChange, disabled, legacy, children }) {
    return <label className={legacy ? 'block text-sm font-semibold text-gray-300' : 'tm-field'}>
        {label}
        <SearchableDropdown aria-label={label} searchable={!legacy} value={value} disabled={disabled}
            className={legacy ? 'mt-2 block w-full rounded-lg border border-white/10 bg-[#151515] px-3 py-2.5 text-white' : 'tm-input'}
            onChange={event => { if (event.target.value !== value) onChange(event.target.value); }}>
            {children}
        </SearchableDropdown>
    </label>;
}

const options = Object.entries(ROUND_FORMATS).map(([value, rule]) => <option key={value} value={value}>{rule.label}</option>);

export function MatchFormatField({ config, onChange, disabled, legacy, teamCount, singleDivision }) {
    if (!['knockout', 'group_only', 'group_knockout'].includes(config.format)) return null;
    const timed = isTimedRoundRobin(config);
    const courts = config.match_format?.courts ?? [1, 2];
    const rounds = teamCount % 2 ? teamCount : teamCount - 1;
    return <>
        <FormatSelect label="Match format" value={matchFormatValue(config)} legacy={legacy} disabled={disabled}
            onChange={value => onChange(selectMatchFormat(config, value))}>
            {config.format === 'group_only' ? <>
                <option value="timed_games_30">{TIMED_GAMES.label}</option>
                {options}
            </> : <>
                <option value="best_of_3">Best of 3 sets</option>
                <option value="one_set">One set</option>
                <option value="by_round">Custom by round</option>
            </>}
        </FormatSelect>
        {timed && <div className={legacy ? 'col-span-full text-sm text-gray-300' : 'tm-notice info tm-timed-rules'} role="status">
            {teamCount > 1 && <strong>One group · {rounds} {rounds === 1 ? 'round' : 'rounds'} × 30 minutes · {teamCount * (teamCount - 1) / 2} matches. </strong>}
            Every team plays every other team once. If games are level at 30 minutes, one golden point decides the winner.
            Rank by wins, then game difference, then head-to-head.
        </div>}
        {timed && singleDivision && teamCount === 4 && <>
            {courts.map((number, index) => <label key={index} className={legacy ? 'block text-sm text-gray-300' : 'tm-field'}>
                Court number for match {index + 1}
                <input type="number" min="1" max="9999" disabled={disabled} value={number}
                    className={legacy ? 'mt-2 block w-full rounded-lg bg-black/30 p-3 text-white' : 'tm-input'}
                    onChange={event => onChange({ ...config, match_format: { ...config.match_format,
                        courts: courts.map((other, i) => i === index ? (event.target.value === '' ? '' : Number(event.target.value)) : other) } })} />
                <small>Rounds 1–3 by seed · {fourTeamRounds.map(round => round[index].join(' v ')).join(' · ')}</small>
            </label>)}
            {!validCourtNumbers(courts) && <p role="alert">Enter two different court numbers from 1 to 9999.</p>}
        </>}
    </>;
}

export function RoundFormatFields({ config, bracketSize, onChange, disabled, legacy }) {
    if (matchFormatValue(config) !== 'by_round') return null;
    const rounds = roundFormats(config);
    return <fieldset className={legacy ? 'rounded-xl border border-white/15 p-4 text-white' : 'tm-panel tm-round-formats'}>
        <legend>Match format by round</legend>
        <div className={legacy ? 'grid gap-3 sm:grid-cols-2 lg:grid-cols-4' : 'tm-field-row'}>
            {roundFields(config, bracketSize).map(([key, label]) => {
                const value = rounds[key] || 'one_set';
                return onChange ? <FormatSelect key={key} label={label} value={value} legacy={legacy} disabled={disabled}
                    onChange={choice => onChange({ ...config, match_format: { ...rounds, [key]: choice } })}>
                    {options}
                </FormatSelect> : <div key={key}><strong>{label}</strong><p>{ROUND_FORMATS[value]?.label}</p></div>;
            })}
        </div>
        {bracketSize < 8 && <small>Only rounds in the draw will use these settings.</small>}
    </fieldset>;
}
