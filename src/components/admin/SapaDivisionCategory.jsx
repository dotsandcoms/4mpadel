import React from 'react';
import { categoryChoices } from '../../utils/sapaSubmission.js';

export default function SapaDivisionCategory({ division, onChange, className }) {
    return <label className="block">
        <span className="block mb-1.5 text-sm font-medium">SAPA player category</span>
        <select className={className} aria-label={`SAPA category for ${division.name || 'new division'}`}
            value={division.requested_ranking_category ?? ''} onChange={event => onChange(event.target.value)}>
            <option value="">Choose a category</option>
            {categoryChoices.map((label, index) => <option key={label} value={index + 1}>{label}</option>)}
        </select>
        <span className="block mt-1 text-xs">SAPA reviews this level before publication.</span>
    </label>;
}
