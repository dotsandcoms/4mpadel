import React, { useEffect, useState } from 'react';
import EventMessagingPicker from './EventMessagingPicker';
import { supabase } from '../../supabaseClient';

export default function EventMessagingPreview({ email }) {
    const [query, setQuery] = useState('');
    const [events, setEvents] = useState([]);
    const [selected, setSelected] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);

    useEffect(() => {
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const { data, error: issue } = await supabase.rpc('messaging_event_directory_preview', { p_email: email, p_query: query });
                if (issue) throw issue;
                if (!cancelled) setEvents(data);
            } catch {
                if (!cancelled) {
                    setEvents([]);
                    setError(true);
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        }, 250);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [email, query]);

    const search = value => {
        if (value === query) return;
        setLoading(true);
        setError(false);
        setQuery(value);
    };

    return <section className="em-dashboard space-y-6 text-white" aria-label="Event messaging preview">
        <p className="text-sm text-gray-400">Testing mode shows the events this account can manage. Sign in as the organisation to open conversations and send messages.</p>
        <EventMessagingPicker events={events} selected={selected} onSelect={id => setSelected(events.find(event => String(event.id) === id))}
            onSearch={search} loading={loading} />
        {error && <p role="alert" className="text-sm text-red-200">Could not load this account’s events.</p>}
    </section>;
}
