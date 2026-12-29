import { sapaRuleApplies } from '../../utils/sapaSchedule.js';
import { rankingDivisions } from '../../../mobile/src/lib/website/ranking-tiers';
import React, { useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient';

export default function QuickEventSapa({ allowedTiers, event, startDate, divisionNames, categoryOnly = false, selection, onChange, labelClass, inputClass, fieldProps }) {
    const [rules, setRules] = useState(null);
    const [failed, setFailed] = useState(false);
    const [attempt, retry] = useState(0);
    useEffect(() => {
        let active = true;
        async function readRules() {
            try {
                const { data, error } = await supabase.from('ranking_points_table')
                    .select('tier_id,category,round_code,round_label,display_order,points,schedule_version,ranking_tiers!inner(name,is_active,display_order,revised_from)')
                    .eq('ranking_tiers.is_active', true).order('category').order('display_order');
                if (!active) return;
                const valid = data?.filter(r => r.ranking_tiers?.is_active && r.points >= 0);
                if (error || !valid?.some(r => r.round_code === 'winner' && r.points > 0)) throw new Error();
                setRules(valid.sort((a, b) => a.ranking_tiers.display_order - b.ranking_tiers.display_order));
            } catch {
                if (active) setFailed(true);
            }
        }
        readRules();
        return () => { active = false; };
    }, [attempt]);

    const applicable = rules?.filter(rule => sapaRuleApplies(rule, startDate));
    const labelFor = rule => rule.schedule_version === 2 ? rankingDivisions[rule.category - 1] : `Category ${rule.category}`;
    const winners = applicable?.filter(r => r.round_code === 'winner' && r.points > 0);
    const tiers = new Map(winners?.map(rule => [rule.ranking_tiers.name, rule.tier_id]));
    const name = selection?.name || event?.sapa_status || 'None';
    const choices = winners?.filter(rule => rule.tier_id === tiers.get(name)) || [];
    const ranked = name !== 'None';
    const missing = divisionNames.find(division => !selection?.categories?.[division]?.category);
    const choose = (division, rule) => {
        const categories = { ...selection?.categories };
        if (rule) categories[division] = { category: rule.category, categoryLabel: labelFor(rule), points: rule.points };
        else delete categories[division];
        onChange({ name, tierId: tiers.get(name), revisedFrom: choices[0]?.ranking_tiers.revised_from, categories });
    };

    return <div className="space-y-2">
        <div className="grid gap-4 sm:grid-cols-2">
            {!categoryOnly && <div className={divisionNames.length > 1 ? 'sm:col-span-2' : undefined}>
                <label className={labelClass} htmlFor="quick-event-sapa">SAPA status</label>
                <select id="quick-event-sapa" value={name} disabled={!rules} className={inputClass}
                    onChange={e => onChange({ name: e.target.value, tierId: tiers.get(e.target.value) })}>
                    {(!allowedTiers || allowedTiers.includes('None')) && <option value="None">None · No ranking points</option>}
                    {ranked && !tiers.has(name) && <option disabled value={name}>{name}</option>}
                    {[...tiers.keys()].filter(tier => !allowedTiers || allowedTiers.includes(tier)).map(tier => <option key={tier}>{tier}</option>)}
                </select>
            </div>}
            {ranked && divisionNames.map((division, index) => {
                const id = index ? `quick-event-category-${index + 1}` : 'quick-event-category';
                const category = !selection && !categoryOnly ? event?._quickDivision?.ranking_category : selection?.categories?.[division]?.category;
                const current = choices.find(rule => rule.category === category);
                const changedRule = !selection && current && (event?._quickDivision?.ranking_tier_id !== current.tier_id || event?.points !== current.points);
                const matchingRule = choices.find(rule => rule.schedule_version === 2 && labelFor(rule)?.toLowerCase() === division.trim().toLowerCase());
                const mismatch = current && matchingRule && current !== matchingRule;
                const breakdown = current && <div className="mt-2 flex flex-wrap gap-2">
                    {applicable.filter(r => r.tier_id === current.tier_id && r.category === category).map(r =>
                        <span key={r.round_code} className="rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-900">{r.round_label} · <strong>{r.points} points</strong></span>
                    )}
                </div>;
                return <div key={division} className="min-w-0 space-y-2 text-sm">
                    <label className={labelClass} htmlFor={id}>Points category for {division} *</label>
                    <select id={id} required value={current?.category ?? ''} className={inputClass}
                        disabled={!choices.length} {...(division === missing && fieldProps)}
                        onChange={e => choose(division, choices.find(rule => String(rule.category) === e.target.value))}>
                        <option value="">Choose a category</option>
                        {choices.map(rule => <option key={rule.category} value={rule.category}>{labelFor(rule)} · {rule.points} for first</option>)}
                    </select>
                    {mismatch && <p role="alert">The division is named {division}. The selected rule awards {labelFor(current)} points.{' '}
                        <button type="button" className="underline" onClick={() => choose(division, matchingRule)}>
                            Use {division} · {matchingRule.points} points for first
                        </button>
                    </p>}
                    {changedRule && !mismatch
                        ? <button className="underline" type="button" onClick={() => choose(division, current)}>Apply current rule · {current.points} points for first</button>
                        : current && <details open={divisionNames.length === 1}>
                            <summary className="cursor-pointer">Points by finishing position</summary>
                            {breakdown}
                        </details>}
                </div>;
            })}
        </div>
        {failed ? <p role="alert">Couldn’t load SAPA rules. Existing settings will be kept. <button type="button"
            className="underline" onClick={() => { setFailed(false); retry(n => n + 1); }}>Retry</button></p>
            : ranked && rules && <p className="text-sm">{!choices.length ? 'No points categories are available for this tier and date.'
                : !divisionNames.length ? 'Select divisions to choose their points categories.'
                    : 'Confirm final standings in Event Manager to award points.'}</p>}
    </div>;
}
