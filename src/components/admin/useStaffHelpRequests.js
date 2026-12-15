import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { helpRequestApi } from '../../pages/admin-preview/reviewHelpRequests.js';

const noChange = () => {};

async function readStaffThread(request, data, eventId) {
    const page = await request('read', data);
    // The shared endpoint can also return the actor's own player requests.
    if (page?.request?.canManage !== true || (eventId && String(page.request.eventId) !== eventId)) {
        const error = new Error('This help request is unavailable for your staff access.');
        error.code = '42501';
        throw error;
    }
    return page;
}

export function useStaffHelpRequests({ revision = 0, initialTicket = null, onChange = noChange, onCloseTicket, eventId, request = helpRequestApi } = {}) {
    const [signedIn, setSignedIn] = useState(false);
    const [rows, setRows] = useState([]), [next, setNext] = useState(null), [status, setStatus] = useState(''), [team, setTeam] = useState(''), [query, setQuery] = useState('');
    const [thread, setThread] = useState(null), [body, setBody] = useState(''), [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [threadError, setThreadError] = useState('');
    const [cursors, setCursors] = useState([null]);
    const cursor = cursors.at(-1);
    const pendingTicket = useRef(initialTicket);
    const alive = useRef(true), generation = useRef(0), readGeneration = useRef(0), fetching = useRef(false), sending = useRef(false), owner = useRef(null), retry = useRef(null);
    const clear = useCallback(() => { generation.current++; readGeneration.current++; setRows([]); setNext(null); setCursors([null]); setThread(null); setBody(''); setError(''); setThreadError(''); setBusy(false); setLoading(false); fetching.current = false; sending.current = false; retry.current = null; setSignedIn(false); }, []);
    const handleThreadError = useCallback(error => {
        if (error.code === '42501') {
            readGeneration.current++;
            sending.current = false;
            retry.current = null;
            setBusy(false);
            setThread(null);
            setBody('');
        }
        setThreadError(error.message);
    }, []);
    const authenticate = useCallback(async () => {
        const version = generation.current;
        try {
            const { data, error: issue } = await supabase.auth.getSession();
            if (issue) throw new Error('Could not check your sign-in. Try again.');
            if (!alive.current || version !== generation.current || document.hidden) return;
            setSignedIn(Boolean(data.session?.user));
        } catch (e) { if (alive.current && version === generation.current) setError(e.message); }
    }, []);
    useEffect(() => {
        alive.current = true;
        const { data } = supabase.auth.onAuthStateChange((_event, session) => { if (owner.current !== session?.user.id) { owner.current = session?.user.id; clear(); } setTimeout(() => { if (alive.current) void authenticate(); }, 0); });
        void authenticate();
        const visibility = () => { if (document.hidden) clear(); else void authenticate(); };
        document.addEventListener('visibilitychange', visibility);
        return () => { alive.current = false; generation.current++; readGeneration.current++; data.subscription.unsubscribe(); document.removeEventListener('visibilitychange', visibility); };
    }, [authenticate, clear]);
    const load = useCallback(async () => {
        if (!signedIn || document.hidden || fetching.current) return;
        fetching.current = true; setLoading(true); const version = generation.current;
        try {
            const page = await request('list', { staff: true, status, team, query, ...(eventId ? { eventId } : {}), ...(cursor || {}) });
            if (!alive.current || version !== generation.current) return;
            setRows(page.rows); setNext(page.next); setError('');
        } catch (e) {
            if (alive.current && version === generation.current) {
                setRows([]); setNext(null); setError(e.message);
                if (e.code === '42501') handleThreadError(e);
            }
        }
        finally { if (alive.current && version === generation.current) { fetching.current = false; setLoading(false); } }
    }, [signedIn, status, team, query, cursor, eventId, request, handleThreadError]);
    useEffect(() => {
        generation.current++; fetching.current = false; setRows([]); setNext(null);
        if (!signedIn) return;
        const timer = setTimeout(() => void load(), query.trim() ? 250 : 0);
        const refresh = setInterval(() => void load(), 30000);
        return () => { clearTimeout(timer); clearInterval(refresh); generation.current++; };
    }, [load, signedIn, query]);
    const open = useCallback(async id => {
        if (!signedIn || document.hidden) return;
        const version = ++readGeneration.current; sending.current = false; setBusy(false); setThread(null); setBody(''); retry.current = null; setError(''); setThreadError('');
        try { const page = await readStaffThread(request, { id }, eventId); if (alive.current && version === readGeneration.current) { setThread(page); const latest = page.messages.at(-1); if (latest) { await request('mark_read', { id, messageId: latest.id }); if (alive.current && version === readGeneration.current) { onChange(); void load(); } } } }
        catch (e) { if (alive.current && version === readGeneration.current) handleThreadError(e); }
    }, [eventId, handleThreadError, load, onChange, signedIn, request]);
    useEffect(() => { pendingTicket.current = initialTicket; }, [initialTicket]);
    useEffect(() => {
        if (signedIn && pendingTicket.current) {
            const id = pendingTicket.current; pendingTicket.current = null; void open(id);
        }
    }, [signedIn, initialTicket, open]);
    const act = async (action, data = {}) => {
        if (!thread || sending.current) return;
        if (thread.request.status === 'resolved' && ['reply', 'escalate'].includes(action)) { setThreadError('This request is resolved. Reopen it before sending a message.'); return; }
        const version = readGeneration.current, id = thread.request.id; sending.current = true; setBusy(true); setThreadError('');
        try {
            await request(action, { id, ...data });
            if (!alive.current || version !== readGeneration.current) return;
            const page = await readStaffThread(request, { id }, eventId);
            if (!alive.current || version !== readGeneration.current) return;
            setThread(page); onChange(); if (action === 'reply') { setBody(''); retry.current = null; } void load();
        } catch (e) { if (alive.current && version === readGeneration.current) handleThreadError(e); }
        finally { if (alive.current && version === readGeneration.current) { sending.current = false; setBusy(false); } }
    };
    const ticketId = thread?.request.id;
    const refreshThread = useCallback(async () => {
        if (!ticketId || !signedIn || document.hidden || sending.current) return;
        const version = readGeneration.current;
        const isCurrent = () => alive.current && version === readGeneration.current && !sending.current;
        try {
            const page = await readStaffThread(request, { id: ticketId }, eventId);
            if (!isCurrent()) return;
            const latest = page.messages.at(-1);
            if (latest) {
                await request('mark_read', { id: ticketId, messageId: latest.id });
                if (!isCurrent()) return;
                onChange();
            }
            setThread(previous => previous?.request.id === ticketId ? {
                ...page,
                messages: [...new Map([...previous.messages, ...page.messages].map(message => [message.id, message])).values()],
                nextMessages: previous.nextMessages,
            } : previous);
            setThreadError('');
        } catch (error) {
            if (isCurrent()) handleThreadError(error);
        }
    }, [signedIn, eventId, handleThreadError, onChange, ticketId, request]);
    useEffect(() => {
        if (!ticketId || !signedIn) return;
        const timer = setInterval(refreshThread, 30000);
        return () => clearInterval(timer);
    }, [signedIn, refreshThread, ticketId]);
    const refreshOnSignal = useEffectEvent(() => {
        if (!signedIn || sending.current) return;
        void load();
        void refreshThread();
    });
    useEffect(() => { refreshOnSignal(); }, [revision]);
    const earlier = async () => {
        if (!thread?.nextMessages || busy) return; setBusy(true); const version = readGeneration.current;
        try { const page = await readStaffThread(request, { id: thread.request.id, ...thread.nextMessages }, eventId); if (alive.current && version === readGeneration.current) setThread(previous => ({ ...previous, messages: [...new Map([...page.messages, ...previous.messages].map(message => [message.id, message])).values()], nextMessages: page.nextMessages })); }
        catch (e) { if (alive.current && version === readGeneration.current) handleThreadError(e); }
        finally { if (alive.current && version === readGeneration.current) setBusy(false); }
    };
    const back = () => {
        if (onCloseTicket) onCloseTicket();
        else {
            const params = new URLSearchParams(window.location.search);
            params.delete('ticket');
            const query = params.toString();
            window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
        }
        readGeneration.current++;
        sending.current = false;
        setBusy(false);
        setThread(null);
        setBody('');
        setThreadError('');
        retry.current = null;
        void load();
    };
    const refresh = () => {
        if (!signedIn) return void authenticate();
        void load();
        void refreshThread();
    };
    const changeQuery = value => { setCursors([null]); setQuery(value); };
    const changeStatus = value => { setCursors([null]); setStatus(value); };
    const changeTeam = value => { setCursors([null]); setTeam(value); };
    const sendReply = () => {
        if (retry.current?.body !== body.trim()) retry.current = { body: body.trim(), key: crypto.randomUUID() };
        void act('reply', { body: retry.current.body, clientId: retry.current.key });
    };
    return {
        signedIn, rows, next, status, team, query, thread, body, setBody, loading, busy,
        error, threadError, cursors, setCursors, open, act, earlier, back, refresh,
        changeQuery, changeStatus, changeTeam, sendReply
    };
}
