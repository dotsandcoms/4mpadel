import { X } from 'lucide-react';
import SearchableDropdown from '../SearchableDropdown';
import { DIVISION_GROUPS, STANDARD_DIVISIONS, divisionNameTaken } from './eventDivisions.js';

export default function QuickDivisionSelect({ savedName, otherDivisions, ...props }) {
    return (
        <SearchableDropdown required {...props}>
            <option value="" disabled hidden>Select a division</option>
            {savedName && !STANDARD_DIVISIONS.includes(savedName) && <option value={savedName}>{savedName}</option>}
            {DIVISION_GROUPS.map(group => (
                <optgroup key={group.label} label={group.label}>
                    {group.items.map(name => (
                        <option key={name} disabled={divisionNameTaken(name, otherDivisions)}>{name}</option>
                    ))}
                </optgroup>
            ))}
        </SearchableDropdown>
    );
}

export function QuickEventDivisionPicker({ names, onChange, editing, searchable, ...props }) {
    const changeSelection = event => {
        if (editing) return onChange([event.target.value]);
        // Native selectedOptions is in menu order. Keep the organiser's first pick primary.
        const selected = Array.from(event.target.selectedOptions, option => option.value);
        onChange([...names.filter(name => selected.includes(name)), ...selected.filter(name => !names.includes(name))]);
    };
    return <>
        <QuickDivisionSelect {...props} multiple={!editing} searchable={!editing || searchable}
            value={editing ? names[0] || '' : names} onChange={changeSelection}
            placeholder="Select one or more divisions" />
        {!editing && names.length > 1 && <>
            <div className="mt-2 flex flex-wrap gap-2">
                {names.map(name => <button key={name} type="button" aria-label={`Remove ${name}`}
                    className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1.5 text-xs font-semibold text-white"
                    onClick={() => onChange(names.filter(value => value !== name))}>
                    {name}<X size={14} aria-hidden="true" />
                </button>)}
            </div>
            <p className="mt-2 text-xs text-gray-400">{names[0]} is primary. All divisions share the format, fee and player limit.</p>
        </>}
    </>;
}

export function QuickDivisionSummary({ form, priceLabel, selectedEntry }) {
    const { divisionNames, ranking } = form;
    return <section className="overflow-x-auto rounded-xl border border-white/10 bg-black/20 p-4">
        <h3 className="mb-3 text-xs font-bold uppercase tracking-wide text-gray-400">Division Summary</h3>
        <table className="w-full min-w-[620px] text-left text-sm">
            <thead><tr className="border-b border-white/10 text-xs text-gray-500">
                <th className="py-2 pr-3">Division</th>
                {ranking?.tierId && <th className="py-2 pr-3">Points category · {ranking.name}</th>}
                <th className="py-2 pr-3">Fee</th><th className="py-2 pr-3">Format</th>
                <th className="py-2 pr-3">Player setup</th><th className="py-2">Capacity</th>
            </tr></thead>
            <tbody>{divisionNames.map(name => {
                const category = ranking?.categories?.[name];
                return <tr key={name} className="text-gray-300">
                    <td className="py-2.5 pr-3 font-medium text-white">{name}</td>
                    {ranking?.tierId && <td className="py-2.5 pr-3">{category
                        ? `${category.categoryLabel} · ${category.points} for first` : 'Choose a category'}</td>}
                    <td className="py-2.5 pr-3">{priceLabel}</td>
                    <td className="py-2.5 pr-3">{form.format || '—'}</td>
                    <td className="py-2.5 pr-3">{selectedEntry}</td>
                    <td className="py-2.5">{form.max_players || '—'} players</td>
                </tr>;
            })}</tbody>
        </table>
    </section>;
}
