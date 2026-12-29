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
