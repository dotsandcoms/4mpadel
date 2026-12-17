import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../supabaseClient';

async function rpc(action, data = {}) {
    const result = await supabase.rpc(action === 'event_directory' ? 'messaging_event_directory' : action === 'event_analytics' ? 'messaging_event_analytics' : action === 'admin_inbox_page' ? 'messaging_admin_inbox' : 'messaging_api', action === 'event_directory' ? { p_query: data.query || '' } : action === 'event_analytics' ? { p_event: data.eventId } : action === 'admin_inbox_page' ? { p_data: data } : { p_action: action, p_data: data });
    if (result.error) {
        if (['PGRST202', '42883'].includes(result.error.code)) throw new Error('Messaging is awaiting its database deployment.');
        const message = result.error.message || '';
        throw new Error(/^(Sign in|Messaging is|Complete your|Verify your|Event messaging|This conversation|You cannot|Write a message|You’re sending|This message|Choose an|Choose a|Confirm your|Messaging support|Messaging access|Choose up to|Choose private|Choose at least|Write a group|This group|You have reached|This message retry)/.test(message) && message.length < 240 ? message : 'Messaging could not complete this action. Please try again.');
    }
    return result.data;
}
export function useEventMessaging({ initialEventId = '', initialActorId = null, eventOnly = false, refreshCounts } = {}) {
    const [workspace, setWorkspace] = useState('events');
    const [chosenEvent, setChosenEvent] = useState(null);
    const [events, setEvents] = useState([]), [eventId, setEventId] = useState(initialEventId), [channels, setChannels] = useState([]), [kind, setKind] = useState('event_announcements');
    const [page, setPage] = useState(null), [body, setBody] = useState(''), [review, setReview] = useState(false), [status, setStatus] = useState(null);
    const [error, setError] = useState(''), [busy, setBusy] = useState(false), [feedback, setFeedback] = useState('');
    const [support, setSupport] = useState([]), [reply, setReply] = useState(null);
    const [analytics, setAnalytics] = useState(null), [eventQuery, setEventQuery] = useState('');
    const [directoryLoading, setDirectoryLoading] = useState(true), [directoryError, setDirectoryError] = useState('');
    const directoryEpoch = useRef(0), audienceEpoch = useRef(0), authEpoch = useRef(0);
    const [targetDivisions, setTargetDivisions] = useState(null), [audience, setAudience] = useState(null), [audienceLoading, setAudienceLoading] = useState(false);
    const [individual, setIndividual] = useState(false), [player, setPlayer] = useState(null);
    // Staff without a player profile have no personal inbox. Use the permission
    // returned for the current event, independently of personal chat access.
    const playerAccess = String(analytics?.event?.id) === eventId && (analytics.privateMessaging ??
        Boolean(status?.groupsEnabled && !status.eventStaffOnly && !status.needsBirthDate && status.interactive !== false));
    const playerNotice = analytics?.event?.postingOpen === false ? 'Private messaging is closed for this event.'
        : playerAccess ? '' : status?.needsBirthDate ? 'Add your date of birth to your player profile to use private messaging.'
        : !status?.rulesAccepted ? 'Accept the messaging rules above to message a player.'
        : 'Private messaging is unavailable for this event.';
    const [reports, setReports] = useState([]), [entrants, setEntrants] = useState([]), [approval, setApproval] = useState('');
    const eventReady = Boolean(status?.enabled);
    const canUsePlayerMessages = Boolean(!eventOnly && status?.enabled && status.groupsEnabled && !status.eventStaffOnly);
    const version = useRef(0), alive = useRef(true), sending = useRef(false), retry = useRef(null), owner = useRef(initialActorId);
    const conversation = channels.find(c => c.kind === kind);
    // Event selection clears the previous conversation, while account changes
    // and backgrounding also clear private support evidence.
    const clearEvent = useCallback(() => { version.current++; audienceEpoch.current++; setAudience(null); setTargetDivisions(null); setIndividual(false); setPlayer(null); setAnalytics(null); setPage(null); setBody(''); setReply(null); setReports([]); setEntrants([]); setChannels([]); setReview(false); setError(''); setFeedback(''); retry.current = null; }, []);
    const clear = useCallback(() => { authEpoch.current++; directoryEpoch.current++; clearEvent(); setChosenEvent(null); setSupport([]); setStatus(null); setBusy(false); setDirectoryLoading(true); setDirectoryError(''); }, [clearEvent]);
    const load = useCallback(async () => {
        if (document.hidden) return;
        const epoch = ++authEpoch.current;
        try {
            const nextStatus = await rpc('status');
            if (!alive.current || epoch !== authEpoch.current || document.hidden) return;
            setStatus(nextStatus);
            if (!nextStatus.supportAllowed) setSupport([]);
        } catch (problem) {
            if (alive.current && epoch === authEpoch.current) {
                setStatus(null);
                setError(problem.message);
            }
        }
    }, []);
    useEffect(() => {
        alive.current = true;
        const { data } = supabase.auth.onAuthStateChange((_event, session) => {
            if (owner.current !== session?.user.id) { owner.current = session?.user.id; clear(); setEvents([]); setStatus(null); setEventId(''); setEventQuery(''); setWorkspace('events'); }
            setTimeout(() => { if (alive.current) void load(); }, 0);
        });
        void load();
        const hidden = () => { if (document.hidden) clear(); else void load(); };
        document.addEventListener('visibilitychange', hidden);
        return () => { alive.current = false; data.subscription.unsubscribe(); document.removeEventListener('visibilitychange', hidden); };
    }, [load, clear]);
    const open = useCallback(async () => {
        if (!eventId || !eventReady || document.hidden) return;
        const epoch = ++version.current;
        try {
            const event = Number(eventId);
            const stats = await rpc('event_analytics', { eventId: event });
            if (!alive.current || epoch !== version.current) return;
            if (String(stats?.event?.id) !== eventId) throw new Error('This event is unavailable for messaging.');
            // The shared open RPC also serves players. Admin only opens a manager channel.
            const next = (await rpc('open_event', { eventId: event })).filter(channel => channel.manager === true);
            if (!alive.current || epoch !== version.current) return;
            if (!next.length) throw new Error('Event messaging access denied.');
            const selected = next.find(channel => channel.kind === kind);
            const result = selected ? await rpc('read', { conversationId: selected.id }) : null;
            if (!alive.current || epoch !== version.current) return;
            setChannels(next); setPage(result); setAnalytics(stats); setError('');
            if (selected && result?.messages?.length) await rpc('mark_read', { conversationId: selected.id, seq: result.messages.at(-1).seq });
            if (alive.current && epoch === version.current) refreshCounts?.();
        } catch (e) { if (alive.current && epoch === version.current) { clearEvent(); setChosenEvent(null); setError(e.message); } }
    }, [clearEvent, eventId, kind, eventReady, refreshCounts]);
    useEffect(() => { audienceEpoch.current++; setTargetDivisions(null); setIndividual(false); setPlayer(null); setAudience(null); setPage(null); setChannels([]); setBody(''); setReply(null); setReview(false); setReports([]); setEntrants([]); void open(); }, [open]);
    useEffect(() => {
        if (eventOnly || !eventReady) return;
        const epoch = ++directoryEpoch.current;
        setDirectoryLoading(true);
        setDirectoryError('');
        const timer = setTimeout(() => {
            void rpc('event_directory', { query: eventQuery }).then(rows => {
                if (!Array.isArray(rows)) throw new Error('Could not load your events. Search again to retry.');
                if (alive.current && epoch === directoryEpoch.current) setEvents(rows);
            }).catch(e => { if (alive.current && epoch === directoryEpoch.current) { setEvents([]); setDirectoryError(e.message); } })
                .finally(() => { if (alive.current && epoch === directoryEpoch.current) setDirectoryLoading(false); });
        }, 250);
        return () => { clearTimeout(timer); if (directoryEpoch.current === epoch) directoryEpoch.current = epoch + 1; };
    }, [eventOnly, eventReady, status, eventQuery]);
    const targetKey = targetDivisions === null ? 'all' : targetDivisions.join(',');
    useEffect(() => {
        const request = ++audienceEpoch.current;
        if (!eventReady || individual || kind !== 'event_announcements' || !conversation?.id) { setAudience(null); setAudienceLoading(false); return; }
        setAudienceLoading(true);
        const timer = setTimeout(() => {
            void rpc('audience', { conversationId: conversation.id, divisionIds: targetKey === 'all' || !targetKey ? null : targetKey.split(',') })
                .then(result => { if (alive.current && request === audienceEpoch.current) setAudience(result); })
                .catch(e => { if (alive.current && request === audienceEpoch.current) { setAudience(null); setError(e.message); } })
                .finally(() => { if (alive.current && request === audienceEpoch.current) setAudienceLoading(false); });
        }, 180);
        return () => clearTimeout(timer);
    }, [eventReady, kind, conversation?.id, targetKey, analytics?.generatedAt, individual]);
    const topicIds = channels.map(row => row.id).sort().join(',');
    useEffect(() => {
        // The player inbox manages its own subscription to the same user topic.
        if (!eventReady || !eventId || kind === 'players') return;
        let cancelled = false, debounce, repair;
        const sockets = [], joined = new Set();
        let expected = 1;
        const refresh = () => {
            if (document.hidden || sending.current || debounce) return;
            debounce = setTimeout(() => { debounce = null; if (!cancelled) void open(); }, 1000);
        };
        void supabase.auth.getSession().then(async ({ data }) => {
            if (cancelled || !data.session) return;
            await supabase.realtime.setAuth(data.session.access_token);
            if (cancelled) return;
            const names = [`messaging:${data.session.user.id}`, ...topicIds.split(',').filter(Boolean).map(id => `messaging-thread:${id}`)];
            expected = names.length;
            for (const name of names) sockets.push(supabase.channel(name, { config: { private: true } })
                .on('broadcast', { event: 'inbox_changed' }, refresh).subscribe(state => {
                    if (state === 'SUBSCRIBED') joined.add(name); else joined.delete(name);
                }));
        }).catch(() => {});
        const recover = () => { if (joined.size < expected) refresh(); repair = setTimeout(recover, 30000 + Math.random() * 15000); };
        repair = setTimeout(recover, 30000 + Math.random() * 15000);
        const focus = () => refresh();
        window.addEventListener('focus', focus);
        return () => { cancelled = true; clearTimeout(debounce); clearTimeout(repair); window.removeEventListener('focus', focus); for (const socket of sockets) void supabase.removeChannel(socket); };
    }, [eventReady, eventId, topicIds, kind, open]);
    const act = async (action, payload = {}, success = 'Saved') => {
        if (sending.current) return; sending.current = true; setBusy(true); setError(''); setFeedback('');
        const epoch = version.current;
        try {
            await rpc(action, { conversationId: conversation?.id, ...payload });
            if (!alive.current || epoch !== version.current) return;
            setFeedback(success);
            if (action === 'resolve_report') setReports(rows => rows.filter(row => row.id !== payload.reportId));
            if (action === 'support_resolve') setSupport(rows => rows.filter(row => row.id !== payload.reportId));
            if (action === 'accept_rules') await load();
            if (alive.current && epoch === version.current) await open();
        } catch (e) { if (alive.current && epoch === version.current) setError(e.message); }
        finally { sending.current = false; if (alive.current) setBusy(false); }
    };
    const publish = async () => {
        if (!conversation?.canSend || sending.current || !body.trim()) return;
        if (individual) {
            if (!playerAccess || playerNotice || !player || kind !== 'event_announcements' || body.length > 4000
                || !Number.isSafeInteger(Number(player.id)) || Number(player.id) < 1 || String(analytics?.event?.id) !== eventId) return;
        } else if (kind === 'event_announcements' && (audienceLoading || !audience || targetDivisions?.length === 0)) return;
        const payload = individual
            ? { scope: 'event:' + eventId, mode: 'private', playerIds: [Number(player.id)], body: body.trim() }
            : { conversationId: conversation.id, body: body.trim(), replyId: reply?.id, ...(kind === 'event_announcements' ? { divisionIds: targetDivisions } : {}) };
        const fingerprint = JSON.stringify(payload);
        const key = retry.current?.fingerprint === fingerprint ? retry.current.key : crypto.randomUUID();
        retry.current = { fingerprint, key };
        if (sending.current) return; sending.current = true; setBusy(true); setError(''); setFeedback('');
        const epoch = version.current;
        try {
            const result = await rpc(individual ? 'admin_send' : 'send', { ...payload, clientId: key });
            if (!alive.current || epoch !== version.current) return;
            if (individual) {
                const receipt = result?.[0];
                if (result?.length !== 1 || !receipt?.id || receipt.status !== 'sent') {
                    throw new Error('Delivery could not be confirmed. Check Player messages before trying again.');
                }
                setFeedback('Private message sent to ' + player.name + '.');
                setBody(''); setPlayer(null); setReview(false); retry.current = null;
                refreshCounts?.();
                return;
            }
            setBody(''); setReply(null); setReview(false); retry.current = null; setFeedback(kind === 'event_announcements' ? 'Announcement published.' : 'Message sent.'); await open();
        } catch (e) { if (alive.current && epoch === version.current) setError(e.message); }
        finally { sending.current = false; if (alive.current) setBusy(false); }
    };
    const loadReports = async () => { if (!conversation) return; const epoch = version.current; try { const rows = await rpc('reports', { conversationId: conversation.id }); if (alive.current && epoch === version.current) setReports(rows); } catch (e) { if (alive.current && epoch === version.current) setError(e.message); } };
    const loadEntrants = async () => { if (!conversation) return; const epoch = version.current; try { const rows = await rpc('entrants', { conversationId: conversation.id }); if (alive.current && epoch === version.current) setEntrants(rows); } catch (e) { if (alive.current && epoch === version.current) setError(e.message); } };
    const eventPanel = {
        events, selected: analytics?.event || chosenEvent || events.find(event => String(event.id) === eventId),
        eventQuery, directoryLoading, directoryError, analytics, page, channels, kind, audience, targetDivisions, audienceLoading,
        onSearch: query => {
            if (query === eventQuery) return;
            directoryEpoch.current++;
            setDirectoryLoading(true);
            setDirectoryError('');
            setEventQuery(query);
        },
        onSelect: id => {
            const event = events.find(item => String(item.id) === id);
            if (eventOnly || !event || id === eventId || directoryLoading) return;
            clearEvent();
            setChosenEvent(event);
            setEventId(id);
        },
        individual, player, playerAccess, playerNotice, rpc, owner: owner.current,
        onTargetPlayer: value => {
            if (busy || !playerAccess || playerNotice) return;
            if (!individual) setBody('');
            setIndividual(true); setPlayer(value); setTargetDivisions(null);
            setReview(false); setError(''); setFeedback(''); retry.current = null;
        },
        onTargetDivisions: value => {
            if (individual) setBody('');
            setIndividual(false); setPlayer(null); setError(''); setFeedback('');
            audienceEpoch.current++; setTargetDivisions(value); setReview(false); setAudienceLoading(true); retry.current = null;
        },
        onKind: value => {
            if (busy || value === kind) return;
            setBody(''); setReview(false); setIndividual(false); setPlayer(null);
            setFeedback(''); setKind(value);
        }, reply,
        onReply: message => { setReply(message); setReview(false); },
        onCancelReply: () => { setReply(null); setReview(false); },
        body, onBody: value => { setBody(value); setReview(false); }, review, busy,
        onPublish: () => { if (review) void publish(); else setReview(true); }, onRefresh: open, onAction: act,
        onReports: loadReports, onEntrants: loadEntrants, reports, entrants, approval, onApproval: setApproval,
        onEarlier: async () => {
            if (!conversation || !page?.next) return;
            const epoch = version.current;
            try {
                const prior = await rpc('read', { conversationId: conversation.id, before: page.next });
                if (alive.current && epoch === version.current) setPage(old => old ? { ...old, messages: [...prior.messages, ...old.messages].slice(0, 300), next: prior.next } : old);
            } catch (e) { if (alive.current && epoch === version.current) setError(e.message); }
        },
    };
    const loadSupport = async () => {
        if (!status?.supportAllowed) return;
        const epoch = version.current;
        try {
            const rows = await rpc('support_reports');
            if (alive.current && epoch === version.current) setSupport(rows);
        } catch (e) { if (alive.current && epoch === version.current) setError(e.message); }
    };
    return {
        workspace: canUsePlayerMessages ? workspace : 'events', setWorkspace, canUsePlayerMessages, status, error: error || directoryError, feedback, busy,
        owner, rpc, eventId, open, load, act, support, eventPanel, loadSupport
    };
}
