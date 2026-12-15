import React, { useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient';

export function quickRankingFields(selection, editing) {
    // Absence means the admin did not touch ranking, including on older events.
    if (!selection) return { event: editing ? {} : { sapa_status: 'None' }, division: {} };
    return {
        event: { sapa_status: selection.name, points: selection.points ?? null },
        division: { ranking_tier_id: selection.tierId ?? null, ranking_category: selection.category ?? null },
    };
}

export default function QuickEventSapa({ event, selection, onChange, labelClass, inputClass, fieldProps }) {
    const [rules, setRules] = useState(null);
    const [failed, setFailed] = useState(false);
    const [attempt, retry] = useState(0);
    useEffect(() => {
        let active = true;
        async function readRules() {
            try {
                const { data, error } = await supabase.from('ranking_points_table')
                    .select('tier_id,category,round_code,round_label,display_order,points,ranking_tiers!inner(name,is_active,display_order)')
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

    const winners = rules?.filter(r => r.round_code === 'winner' && r.points > 0);
    const tiers = new Map(winners?.map(rule => [rule.ranking_tiers.name, rule.tier_id]));
    const name = selection?.name || event?.sapa_status || 'None';
    const category = selection ? selection.category : event?._quickDivision?.ranking_category;
    const choices = winners?.filter(rule => rule.tier_id === tiers.get(name)) || [];
    const current = choices.find(rule => rule.category === category);
    const ranked = name !== 'None';
    const changedRule = !selection && current && (event?._quickDivision?.ranking_tier_id !== current.tier_id || event?.points !== current.points);
    const choose = rule => onChange({ name, tierId: tiers.get(name), category: rule?.category, points: rule?.points });

    return <div className="space-y-2">
        <div className="grid gap-4 sm:grid-cols-2">
            <div>
                <label className={labelClass} htmlFor="quick-event-sapa">SAPA status</label>
                <select id="quick-event-sapa" value={name} disabled={!rules} className={inputClass}
                    onChange={e => onChange({ name: e.target.value, tierId: tiers.get(e.target.value) })}>
                    <option value="None">None · No ranking points</option>
                    {ranked && !tiers.has(name) && <option disabled value={name}>{name}</option>}
                    {[...tiers.keys()].map(tier => <option key={tier}>{tier}</option>)}
                </select>
            </div>
            {ranked && <div>
                <label className={labelClass} htmlFor="quick-event-category">Ranking category *</label>
                <select id="quick-event-category" value={current?.category ?? ''} className={inputClass}
                    disabled={!choices.length} {...fieldProps}
                    onChange={e => choose(choices.find(rule => String(rule.category) === e.target.value))}>
                    <option value="">Choose a category</option>
                    {choices.map(rule => <option key={rule.category} value={rule.category}>Category {rule.category} · {rule.points} for first</option>)}
                </select>
            </div>}
        </div>
        {failed ? <p role="alert">Couldn’t load SAPA rules. Existing settings will be kept. <button type="button"
            className="underline" onClick={() => { setFailed(false); retry(n => n + 1); }}>Retry</button></p>
            : ranked && rules && <div className="text-sm">
                {changedRule ? <button className="underline" type="button" onClick={() => choose(current)}>Apply current rule · {current.points} points for first</button>
                    : current ? <><p>Points per player by final place</p>
                        <div className="mt-2 flex flex-wrap gap-2">{rules.filter(r => r.tier_id === current.tier_id && r.category === category).map(r =>
                            <span key={r.round_code} className="rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-900">{r.round_label} · <strong>{r.points} points</strong></span>
                        )}</div>
                        <p className="mt-2">Confirm final standings in Event Manager to award points.</p></>
                        : <p>Choose an active tier and category to enable placement points.</p>}
            </div>}
    </div>;
}
