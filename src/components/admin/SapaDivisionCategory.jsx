import React from 'react';
import { categoryChoices } from '../../utils/sapaSubmission.js';
import SearchableDropdown from '../SearchableDropdown';

// Match private.is_mens_40_plus_division. Gender and age determine the standings.
// The numeric category selects the points scale for each finishing position.
function isMens40(division) {
    return division.gender?.trim().toLowerCase() === 'men' && division.age_category?.trim() === '40+';
}

export function DivisionRankingCategory({ division, categories, onChange, className, labelClass, searchable = false }) {
    const id = React.useId();
    const mens40 = isMens40(division) && Boolean(division.ranking_tier_id);
    const label = mens40 ? 'Points scale' : 'Ranking category';
    return <>
        {mens40 && <div>
            <span className={labelClass}>Ranking category</span>
            <p className="py-3 text-sm font-semibold">Men’s 40+ only</p>
        </div>}
        <div>
            <label className={labelClass} htmlFor={id}>{label}</label>
            <SearchableDropdown id={id} searchable={searchable} className={className}
                value={division.ranking_category} disabled={!division.ranking_tier_id}
                onChange={event => onChange(event.target.value)}>
                <option value="">{mens40 ? 'Select points scale' : 'Select category'}</option>
                {categories.length < 4 && division.ranking_category === '4' && <option value="4" disabled>Legacy category 4 · choose a division</option>}
                {categories.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
            </SearchableDropdown>
        </div>
    </>;
}

export default function SapaDivisionCategory({ division, onChange, className }) {
    return <label className="block">
        <span className="block mb-1.5 text-sm font-medium">SAPA player category</span>
        <select className={className} aria-label={`SAPA category for ${division.name || 'new division'}`}
            value={division.requested_ranking_category ?? ''} onChange={event => onChange(event.target.value)}>
            <option value="">Choose a category</option>
            {categoryChoices.map((label, index) => <option key={label} value={index + 1}>{label}</option>)}
        </select>
        <span className="block mt-1 text-xs">SAPA reviews this level before publication.{isMens40(division) && ' Points count only toward Men’s 40+.'}</span>
    </label>;
}
