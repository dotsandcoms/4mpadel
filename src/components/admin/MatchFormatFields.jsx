import React from 'react';
import SearchableDropdown from '../SearchableDropdown';
import { ROUND_FORMATS, matchFormatValue, roundFields, roundFormats, selectMatchFormat } from '../../utils/matchFormat.js';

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

export function MatchFormatField({ config, onChange, disabled, legacy }) {
    if (!['knockout', 'group_only', 'group_knockout'].includes(config.format)) return null;
    return <FormatSelect label="Match format" value={matchFormatValue(config)} legacy={legacy} disabled={disabled}
        onChange={value => onChange(selectMatchFormat(config, value))}>
        {config.format === 'group_only' ? options : <>
            <option value="best_of_3">Best of 3 sets</option>
            <option value="one_set">One set</option>
            <option value="by_round">Custom by round</option>
        </>}
    </FormatSelect>;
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
