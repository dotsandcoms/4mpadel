import { formatEventFee } from '../../utils/registrationFinance';
import { addSubaccountPayoutSheet } from '../../utils/eventFinanceExport';
import { calculateEventSettlement, loadEventCashVerification, summarizeEventSettlements } from '../../utils/eventSettlement';
import { hydrateEventLicenses } from '../../utils/licenses';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
    Calendar, Users, CheckCircle, XCircle, Search, Download,
    RefreshCcw, Loader2, AlertCircle, UserPlus, Link2, ExternalLink, Trophy, DollarSign,
    MessageCircle, Check, Trash2, ChevronDown, Mail
} from 'lucide-react';
import { supabase } from '../../supabaseClient';
import { useRankedin } from '../../hooks/useRankedin';
import { toast } from 'sonner';
import logo4m from '../../assets/logo_4m_lowercase.png';
import { buildPlayersByEmailMap, fetchPlayersByEmails } from '../../utils/playerLookup';
import { fetchAllRows } from '../../utils/fetchAllRows';
import { loadFinanceOverviewEvents, loadFinanceOverviewSummaries } from '../../utils/eventFinanceOverviewData';
import { loadManagedEventCompletions, managedEventStage, partitionManagedEvents, setManagedEventCompleted } from '../../utils/eventManagementCompletion';
import {
    findPaymentForRegistration,
    getRegistrationEntryFeePaid,
    isEntryFeeRefund,
    isCompedEntryPayment,
    isLicensePaymentRow,
    registrationCountsAsPaid,
    registrationHasPaystackEntryPayment,
    registrationIsCompedEntry,
    resolveRegistrationPayer,
} from '../../utils/paymentRegistrationMatch';
import { readOverviewCache, writeOverviewCache, invalidateOverviewSummary, clearOverviewCache } from '../../utils/eventFinanceOverviewCache';

const ManualEventRegistrations = React.lazy(() => import('./ManualEventRegistrations'));
const EventBuilder = React.lazy(() => import('./EventBuilder'));

const fmtR = (n) => `R ${Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const EMPTY_ALLOWED_EVENTS = Object.freeze([]);

const registrationCloseState = (value) => {
    if (!value) return { value: '—', label: 'Not set', tone: 'text-gray-600' };
    const closesAt = new Date(value);
    if (Number.isNaN(closesAt.getTime())) return { value: '—', label: 'Not set', tone: 'text-gray-600' };

    const millisecondsLeft = closesAt.getTime() - Date.now();
    if (millisecondsLeft <= 0) return { value: 'Closed', label: '', tone: 'text-red-400' };

    const days = Math.floor(millisecondsLeft / 86400000);
    if (days === 0) return { value: 'Today', label: '', tone: 'text-amber-300' };
    if (days === 1) return { value: '1', label: 'Day', tone: 'text-padel-green' };
    return { value: String(days), label: 'Days', tone: 'text-padel-green' };
};

const getParticipantEntryFee = (p, event) => {
    if (p?._divisionFee != null && p._divisionFee !== '') {
        return Number(p._divisionFee) || 0;
    }
    if (!event) return 0;
    return Number(event.category_fees?.[p.class_name] || event.entry_fee || 0);
};

const findManualRegistrationPayment = (payData, reg) =>
    findPaymentForRegistration((payData || []).filter((p) => p.status === 'success'), reg);

const getParticipantPaidAmount = (p) => {
    if (!p?.is_paid) return 0;
    if (p._isManualReg) {
        return getRegistrationEntryFeePaid(
            p.actual_payment,
            p._reg || { email: p.email, division: p.class_name, full_name: p.full_name, id: p.id },
            p._divisionFee != null ? Number(p._divisionFee) : 0,
        );
    }
    if (p.actual_payment?.amount != null) return Number(p.actual_payment.amount) || 0;
    if (p._divisionFee != null) return Number(p._divisionFee) || 0;
    return 0;
};

const isWithdrawnRegistration = (reg) => String(reg?.status || '').toLowerCase() === 'withdrawn';

const EventFinance = ({ allowedEvents = EMPTY_ALLOWED_EVENTS, isEventManagementModule = false, initialEventId = null, onStartRehearsal }) => {
    const [events, setEvents] = useState([]);
    const [selectedEventId, setSelectedEventId] = useState(null);
    const openedInitialEvent = useRef(null);
    const [viewMode, setViewMode] = useState('list'); // 'list' | 'dashboard' | 'table'
    const [localParticipants, setLocalParticipants] = useState([]);
    const [systemProfiles, setSystemProfiles] = useState([]);
    const systemProfilesPromise = useRef(null);
    const eventLoadRequest = useRef(0);
    const cacheScope = useRef('');
    const [summaryRevision, setSummaryRevision] = useState(0);
    const [summaryLoadError, setSummaryLoadError] = useState('');
    const [summaryProgress, setSummaryProgress] = useState({ completed: 0, total: 0 });
    const [loading, setLoading] = useState({ events: true, matching: false, syncing: false, profiles: false, summaries: false, refreshing: false });
    const [eventLoadError, setEventLoadError] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [eventSearch, setEventSearch] = useState('');
    const [showBronze, setShowBronze] = useState(false);
    const allowedEventIdsKey = JSON.stringify(allowedEvents || []);
    const [showCompleted, setShowCompleted] = useState(false);
    const [completionBusyId, setCompletionBusyId] = useState(null);
    const [completionLoadError, setCompletionLoadError] = useState('');
    const [isEventBuilderOpen, setIsEventBuilderOpen] = useState(false);
    const [editingCalendarEvent, setEditingCalendarEvent] = useState(null);
    const [loadingEventEditorId, setLoadingEventEditorId] = useState(null);
    const [isEventSearchOpen, setIsEventSearchOpen] = useState(false);
    const [markingPaid, setMarkingPaid] = useState(null);
    const [matchingProfile, setMatchingProfile] = useState(null); // Participant being matched
    const [profileSearchQuery, setProfileSearchQuery] = useState('');
    const [filterProfile, setFilterProfile] = useState('all');
    const [filterLicense, setFilterLicense] = useState('all');
    const [filterPayment, setFilterPayment] = useState('all');
    const [filterDivision, setFilterDivision] = useState('all');
    const [filterWhatsApp, setFilterWhatsApp] = useState('all');
    const [updatingWhatsApp, setUpdatingWhatsApp] = useState(null);
    const [refunds, setRefunds] = useState([]);
    const [eventPayments, setEventPayments] = useState([]);

    const { getTournamentPlayerTabs, getTournamentParticipants } = useRankedin();

    const selectedEvent = useMemo(() => 
        events.find(e => e.id === selectedEventId), 
        [events, selectedEventId]
    );

    // The finance list intentionally uses a compact event projection for speed.
    // Always hydrate the complete calendar row before opening EventBuilder so this
    // entry point has the exact same editable source as Calendar Manager.
    const openEventEditor = useCallback(async (eventId) => {
        if (!eventId || loadingEventEditorId) return;
        setLoadingEventEditorId(eventId);
        try {
            const { data, error } = await supabase
                .from('calendar')
                .select('*, organisations:organisation_id(id, name, logo_url), clubs:club_id(id, name, short_name, slug)')
                .eq('id', eventId)
                .single();

            if (error) throw error;
            setEditingCalendarEvent(data);
            setIsEventBuilderOpen(true);
        } catch (error) {
            console.error('Failed to load complete event for editing:', error);
            toast.error('Could not load all event details. Please try again.');
        } finally {
            setLoadingEventEditorId(null);
        }
    }, [loadingEventEditorId]);

    const getResolvedLicenseType = useCallback((p, eventId) => {
        if (!p?.players) return 'none';
        if (p.players.license_type === 'full') return 'full';
        const hasTemp = p.players.temporary_licenses?.some(lic => Number(lic.event_id) === Number(eventId));
        if (hasTemp) return 'temporary';
        return 'none';
    }, []);

    const getPaymentSubLabel = useCallback((p) => {
        if (p.paid_by_name) return `By ${p.paid_by_name}`;
        if (p.actual_payment?.metadata?.paid_by_name) return `By ${p.actual_payment.metadata.paid_by_name}`;
        const note = p.metadata?.payment_note || p.actual_payment?.metadata?.note;
        if (note) return note;
        return p.payment_method_resolved || p.actual_payment?.payment_method || p.registration_payment_method || p.metadata?.payment_method || 'System';
    }, []);

    const filteredEvents = useMemo(() => {
        let sorted = [...events].sort((a, b) => {
            const dateA = new Date(a.start_date);
            const dateB = new Date(b.start_date);
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            const isUpcomingA = dateA >= today;
            const isUpcomingB = dateB >= today;

            if (isUpcomingA && !isUpcomingB) return -1;
            if (!isUpcomingA && isUpcomingB) return 1;

            if (isUpcomingA) return dateA - dateB; // Upcoming: Soonest first
            return dateB - dateA; // Past: Most recent first
        });

        // Filter by finance_managed if this is the management module
        if (isEventManagementModule) {
            sorted = sorted.filter(e => e.finance_managed);
        }

        // Filter by allowedEvents permissions if any
        if (allowedEvents && allowedEvents.length > 0) {
            sorted = sorted.filter(e => allowedEvents.includes(e.id));
        }

        if (!eventSearch) return sorted;
        const query = eventSearch.toLowerCase();
        return sorted.filter((event) => [
            event.event_name,
            event.organisations?.name,
            event.organiser_name,
            event.clubs?.name,
            event.clubs?.short_name,
            event.venue,
            ...(Array.isArray(event.venues) ? event.venues : []),
        ].some((value) => String(value || '').toLowerCase().includes(query)));
    }, [events, eventSearch, allowedEvents, isEventManagementModule]);

    // Dates describe the event; only an explicit manager action completes it.
    const { activeEvents, completedEvents } = useMemo(() => partitionManagedEvents(filteredEvents), [filteredEvents]);

    const playerEntryCounts = useMemo(() => {
        const counts = {};
        localParticipants.forEach(p => {
            const name = p.full_name?.toLowerCase().trim();
            if (name) counts[name] = (counts[name] || 0) + 1;
        });
        return counts;
    }, [localParticipants]);
    
    const totalCollected = useMemo(() => {
        if (!selectedEvent) return 0;

        return localParticipants
            .filter((p) => p.is_paid)
            .reduce((sum, p) => {
                if (p._reg && registrationIsCompedEntry(p._reg, eventPayments)) return sum;
                if (p.actual_payment && isCompedEntryPayment(p.actual_payment)) return sum;
                return sum + getParticipantEntryFee(p, selectedEvent);
            }, 0);
    }, [localParticipants, selectedEvent, eventPayments]);

    const totalRefunded = useMemo(() => {
        const paymentById = new Map((eventPayments || []).map((p) => [p.id, p]));
        return refunds
            .filter((r) => isEntryFeeRefund(r, paymentById.get(r.payment_id)))
            .reduce((sum, r) => sum + Number(r.amount || 0), 0);
    }, [refunds, eventPayments]);

    const refundByReg = useMemo(() => {
        const m = new Map();
        for (const rf of refunds) {
            const id = rf.event_registration_id;
            if (!id) continue;
            const cur = m.get(id) || { amount: 0, statuses: [] };
            cur.amount += Number(rf.amount || 0);
            cur.statuses.push(rf.status);
            m.set(id, cur);
        }
        return m;
    }, [refunds]);

    const dashboardStats = useMemo(() => {
        if (!selectedEvent) return { expected: 0, outstanding: 0, licenses: { full: 0, temp: 0, none: 0 }, uniquePlayers: 0 };
        
        let expected = 0;
        const uniqueProfiles = new Set();
        const licenseCounts = { full: 0, temp: 0, none: 0 };

        localParticipants.forEach(p => {
            const isComped = (p._reg && registrationIsCompedEntry(p._reg, eventPayments))
                || isCompedEntryPayment(p.actual_payment);
            if (!isComped) {
                expected += getParticipantEntryFee(p, selectedEvent);
            }
            
            const profileKey = p.profile_id || p.full_name?.toLowerCase().trim();
            if (profileKey && !uniqueProfiles.has(profileKey)) {
                uniqueProfiles.add(profileKey);
                const lic = getResolvedLicenseType(p, selectedEvent.id);
                if (lic === 'full') licenseCounts.full++;
                else if (lic === 'temporary') licenseCounts.temp++;
                else licenseCounts.none++;
            }
        });

        const outstanding = Math.max(0, expected - totalCollected);

        return {
            expected,
            outstanding,
            licenses: licenseCounts,
            uniquePlayers: uniqueProfiles.size
        };
    }, [localParticipants, selectedEvent, totalCollected, getResolvedLicenseType, eventPayments]);

    const [payoutCheck, setPayoutCheck] = useState(null);
    const currentPayoutCheck = payoutCheck?.eventId === selectedEvent?.id ? payoutCheck : null;
    async function checkSubaccountPayouts() {
        const eventId = selectedEvent.id;
        setPayoutCheck({ eventId, loading: true });
        try {
            const verification = await loadEventCashVerification(supabase, eventId);
            setPayoutCheck({ eventId, verification });
        } catch {
            setPayoutCheck({ eventId, error: 'Could not check Paystack payouts.' });
        }
    }

    const financialSummary = useMemo(() => calculateEventSettlement({
        event: selectedEvent || {}, payments: eventPayments, refunds, verification: currentPayoutCheck?.verification,
        registrations: localParticipants.map(p => p._reg || { id: p.id, email: p.email, division: p.class_name, payment_status: p.is_paid ? 'paid' : 'pending', payment_method: p.registration_payment_method, status: p.status }),
        entryFeeForRegistration: reg => {
            const p = localParticipants.find(p => (p._reg?.id || p.id) === reg.id);
            return getParticipantEntryFee(p || {}, selectedEvent);
        },
    }), [localParticipants, selectedEvent, eventPayments, refunds, currentPayoutCheck?.verification]);

    // The full player directory is needed for RankedIn matching/sync only,
    // never to display the event list. Reuse it across those explicit actions.
    const loadSystemProfiles = useCallback(() => {
        if (!systemProfilesPromise.current) {
            setLoading(prev => ({ ...prev, profiles: true }));
            systemProfilesPromise.current = fetchAllRows(() => supabase.from('players')
                .select('id, name, email, contact_number, license_type, paid_registration')
                .order('id', { ascending: true }))
                .then((profiles) => { setSystemProfiles(profiles); return profiles; })
                .catch((error) => { systemProfilesPromise.current = null; throw error; })
                .finally(() => setLoading(prev => ({ ...prev, profiles: false })));
        }
        return systemProfilesPromise.current;
    }, []);

    useEffect(() => {
        if (matchingProfile) loadSystemProfiles().catch(() => toast.error('Could not load player profiles. Please try again.'));
    }, [matchingProfile, loadSystemProfiles]);

    const fetchInitialData = useCallback(async () => {
        const request = ++eventLoadRequest.current;
        setEventLoadError('');
        setCompletionLoadError('');
        setSummaryLoadError('');
        setLoading(prev => ({ ...prev, refreshing: true }));
        try {
            const { data: { session } } = await supabase.auth.getSession();
            if (request !== eventLoadRequest.current) return;
            if (!session?.user?.id) throw new Error('Sign in to view events.');
            const key = JSON.stringify([session.user.id, allowedEventIdsKey, isEventManagementModule, showBronze]);
            cacheScope.current = key;
            const cached = readOverviewCache(key);
            setEvents(cached || []);
            setLoading(prev => ({ ...prev, events: !cached }));
            const eData = await loadFinanceOverviewEvents(supabase, {
                isEventManagementModule, showBronze, allowedEventIds: JSON.parse(allowedEventIdsKey),
            });
            if (request !== eventLoadRequest.current) return;
            let completions = new Map();
            if (isEventManagementModule) {
                try { completions = await loadManagedEventCompletions(supabase, eData.map(event => event.id)); }
                catch (error) {
                    if (request === eventLoadRequest.current) setCompletionLoadError('Could not load completion status. Please retry before changing the event list.');
                    throw error;
                }
            }
            if (request !== eventLoadRequest.current) return;
            const cachedById = new Map((cached || []).map(event => [Number(event.id), event]));
            const rows = eData.map(event => ({ ...event,
                management_completed_at: completions.get(Number(event.id)) || null,
                stats: cachedById.get(Number(event.id))?.stats,
                settlement: cachedById.get(Number(event.id))?.settlement,
            }));
            writeOverviewCache(key, rows);
            setEvents(rows);
            setSummaryRevision(revision => revision + 1);
        } catch (error) {
            if (request !== eventLoadRequest.current) return;
            setEventLoadError(error.message || 'Could not load event data.');
        } finally {
            if (request === eventLoadRequest.current) setLoading(prev => ({ ...prev, events: false, refreshing: false }));
        }
    }, [isEventManagementModule, showBronze, allowedEventIdsKey]);

    // Only visible rows need summaries. Completed events join this set when
    // expanded/searched; event-detail screens perform their own fresh reads.
    const summaryTargets = isEventManagementModule
        ? [...activeEvents, ...((showCompleted || eventSearch) ? completedEvents : [])]
        : filteredEvents;
    const summaryIdsKey = JSON.stringify(summaryTargets.map(event => Number(event.id)));
    useEffect(() => {
        if (loading.events || loading.refreshing || eventLoadError || completionLoadError) return;
        const ids = JSON.parse(summaryIdsKey);
        setSummaryLoadError('');
        if (!ids.length) {
            setLoading(prev => ({ ...prev, summaries: false }));
            return;
        }
        let current = true;
        const scope = cacheScope.current;
        setLoading(prev => ({ ...prev, summaries: true }));
        let completed = 0;
        setSummaryProgress({ completed: 0, total: ids.length });
        loadFinanceOverviewSummaries(supabase, ids, summaries => {
            if (!current) return;
            completed += summaries.length;
            setSummaryProgress({ completed, total: ids.length });
            const byId = new Map(summaries.map(row => [Number(row.id), row]));
            setEvents(rows => {
                if (!current || cacheScope.current !== scope) return rows;
                const next = rows.map(row => byId.has(Number(row.id)) ? { ...row, ...byId.get(Number(row.id)) } : row);
                writeOverviewCache(scope, next);
                return next;
            });
        }).catch(error => {
            if (!current || cacheScope.current !== scope) return;
            // Failed refreshes must never leave old financial figures looking current.
            setEvents(rows => current && cacheScope.current === scope ? rows.map(row => ids.includes(Number(row.id)) ? { ...row, stats: undefined, settlement: undefined } : row) : rows);
            ids.forEach(invalidateOverviewSummary);
            setSummaryLoadError(error.message || 'Could not load event summaries.');
        }).finally(() => { if (current && cacheScope.current === scope) setLoading(prev => ({ ...prev, summaries: false })); });
        return () => { current = false; };
    }, [summaryIdsKey, summaryRevision, loading.events, loading.refreshing, eventLoadError, completionLoadError]);

    const refreshAfterDetails = () => {
        invalidateOverviewSummary(selectedEventId);
        fetchInitialData();
    };

    useEffect(() => {
        const { data: { subscription } } = supabase.auth.onAuthStateChange(event => {
            if (event === 'SIGNED_OUT') {
                clearOverviewCache();
                setEvents([]);
                eventLoadRequest.current += 1;
            }
        });
        return () => subscription.unsubscribe();
    }, []);

    useEffect(() => {
        fetchInitialData();
        return () => { eventLoadRequest.current += 1; };
    }, [fetchInitialData]);

    useEffect(() => {
        if (initialEventId && openedInitialEvent.current !== initialEventId && events.some(e => e.id === initialEventId)) {
            openedInitialEvent.current = initialEventId;
            setSelectedEventId(initialEventId);
            setViewMode('dashboard');
        }
    }, [initialEventId, events]);

    const changeEventCompletion = async (event) => {
        if (completionBusyId !== null) return;
        const completing = !event.management_completed_at;
        setCompletionBusyId(event.id);
        try {
            const result = await setManagedEventCompleted(supabase, event, completing);
            setEvents(current => {
                const next = current.map(row => row.id === event.id ? { ...row, management_completed_at: result.completed_at } : row);
                writeOverviewCache(cacheScope.current, next);
                return next;
            });
            toast.success(completing ? `${event.event_name} moved to Completed Events` : `${event.event_name} returned to the main list`);
        } catch (error) {
            toast.error(error.message || 'Could not change completion status.', {
                action: { label: 'Refresh', onClick: fetchInitialData },
            });
        } finally {
            setCompletionBusyId(null);
        }
    };

    // 2. Fetch Local Participants for Selected Event
    const fetchParticipants = useCallback(async (eventId) => {
        if (!eventId) return;
        setLoading(prev => ({ ...prev, matching: true }));
        setRefunds([]);
        setEventPayments([]);
        try {
            // Determine if this is a manual event — query directly to avoid stale closure on `events`
            const { data: evMeta } = await supabase
                .from('calendar')
                .select('is_manual')
                .eq('id', eventId)
                .maybeSingle();
            const isManual = evMeta?.is_manual;

            if (isManual) {
                // ── Manual event: read from event_registrations ──────────────────────
                const { data: regRows, error: regErr } = await supabase
                    .from('event_registrations')
                    .select('*, tournament_divisions(id, name, entry_fee, format)')
                    .eq('event_id', eventId)
                    .neq('status', 'withdrawn')
                    .order('full_name');

                if (regErr) throw regErr;

                // Also fetch payments for this event
                const { data: payData } = await supabase
                    .from('payments')
                    .select('*')
                    .eq('event_id', eventId)
                    .eq('status', 'success');

                // Refunds for this event (by its successful payments) — includes
                // refunds tied to now-withdrawn registrations, for accurate net.
                const successPayIds = (payData || []).map(p => p.id);
                let refundByRegId = new Map();
                if (successPayIds.length) {
                    const { data: refundRows } = await supabase
                        .from('payment_refunds')
                        .select('*')
                        .in('payment_id', successPayIds);
                    setRefunds(refundRows || []);
                    for (const rf of refundRows || []) {
                        const id = rf.event_registration_id;
                        if (!id) continue;
                        const cur = refundByRegId.get(id) || { amount: 0, statuses: [] };
                        cur.amount += Number(rf.amount || 0);
                        cur.statuses.push(rf.status);
                        refundByRegId.set(id, cur);
                    }
                } else {
                    setRefunds([]);
                }
                setEventPayments(payData || []);

                // Map registrations → participant shape
                const mapped = (regRows || []).map(r => {
                    const divFee = Number(r.tournament_divisions?.entry_fee || 0);
                    const isPaid = registrationCountsAsPaid(r, refundByRegId, payData);
                    const payment = findManualRegistrationPayment(payData, {
                        id: r.id,
                        email: r.email,
                        division: r.division || r.tournament_divisions?.name,
                    });

                    return {
                        id: r.id,
                        full_name: r.full_name || r.email || 'Unknown',
                        class_name: r.division || r.tournament_divisions?.name || 'Unknown',
                        is_paid: isPaid,
                        email: r.email,
                        profile_id: null,
                        players: null, // will be populated below
                        actual_payment: payment,
                        paid_by_name: (() => {
                            // Only a payment that names a different payer AND covers this
                            // player counts as partner-paid. registered_by is the booker,
                            // not the payer — never infer payment from it.
                            const info = resolveRegistrationPayer(payment, { id: r.id, email: r.email });
                            if (!info.isPartnerPaid) return null;
                            return (regRows || []).find((x) => (x.email || '').toLowerCase() === info.payerEmail)?.full_name
                                || ((r.partner_email || '').toLowerCase() === info.payerEmail ? r.partner_name : null)
                                || payment?.metadata?.paid_by_name
                                || info.payerEmail;
                        })(),
                        registration_payment_method: r.payment_method || null,
                        whatsapp_added: false,
                        metadata: {},
                        // extra manual fields
                        _isManualReg: true,
                        _divisionFee: divFee,
                        _reg: r,
                    };
                });

                // Try to link players profiles by email
                const emails = [...new Set(mapped.map(m => m.email).filter(Boolean))];
                if (emails.length > 0) {
                    const profiles = await hydrateEventLicenses(await fetchPlayersByEmails(supabase, emails), eventId);
                    const profileByEmail = buildPlayersByEmailMap(profiles);

                    mapped.forEach(m => {
                        const profile = profileByEmail.get((m.email || '').toLowerCase().trim());
                        if (profile) {
                            m.players = profile;
                            m.profile_id = profile.id;
                        }
                    });
                }

                setLocalParticipants(mapped);
                return;
                // ─────────────────────────────────────────────────────────────────────
            }

            // ── Rankedin event: original logic ───────────────────────────────────────
            const [{ data: pData, error: pError }, { data: payData, error: payError }, { data: regData, error: regError }] = await Promise.all([
                supabase
                    .from('tournament_participants')
                    .select('*, players(id, name, email, contact_number, license_type, paid_registration, temporary_licenses(id, event_id))')
                    .eq('event_id', eventId)
                    .order('full_name'),
                supabase
                    .from('payments')
                    .select('*')
                    .eq('event_id', eventId)
                    .eq('status', 'success'),
                supabase
                    .from('event_registrations')
                    .select('email, division, registered_by, partner_name, partner_email, payment_method')
                    .eq('event_id', eventId)
                    .eq('payment_status', 'paid'),
            ]);

            if (pError) throw pError;
            if (payError) throw payError;
            if (regError) throw regError;

            const payerEmails = [...new Set((regData || []).map((r) => (r.registered_by || '').toLowerCase()).filter(Boolean))];
            const payerNameByEmail = {};
            for (const r of regData || []) {
                const rb = (r.registered_by || '').toLowerCase();
                if (rb && r.partner_email?.toLowerCase() === rb && r.partner_name) {
                    payerNameByEmail[rb] = r.partner_name;
                }
            }
            if (payerEmails.length > 0) {
                const { data: payers } = await supabase.from('players').select('email, name').in('email', payerEmails);
                for (const payer of payers || []) {
                    const em = (payer.email || '').toLowerCase();
                    if (em && payer.name) payerNameByEmail[em] = payer.name;
                }
            }

            // Enrich participants with their actual payment records
            const normalize = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '').trim();

            const enriched = (pData || []).map(p => {
                const pDiv = normalize(p.class_name);
                const playerEmail = normalize(p.players?.email || p.email);

                const registration = (regData || []).find((r) => {
                    const rDiv = normalize(r.division);
                    const rEmail = normalize(r.email);
                    if (rEmail !== playerEmail) return false;
                    return !rDiv || !pDiv || rDiv.includes(pDiv) || pDiv.includes(rDiv);
                });

                // Find payment by metadata participant_id OR by profile_id + division match
                const payment = (payData || []).find(pay => {
                    // 1. Highest priority: direct link
                    if (pay.metadata?.participant_id === p.id) return true;

                    // Ensure we are only matching entry fees for the remaining checks
                    const isEntryFee = pay.payment_type === 'event_entry_fee';
                    if (!isEntryFee) return false;

                    // 2. Profile ID match
                    const idMatch = p.profile_id && pay.player_id === p.profile_id;
                    
                    // 3. Email match (extracting from metadata)
                    const payEmail = normalize(pay.metadata?.email || pay.metadata?.original_trx?.user);
                    const playerEmail = normalize(p.players?.email);
                    const emailMatch = payEmail && playerEmail && payEmail === playerEmail;

                    // 4. Name match
                    const payName = normalize(pay.metadata?.player_name || pay.metadata?.paid_by_name || pay.metadata?.original_trx?.user_name);
                    const pName = normalize(p.full_name);
                    const nameMatch = payName && pName && (payName === pName || payName.includes(pName) || pName.includes(payName));

                    if (!idMatch && !emailMatch && !nameMatch) return false;

                    // If we have a division in payment metadata, it MUST match (fuzzy)
                    const payDiv = normalize(pay.metadata?.division);
                    if (payDiv && pDiv) {
                        return payDiv.includes(pDiv) || pDiv.includes(payDiv);
                    }

                    // If no division in metadata, we assume it's a match
                    return true;
                });

                let paidByName = payment?.metadata?.paid_by_name || null;
                if (!paidByName && payment) {
                    // Partner-paid only from actual payment evidence — never from
                    // registered_by (the booker), since teams book together but
                    // pay separately.
                    const info = resolveRegistrationPayer(payment, { id: null, email: p.players?.email || p.email });
                    if (info.isPartnerPaid) {
                        paidByName = payerNameByEmail[info.payerEmail]
                            || ((registration?.partner_email || '').toLowerCase() === info.payerEmail ? registration?.partner_name : null)
                            || info.payerEmail;
                    }
                }

                // Resolve the payment method even when the matcher above didn't bind a
                // row to this participant. Bundled manual_event Paystack payments carry
                // the player in metadata.registrant_email / covers[] (raw shape) or
                // metadata.original_trx (paystack_sync / split shape) rather than a
                // participant_id, so the plain matcher can miss them and the cell would
                // fall back to "System". We only read the method here (not the amount),
                // so the displayed entry fee is unaffected.
                let resolvedMethod = payment?.payment_method || registration?.payment_method || null;
                if (!resolvedMethod && p.is_paid) {
                    const coveringPay = (payData || []).find(pay => {
                        if (pay.payment_type !== 'event_entry_fee') return false;
                        const meta = pay.metadata || {};
                        const inner = meta.original_trx?.metadata || {};
                        if (p.profile_id && pay.player_id === p.profile_id) return true;
                        const emails = [
                            meta.email,
                            meta.registrant_email,
                            meta.original_trx?.user,
                            inner.registrant_email,
                            ...(Array.isArray(meta.covers) ? meta.covers.map(c => c?.email) : []),
                            ...(Array.isArray(inner.covers) ? inner.covers.map(c => c?.email) : []),
                            ...(Array.isArray(meta.registration_rows) ? meta.registration_rows.map(r => r?.email) : []),
                            ...(Array.isArray(inner.registration_rows) ? inner.registration_rows.map(r => r?.email) : []),
                        ].map(normalize).filter(Boolean);
                        return playerEmail && emails.includes(playerEmail);
                    });
                    resolvedMethod = coveringPay?.payment_method || null;
                }

                return {
                    ...p,
                    actual_payment: payment || null,
                    paid_by_name: paidByName,
                    registration_payment_method: registration?.payment_method || null,
                    payment_method_resolved: resolvedMethod,
                };
            });

            setEventPayments(payData || []);
            const hydratedProfiles = await hydrateEventLicenses(enriched.map(row=>row.players).filter(Boolean), eventId);
            const hydratedById = new Map(hydratedProfiles.map(p=>[p.id,p]));
            setLocalParticipants(enriched.map(row=>({...row,players:hydratedById.get(row.players?.id)||row.players})));
        } catch (err) {
            console.error("Fetch participants error:", err);
            toast.error("Failed to load local participants");
        } finally {
            setLoading(prev => ({ ...prev, matching: false }));
        }
    }, []);

    useEffect(() => {
        if (selectedEventId && viewMode !== 'list' && !selectedEvent?.is_manual) fetchParticipants(selectedEventId);
    }, [selectedEventId, selectedEvent?.is_manual, viewMode, fetchParticipants]);

    // 3. Sync from Rankedin (Core Engine)
    const runSyncForEvent = async (eventId, rId, eventName) => {
        let successCount = 0;
        let createdCount = 0;
        let errorCount = 0;

        try {
            const syncProfiles = await loadSystemProfiles();
            // Step 1: Get all class tabs for this tournament.
            // forceRefresh bypasses the rankedin_cache so a manual sync always reflects
            // the live RankedIn state (e.g. divisions/players that were just removed).
            const tabs = await getTournamentPlayerTabs(rId, true);

            if (!tabs || !Array.isArray(tabs) || tabs.length === 0) {
                console.warn(`No player tabs for ${eventName}`);
                return { success: 0, error: 1, message: "No tabs found" };
            }

            // Step 2: For each class tab, get participants
            let externalParticipants = [];
            for (const tab of tabs) {
                try {
                    const parts = await getTournamentParticipants(rId, tab.Id, true);
                    if (!Array.isArray(parts)) continue;

                    parts.forEach(p => {
                        const participant = p.Participant || p;
                        const fp = participant.FirstPlayer;
                        const sp = participant.SecondPlayer;

                        if (fp?.Name?.trim()) {
                            externalParticipants.push({
                                rankedin_participant_id: String(fp.Id),
                                full_name: fp.Name.trim(),
                                class_name: tab.Name
                            });
                        }
                        if (sp?.Name?.trim() && sp.Id && sp.Id !== 0) {
                            externalParticipants.push({
                                rankedin_participant_id: String(sp.Id),
                                full_name: sp.Name.trim(),
                                class_name: tab.Name
                            });
                        }
                    });
                } catch (tabErr) {
                    console.warn(`Could not fetch participants for tab ${tab.Name}:`, tabErr);
                }
            }

            // NOTE: we intentionally do NOT early-return when externalParticipants is empty.
            // Tabs were fetched successfully above, so an empty list means every player was
            // genuinely removed on RankedIn — the cleanup step below must run to mirror that.

            // Deduplicate by Participant ID AND Class (Division)
            const seenKeys = new Map();
            externalParticipants.forEach(p => {
                const key = `${p.rankedin_participant_id}_${p.class_name}`;
                seenKeys.set(key, p);
            });
            externalParticipants = Array.from(seenKeys.values());

            // Step 3: Fetch existing participants and confirm payments from BOTH registrations and payments tables
            const [{ data: existingRows }, { data: paidRegs }, { data: paidPayments }] = await Promise.all([
                supabase.from('tournament_participants').select('id, rankedin_participant_id, class_name, is_paid, email, metadata').eq('event_id', eventId),
                supabase.from('event_registrations').select('full_name, email, division, partner_name, payment_status, payment_method').eq('event_id', eventId).eq('payment_status', 'paid'),
                supabase.from('payments').select('player_id, amount, status, payment_type, metadata, payment_method').eq('event_id', eventId).eq('status', 'success').eq('payment_type', 'event_entry_fee')
            ]);

            // Map existing records by ID + Class
            const existingMap = new Map((existingRows || []).map(r => [`${r.rankedin_participant_id}_${r.class_name}`, r]));
            
            // Helper for matching
            const normalize = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '').trim();

            // Create a unified list of confirmed payments
            const confirmedPayments = [];
            
            // From local registrations table
            (paidRegs || []).forEach(r => {
                confirmedPayments.push({
                    name: r.full_name,
                    email: r.email,
                    partner: '', // DO NOT use r.partner_name to avoid falsely marking unpaid partners as paid
                    division: r.division,
                    method: r.payment_method || 'system'
                });
            });

            // From master payments table
            (paidPayments || []).forEach(p => {
                // If it has line items, it's a newer granular payment
                if (p.metadata?.line_items && Array.isArray(p.metadata.line_items)) {
                    p.metadata.line_items.forEach(item => {
                        if (item.type === 'entry_fee') {
                            confirmedPayments.push({
                                profileId: p.player_id,
                                participantId: item.participant_id || p.metadata?.participant_id,
                                name: item.player || p.metadata?.player_name || p.metadata?.paid_by_name,
                                email: p.metadata?.email || p.metadata?.original_trx?.user,
                                division: p.metadata.division,
                                method: p.payment_method || 'paystack'
                            });
                        }
                    });
                } else {
                    // Legacy/Bulk payment without explicit line items
                    confirmedPayments.push({
                        profileId: p.player_id,
                        participantId: p.metadata?.participant_id,
                        name: p.metadata?.paid_by_name || p.metadata?.player_name || p.metadata?.original_trx?.user_name,
                        email: p.metadata?.email || p.metadata?.original_trx?.user,
                        division: p.metadata?.division,
                        method: p.payment_method || 'paystack'
                    });
                }
            });

            // Step 4: Upsert participants
            for (const p of externalParticipants) {
                const cleanNameLower = p.full_name.toLowerCase().replace(/\s+/g, ' ').trim();
                const nDiv = normalize(p.class_name);

                // Auto-match system profile
                let autoProfileId = null;
                let matchedEmail = null;
                const matchedProfile = syncProfiles.find(sp => {
                    if (!sp.name) return false;
                    const spClean = sp.name.toLowerCase().replace(/\s+/g, ' ').trim();
                    return spClean.includes(cleanNameLower) || cleanNameLower.includes(spClean);
                });
                if (matchedProfile) {
                    autoProfileId = matchedProfile.id;
                    matchedEmail = matchedProfile.email?.toLowerCase().trim();
                }

                const existingRecord = existingMap.get(`${p.rankedin_participant_id}_${p.class_name}`);
                const currentMetadata = existingRecord?.metadata || {};
                const isManualUnpaid = currentMetadata.manual_unpaid === true;
                const isManualPaid = currentMetadata.payment_method === 'manual';

                // Match with ALL confirmed payments
                const detectedPayment = confirmedPayments.find(reg => {
                    const rName = normalize(reg.name);
                    const rEmail = normalize(reg.email);
                    const rPartner = normalize(reg.partner);
                    const rDiv = normalize(reg.division);
                    const rProfileId = reg.profileId;

                    // Identity match
                    // 1. Direct participant ID match (most robust)
                    const participantIdMatch = reg.participantId && existingRecord?.id && String(reg.participantId) === String(existingRecord.id);

                    // 2. Check if the payment belongs to this participant's linked profile
                    const linkedProfileId = existingRecord?.profile_id || autoProfileId;
                    const idMatch = (rProfileId && linkedProfileId && String(rProfileId) === String(linkedProfileId));
                    
                    // 3. Check name or email or partner name
                    const nameMatch = (normalize(p.full_name) === rName) || (rPartner && normalize(p.full_name) === rPartner);
                    const emailMatch = matchedEmail && rEmail && (matchedEmail === rEmail);
                    
                    if (!participantIdMatch && !idMatch && !nameMatch && !emailMatch) return false;

                    // Division Match Logic:
                    if (rDiv && nDiv) {
                        return rDiv.includes(nDiv) || nDiv.includes(rDiv);
                    }
                    if (!rDiv) return true;
                    return false;
                });

                const detectedPaymentMethod = detectedPayment?.method;
                const alreadyPaidInSystem = !!detectedPaymentMethod;

                const participantData = {
                    event_id: eventId,
                    rankedin_participant_id: p.rankedin_participant_id,
                    full_name: p.full_name,
                    class_name: p.class_name,
                    email: matchedEmail || null,
                    ...(autoProfileId ? { profile_id: autoProfileId } : {}),
                    // If not manually marked/unmarked, sync status with the system's payment records
                    ...(!isManualUnpaid && !isManualPaid ? { 
                        is_paid: alreadyPaidInSystem,
                        metadata: { 
                            ...currentMetadata, 
                            payment_method: alreadyPaidInSystem ? (detectedPaymentMethod || currentMetadata.payment_method || 'system') : null
                        }
                    } : {}) 
                };

                const { error: dbError } = existingRecord 
                    ? await supabase.from('tournament_participants').update(participantData).eq('id', existingRecord.id)
                    : await supabase.from('tournament_participants').insert(participantData);

                if (dbError) {
                    console.error(`Sync DB Error for ${p.full_name} (${p.class_name}):`, dbError);
                    errorCount++;
                } else {
                    if (existingRecord) successCount++;
                    else createdCount++;
                }
            }
            
            // Step 5: Cleanup Stale Participants (REMOVALS & DUPLICATE FIX)
            // We fetch the current state and explicitly delete any ID not in the fresh list.
            const { data: currentInDb } = await supabase
                .from('tournament_participants')
                .select('id, rankedin_participant_id, class_name')
                .eq('event_id', eventId);
            
            const validKeys = externalParticipants.map(p => `${p.rankedin_participant_id}_${p.class_name}`);
            const toDelete = (currentInDb || [])
                .filter(row => !validKeys.includes(`${row.rankedin_participant_id}_${row.class_name}`))
                .map(row => row.id);
            
            if (toDelete.length > 0) {
                console.info(`Cleaning up ${toDelete.length} stale/duplicate entries for event ${eventId}...`);
                const { error: deleteError } = await supabase
                    .from('tournament_participants')
                    .delete()
                    .in('id', toDelete);
                
                if (deleteError) {
                    console.error('Sync Cleanup Error:', deleteError);
                }
            }

            toast.success(`Sync complete: ${createdCount} new entries, ${successCount} updated. ${errorCount > 0 ? `${errorCount} failed.` : ''}`);
            return { success: successCount + createdCount, error: errorCount };
        } catch (err) {
            console.error(`Core sync error for ${eventName}:`, err);
            toast.error(`Sync failed: ${err.message}`);
            return { success: 0, error: 1, message: err.message };
        }
    };

    const handleSyncFromRankedin = async (targetEvent = null) => {
        const eventToSync = targetEvent || events.find(e => e.id === selectedEventId);
        if (!eventToSync) return;
        
        const rId = eventToSync?.rankedin_id || eventToSync?.rankedin_url?.match(/\/(\d+)(?:\/|$)/)?.[1];

        if (!rId) {
            toast.error("No Rankedin ID found for this event.");
            return;
        }

        setLoading(prev => ({ ...prev, syncing: true }));
        const result = await runSyncForEvent(eventToSync.id, rId, eventToSync.event_name);
        
        if (result.error === 0) {
            toast.success(`✅ Synced ${result.success} participants for ${eventToSync.event_name}!`);
        } else {
            toast.warning(`Sync complete. ${result.success} ok, ${result.error} failed.`);
        }

        setLoading(prev => ({ ...prev, syncing: false }));
        // If it was the currently selected event, refresh the participant list
        invalidateOverviewSummary(eventToSync.id);
        setSummaryRevision(revision => revision + 1);
        if (selectedEventId === eventToSync.id && viewMode !== 'list') fetchParticipants(selectedEventId);
    };

    const handleBulkSync = async () => {
        const syncableFiltered = filteredEvents
            .filter(e => e.rankedin_id || e.rankedin_url?.match(/\/(\d+)(?:\/|$)/)?.[1]);

        if (syncableFiltered.length === 0) {
            toast.error("No events in current view have Rankedin IDs.");
            return;
        }

        const count = syncableFiltered.length;
        if (!confirm(`Are you sure you want to bulk sync the ${count} event${count === 1 ? '' : 's'} in your current view?`)) return;

        setLoading(prev => ({ ...prev, syncing: true }));
        let totalSuccess = 0;
        let totalError = 0;

        for (const event of syncableFiltered) {
            const rId = event.rankedin_id || event.rankedin_url?.match(/\/(\d+)(?:\/|$)/)?.[1];
            const result = await runSyncForEvent(event.id, rId, event.event_name);
            totalSuccess += result.success;
            totalError += result.error;
        }

        toast.success(`Bulk Sync Complete: ${totalSuccess} players updated across ${syncableFiltered.length} events.`);
        setLoading(prev => ({ ...prev, syncing: false }));
        syncableFiltered.forEach(event => invalidateOverviewSummary(event.id));
        setSummaryRevision(revision => revision + 1);
        if (selectedEventId && viewMode !== 'list') fetchParticipants(selectedEventId);
    };

    // Remove an event from the Event Manager. This only clears the
    // finance_managed flag — the calendar event, its registrations and payments
    // are left untouched, so it can be re-added later.
    const handleRemoveFromManager = async (e) => {
        if (!confirm(`Remove "${e.event_name}" from the Event Manager?\n\nThe event stays in your calendar with all registrations and payments intact — this only hides it from this list. You can re-add it later.`)) return;
        try {
            const { error } = await supabase
                .from('calendar')
                .update({ finance_managed: false })
                .eq('id', e.id);
            if (error) throw error;

            setEvents(prev => prev.map(ev => ev.id === e.id ? { ...ev, finance_managed: false } : ev));
            if (selectedEventId === e.id) {
                setSelectedEventId(null);
                setViewMode('list');
            }
            toast.success(`Removed "${e.event_name}" from Event Manager`);
        } catch (err) {
            console.error('Remove from manager failed:', err);
            toast.error('Failed to remove event from manager');
        }
    };

    // 4. Mark as Paid (Explicit Manual Marking)
    const handleMarkAsPaid = async (participant) => {
        const selEvent = events.find(e => e.id === selectedEventId);
        const amountToCharge = selEvent.entry_fee || 0;

        // Capture a reason/description for this manual payment (e.g. "EFT paid", "Cash").
        const reason = window.prompt(
            `Payment note for ${participant.full_name} — why are you marking this as paid? (e.g. "EFT paid", "Cash", "Comp")`,
            'EFT'
        );
        if (reason === null) return; // cancelled — leave the entry unpaid
        const paymentNote = reason.trim();

        setMarkingPaid(participant.id);
        try {
            // Update local participant table - also clear manual_unpaid flag
            const newMetadata = {
                ...(participant.metadata || {}),
                manual_unpaid: false,
                payment_method: 'manual',
                payment_note: paymentNote || null
            };
            const { error: pError } = await supabase
                .from('tournament_participants')
                .update({ is_paid: true, metadata: newMetadata })
                .eq('id', participant.id);
            if (pError) throw pError;

            // Record transaction record
            await supabase.from('payments').insert([{
                player_id: participant.profile_id,
                event_id: selectedEventId,
                amount: amountToCharge,
                status: 'success',
                payment_type: 'event_entry_fee',
                payment_method: 'manual',
                reference: `Manual - ${participant.full_name} - ${selEvent.event_name}`,
                metadata: { participant_id: participant.id, note: paymentNote || null }
            }]);

            toast.success(`Marked ${participant.full_name} as paid (R${amountToCharge})${paymentNote ? ` — ${paymentNote}` : ''}`);
            fetchParticipants(selectedEventId);
        } catch (err) {
            toast.error("Failed to mark as paid");
        } finally {
            setMarkingPaid(null);
        }
    };

    // 5. Unmark as Paid (Correcting Errors)
    const handleUnmarkPaid = async (participant) => {
        if (!confirm(`Are you sure you want to unmark ${participant.full_name} as paid? This will also update any linked registration records to 'unpaid' and ensure the sync doesn't re-mark them.`)) return;
        
        setMarkingPaid(participant.id);
        try {
            // 1. Update the participant status + set manual override in metadata
            const newMetadata = { ...(participant.metadata || {}), manual_unpaid: true };
            const { error: pError } = await supabase
                .from('tournament_participants')
                .update({ is_paid: false, metadata: newMetadata })
                .eq('id', participant.id);
            if (pError) throw pError;

            // 2. Also try to update system registration records to prevent re-sync issues
            const searchName = participant.full_name.trim();
            const searchEmail = participant.players?.email?.toLowerCase().trim();

            let regQuery = supabase
                .from('event_registrations')
                .update({ payment_status: 'unpaid' })
                .eq('event_id', selectedEventId)
                .eq('division', participant.class_name);
            
            if (searchEmail) {
                regQuery = regQuery.or(`full_name.ilike.%${searchName}%,email.ilike.${searchEmail}`);
            } else {
                regQuery = regQuery.ilike('full_name', `%${searchName}%`);
            }

            await regQuery;

            // 3. Update any manual payment records for this participant
            await supabase
                .from('payments')
                .update({ status: 'cancelled' })
                .eq('event_id', selectedEventId)
                .contains('metadata', { participant_id: participant.id });

            toast.success(`Reset ${participant.full_name} status to unpaid`);
            fetchParticipants(selectedEventId);
        } catch (err) {
            console.error("Unmark error:", err);
            toast.error("Failed to reset status");
        } finally {
            setMarkingPaid(null);
        }
    };

    // 5. Link Profile Manual Match
    const handleMatchProfile = async (participantId, profileId) => {
        try {
            const { error } = await supabase
                .from('tournament_participants')
                .update({ profile_id: profileId })
                .eq('id', participantId);
            if (error) throw error;
            toast.success("Profile linked successfully");
            setMatchingProfile(null);
            fetchParticipants(selectedEventId);
        } catch (err) {
            toast.error("Failed to link profile");
        }
    };

    const handleToggleWhatsApp = async (participant) => {
        setUpdatingWhatsApp(participant.id);
        const newState = !participant.whatsapp_added;
        try {
            const { error } = await supabase
                .from('tournament_participants')
                .update({ whatsapp_added: newState })
                .eq('id', participant.id);
            
            if (error) throw error;
            
            // Update local state to avoid full re-fetch if possible, but fetchParticipants is safer
            setLocalParticipants(prev => prev.map(p => 
                p.id === participant.id ? { ...p, whatsapp_added: newState } : p
            ));
            
            toast.success(`${participant.full_name} ${newState ? 'marked as added to WhatsApp' : 'unmarked from WhatsApp'}`);
        } catch (err) {
            console.error("WhatsApp toggle error:", err);
            toast.error("Failed to update WhatsApp status");
        } finally {
            setUpdatingWhatsApp(null);
        }
    };

    const handleExportExcel = async () => {
        try {
            const selEvent = events.find(e => e.id === selectedEventId);
            if (!selEvent) return;

            // Use FILTERED participants for export to respect user's current view
            const sortedParticipants = [...filteredParticipants].sort((a, b) => 
                a.full_name.localeCompare(b.full_name)
            );

            const { default: ExcelJS } = await import('exceljs');
            const workbook = new ExcelJS.Workbook();
            const sheet = workbook.addWorksheet('Event Finance');

            // Add Event Title at the top
            const titleRow = sheet.addRow([`Event: ${selEvent.event_name}`]);
            titleRow.font = { bold: true, size: 14 };
            titleRow.height = 45;
            titleRow.alignment = { vertical: 'middle' };
            sheet.mergeCells('A1:G1');

            try {
                // Fetch the image from the bundled URL
                const response = await fetch(logo4m);
                const buffer = await response.arrayBuffer();
                const imageId = workbook.addImage({
                    buffer: buffer,
                    extension: 'png',
                });
                
                // Add the image to the sheet (tl: col 5 is column F)
                sheet.addImage(imageId, {
                    tl: { col: 5, row: 0 },
                    ext: { width: 120, height: 40 }
                });
            } catch (imgErr) {
                console.warn('Could not load logo for Excel export', imgErr);
            }
            
            // Blank separator row
            sheet.addRow([]);

            // Add Headers
            const headers = ['Participant Name', 'Division', 'System Profile', 'Email', 'Contact Number', 'License Type', 'Event Payment Status', 'Payment Method', 'Amount Paid', 'WhatsApp Added', 'Notes'];
            const headerRow = sheet.addRow(headers);
            headerRow.font = { bold: true };

            // Add auto-filter to header row
            sheet.autoFilter = 'A3:K3';

            // Add Data Rows
            sortedParticipants.forEach(p => {
                const amountPaid = getParticipantPaidAmount(p);
                const lic = getResolvedLicenseType(p, selectedEvent?.id);
                const licLabel = lic === 'full' ? 'Full' : lic === 'temporary' ? 'Temporary' : 'None';
                const note = p.metadata?.payment_note || p.actual_payment?.metadata?.note || '';
                sheet.addRow([
                    p.full_name,
                    p.class_name || 'N/A',
                    p.players?.name || 'Unlinked',
                    p.players?.email || 'N/A',
                    p.players?.contact_number || 'N/A',
                    licLabel,
                    p.is_paid ? 'PAID' : 'UNPAID',
                    p.is_paid ? (p.paid_by_name ? `Paid by ${p.paid_by_name}` : (p.actual_payment?.metadata?.paid_by_name ? `Paid by ${p.actual_payment.metadata.paid_by_name}` : (p.actual_payment?.payment_method || p.registration_payment_method || 'System'))) : 'N/A',
                    amountPaid,
                    p.whatsapp_added ? 'YES' : 'NO',
                    note
                ]);
            });

            // Add Total Revenue row at the bottom
            sheet.addRow([]);
            const totalRow = sheet.addRow(['', '', '', '', '', '', '', 'TOTAL REVENUE:', totalCollected]);
            totalRow.getCell(8).font = { bold: true };
            totalRow.getCell(9).font = { bold: true };
            totalRow.getCell(9).numFmt = '"R"#,##0.00';

            // Expand columns to fit content
            for (let i = 1; i <= 11; i++) {
                const column = sheet.getColumn(i);
                let maxLen = 0;
                column.eachCell({ includeEmpty: true }, (cell, rowNumber) => {
                    // Start checking length from Header row (row 3)
                    if (rowNumber >= 3 && cell.value) {
                        const colLen = cell.value.toString().length;
                        if (colLen > maxLen) {
                            maxLen = colLen;
                        }
                    }
                });
                column.width = maxLen + 2 > 10 ? maxLen + 2 : 10;
            }

            addSubaccountPayoutSheet(workbook, financialSummary.subaccountPayouts);
            const buffer = await workbook.xlsx.writeBuffer();
            const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Finance_Report_${selEvent.event_name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.xlsx`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
            
            toast.success("Excel report downloaded successfully");
        } catch (err) {
            console.error("Export error:", err);
            toast.error("Failed to generate Excel report");
        }
    };

    const uniqueDivisions = useMemo(() => {
        const divisions = new Set(localParticipants.map(p => p.class_name).filter(Boolean));
        return Array.from(divisions).sort();
    }, [localParticipants]);

    const divisionCounts = useMemo(() => {
        const counts = {};
        localParticipants.forEach(p => {
            if (p.class_name) {
                counts[p.class_name] = (counts[p.class_name] || 0) + 1;
            }
        });
        return counts;
    }, [localParticipants]);

    const filteredParticipants = localParticipants.filter(p => {
        const matchesSearch = p.full_name.toLowerCase().includes(searchQuery.toLowerCase()) || 
            (p.players?.email?.toLowerCase().includes(searchQuery.toLowerCase())) ||
            (p.players?.name?.toLowerCase().includes(searchQuery.toLowerCase()));
        
        const isLinked = !!p.players;
        const matchesProfile = filterProfile === 'all' || 
            (filterProfile === 'linked' && isLinked) || 
            (filterProfile === 'unlinked' && !isLinked);
            
        const lic = getResolvedLicenseType(p, selectedEvent?.id);
        const matchesLicense = filterLicense === 'all' || lic === filterLicense;
        
        const matchesPayment = filterPayment === 'all' || 
            (filterPayment === 'paid' && p.is_paid) || 
            (filterPayment === 'unpaid' && !p.is_paid);
            
        const matchesDivision = filterDivision === 'all' || p.class_name === filterDivision;

        const matchesWhatsApp = filterWhatsApp === 'all' || 
            (filterWhatsApp === 'added' && p.whatsapp_added) || 
            (filterWhatsApp === 'not_added' && !p.whatsapp_added);

        return matchesSearch && matchesProfile && matchesLicense && matchesPayment && matchesDivision && matchesWhatsApp;
    });

    const eventListColCount = 9;

    // Single source of truth for an event list row, reused by the upcoming list
    // and the manually completed collapsible section.
    const renderEventRow = (e) => {
        const isSelected = selectedEventId === e.id;
        const eventDate = new Date(e.start_date);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const isUpcoming = eventDate >= today;
        const managementStage = managedEventStage(e);
        const isCompleted = Boolean(e.management_completed_at);
        const closeState = registrationCloseState(e.registration_closes_at);
        const organisationName = e.organisations?.name || e.organiser_name || '—';
        const selectedVenues = (Array.isArray(e.venues) ? e.venues : [])
            .map((name) => String(name || '').trim()).filter(Boolean);
        const venueNames = selectedVenues.length > 0
            ? selectedVenues
            : String(e.venue || '').split(' / ').map((name) => name.trim()).filter(Boolean);
        const hostClubs = [...new Map((venueNames.length > 0
            ? venueNames
            : [e.clubs?.short_name || e.clubs?.name || '—'])
            .map((name) => [name.toLowerCase(), name])).values()];

        return (
            <tr
                key={e.id}
                onClick={() => {
                    setSelectedEventId(e.id);
                    setViewMode('dashboard');
                }}
                className={`group cursor-pointer transition-all hover:bg-white/5`}
            >
                <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="flex flex-col">
                        <p className={`text-[11px] font-bold text-white group-hover:text-padel-green`}>
                            {eventDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                        </p>
                        <span className={`mt-1 max-w-[86px] whitespace-normal text-[8px] leading-snug font-black uppercase tracking-wide ${isUpcoming ? 'text-padel-green/60' : 'text-gray-600'}`}>
                            {isEventManagementModule ? managementStage : isUpcoming ? 'Upcoming' : 'Completed'}
                        </span>
                    </div>
                </td>
                <td className="px-3 py-2.5">
                    <div className="flex items-center gap-3">
                        <p className={`text-[12px] font-black uppercase leading-5 tracking-tight ${isSelected ? 'text-white' : 'text-gray-300'}`}>
                            {e.event_name}
                        </p>
                        {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-padel-green animate-pulse" />}
                    </div>
                </td>
                <td className="px-2.5 py-2.5">
                    {e.organisations?.slug ? (
                        <a
                            href={`/organisations/${e.organisations.slug}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(event) => event.stopPropagation()}
                            className="inline-flex max-w-full items-center gap-1.5 text-[11px] font-bold text-padel-green hover:text-white"
                            title={organisationName}
                        >
                            <span className="truncate">{organisationName}</span>
                            <ExternalLink size={11} className="shrink-0" />
                        </a>
                    ) : (
                        <span className="block truncate text-[11px] font-bold text-gray-400" title={organisationName}>{organisationName}</span>
                    )}
                </td>
                <td className="px-2.5 py-2.5">
                    <div className="flex flex-col gap-1.5">
                        {hostClubs.map((clubName) => {
                            const isLinkedClub = e.clubs?.slug && [e.clubs.name, e.clubs.short_name]
                                .some((name) => name?.trim().toLowerCase() === clubName.toLowerCase());
                            return isLinkedClub ? (
                                <a
                                    key={clubName}
                                    href={`/clubs/${e.clubs.slug}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(event) => event.stopPropagation()}
                                    className="inline-flex max-w-full items-center gap-1.5 text-[11px] font-bold text-padel-green hover:text-white"
                                >
                                    <span className="min-w-0 break-words">{clubName}</span>
                                    <ExternalLink size={11} className="shrink-0" />
                                </a>
                            ) : (
                                <span key={clubName} className="block break-words text-[11px] font-bold text-gray-400">{clubName}</span>
                            );
                        })}
                    </div>
                </td>
                <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                    <div className="flex flex-col items-center">
                        <span className={`text-lg font-black leading-none ${closeState.tone}`}>{closeState.value}</span>
                        {closeState.label && (
                            <span className="mt-1 text-[8px] font-black uppercase tracking-widest text-gray-500">{closeState.label}</span>
                        )}
                    </div>
                </td>
                <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                    <div className="flex flex-col">
                        <span className="text-lg font-black leading-none text-white">{e.stats ? e.stats.entries : '—'}</span>
                        <span className="text-[8px] text-gray-500 font-bold uppercase tracking-widest">{e.stats ? `${e.stats.paidCount} Paid` : summaryLoadError ? 'Unavailable' : 'Loading…'}</span>
                        {e.stats?.compedCount > 0 && <span className="text-[8px] text-gray-500 font-bold uppercase tracking-widest">{e.stats.compedCount} Comped</span>}
                    </div>
                </td>
                <td className="px-2.5 py-2.5">
                    <div className="flex flex-col">
                        <span className={`${e.stats ? 'text-padel-green' : 'text-gray-400'} font-bold text-[11px]`}>{e.stats ? `${fmtR(e.stats.collected)} / ${fmtR(e.stats.billed)}` : summaryLoadError ? 'Unavailable' : 'Loading…'}</span>
                        {!isEventManagementModule && e.settlement && <>
                            <span className="text-[9px] text-gray-400">Fee {fmtR(e.settlement.commission)} · Paid {fmtR(e.settlement.interimPaid)}</span>
                            <span className="text-[9px] text-gray-400">Direct {fmtR(e.settlement.organiserRetained)} · Refunds {fmtR(e.settlement.entryFeesRefunded)}</span>
                            <span className="text-[10px] font-bold text-padel-green">Balance {fmtR(e.settlement.dueToOrg)}</span>
                            {e.settlement.issues.length > 0 && <span className="text-[9px] text-amber-300">Needs review</span>}
                        </>}
                        {(e.stats?.outstanding > 0) && (
                            <span className="text-[8px] text-red-400 font-bold uppercase tracking-widest">R{e.stats.outstanding.toLocaleString()} Out</span>
                        )}
                    </div>
                </td>
                <td className="px-2.5 py-2.5">
                    {!e.stats ? <span className="text-[10px] text-gray-400">{summaryLoadError ? 'Unavailable' : 'Loading…'}</span> : e.stats.uniquePlayersCount > 0 ? (
                        <div className="flex items-center gap-3">
                            <div className="flex flex-col items-center min-w-[28px]">
                                <span className="text-[#BFFF00] font-black text-sm">{e.stats.licenses?.full || 0}</span>
                                <span className="text-[8px] font-bold text-gray-400 uppercase tracking-widest">Full</span>
                                <div className="w-full h-0.5 bg-[#BFFF00] rounded-full mt-0.5" />
                            </div>
                            <div className="flex flex-col items-center min-w-[28px]">
                                <span className="text-[#0ea5e9] font-black text-sm">{e.stats.licenses?.temp || 0}</span>
                                <span className="text-[8px] font-bold text-gray-400 uppercase tracking-widest">Temp</span>
                                <div className="w-full h-0.5 bg-[#0ea5e9] rounded-full mt-0.5" />
                            </div>
                            <div className="flex flex-col items-center min-w-[28px]">
                                <span className="text-[#ff6b6b] font-black text-sm">{e.stats.licenses?.none || 0}</span>
                                <span className="text-[8px] font-bold text-gray-400 uppercase tracking-widest">None</span>
                                <div className="w-full h-0.5 bg-[#ff6b6b]/30 rounded-full mt-0.5" />
                            </div>
                        </div>
                    ) : (
                        <span className="text-[10px] font-bold text-gray-600 uppercase tracking-widest">No Players</span>
                    )}
                </td>
                <td className="px-2 py-2.5 text-right whitespace-nowrap">
                    <div className="flex flex-wrap items-center justify-end gap-1">
                        {e.id && (
                            <button
                                type="button"
                                onClick={(event) => {
                                    event.stopPropagation();
                                    openEventEditor(e.id);
                                }}
                                disabled={loadingEventEditorId !== null}
                                title="Edit event in Calendar Manager"
                                aria-label={`Edit ${e.event_name} in Calendar Manager`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-padel-green/25 bg-padel-green/5 text-padel-green transition-[color,background-color,transform] hover:bg-padel-green hover:text-black active:scale-[0.96] disabled:cursor-wait disabled:opacity-50"
                            >
                                {loadingEventEditorId === e.id
                                    ? <Loader2 size={15} className="animate-spin" />
                                    : <Calendar size={15} strokeWidth={1.8} />}
                            </button>
                        )}
                        {e.organiser_email && (
                            <a
                                href={`mailto:${e.organiser_email}?subject=${encodeURIComponent(e.event_name)}`}
                                onClick={(event) => event.stopPropagation()}
                                title="Email organiser"
                                aria-label={`Email the organiser of ${e.event_name}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-padel-green/25 bg-padel-green/5 text-padel-green transition-[color,background-color,transform] hover:bg-padel-green hover:text-black active:scale-[0.96]"
                            >
                                <Mail size={15} strokeWidth={1.8} />
                            </a>
                        )}
                        <button
                            type="button"
                            onClick={(event) => {
                                event.stopPropagation();
                                setSelectedEventId(e.id);
                                setViewMode('dashboard');
                            }}
                            title="Manage registrations"
                            aria-label={`Manage registrations for ${e.event_name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-padel-green/25 bg-padel-green/5 text-padel-green transition-[color,background-color,transform] hover:bg-padel-green hover:text-black active:scale-[0.96]"
                        >
                            <UserPlus size={15} strokeWidth={1.8} />
                        </button>
                        {isEventManagementModule && (
                        <button
                            type="button"
                            onClick={(ev) => { ev.stopPropagation(); handleRemoveFromManager(e); }}
                            title="Remove from Event Manager"
                            aria-label={`Remove ${e.event_name} from Event Manager`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/5 text-gray-600 transition-[color,background-color,transform] hover:bg-red-500/10 hover:text-red-400 active:scale-[0.96] opacity-0 group-hover:opacity-100 focus:opacity-100"
                        >
                            <Trash2 size={15} strokeWidth={1.8} />
                        </button>
                        )}
                        {isEventManagementModule && (
                            <button type="button"
                                onClick={(event) => { event.stopPropagation(); changeEventCompletion(e); }}
                                disabled={completionBusyId !== null || loading.events || Boolean(completionLoadError)}
                                aria-label={`${isCompleted ? 'Reopen' : 'Mark as completed'}: ${e.event_name}`}
                                className="mt-1 inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-padel-green/25 bg-padel-green/5 px-2 py-1.5 text-[9px] font-bold text-padel-green hover:bg-padel-green hover:text-black focus-visible:outline-2 focus-visible:outline-padel-green disabled:cursor-wait disabled:opacity-50">
                                {completionBusyId === e.id ? <Loader2 size={12} className="animate-spin" /> : isCompleted ? <RefreshCcw size={12} /> : <CheckCircle size={12} />}
                                {isCompleted ? 'Reopen' : 'Mark as completed'}
                            </button>
                        )}
                        {onStartRehearsal && e.is_manual && <button type="button"
                            onClick={event => { event.stopPropagation(); onStartRehearsal(e.id); }}
                            className="mt-1 inline-flex min-h-9 w-full items-center justify-center rounded-lg border border-amber-300/40 bg-amber-300/10 px-2 py-1.5 text-[9px] font-bold text-amber-200 hover:bg-amber-300/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-200">
                            Start private rehearsal
                        </button>}
                    </div>
                </td>
            </tr>
        );
    };

    return (
        <div className="space-y-6" data-summary-state={summaryLoadError ? 'error' : loading.events || loading.refreshing || loading.summaries || summaryTargets.some(event => !event.stats) ? 'loading' : 'ready'}>
            {/* Header & Managed Events List - Only visible in 'list' mode */}
            {viewMode === 'list' && (
            <div className="bg-[#1a1a1a]/50 backdrop-blur-md p-8 rounded-3xl border border-white/10">
                {/* Search & Bulk Action Header */}
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 mb-8">
                    <div className="flex items-center gap-4">
                        <div className="w-12 h-12 bg-padel-green/20 text-padel-green rounded-xl flex items-center justify-center">
                            <Calendar size={24} />
                        </div>
                        <div>
                            <h3 className="text-xl font-bold text-white uppercase tracking-tight italic">Event Finance Manager</h3>
                            <p className="text-gray-400 text-xs font-medium uppercase tracking-widest">{loading.events ? 'Loading events…' : eventLoadError ? 'Event data unavailable' : `${events.length} system events tracked`}</p>
                        </div>
                    </div>
                    
                    <div className="flex flex-col md:flex-row items-center gap-4 w-full md:w-auto">
                        <div className="relative w-full md:w-80">
                            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500" size={18} />
                            <input
                                type="text"
                                placeholder="Search events..."
                                value={eventSearch}
                                onChange={(e) => setEventSearch(e.target.value)}
                                className="w-full bg-black/40 border border-white/5 rounded-2xl pl-12 pr-4 py-3.5 text-white focus:outline-none focus:border-padel-green/50 transition-all font-bold placeholder:text-gray-600"
                            />
                        </div>
                        <button
                            onClick={handleBulkSync}
                            disabled={loading.syncing || loading.events || loading.refreshing}
                            className="flex items-center gap-2 bg-padel-green/10 hover:bg-padel-green text-padel-green hover:text-black px-8 py-3.5 rounded-2xl border border-padel-green/20 transition-all font-black uppercase tracking-widest text-[10px] disabled:opacity-30 whitespace-nowrap"
                        >
                            {loading.syncing ? <Loader2 className="animate-spin" size={16} /> : <RefreshCcw size={16} />}
                            Bulk Sync All
                        </button>
                    </div>
                </div>

                {eventLoadError && !completionLoadError && <div role="alert" className="mb-5 rounded-xl border border-red-400/30 p-4 text-red-200 flex flex-wrap items-center justify-between gap-3">
                    <p>Could not load event data. {eventLoadError}</p>
                    <button type="button" onClick={fetchInitialData} disabled={loading.events} className="border border-red-300/40 rounded-lg px-3 py-2 text-sm disabled:opacity-50">Retry</button>
                </div>}

                {completionLoadError && <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-400/30 p-4 text-red-200">
                    <p>{completionLoadError}</p>
                    <button type="button" onClick={fetchInitialData} disabled={loading.events} className="rounded-lg border border-red-300/40 px-3 py-2 text-sm disabled:opacity-50">Retry</button>
                </div>}
                {summaryLoadError && <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/30 p-4 text-amber-200">
                    <p>Event totals are unavailable. {summaryLoadError}</p>
                    <button type="button" onClick={() => setSummaryRevision(revision => revision + 1)} className="min-h-11 rounded-lg border border-amber-300/40 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-amber-200">Retry totals</button>
                </div>}
                {!loading.events && !eventLoadError && !summaryLoadError && (loading.summaries || loading.refreshing) && <div role="status" aria-live="polite" className="mb-5 flex items-start gap-4 rounded-2xl border border-padel-green/25 bg-padel-green/5 p-5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-padel-green/10 text-padel-green">
                        <Loader2 aria-hidden="true" size={20} className="motion-safe:animate-spin" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <h4 className="text-sm font-bold text-white">Loading event totals…</h4>
                        <p className="mt-1 text-xs leading-relaxed text-gray-400">Updating entries, payments and licence counts. You can open an event while this finishes.</p>
                        <progress aria-label="Event totals loading" max={summaryProgress.total || 1} value={summaryProgress.total ? summaryProgress.completed : undefined} className="mt-3 block h-1.5 w-full accent-padel-green" />
                        {summaryProgress.total > 0 && <p className="mt-2 text-[11px] text-gray-400">{summaryProgress.completed} of {summaryProgress.total} events updated</p>}
                    </div>
                </div>}
                {isEventManagementModule && <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1 text-xs text-gray-400">
                        <p>Managed Quick Events and SAPA events at Silver, Gold, Super Gold and Major{showBronze ? ', plus Bronze' : ''}.</p>
                        <p>Events stay in this list until you mark them as completed. Completed events can be reopened at any time.</p>
                    </div>
                    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold text-gray-300">
                        <input type="checkbox" role="switch" checked={showBronze}
                            onChange={(event) => setShowBronze(event.target.checked)}
                            className="peer sr-only" />
                        <span aria-hidden="true" className="relative h-6 w-11 rounded-full border border-white/20 bg-white/10 peer-checked:border-padel-green peer-checked:bg-padel-green peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-padel-green after:absolute after:left-0.5 after:top-0.5 after:h-[18px] after:w-[18px] after:rounded-full after:bg-gray-300 peer-checked:after:translate-x-5 peer-checked:after:bg-black" />
                        <span>Show Bronze events</span>
                    </label>
                </div>}

                {/* High-Density Event List */}
                <div className="bg-black/20 rounded-2xl border border-white/5 overflow-hidden">
                    <div className="max-h-[720px] overflow-auto no-scrollbar">
                        <table className="w-full min-w-[1152px] table-fixed text-left border-collapse">
                            <colgroup>
                                <col className="w-[110px]" />
                                <col className="w-[175px]" />
                                <col className="w-[125px]" />
                                <col className="w-[100px]" />
                                <col className="w-[100px]" />
                                <col className="w-[68px]" />
                                <col className="w-[140px]" />
                                <col className="w-[134px]" />
                                <col className="w-[200px]" />
                            </colgroup>
                            <thead className="sticky top-0 bg-[#1a1a1a] text-[10px] font-black uppercase text-gray-500 border-b border-white/5 z-10">
                                <tr>
                                    <th className="px-3 py-3">Event Date</th>
                                    <th className="px-4 py-3">Tournament Name</th>
                                    <th className="px-3 py-3">Organisation</th>
                                    <th className="px-3 py-3">Host Club</th>
                                    <th className="px-3 py-3 text-center">Registration Closes In</th>
                                    <th className="px-3 py-3 text-center">Entries</th>
                                    <th className="px-3 py-3">Finances (Collected/Billed)</th>
                                    <th className="px-3 py-3">License Status</th>
                                    <th className="px-3 py-3 text-right">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-white/5">
                                {(loading.events || completionLoadError || eventLoadError) ? <tr><td colSpan={eventListColCount} className="px-6 py-10 text-center text-gray-400">{completionLoadError || eventLoadError || 'Loading events…'}</td></tr> : (isEventManagementModule ? activeEvents : filteredEvents).length > 0 ? (
                                    (isEventManagementModule ? activeEvents : filteredEvents).map(renderEventRow)
                                ) : (
                                    <tr>
                                        <td colSpan={eventListColCount} className="px-6 py-10 text-center text-[11px] font-bold text-gray-600 uppercase tracking-widest">
                                            {eventLoadError ? 'Event data could not be loaded. Use Retry above.' : isEventManagementModule ? 'No active events' : 'No events found'}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                            {!isEventManagementModule && !loading.events && !loading.summaries && !summaryLoadError && !eventLoadError && filteredEvents.every(event => event.stats) && <tfoot className="border-t border-white/10 text-xs text-white"><tr><td colSpan={5} className="px-4 py-4 font-bold">Totals for displayed events</td><td className="text-center">{summarizeEventSettlements(filteredEvents).entries}</td><td colSpan={3} className="px-3 py-4">Collected {fmtR(summarizeEventSettlements(filteredEvents).collected)} · Fees {fmtR(summarizeEventSettlements(filteredEvents).commission)} · Paid {fmtR(summarizeEventSettlements(filteredEvents).paid)} · Balance owed {fmtR(summarizeEventSettlements(filteredEvents).balanceOwed)}</td></tr></tfoot>}
                        </table>
                    </div>
                </div>

                {/* Manually completed events - Event Manager only */}
                {isEventManagementModule && !loading.events && !completionLoadError && !eventLoadError && completedEvents.length > 0 && (
                    <div className="mt-4 bg-black/20 rounded-2xl border border-white/5 overflow-hidden">
                        <button
                            onClick={() => setShowCompleted(s => !s)}
                            className="w-full flex items-center justify-between px-6 py-4 hover:bg-white/5 transition-all"
                        >
                            <span className="flex items-center gap-3 text-[11px] font-black uppercase tracking-widest text-gray-400">
                                <CheckCircle size={15} className="text-padel-green/70" />
                                Completed Events
                                <span className="px-2 py-0.5 rounded-full bg-white/10 text-gray-300">{completedEvents.length}</span>
                            </span>
                            <ChevronDown size={18} className={`text-gray-500 transition-transform ${(showCompleted || eventSearch) ? 'rotate-180' : ''}`} />
                        </button>
                        {(showCompleted || eventSearch) && (
                            <div className="max-h-[320px] overflow-y-auto no-scrollbar border-t border-white/5">
                                <table className="w-full min-w-[1152px] table-fixed text-left border-collapse">
                                    <colgroup>
                                        <col className="w-[110px]" />
                                        <col className="w-[175px]" />
                                        <col className="w-[125px]" />
                                        <col className="w-[100px]" />
                                        <col className="w-[100px]" />
                                        <col className="w-[68px]" />
                                        <col className="w-[140px]" />
                                        <col className="w-[134px]" />
                                        <col className="w-[200px]" />
                                    </colgroup>
                                    <tbody className="divide-y divide-white/5">
                                        {completedEvents.map(renderEventRow)}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}
            </div>
            )}

            {selectedEventId && viewMode !== 'list' && selectedEvent?.is_manual ? (
                <React.Suspense fallback={<p role="status" className="py-8 text-gray-400">Loading event manager…</p>}>
                <ManualEventRegistrations
                    variant="inline"
                    isOpen
                    event={selectedEvent}
                    onStartRehearsal={onStartRehearsal ? () => onStartRehearsal(selectedEvent.id) : undefined}
                    onEventCancelled={(updatedEvent) => {
                        setEvents((prev) => prev.map((item) => item.id === updatedEvent.id ? { ...item, ...updatedEvent } : item));
                    }}
                    onBack={() => {
                        setSelectedEventId(null);
                        setViewMode('list');
                        refreshAfterDetails();
                    }}
                />
                </React.Suspense>
            ) : selectedEventId && viewMode !== 'list' && (
                <React.Fragment>
                <div className="space-y-6 text-white pt-2">
                    {/* Navigation Bar */}
                    <div className="flex items-center justify-between mb-2">
                        <button 
                            onClick={() => {
                                setSelectedEventId(null);
                                setViewMode('list');
                                refreshAfterDetails();
                            }}
                            className="text-xs font-bold uppercase tracking-widest text-gray-500 hover:text-white flex items-center gap-2 transition-colors"
                        >
                            ← Back to Events List
                        </button>
                        
                        {viewMode === 'table' && (
                            <button 
                                onClick={() => setViewMode('dashboard')}
                                className="text-xs font-bold uppercase tracking-widest text-padel-green hover:text-white flex items-center gap-2 transition-colors"
                            >
                                View Dashboard Cards
                            </button>
                        )}
                    </div>

                    {/* Active Event Indicator */}
                    <div className="flex flex-col gap-2">
                        <div className="flex flex-col md:flex-row md:items-center gap-2 md:gap-4">
                            <h2 className="text-xl sm:text-2xl md:text-4xl font-black text-white uppercase tracking-tighter italic leading-none truncate max-w-full">
                                {events.find(e => e.id === selectedEventId)?.event_name}
                            </h2>
                            <div className="flex items-center gap-3">
                                <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-padel-green text-black text-[9px] sm:text-[10px] font-black uppercase rounded-lg shadow-lg shadow-padel-green/20 w-fit shrink-0">
                                    <Trophy size={12} /> Selected Tournament
                                </div>
                                
                                <button
                                    onClick={() => handleSyncFromRankedin()}
                                    disabled={loading.syncing}
                                    className="flex items-center justify-center gap-2 bg-black/40 hover:bg-black/60 border border-white/10 text-white px-4 py-1.5 rounded-lg transition-all font-black uppercase tracking-widest text-[9px] sm:text-[10px] disabled:opacity-30 h-fit"
                                >
                                    {loading.syncing ? <Loader2 className="animate-spin" size={14} /> : <RefreshCcw size={14} />}
                                    SYNC
                                </button>
                                
                                {selectedEvent?.rankedin_url && (
                                    <a 
                                        href={selectedEvent.rankedin_url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="p-1.5 bg-padel-green text-black rounded-lg hover:bg-padel-green/90 transition-all flex items-center justify-center w-fit h-fit shrink-0"
                                        title="View on Rankedin"
                                    >
                                        <ExternalLink size={16} className="text-black" />
                                    </a>
                                )}
                            </div>
                        </div>
                        <p className="text-gray-500 text-[10px] sm:text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] flex items-center gap-2">
                            <Calendar size={12} className="shrink-0" />
                            {new Date(events.find(e => e.id === selectedEventId)?.start_date).toLocaleDateString(undefined, { 
                                weekday: 'long', 
                                year: 'numeric', 
                                month: 'long', 
                                day: 'numeric' 
                            })}
                        </p>
                    </div>

                    {/* Dashboard Stats */}
                    <motion.div 
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.4, staggerChildren: 0.1 }}
                        className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6"
                    >
                        <motion.div 
                            whileHover={{ y: -5, scale: 1.02 }}
                            className="bg-gradient-to-br from-[#1a1a1a]/80 to-[#0a0a0a]/80 backdrop-blur-xl p-6 rounded-3xl border border-white/10 flex flex-col gap-2 relative overflow-hidden group shadow-2xl"
                        >
                            <div className="absolute -right-4 -bottom-4 opacity-5 group-hover:opacity-10 group-hover:rotate-12 transition-all duration-500">
                                <Users size={120} />
                            </div>
                            <p className="text-xs font-black uppercase text-gray-400 tracking-widest relative z-10">Total Entries</p>
                            <div className="flex items-baseline gap-2 mt-2 relative z-10">
                                <h3 className="text-4xl md:text-5xl font-black text-white drop-shadow-md">{localParticipants.length}</h3>
                                <span className="text-xs text-padel-green font-bold uppercase">{dashboardStats.uniquePlayers} Unique</span>
                            </div>
                        </motion.div>
                        
                        <motion.div 
                            whileHover={{ y: -5, scale: 1.02 }}
                            className="bg-gradient-to-br from-padel-green/20 via-[#1a1a1a]/80 to-[#0a0a0a]/80 backdrop-blur-xl p-6 rounded-3xl border border-padel-green/30 flex flex-col gap-2 relative overflow-hidden group shadow-[0_0_30px_rgba(190,255,0,0.1)]"
                        >
                            <div className="absolute -right-4 -bottom-4 opacity-10 group-hover:opacity-20 group-hover:scale-110 transition-all duration-500 text-padel-green">
                                <DollarSign size={120} />
                            </div>
                            <div className="flex justify-between items-start relative z-10">
                                <p className="text-[10px] font-black uppercase text-padel-green/80 tracking-widest whitespace-nowrap">
                                    Total amount Billed
                                </p>
                                <p className="text-[10px] font-black text-white bg-black/40 px-2 py-0.5 rounded border border-white/5">
                                    R {dashboardStats.expected.toLocaleString()}
                                </p>
                            </div>
                            <div className="flex flex-col mt-auto relative z-10">
                                <div className="flex items-baseline gap-2">
                                    <h3 className="text-3xl md:text-4xl font-black text-padel-green drop-shadow-[0_0_15px_rgba(190,255,0,0.3)] whitespace-nowrap">
                                        R {totalCollected.toLocaleString()}
                                    </h3>
                                    <span className="text-[9px] text-padel-green font-black uppercase tracking-widest opacity-70">Collected</span>
                                </div>
                                <p className="text-[10px] text-red-400 font-bold uppercase mt-1">Outstanding R {dashboardStats.outstanding.toLocaleString()}</p>
                                {totalRefunded > 0 && (
                                    <p className="text-[10px] text-sky-400 font-bold uppercase mt-1">
                                        Refunded R {totalRefunded.toLocaleString()} · Net R {(totalCollected - totalRefunded).toLocaleString()}
                                    </p>
                                )}
                            </div>
                        </motion.div>
                        
                        <motion.div 
                            whileHover={{ y: -5, scale: 1.02 }}
                            className="bg-gradient-to-br from-[#1a1a1a]/80 to-[#0a0a0a]/80 backdrop-blur-xl p-6 rounded-3xl border border-white/10 flex flex-col gap-2 relative overflow-hidden group shadow-2xl"
                        >
                            <div className="absolute -right-4 -bottom-4 opacity-5 group-hover:opacity-10 group-hover:-rotate-12 transition-all duration-500">
                                <Trophy size={120} />
                            </div>
                            <p className="text-xs font-black uppercase text-gray-400 tracking-widest relative z-10">Total Players ({dashboardStats.uniquePlayers})</p>
                            <div className="flex items-center justify-between gap-3 mt-4 w-full relative z-10">
                                <div className="flex flex-col items-center">
                                    <span className="text-2xl font-black text-padel-green">{dashboardStats.licenses.full}</span>
                                    <span className="text-[10px] text-gray-400 uppercase font-bold mt-1">Full</span>
                                    <div className="w-full h-1 bg-padel-green/20 rounded-full mt-1 overflow-hidden"><div className="h-full bg-padel-green" style={{ width: `${(dashboardStats.licenses.full / dashboardStats.uniquePlayers) * 100}%` }}></div></div>
                                </div>
                                <div className="flex flex-col items-center">
                                    <span className="text-2xl font-black text-sky-400">{dashboardStats.licenses.temp}</span>
                                    <span className="text-[10px] text-gray-400 uppercase font-bold mt-1">Temp</span>
                                    <div className="w-full h-1 bg-sky-400/20 rounded-full mt-1 overflow-hidden"><div className="h-full bg-sky-400" style={{ width: `${(dashboardStats.licenses.temp / dashboardStats.uniquePlayers) * 100}%` }}></div></div>
                                </div>
                                <div className="flex flex-col items-center">
                                    <span className="text-2xl font-black text-red-400">{dashboardStats.licenses.none}</span>
                                    <span className="text-[10px] text-gray-400 uppercase font-bold mt-1">None</span>
                                    <div className="w-full h-1 bg-red-400/20 rounded-full mt-1 overflow-hidden"><div className="h-full bg-red-400" style={{ width: `${(dashboardStats.licenses.none / dashboardStats.uniquePlayers) * 100}%` }}></div></div>
                                </div>
                            </div>
                        </motion.div>
                        
                        <motion.div 
                            whileHover={{ y: -5, scale: 1.02 }}
                            className="bg-gradient-to-br from-[#1a1a1a]/80 to-[#0a0a0a]/80 backdrop-blur-xl p-6 rounded-3xl border border-white/10 flex flex-col gap-2 relative overflow-hidden group shadow-2xl"
                        >
                            <div className="absolute -right-4 -bottom-4 opacity-5 group-hover:opacity-10 group-hover:scale-110 transition-all duration-500">
                                <CheckCircle size={120} />
                            </div>
                            <p className="text-xs font-black uppercase text-gray-400 tracking-widest relative z-10">Paid Status</p>
                            <div className="flex items-baseline gap-2 mt-2 relative z-10">
                                <h3 className="text-4xl md:text-5xl font-black text-padel-green drop-shadow-md">{localParticipants.filter(p => p.is_paid).length}</h3>
                                <span className="text-xs text-gray-400 font-bold uppercase">/ {localParticipants.length} Paid</span>
                            </div>
                            {/* Visual Progress Bar */}
                            <div className="w-full h-2 bg-black/40 rounded-full mt-auto relative z-10 overflow-hidden border border-white/5">
                                <motion.div 
                                    initial={{ width: 0 }}
                                    animate={{ width: `${(localParticipants.filter(p => p.is_paid).length / (localParticipants.length || 1)) * 100}%` }}
                                    transition={{ duration: 1, ease: "easeOut", delay: 0.2 }}
                                    className="h-full bg-gradient-to-r from-padel-green/50 to-padel-green rounded-full shadow-[0_0_10px_rgba(190,255,0,0.5)]"
                                />
                            </div>
                        </motion.div>
                    </motion.div>

                    {/* Financial Summary */}
                    <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.4, delay: 0.2 }}
                        className="space-y-3"
                    >
                        <h3 className="text-sm font-bold text-white flex items-center gap-2">
                            <div className="w-1 h-4 bg-emerald-500 rounded-full" />
                            Financial Summary
                        </h3>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                            <div className="bg-[#1a1a1a]/50 border border-white/10 rounded-xl p-4">
                                <p className="text-[10px] font-bold tracking-widest text-gray-400 mb-2">Entries Paid to 4m</p>
                                <span className="text-xl font-black text-white">{financialSummary.paid4M}</span>
                            </div>
                            <div className="bg-[#1a1a1a]/50 border border-white/10 rounded-xl p-4">
                                <p className="text-[10px] font-bold tracking-widest text-gray-400 mb-2">Entries paid to club / organiser</p>
                                <span className="text-xl font-black text-white">{financialSummary.paidClub}</span>
                            </div>
                            <div className="bg-[#1a1a1a]/50 border border-white/10 rounded-xl p-4">
                                <p className="text-[10px] font-bold tracking-widest text-gray-400 mb-2">Comped Entries</p>
                                <span className="text-xl font-black text-white">{financialSummary.compedEntries}</span>
                                <p className="text-[9px] text-gray-500 mt-1">Free / complimentary · R 0</p>
                            </div>
                            <div className="bg-[#1a1a1a]/50 border border-white/10 rounded-xl p-4">
                                <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-2">Collected by 4M (gross)</p>
                                <span className="text-xl font-black text-padel-green">{fmtR(financialSummary.collected4M)}</span>
                                <p className="text-[9px] text-gray-500 mt-1">Entry fees received by 4M before refunds</p>
                            </div>
                        </div>
                        <div className="bg-[#1a1a1a]/50 border border-white/10 rounded-2xl p-5 space-y-3">
                            <div className="flex items-center justify-between gap-4 text-sm">
                                <span className="text-gray-400">Total entry fees collected (all methods)</span>
                                <span className="font-bold text-white">{fmtR(financialSummary.grossEntryFees)}</span>
                            </div>
                            {financialSummary.compedEntries > 0 && (
                                <div className="flex items-center justify-between gap-4 text-sm">
                                    <span className="text-gray-400">
                                        Comped entries
                                        <span className="text-gray-600 font-normal"> · {financialSummary.compedEntries} free</span>
                                    </span>
                                    <span className="font-bold text-gray-500">{fmtR(0)}</span>
                                </div>
                            )}
                            <div className="flex items-center justify-between gap-4 text-sm">
                                <span className="text-gray-400">Funds refunded for entry fees</span>
                                <span className="font-bold text-red-400">−{fmtR(financialSummary.entryFeesRefunded)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-4 text-sm border-t border-white/10 pt-3">
                                <span className="text-gray-300 font-semibold">Net entry income</span>
                                <span className="font-black text-white">{fmtR(financialSummary.entryFeeBalance)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-4 text-sm">
                                <span className="text-red-400">4M fee on entry sales ({formatEventFee(financialSummary.commissionBps)})</span>
                                <span className="font-bold text-red-400">−{fmtR(financialSummary.entryCommission)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-4 text-sm text-red-400">
                                <span>4M fee on refunds ({formatEventFee(financialSummary.refundFeeBps)} of {fmtR(financialSummary.refundFeeBase)})</span>
                                <span className="font-bold">−{fmtR(financialSummary.refundCommission)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-4 text-sm font-bold text-red-400">
                                <span>Total 4M fees</span><span>−{fmtR(financialSummary.commission)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-4 text-sm"><span className="text-gray-300">Organiser entitlement</span><span className="text-white font-bold">{fmtR(financialSummary.organiserEntitlement)}</span></div>
                            <div className="flex items-center justify-between gap-4 text-sm"><span className="text-gray-400">Less: entry fees retained by organiser</span><span className="text-red-400 font-bold">−{fmtR(financialSummary.organiserRetained)}</span></div>
                            {financialSummary.subaccountPayouts.length > 0 && (
                                <p className="text-xs text-gray-300">
                                    Paystack subaccount · Gross {fmtR(financialSummary.subaccountSummary.gross)} · Processing {fmtR(financialSummary.subaccountSummary.fees)} · Allocated payout {fmtR(financialSummary.subaccountSummary.net)} · Refunded {fmtR(financialSummary.subaccountSummary.refunded)}
                                    {currentPayoutCheck?.verification && <> · {financialSummary.subaccountSummary.settledCount} of {financialSummary.subaccountPayouts.length} receipts matched to a completed Paystack payout</>}
                                    {' '}<button type="button" onClick={checkSubaccountPayouts} disabled={currentPayoutCheck?.loading}
                                        className="ml-2 rounded text-padel-green underline focus-visible:outline-2 focus-visible:outline-padel-green">
                                        {currentPayoutCheck?.loading ? 'Checking payouts…' : 'Check Paystack payouts'}
                                    </button>
                                    {currentPayoutCheck?.error && <span role="alert" className="ml-2 text-amber-300">{currentPayoutCheck.error}</span>}
                                </p>
                            )}
                            {financialSummary.unallocatedCredit4M > 0 && <p className="text-xs text-amber-300">Unallocated credit held by 4M: {fmtR(financialSummary.unallocatedCredit4M)}. Available for payout after reserves: {fmtR(financialSummary.availableForPayout)}.</p>}
                            {financialSummary.issues.length > 0 && <p role="alert" className="text-xs text-amber-300">{financialSummary.issues.join('. ')}</p>}
                            {financialSummary.interimPaid > 0 && (
                                <div className="flex items-center justify-between gap-4 text-sm">
                                    <span className="text-red-400">Interim payments to organiser</span>
                                    <span className="font-bold text-red-400">−{fmtR(financialSummary.interimPaid)}</span>
                                </div>
                            )}
                            {financialSummary.licenseRevenue4M > 0 && (
                                <p className="text-[10px] text-gray-500">
                                    SAPA license revenue via 4M (not paid to organiser): {fmtR(financialSummary.licenseRevenue4M)}
                                </p>
                            )}
                            <div className="rounded-xl border border-padel-green/30 bg-padel-green/5 p-4">
                                <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-1">Amount due to organiser</p>
                                <span className="text-3xl font-black text-padel-green">{fmtR(financialSummary.dueToOrg)}</span>
                                <p className="text-[9px] text-gray-500 mt-1">
                                    Net entry income − total 4M fees − organiser receipts
                                    {financialSummary.interimPaid > 0 ? ` − interim paid (${fmtR(financialSummary.interimPaid)})` : ''}
                                    {' · '}licenses stay with 4M
                                </p>
                            </div>
                        </div>
                    </motion.div>

                    {viewMode === 'dashboard' && (
                        <motion.div 
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.5, delay: 0.3 }}
                            className="flex justify-center mt-12 relative z-20"
                        >
                            <button 
                                onClick={() => setViewMode('table')}
                                className="group relative flex items-center justify-center gap-3 bg-padel-green text-black px-12 py-5 rounded-2xl font-black uppercase tracking-[0.2em] hover:bg-white hover:scale-105 transition-all shadow-[0_0_40px_rgba(190,255,0,0.15)] hover:shadow-[0_0_60px_rgba(255,255,255,0.3)] overflow-hidden"
                            >
                                <span className="relative z-10">View Full Table Data & Filters</span>
                                <div className="absolute inset-0 bg-white/20 -translate-x-[150%] group-hover:animate-[shimmer_1.5s_infinite] skew-x-12 z-0" />
                            </button>
                        </motion.div>
                    )}

                    {viewMode === 'table' && (
                    <div className="flex flex-col gap-6 mt-8 border-t border-white/5 pt-8">
                        {/* Search & Filters Grid */}
                        <div className="flex flex-col gap-4">
                            <div className="flex flex-col lg:flex-row gap-4">
                                <div className="relative w-full lg:w-72 shrink-0">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={16} />
                                <input
                                    type="text"
                                    placeholder="Search synced participants..."
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    className="w-full bg-black/40 border border-white/10 rounded-xl py-3 pl-10 pr-3 text-sm text-white focus:outline-none focus:border-padel-green font-bold"
                                />
                            </div>

                            <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 sm:gap-3 w-full">
                                <select 
                                    value={filterProfile}
                                    onChange={(e) => setFilterProfile(e.target.value)}
                                    className="bg-black/20 border border-white/10 rounded-xl py-2 px-3 text-[10px] sm:text-xs text-gray-300 focus:outline-none focus:border-padel-green h-[44px] sm:h-[38px] cursor-pointer"
                                >
                                    <option value="all">Profiles: All</option>
                                    <option value="linked">Profiles: Linked</option>
                                    <option value="unlinked">Profiles: Unlinked</option>
                                </select>

                                <select 
                                    value={filterDivision}
                                    onChange={(e) => setFilterDivision(e.target.value)}
                                    className="bg-black/20 border border-white/10 rounded-xl py-2 px-3 text-[10px] sm:text-xs text-gray-300 focus:outline-none focus:border-padel-green h-[44px] sm:h-[38px] cursor-pointer"
                                >
                                    <option value="all">Division: All ({localParticipants.length})</option>
                                    {uniqueDivisions.map(div => (
                                        <option key={div} value={div}>{div} ({divisionCounts[div] || 0})</option>
                                    ))}
                                </select>

                                <select 
                                    value={filterLicense}
                                    onChange={(e) => setFilterLicense(e.target.value)}
                                    className="bg-black/20 border border-white/10 rounded-xl py-2 px-3 text-[10px] sm:text-xs text-gray-300 focus:outline-none focus:border-padel-green h-[44px] sm:h-[38px] cursor-pointer"
                                >
                                    <option value="all">Licenses: All</option>
                                    <option value="full">Licenses: Full</option>
                                    <option value="temporary">Licenses: Temp</option>
                                    <option value="none">Licenses: None</option>
                                </select>

                                <select 
                                    value={filterPayment}
                                    onChange={(e) => setFilterPayment(e.target.value)}
                                    className="bg-black/20 border border-white/10 rounded-xl py-2 px-3 text-[10px] sm:text-xs text-gray-300 focus:outline-none focus:border-padel-green h-[44px] sm:h-[38px] cursor-pointer"
                                >
                                    <option value="all">Fees: All</option>
                                    <option value="paid">Fees: Paid</option>
                                    <option value="unpaid">Fees: Unpaid</option>
                                </select>

                                <select 
                                    value={filterWhatsApp}
                                    onChange={(e) => setFilterWhatsApp(e.target.value)}
                                    className="bg-black/20 border border-white/10 rounded-xl py-2 px-3 text-[10px] sm:text-xs text-gray-300 focus:outline-none focus:border-padel-green h-[44px] sm:h-[38px] cursor-pointer"
                                >
                                    <option value="all">WhatsApp: All</option>
                                    <option value="added">WhatsApp: Added</option>
                                    <option value="not_added">WhatsApp: Pending</option>
                                </select>

                                {/* Sync buttons moved to header */}
                            </div>
                        </div>
                    </div>

                        {/* Top Stats & Export */}
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                            <button
                                onClick={handleExportExcel}
                                className="flex items-center justify-center gap-2 bg-[#beff00] hover:bg-[#beff00]/90 text-black px-6 py-3 rounded-xl transition-all font-black text-[10px] uppercase tracking-widest shadow-lg sm:shrink-0 order-2 sm:order-1"
                            >
                                <Download size={14} />
                                Export Excel
                            </button>
                            
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 flex-1 order-1 sm:order-2">
                                <div className="bg-white/5 p-3 rounded-xl border border-white/5 flex flex-col justify-between items-start">
                                    <p className="text-[9px] text-gray-500 font-black uppercase tracking-widest leading-tight">Total Entries</p>
                                    <p className="text-xl font-black text-white leading-none mt-1">{localParticipants.length}</p>
                                </div>
                                <div className="bg-white/5 p-3 rounded-xl border border-white/5 flex flex-col justify-between items-start">
                                    <p className="text-[9px] text-gray-500 font-black uppercase tracking-widest leading-tight">Unique Players</p>
                                    <p className="text-xl font-black text-white leading-none mt-1">{Object.keys(playerEntryCounts).length}</p>
                                </div>
                                <div className="bg-padel-green/5 p-3 rounded-xl border border-padel-green/10 flex flex-col justify-between items-start text-padel-green">
                                     <p className="text-[9px] font-black uppercase tracking-widest leading-tight">Paid Entries</p>
                                     <p className="text-xl font-black leading-none mt-1">{localParticipants.filter(p => p.is_paid).length}</p>
                                 </div>
                                 <div className="bg-padel-green p-3 rounded-xl border border-padel-green/20 flex flex-col justify-between items-start text-black shadow-lg shadow-padel-green/20">
                                     <p className="text-[9px] font-black uppercase tracking-widest opacity-70 leading-tight">{totalRefunded > 0 ? 'Net Revenue' : 'Total Revenue'}</p>
                                     <p className="text-xl font-black leading-none mt-1">R {totalRefunded > 0 ? (totalCollected - totalRefunded) : totalCollected}</p>
                                     {totalRefunded > 0 && (
                                         <p className="text-[9px] font-bold uppercase opacity-70 mt-1">R {totalCollected} collected · R {totalRefunded} refunded</p>
                                     )}
                                 </div>
                            </div>
                        </div>

                        <div className="bg-[#1a1a1a]/50 backdrop-blur-md rounded-3xl border border-white/10">
                        {/* DESKTOP TABLE VIEW */}
                        <div className="hidden lg:block overflow-x-auto max-h-[75vh] overflow-y-auto custom-scrollbar border border-white/5 rounded-2xl">
                            <table className="w-full text-left border-collapse">
                                <thead className="sticky top-0 z-20">
                                    <tr className="bg-[#1a1a1a]">
                                        <th className="sticky top-0 bg-[#1a1a1a] px-6 py-4 text-gray-400 text-[10px] uppercase font-black shadow-sm w-full">Participant (Rankedin)</th>
                                        <th className="sticky top-0 bg-[#1a1a1a] px-6 py-4 text-gray-400 text-[10px] uppercase font-black shadow-sm">Division</th>
                                        <th className="sticky top-0 bg-[#1a1a1a] px-2 py-4 text-gray-400 text-[10px] uppercase font-black shadow-sm w-[160px]">System Profile Match</th>
                                        <th className="sticky top-0 bg-[#1a1a1a] px-2 py-4 text-gray-400 text-[10px] uppercase font-black shadow-sm w-[120px]">Contact Number</th>
                                        <th className="sticky top-0 bg-[#1a1a1a] px-6 py-4 text-gray-400 text-[10px] uppercase font-black shadow-sm">License Status</th>
                                        <th className="sticky top-0 bg-[#1a1a1a] px-6 py-4 text-gray-400 text-[10px] uppercase font-black shadow-sm">WhatsApp</th>
                                        <th className="sticky top-0 bg-[#1a1a1a] px-6 py-4 text-gray-400 text-[10px] uppercase font-black shadow-sm">Entry Fee</th>
                                        <th className="sticky top-0 bg-[#1a1a1a] px-6 py-4 text-gray-400 text-[10px] uppercase font-black shadow-sm text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5">
                                    {loading.matching ? (
                                        <tr>
                                            <td colSpan="6" className="py-20 text-center"><Loader2 className="animate-spin mx-auto text-padel-green" /></td>
                                        </tr>
                                    ) : filteredParticipants.length === 0 ? (
                                        <tr>
                                            <td colSpan="6" className="py-12 text-center text-gray-500 font-bold italic">No matching participants found</td>
                                        </tr>
                                    ) : filteredParticipants.map(p => (
                                        <tr key={p.id} className="hover:bg-white/5 transition-colors">
                                            <td className="px-6 py-4">
                                                <div className="flex items-center gap-2">
                                                    <p className="font-bold text-white">{p.full_name}</p>
                                                    {p.is_test && (
                                                        <span className="px-1.5 py-0.5 bg-orange-500/20 text-orange-400 text-[8px] font-black uppercase rounded border border-orange-500/20">TEST</span>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="px-6 py-4">
                                                <span className="text-gray-400 text-[10px] font-black uppercase tracking-widest">{p.class_name}</span>
                                            </td>
                                            <td className="px-2 py-4 whitespace-nowrap">
                                                {p.players ? (
                                                    <div className="flex flex-col">
                                                        <div className="flex items-center gap-2 text-padel-green font-bold text-sm">
                                                            <CheckCircle size={14} /> {p.players.name}
                                                            <button 
                                                                onClick={() => { setMatchingProfile(p); setProfileSearchQuery(''); }}
                                                                className="text-gray-600 hover:text-white transition-colors"
                                                            >
                                                                <Link2 size={12} />
                                                            </button>
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <button 
                                                        onClick={() => { setMatchingProfile(p); setProfileSearchQuery(''); }}
                                                        className="flex items-center gap-2 text-gray-600 hover:text-white transition-colors italic text-sm"
                                                    >
                                                        <UserPlus size={14} /> Link Profile
                                                    </button>
                                                )}
                                            </td>
                                            <td className="px-2 py-4 whitespace-nowrap">
                                                <span className="text-gray-300 font-mono text-xs font-bold">{p.players?.contact_number || '-'}</span>
                                            </td>
                                            <td className="px-6 py-4">
                                                {p.players ? (
                                                    (() => {
                                                        const lic = getResolvedLicenseType(p, selectedEvent?.id);
                                                        const isFull = lic === 'full';
                                                        const isTemp = lic === 'temporary';
                                                        return (
                                                            <div className="flex flex-col gap-1">
                                                                <span className={`text-[9px] font-black px-2 py-0.5 rounded-md max-w-fit uppercase ${
                                                                    isFull ? 'bg-padel-green/10 text-padel-green border border-padel-green/20' :
                                                                    isTemp ? 'bg-blue-500/10 text-blue-400 border border-blue-500/20' :
                                                                    'bg-red-500/10 text-red-400 border border-red-500/20'
                                                                }`}>
                                                                    {lic === 'full' ? 'Full' : lic === 'temporary' ? 'Temporary' : 'None'}
                                                                </span>
                                                                {lic === 'none' && (
                                                                    <span className="text-[8px] text-red-500 font-bold uppercase">Payment Required</span>
                                                                )}
                                                            </div>
                                                        );
                                                    })()
                                                ) : (
                                                    <span className="text-gray-600 text-[10px] font-bold uppercase italic">Unlinked</span>
                                                )}
                                            </td>
                                            <td className="px-6 py-4">
                                                <button
                                                    onClick={() => handleToggleWhatsApp(p)}
                                                    disabled={updatingWhatsApp === p.id}
                                                    className={`group relative flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-all ${
                                                        p.whatsapp_added 
                                                        ? 'bg-green-500/10 border-green-500/20 text-green-500' 
                                                        : 'bg-white/5 border-white/10 text-gray-500 hover:text-white hover:border-white/20'
                                                    }`}
                                                    title={p.whatsapp_added ? "Mark as not added" : "Mark as added to WhatsApp"}
                                                >
                                                    {updatingWhatsApp === p.id ? (
                                                        <Loader2 size={14} className="animate-spin" />
                                                    ) : p.whatsapp_added ? (
                                                        <Check size={14} className="group-hover:hidden" />
                                                    ) : (
                                                        <MessageCircle size={14} />
                                                    )}
                                                    {p.whatsapp_added && <XCircle size={14} className="hidden group-hover:block text-red-500" />}
                                                    <span className="text-[10px] font-black uppercase tracking-tight">
                                                        {p.whatsapp_added ? 'On Group' : 'Add to WhatsApp'}
                                                    </span>
                                                </button>
                                            </td>
                                            <td className="px-6 py-4">
                                                {p.is_paid ? (
                                                    <div className="flex flex-col gap-1">
                                                        <span className="bg-padel-green/10 text-padel-green px-3 py-1 rounded-full text-[10px] font-black border border-padel-green/20 max-w-fit tracking-tighter">PAID</span>
                                                        <span className="text-[8px] text-gray-400 italic uppercase font-black tracking-wider">
                                                            {getPaymentSubLabel(p)}
                                                        </span>
                                                        {(p.paid_by_name || p.is_paid) && (
                                                            <span className="text-[8px] text-white font-black">
                                                                {p.paid_by_name
                                                                    ? `PARTNER PAID · R ${getParticipantEntryFee(p, selectedEvent).toLocaleString()}`
                                                                    : `R ${getParticipantPaidAmount(p).toLocaleString()}`}
                                                            </span>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <div className="flex flex-col gap-1">
                                                        <span className="bg-red-500/10 text-red-400 px-3 py-1 rounded-full text-[10px] font-black border border-red-500/10 max-w-fit tracking-tighter">UNPAID</span>
                                                        <span className="text-[8px] text-gray-600 italic font-black uppercase">No record</span>
                                                    </div>
                                                )}
                                            </td>
                                            <td className="px-6 py-4 text-right">
                                                {p.is_paid ? (
                                                    <button
                                                        onClick={() => handleUnmarkPaid(p)}
                                                        disabled={markingPaid === p.id}
                                                        className="inline-flex items-center gap-1 text-[9px] font-black uppercase text-red-400/50 hover:text-red-500 transition-colors"
                                                    >
                                                        {markingPaid === p.id ? <Loader2 size={10} className="animate-spin" /> : <XCircle size={10} />}
                                                        Unmark
                                                    </button>
                                                ) : (
                                                    <button
                                                        onClick={() => handleMarkAsPaid(p)}
                                                        disabled={markingPaid === p.id}
                                                        className="inline-flex items-center gap-1 text-[10px] font-black uppercase bg-white/5 hover:bg-padel-green hover:text-black px-4 py-2.5 rounded-xl border border-white/10 transition-all"
                                                    >
                                                        {markingPaid === p.id ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle size={12} />}
                                                        {markingPaid === p.id ? '...' : 'Mark Entry Paid'}
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        {/* MOBILE CARD VIEW */}
                        <div className="lg:hidden p-4 space-y-4">
                            {loading.matching ? (
                                <div className="py-20 text-center"><Loader2 className="animate-spin mx-auto text-padel-green" /></div>
                            ) : filteredParticipants.length === 0 ? (
                                <div className="py-12 text-center text-gray-500 font-bold italic">No matching participants</div>
                            ) : filteredParticipants.map(p => (
                                <div 
                                    key={p.id} 
                                    className={`relative overflow-hidden rounded-2xl border transition-all duration-300 ${
                                        p.is_paid 
                                        ? 'bg-padel-green/5 border-padel-green/20' 
                                        : 'bg-[#1a1a1a]/80 border-white/5 shadow-xl'
                                    }`}
                                >
                                    {/* Top Status Bar */}
                                    <div className="p-5 pb-0 flex justify-between items-start mb-4">
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2">
                                                <p className="font-extrabold text-white text-lg truncate tracking-tight">{p.full_name}</p>
                                                {p.is_test && <span className="px-1.5 py-0.5 bg-orange-500 text-white text-[7px] font-black uppercase rounded shrink-0">TEST</span>}
                                            </div>
                                            <p className="text-gray-400 text-[9px] font-black uppercase tracking-[0.2em] mt-1 truncate opacity-70">{p.class_name}</p>
                                        </div>
                                        <div className="shrink-0 ml-4 flex flex-col items-end gap-2">
                                            <div className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border shadow-sm ${
                                                p.is_paid 
                                                ? 'bg-padel-green text-black border-padel-green' 
                                                : 'bg-red-500/10 text-red-500 border-red-500/20'
                                            }`}>
                                                {p.is_paid ? 'PAID' : 'UNPAID'}
                                            </div>
                                            <button
                                                onClick={() => handleToggleWhatsApp(p)}
                                                disabled={updatingWhatsApp === p.id}
                                                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border transition-all shadow-sm ${
                                                    p.whatsapp_added 
                                                    ? 'bg-green-500/20 border-green-500/20 text-green-400' 
                                                    : 'bg-black/20 border-white/5 text-gray-500'
                                                }`}
                                            >
                                                {updatingWhatsApp === p.id ? (
                                                    <Loader2 size={10} className="animate-spin" />
                                                ) : (
                                                    <MessageCircle size={10} />
                                                )}
                                                <span className="text-[8px] font-black uppercase tracking-widest">
                                                    {p.whatsapp_added ? 'On Group' : 'Add to WhatsApp'}
                                                </span>
                                            </button>
                                        </div>
                                    </div>

                                    {/* Info Grid */}
                                    <div className={`mx-5 p-4 rounded-xl grid grid-cols-2 gap-4 ${p.is_paid ? 'bg-black/20' : 'bg-black/40'}`}>
                                        <div className="space-y-1">
                                            <p className="text-[9px] text-gray-500 font-black uppercase tracking-widest">System Profile</p>
                                            {p.players ? (
                                                <div className="flex items-center gap-1.5 text-padel-green font-bold text-xs truncate">
                                                    <CheckCircle size={12} className="shrink-0" />
                                                    <span className="truncate">{p.players.name}</span>
                                                </div>
                                            ) : (
                                                <button 
                                                    onClick={() => { setMatchingProfile(p); setProfileSearchQuery(''); }}
                                                    className="flex items-center gap-1.5 text-gray-400 hover:text-white transition-colors italic text-xs font-medium"
                                                >
                                                    <UserPlus size={12} /> Link Profile
                                                </button>
                                            )}
                                        </div>
                                        <div className="space-y-1">
                                            <p className="text-[9px] text-gray-500 font-black uppercase tracking-widest">Contact</p>
                                            <p className="text-[10px] text-white font-mono">{p.players?.contact_number || '-'}</p>
                                        </div>
                                        <div className="space-y-1">
                                            <p className="text-[9px] text-gray-500 font-black uppercase tracking-widest">Division</p>
                                            <p className="text-[10px] text-gray-300 font-bold uppercase truncate">{p.class_name}</p>
                                        </div>
                                        <div className="space-y-1">
                                            <p className="text-[9px] text-gray-500 font-black uppercase tracking-widest">License</p>
                                            {(() => {
                                                const lic = getResolvedLicenseType(p, selectedEvent?.id);
                                                return (
                                                    <span className={`text-[10px] font-black uppercase tracking-widest ${
                                                        lic === 'full' ? 'text-padel-green' :
                                                        lic === 'temporary' ? 'text-sky-400' :
                                                        'text-red-500'
                                                    }`}>
                                                        {lic === 'full' ? 'Full' : lic === 'temporary' ? 'Temporary' : 'No License'}
                                                    </span>
                                                );
                                            })()}
                                        </div>
                                        <div className="space-y-1">
                                            <p className="text-[9px] text-gray-500 font-black uppercase tracking-widest">Payment Info</p>
                                            {p.is_paid ? (
                                                <div className="space-y-0.5">
                                                    <p className="text-[10px] text-padel-green font-black uppercase italic tracking-wider">
                                                        {getPaymentSubLabel(p)}
                                                    </p>
                                                    {(p.paid_by_name || p.is_paid) && (
                                                        <p className="text-[10px] text-white font-black">
                                                            {p.paid_by_name
                                                                ? `PARTNER PAID · R ${getParticipantEntryFee(p, selectedEvent).toLocaleString()}`
                                                                : `R ${getParticipantPaidAmount(p).toLocaleString()}`}
                                                        </p>
                                                    )}
                                                </div>
                                            ) : (
                                                <p className="text-[10px] text-gray-500 italic">No record</p>
                                            )}
                                        </div>
                                    </div>

                                    {/* Actions */}
                                    <div className="p-5 pt-4">
                                        {p.is_paid ? (
                                            <button
                                                onClick={() => handleUnmarkPaid(p)}
                                                disabled={markingPaid === p.id}
                                                className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl border border-red-500/10 text-red-500/40 text-[10px] font-black uppercase tracking-widest hover:bg-red-500/5 transition-all"
                                            >
                                                {markingPaid === p.id ? <Loader2 size={14} className="animate-spin" /> : <XCircle size={14} />}
                                                Revoke Payment Record
                                            </button>
                                        ) : (
                                            <button
                                                onClick={() => handleMarkAsPaid(p)}
                                                disabled={markingPaid === p.id}
                                                className="w-full flex items-center justify-center gap-2 py-4 rounded-xl bg-padel-green text-black hover:scale-[1.02] active:scale-[0.98] transition-all text-xs font-black uppercase tracking-[0.1em] shadow-xl shadow-padel-green/10"
                                            >
                                                {markingPaid === p.id ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle size={16} />}
                                                {markingPaid === p.id ? 'Processing...' : 'Confirm Cash Received'}
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                    </div>
                    )}
                </div>
                </React.Fragment>
            )}


            {/* Profile Matching Modal */}
            <AnimatePresence>
                {matchingProfile && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                        <motion.div 
                            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-black/80 backdrop-blur-sm"
                            onClick={() => setMatchingProfile(null)}
                        />
                        <motion.div 
                            initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
                            className="bg-[#0a0a0a] border border-white/10 rounded-3xl p-8 w-full max-w-xl relative overflow-hidden"
                        >
                            <h3 className="text-2xl font-black text-white mb-2">Link 4m Padel Profile</h3>
                            <p className="text-gray-400 text-sm mb-6">Linking: <span className="text-padel-green font-bold">{matchingProfile.full_name}</span></p>
                            {loading.profiles && <p role="status" className="mb-4 text-sm text-gray-400">Loading player profiles…</p>}
                            
                            <div className="space-y-4 max-h-[400px] overflow-y-auto no-scrollbar">
                                {systemProfiles
                                    .filter(sp => sp.name.toLowerCase().includes(matchingProfile.full_name.toLowerCase()) || matchingProfile.full_name.toLowerCase().includes(sp.name.toLowerCase()))
                                    .map(sp => (
                                        <button
                                            key={sp.id}
                                            onClick={() => handleMatchProfile(matchingProfile.id, sp.id)}
                                            className="w-full bg-white/5 hover:bg-padel-green hover:text-black p-4 rounded-2xl border border-white/5 text-left transition-all group"
                                        >
                                            <div className="flex justify-between items-center">
                                                <div>
                                                    <p className="font-bold">{sp.name}</p>
                                                    <p className="text-xs opacity-60">{sp.email}</p>
                                                </div>
                                                <div className="opacity-0 group-hover:opacity-100 transition-opacity">
                                                    <CheckCircle size={20} />
                                                </div>
                                            </div>
                                        </button>
                                    ))
                                }
                                <div className="pt-4 border-t border-white/5">
                                    <p className="text-gray-600 text-xs uppercase font-black mb-4 tracking-widest">Other Profiles</p>
                                    <div className="relative mb-4">
                                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600" size={14} />
                                        <input 
                                            type="text" placeholder="Search all players..." 
                                            className="w-full bg-black/40 border border-white/5 rounded-xl py-2 pl-10 text-sm text-white"
                                            value={profileSearchQuery}
                                            onChange={(e) => setProfileSearchQuery(e.target.value)}
                                        />
                                    </div>
                                    <div className="grid grid-cols-1 gap-2">
                                        {systemProfiles
                                            .filter(sp => !profileSearchQuery || (sp.name && sp.name.toLowerCase().includes(profileSearchQuery.toLowerCase())) || (sp.email && sp.email.toLowerCase().includes(profileSearchQuery.toLowerCase())))
                                            .slice(0, profileSearchQuery ? 20 : 5)
                                            .map(sp => (
                                            <button
                                                key={sp.id}
                                                onClick={() => handleMatchProfile(matchingProfile.id, sp.id)}
                                                className="w-full bg-white/5 hover:bg-white/10 p-3 rounded-xl text-left transition-all flex justify-between items-center"
                                            >
                                                <span className="text-sm">{sp.name}</span>
                                                <span className="text-gray-600 text-[10px]">{sp.email}</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>

                            <button 
                                onClick={() => setMatchingProfile(null)}
                                className="w-full mt-6 py-3 text-gray-500 hover:text-white transition-colors font-bold"
                            >
                                Cancel
                            </button>
                        </motion.div>
                        </div>
                    )}
            </AnimatePresence>
            {isEventBuilderOpen && <React.Suspense fallback={<p role="status">Loading event editor…</p>}><EventBuilder
                isOpen={isEventBuilderOpen}
                editingEvent={editingCalendarEvent}
                onClose={() => {
                    setIsEventBuilderOpen(false);
                    setEditingCalendarEvent(null);
                }}
                onSaved={fetchInitialData}
            /></React.Suspense>}
        </div>
    );
};

export default EventFinance;
