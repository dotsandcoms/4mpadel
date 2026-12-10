import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { Toaster } from 'sonner';
import { supabase } from './supabaseClient';
import NativeTournamentDraw from './pages/NativeTournamentDraw';
import { isExactPublicRehearsalEvent, publicRehearsalPaths, publicRehearsalEventFields } from './utils/publicRehearsalEvent.js';
import './tournament-rehearsal.css';

const fixture = typeof __TOURNAMENT_REHEARSAL__ === 'undefined' ? null : __TOURNAMENT_REHEARSAL__;
const fixturePaths = fixture ? publicRehearsalPaths(fixture) : [];

function RehearsalStatus({ loading = false }) {
    return <main className="pt-page pt-rehearsal-page"><div className="pt-shell">
        <p className="pt-eyebrow">Fictional staging rehearsal</p>
        {loading ? <p role="status">Checking the tournament…</p> : <h1>Tournament rehearsal unavailable</h1>}
    </div></main>;
}

function PublicRehearsalDraw() {
    const [record, setRecord] = useState({ loading: true });
    const [rehearsalRevision, setRehearsalRevision] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            try {
                const { data, error } = await supabase.from('calendar').select(publicRehearsalEventFields(fixture))
                    .eq('id', fixture.eventId).eq('slug', fixture.slug).abortSignal(controller.signal).maybeSingle();
                if (!controller.signal.aborted) setRecord({ event: !error && isExactPublicRehearsalEvent(data, fixture) ? data : null });
            } catch {
                if (!controller.signal.aborted) setRecord({ event: null });
            }
        }
        load();
        return () => controller.abort();
    }, []);
    useEffect(() => {
        if (!record.event || !['organiser-review', 'free-organiser-rehearsal'].includes(fixture.kind)) return;
        const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible') setRehearsalRevision(revision => revision + 1);
        }, 15000);
        return () => window.clearInterval(timer);
    }, [record.event]);
    return record.event ? <NativeTournamentDraw event={{ ...record.event, venue_name: record.event.venue }} rehearsal rehearsalRevision={rehearsalRevision} />
        : <RehearsalStatus loading={record.loading} />;
}

function TournamentRehearsal() {
    const { pathname } = useLocation();
    return fixturePaths.includes(pathname) ? <PublicRehearsalDraw /> : <RehearsalStatus />;
}

createRoot(document.getElementById('root')).render(<BrowserRouter><TournamentRehearsal /><Toaster /></BrowserRouter>);
