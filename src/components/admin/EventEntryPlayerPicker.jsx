import React, { useEffect, useId, useState } from 'react';
import { Loader2, Search, User, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '../../supabaseClient';
import { searchRegistrationPlayers } from '../../utils/adminEventRegistration';
import { createDummyEventPlayer, isDummyEventPlayerEmail } from '../../utils/dummyEventPlayer';

const normalizeEmail = (email) => (email || '').trim().toLowerCase();

export default function EventEntryPlayerPicker({ label, selected, onSelect, otherPlayer, registrations, division, allowDummy, disabled }) {
    const inputId = useId();
    const [mode, setMode] = useState('profile');
    const [search, setSearch] = useState('');
    const [results, setResults] = useState([]);
    const [searching, setSearching] = useState(false);
    const [dummyName, setDummyName] = useState('');
    const query = search.trim();
    const dummyMode = allowDummy && mode === 'dummy';

    useEffect(() => {
        if (selected || dummyMode || query.length < 2) return undefined;
        let cancelled = false;
        const timer = setTimeout(async () => {
            const { data, error } = await searchRegistrationPlayers(supabase, query, 12);
            if (cancelled) return;
            setResults(data);
            setSearching(false);
            if (error) toast.error('Unable to search players. Please try again.');
        }, 300);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [dummyMode, query, selected]);

    const changeSearch = (value) => {
        setSearch(value);
        if (value.trim() === query) return;
        setResults([]);
        setSearching(value.trim().length >= 2);
    };

    const selectDummy = () => {
        if (!disabled && dummyMode && dummyName.trim()) onSelect(createDummyEventPlayer(dummyName));
    };

    return (
        <fieldset className="mb-4" disabled={disabled}>
            <legend className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-gray-400">{label}</legend>
            {selected ? (
                <div className="flex items-center gap-3 rounded-xl border border-padel-green/30 bg-padel-green/5 px-3 py-2.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-white/5">
                        {selected.image_url ? <img src={selected.image_url} alt="" className="h-full w-full object-cover" /> : <User size={16} className="text-gray-500" />}
                    </div>
                    <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-white">{selected.name}</p>
                        <p className="truncate text-[11px] text-gray-400">{isDummyEventPlayerEmail(selected.email) ? 'Dummy player' : selected.email}</p>
                    </div>
                    <button type="button" onClick={() => { changeSearch(''); onSelect(null); }} className="text-[11px] font-bold uppercase tracking-wider text-gray-400 hover:text-white disabled:opacity-40">
                        Change
                    </button>
                </div>
            ) : (
                <>
                    {allowDummy && <div className="mb-2 flex gap-2" role="group" aria-label={`${label} type`}>
                        {[['profile', '4M profile'], ['dummy', 'Dummy player']].map(([value, text]) => (
                            <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}
                                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${mode === value ? 'border-padel-green/50 bg-padel-green/10 text-padel-green' : 'border-white/10 text-gray-400 hover:text-white'}`}>
                                {text}
                            </button>
                        ))}
                    </div>}
                    {dummyMode ? (
                        <>
                            <label htmlFor={inputId} className="mb-1.5 block text-xs text-gray-400">Dummy player name</label>
                            <div className="flex gap-2">
                                <input id={inputId} type="text" value={dummyName} onChange={(e) => setDummyName(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) selectDummy(); }}
                                    placeholder="Full name" className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2.5 text-sm text-white outline-none focus:border-padel-green/50" />
                                <button type="button" onClick={selectDummy} disabled={!dummyName.trim()} className="shrink-0 rounded-lg bg-padel-green/15 px-3 text-xs font-bold text-padel-green hover:bg-padel-green/25 disabled:opacity-40">
                                    Use name
                                </button>
                            </div>
                            <p className="mt-2 text-[11px] text-gray-400">This player will appear in this event only and won’t receive emails.</p>
                        </>
                    ) : (
                        <>
                            <label htmlFor={inputId} className="sr-only">Search 4M players</label>
                            <div className="relative">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600" size={14} />
                                <input id={inputId} type="text" value={search} onChange={(e) => changeSearch(e.target.value)} placeholder="Name or email…"
                                    className="w-full rounded-lg border border-white/10 bg-black/30 py-2.5 pr-3 pl-9 text-sm text-white outline-none focus:border-padel-green/50" />
                            </div>
                            <div className="mt-2 max-h-48 divide-y divide-white/5 overflow-y-auto rounded-xl border border-white/10">
                                {query.length < 2 ? (
                                    <p className="px-3 py-4 text-center text-xs text-gray-500">Type at least 2 characters to search</p>
                                ) : searching ? (
                                    <div className="flex items-center justify-center gap-2 px-3 py-4 text-xs text-gray-400"><Loader2 size={14} className="animate-spin" /> Searching…</div>
                                ) : !results.length ? (
                                    <p className="px-3 py-4 text-center text-xs text-gray-500">No players found</p>
                                ) : results.map((player) => {
                                    const email = normalizeEmail(player.email);
                                    const alreadyEntered = division && registrations.some((row) => row.status !== 'withdrawn'
                                        && row.division === division && [row.email, row.partner_email].some((value) => normalizeEmail(value) === email));
                                    return (
                                        <button key={player.id} type="button" disabled={alreadyEntered || normalizeEmail(otherPlayer?.email) === email}
                                            onClick={() => onSelect(player)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-40">
                                            <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-white/5">
                                                {player.image_url ? <img src={player.image_url} alt="" className="h-full w-full object-cover" /> : <User size={14} className="text-gray-500" />}
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <p className="truncate text-sm font-bold text-white">{player.name}</p>
                                                <p className="truncate text-[11px] text-gray-500">{player.email}</p>
                                            </div>
                                            {alreadyEntered ? <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-amber-400">Entered</span> : <UserPlus size={14} className="shrink-0 text-padel-green" />}
                                        </button>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </>
            )}
        </fieldset>
    );
}
