import React, { useState, useEffect } from 'react';
import { supabase } from '../supabaseClient';
import { MAX_PLAYER_GALLERY_PHOTOS } from '../utils/playerGallery';
// eslint-disable-next-line no-unused-vars
import { motion, AnimatePresence } from 'framer-motion';
import { Link, useNavigate } from 'react-router-dom';
import Navbar from '../components/Navbar';
import LicensePaymentModal from '../components/LicensePaymentModal';
import PlayerLicenseCard from '../components/PlayerLicenseCard';
import { BirthDateField, PlayerProfileDetailsFields } from '../components/PlayerProfileDetailsFields';
import { ageFromBirthDate, birthDateError, playtomicDetailsError, playtomicDetailsPayload, playtomicPrivateFields, getProfileDetails, saveProfileDetails, PROOF_BUCKET } from '../utils/profileDetails';
import { PlayerPreferenceFields, PlayerPreferenceDetails } from '../components/PlayerPreferences';
import { useCommerceConfig } from '../hooks/useCommerceConfig';
import CoachProfileModal from '../components/CoachProfileModal';
import OrgHostBanner from '../components/OrgHostBanner';
import heroBg from '../assets/hero_bg.png';
import { useRankedin } from '../hooks/useRankedin';
import { isNativePlayerFixture, loadProfileMatchSources, nativePlayerFixtureHref, profileFixtureDateLabel, profileFixtureStatusLabel, profileMatchOutcome } from '../utils/playerProfileMatchSources.js';
import useVisibleRefresh from '../hooks/useVisibleRefresh';
import useLivePlayerRankings from '../hooks/useLivePlayerRankings';
import { resultRankingKey } from '../utils/rankedinResults';
import { formatSapaRankingEditionDate } from '../utils/sapaRankingEditionDisplay.js';
import { isSapaRankingDate } from '../../mobile/src/lib/sapa-main-ranking-edition.ts';
import { usePendingPayments } from '../hooks/usePendingPayments';
import { useClubs } from '../hooks/useClubs';
import SearchableSelect from '../components/SearchableSelect';
import { User, Phone, Save, AlertCircle, CheckCircle, CheckCircle2, Image as PhotoIcon, Briefcase, MapPin, Trophy, ShieldCheck, Shield, Mail, ChevronDown, CreditCard, Lock, Calendar as CalendarIcon, ExternalLink, Users, Instagram, TrendingUp, Edit3, X, RotateCcw, Building2, Building, Clock, LayoutDashboard, ArrowRight } from 'lucide-react';
import { clubStatusLabel, isManageableClubStatus, isInReviewClubStatus } from '../utils/club';
import {
    fetchScheduledEventsWithCalendar,
    SCHEDULE_CHANGED_EVENT,
} from '../utils/playerSchedule';
import { resolveScheduleEntryCta, navigateToEntryCta } from '../utils/eventCta';
import { getEventStatusColors, getContrastTextForAccent } from '../utils/eventStatus';

const REFUND_REASON_LABELS = {
    owner_withdraw: 'Withdrawal',
    partner_withdraw: 'Partner withdrew',
    owner_removed_partner: 'Partner removed',
    admin_removal: 'Admin removal',
    admin_cash_refund: 'Cash refund',
    division_switch: 'Division switch',
};

const formatRefundReason = (reason, coverType) => {
    const base = REFUND_REASON_LABELS[reason] || reason?.replace(/_/g, ' ') || 'Refund';
    if (String(coverType || '').toLowerCase() === 'license') return `${base} · temp license`;
    return base;
};

/** Refunds that should count toward paid/refunded totals (Paystack accepted or settled). */
const isCountableRefund = (rf) => {
    const status = String(rf?.status || '').toLowerCase();
    if (status === 'processed') return true;
    // In-flight after Paystack accepted the refund request — still money back to the payer.
    if ((status === 'pending' || status === 'processing') && rf?.paystack_refund_id) return true;
    return false;
};

const parseProfileMatchDate = (dateStr) => {
    if (!dateStr) return null;
    if (dateStr.includes('T') || dateStr.includes('-')) {
        const d = new Date(dateStr);
        return !Number.isNaN(d.getTime()) && d.getFullYear() > 1 ? d : null;
    }
    const [datePart, timePart] = dateStr.split(' ');
    const parts = datePart?.split('/');
    if (!parts || parts.length < 3) return null;
    const [day, month, year] = parts;
    const y = parseInt(year, 10);
    if (!y || y <= 1) return null;
    const d = new Date(`${year}-${month}-${day}T${timePart || '00:00'}:00`);
    return !Number.isNaN(d.getTime()) ? d : null;
};

const getProfileMatchSortTime = (match) => {
    const info = match.Info || {};
    const fromMatchDate = parseProfileMatchDate(info.Date);
    if (fromMatchDate) return fromMatchDate.getTime();
    if (info.EventStartDate) {
        const d = new Date(info.EventStartDate);
        if (!Number.isNaN(d.getTime())) return d.getTime();
    }
    return 0;
};

const isFutureProfileMatch = (match) => {
    if (isNativePlayerFixture(match)) return true;
    const t = getProfileMatchSortTime(match);
    return t > 0 && t >= Date.now();
};

const getProfileMatchDedupeKey = (match) => {
    const info = match.Info || {};
    return `${info.EventName || ''}|${info.Date || ''}|${info.Challenger?.Name || ''}|${info.Challenged?.Name || ''}`;
};

const formatRefundStatus = (status) => {
    const labels = {
        processed: 'Refunded',
        pending: 'Refund pending',
        processing: 'Refunding',
        failed: 'Refund failed',
        needs_attention: 'Refund issue',
    };
    return labels[status] || (status ? status.charAt(0).toUpperCase() + status.slice(1) : 'Refund');
};

const formatTransactionAmount = (amount) => `R ${Number(amount || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`;

const LicensePurchaseActions = ({ licenseType, fullEnabled, tempEnabled, onPay, compact = false }) => {
    const btnBase = compact
        ? 'flex-1 text-[9px] font-black uppercase tracking-widest px-3 py-2.5 rounded-xl transition-all cursor-pointer active:scale-[0.97] flex items-center justify-center gap-1.5'
        : 'text-[11px] font-black uppercase tracking-widest px-4 py-2 rounded-xl transition-all cursor-pointer flex items-center gap-1.5';
    const hasTemp = licenseType === 'temporary';

    if (hasTemp && !fullEnabled) return null;
    if (!hasTemp && !fullEnabled && !tempEnabled) {
        return (
            <p className={`${compact ? 'text-[10px]' : 'text-xs'} text-gray-400 leading-relaxed`}>
                License sales are closed. You can pay from this page when a license type is turned back on.
            </p>
        );
    }

    if (hasTemp) {
        return (
            <button
                type="button"
                onClick={onPay}
                className={`${btnBase} ${compact ? '' : 'hover:scale-[1.02] active:scale-[0.98]'} bg-blue-500 hover:bg-blue-600 text-white shadow-md shadow-blue-500/10`}
            >
                <ShieldCheck size={compact ? 12 : 13} />
                Upgrade to Full License
            </button>
        );
    }

    return (
        <>
            {tempEnabled && (
                <button
                    type="button"
                    onClick={onPay}
                    className={`${btnBase} bg-white/5 hover:bg-white/10 text-white border border-white/10`}
                >
                    Buy Temp License
                </button>
            )}
            {fullEnabled && (
                <button
                    type="button"
                    onClick={onPay}
                    className={`${btnBase} ${compact ? '' : 'hover:scale-[1.02] active:scale-[0.98]'} bg-[#CCFF00] hover:bg-[#CCFF00]/90 text-black shadow-md shadow-[#CCFF00]/10`}
                >
                    <ShieldCheck size={compact ? 12 : 13} />
                    Pay Now - Full License
                </button>
            )}
        </>
    );
};

const PlayerProfile = () => {
    const { full: fullQuote, temp: tempQuote } = useCommerceConfig();
    const [loading, setLoading] = useState(true);
    const [hasSession, setHasSession] = useState(null);
    const [isMobileAccordionOpen, setIsMobileAccordionOpen] = useState(false);
    const [isCareerAccordionOpen, setIsCareerAccordionOpen] = useState(false);
    const [statsExpanded, setStatsExpanded] = useState(false);
    const [isSecurityAccordionOpen, setIsSecurityAccordionOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [uploadingImage, setUploadingImage] = useState(false);
    const [uploadingGalleryImage, setUploadingGalleryImage] = useState(false);
    const [activeLightboxImg, setActiveLightboxImg] = useState(null);
    const [message, setMessage] = useState(null);
    const [newPassword, setNewPassword] = useState('');
    const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
    const [player, setPlayer] = useState(null);
    const [signupUserId, setSignupUserId] = useState('');
    const [showPaymentModal, setShowPaymentModal] = useState(() => new URLSearchParams(window.location.search).get('license_payment') === '1');
    const [isImpersonating, setIsImpersonating] = useState(false);
    const [loadingReset, setLoadingReset] = useState(false);
    const [coachApplication, setCoachApplication] = useState(null);
    const [myClubPending, setMyClubPending] = useState([]);
    const [myClubManaged, setMyClubManaged] = useState([]);
    const [myOrgPending, setMyOrgPending] = useState([]);
    const [myOrgManaged, setMyOrgManaged] = useState([]);
    const navigate = useNavigate();
    /** Same hand-off as Featured Events / Hero → EventDetails (state.eventCta). */
    const handleEntryCta = (event, cta) => navigateToEntryCta(navigate, event, cta);
    const hasMyClub = myClubPending.length > 0 || myClubManaged.length > 0;
    const hasMyOrganisation = myOrgPending.length > 0 || myOrgManaged.length > 0;
    const [transactions, setTransactions] = useState([]);
    const [transactionsLoading, setTransactionsLoading] = useState(false);
    const [currentTransactionPage, setCurrentTransactionPage] = useState(1);
    const [transactionsPerPage] = useState(5);
    const [activeTab, setActiveTab] = useState('events');
    const [matchRefresh, retryMatches] = useVisibleRefresh(activeTab === 'matches', 120_000);
    const [isEditProfileModalOpen, setIsEditProfileModalOpen] = useState(false);
    const [isMobileEditingProfile, setIsMobileEditingProfile] = useState(false);
    const [selectedRankingForBreakdown, setSelectedRankingForBreakdown] = useState(null);
    const { rankings: liveRankings, error: rankingRefreshError } = useLivePlayerRankings(player, Boolean(selectedRankingForBreakdown));
    const displayedBreakdown = liveRankings.find(row => resultRankingKey(row) === resultRankingKey(selectedRankingForBreakdown)) || selectedRankingForBreakdown;
    const [tempLicenseDetails, setTempLicenseDetails] = useState(null);
    const [currentMatchPage, setCurrentMatchPage] = useState(1);




    const [isActivationRequired, setIsActivationRequired] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    const [upcomingEvents, setUpcomingEvents] = useState([]);
    const [pastEvents, setPastEvents] = useState([]);
    const [eventViewTab, setEventViewTab] = useState('upcoming'); // 'upcoming' | 'past' | 'pending'
    const [matchViewTab, setMatchViewTab] = useState('upcoming'); // 'upcoming' | 'past'
    const [matchHistory, setMatchHistory] = useState({ upcoming: [], history: [] });
    const [loadingMatches, setLoadingMatches] = useState(false);
    const { getPlayerEventsAsync, getPlayerMatches, loading: loadingEvents } = useRankedin();
    const { pendingPayments } = usePendingPayments(player?.email);
    const { clubs } = useClubs();
    const pendingPaymentEvents = upcomingEvents.filter(event => pendingPayments?.some(p => p.id === event.db_id));
    const currentTab = (eventViewTab === 'pending' && pendingPaymentEvents.length === 0) ? 'upcoming' : eventViewTab;
    const filteredEvents = currentTab === 'pending' ? pendingPaymentEvents : (currentTab === 'past' ? pastEvents : upcomingEvents);
    const [formData, setFormData] = useState({
        name: '',
        email: '',
        contact_number: '',
        nationality: '',
        gender: '',
        bio: '',
        sponsors: '',
        category: '',
        id_number: '',
        home_club: '',
        club_id: '',
        custom_club: '',
        date_of_birth: '',
        playtomic_level: '',
        playtomic_proof_path: '',
        instagram_link: '',
        region: '',
        racket_brand: '',
        playing_hand: '',
        court_side: '',
        additional_images: []
    });

    const [profileDetails, setProfileDetails] = useState(null);
    const profileAge = ageFromBirthDate(profileDetails?.date_of_birth);
    const [detailsReady, setDetailsReady] = useState(false);
    const [detailsError, setDetailsError] = useState('');
    const [detailsRetry, setDetailsRetry] = useState(0);
    const [proofUploading, setProofUploading] = useState(false);

    useEffect(() => {
        let active = true;
        setDetailsReady(false);
        setDetailsError('');
        setProfileDetails(null);
        if (player?.id) getProfileDetails(supabase, player.id).then(details => {
            if (!active) return;
            setProfileDetails(details);
            setFormData(previous => ({ ...previous, ...playtomicPrivateFields(details), date_of_birth: details?.date_of_birth || '', playtomic_level: details?.playtomic_level ?? '', playtomic_proof_path: details?.playtomic_proof_path || '' }));
            setDetailsReady(true);
        }).catch(issue => { if (active) setDetailsError(issue.message); });
        return () => { active = false; };
    }, [player?.id, detailsRetry]);

    const showMessage = (text, type = 'success') => {
        setMessage({ text, type });
        setTimeout(() => setMessage(null), 5000);
    };

    const handleUpdatePassword = async (e) => {
        e.preventDefault();
        if (newPassword.length < 6) {
            showMessage('Password must be at least 6 characters', 'error');
            return;
        }
        setIsUpdatingPassword(true);
        const { error } = await supabase.auth.updateUser({ password: newPassword });
        if (error) {
            showMessage(error.message, 'error');
        } else {
            showMessage('Password set successfully! Your account is now active.', 'success');
            setNewPassword('');
            setIsActivationRequired(false);
            const claimToken = new URLSearchParams(window.location.search).get('claim_token');
            if (claimToken) {
                navigate(`/claim-club?token=${encodeURIComponent(claimToken)}`, { replace: true });
            } else {
                // Clear the URL param
                navigate('/profile', { replace: true });
            }
        }
        setIsUpdatingPassword(false);
    };

    useEffect(() => {
        const checkUserAndFetchProfile = async () => {
            setLoading(true);
            const { data: { session } } = await supabase.auth.getSession();
            setSignupUserId(session?.user?.id || '');

            if (!session) {
                setHasSession(false);
                setLoading(false);
                return;
            }

            setHasSession(true);

            // Check if Admin is impersonating a user
            const testEmail = sessionStorage.getItem('admin_test_login_email');
            if (testEmail) {
                setIsImpersonating(true);
            }
            const emailToFetch = testEmail || session.user.email;

            const { data: playerData, error } = await supabase
                .from('players')
                .select('*')
                .ilike('email', emailToFetch)
                .maybeSingle();

            if (error) {
                showMessage(error.message, 'error');
            } else if (playerData) {
                setPlayer(playerData);
                if (playerData.rankings && Array.isArray(playerData.rankings) && playerData.rankings.length > 0) {
                    setSelectedRankingForBreakdown(playerData.rankings[0]);
                }

                // Temp licenses are per-event. An older expired event must not wipe a
                // still-valid upcoming license (e.g. Aura expired, Traidcor still active).
                {
                    const { data: tempLicenseRows } = await supabase
                        .from('temporary_licenses')
                        .select('*')
                        .is('revoked_at', null)
                        .eq('player_id', playerData.id)
                        .order('event_date', { ascending: false });

                    const today = new Date();
                    today.setHours(0, 0, 0, 0);

                    const validTemps = (tempLicenseRows || []).filter((row) => {
                        if (!row.event_date) return false;
                        const eventDate = new Date(row.event_date);
                        return !Number.isNaN(eventDate.getTime()) && eventDate >= today;
                    });

                    if (validTemps.length > 0) {
                        setTempLicenseDetails(validTemps[0]);
                    } else {
                        setTempLicenseDetails(null);
                    }
                }

                // Check for activation state
                const isInvite = window.location.search.includes('new_invite=true') || window.location.hash.includes('type=recovery') || window.location.hash.includes('type=invite') || window.location.hash.includes('type=magiclink');
                if (isInvite) {
                    setIsActivationRequired(true);
                }

                // Update last_login timestamp
                await supabase
                    .from('players')
                    .update({ last_login: new Date().toISOString() })
                    .eq('id', playerData.id);

                // Format sponsors back to a comma-separated string for editing
                let sponsorsString = '';
                if (playerData.sponsors) {
                    try {
                        const parsed = JSON.parse(playerData.sponsors);
                        sponsorsString = Array.isArray(parsed) ? parsed.join(', ') : playerData.sponsors;
                    } catch {
                        sponsorsString = playerData.sponsors;
                    }
                }

                let additionalImagesArray = [];
                if (playerData.additional_images) {
                    try {
                        const parsed = typeof playerData.additional_images === 'string'
                            ? JSON.parse(playerData.additional_images)
                            : playerData.additional_images;
                        additionalImagesArray = Array.isArray(parsed) ? parsed : [];
                    } catch (e) {
                        console.error("Failed to parse additional_images:", e);
                    }
                }

                setFormData(previous => ({
                    ...previous,
                    name: playerData.name || '',
                    email: playerData.email || '',
                    contact_number: playerData.contact_number || '',
                    nationality: playerData.nationality || '',
                    gender: playerData.gender || '',
                    bio: playerData.bio || '',
                    home_club: playerData.home_club || '',
                    club_id: playerData.club_id || (playerData.home_club && clubs.length > 0 && !clubs.some(c => c.id === playerData.club_id) ? 'Other' : ''),
                    custom_club: (playerData.home_club && clubs.length > 0 && !clubs.some(c => c.id === playerData.club_id)) ? playerData.home_club : '',
                    sponsors: sponsorsString,
                    image_url: playerData.image_url || '',
                    category: playerData.category || '',
                    id_number: playerData.id_number || '',
                    instagram_link: playerData.instagram_link || '',
                    region: playerData.region || '',
                    racket_brand: playerData.racket_brand || '',
                    playing_hand: playerData.playing_hand || '',
                    court_side: playerData.court_side || '',
                    additional_images: additionalImagesArray
                }));

                // Fetch associated coach application if any
                const { data: coachData } = await supabase
                    .from('coach_applications')
                    .select('*')
                    .ilike('email', emailToFetch)
                    .maybeSingle();

                if (coachData) {
                    setCoachApplication(coachData);
                }

                // Club applications / claim requests / dashboard memberships
                await fetchMyClubs(emailToFetch, playerData.id);

                // Organisation applications / memberships
                await fetchMyOrganisations(emailToFetch, playerData.id);

                // Fetch transactions for this user
                fetchTransactions(emailToFetch);
            } else if (!error && !testEmail) {
                setFormData(previous => ({ ...previous, email: session.user.email || '', name: session.user.user_metadata?.full_name || session.user.user_metadata?.name || '' }));
            }
            setLoading(false);
        };

        const fetchMyClubs = async (email, playerId) => {
            try {
                const emailFilter = String(email || '').trim();
                if (!emailFilter) {
                    setMyClubPending([]);
                    setMyClubManaged([]);
                    return;
                }

                const createsByEmail = supabase
                    .from('clubs')
                    .select('id, name, slug, logo_url, city, status, contact_email, created_by, created_at')
                    .ilike('contact_email', emailFilter)
                    .in('status', ['in_review', 'pending'])
                    .order('created_at', { ascending: false });

                const createsByPlayer = playerId
                    ? supabase
                        .from('clubs')
                        .select('id, name, slug, logo_url, city, status, contact_email, created_by, created_at')
                        .eq('created_by', playerId)
                        .in('status', ['in_review', 'pending'])
                        .order('created_at', { ascending: false })
                    : Promise.resolve({ data: [] });

                const [
                    { data: memberships },
                    { data: pendingByEmail },
                    { data: pendingByPlayer },
                    { data: pendingClaims },
                ] = await Promise.all([
                    supabase
                        .from('club_members')
                        .select('role, club_id, clubs(id, name, slug, logo_url, city, status, brand_color, short_name)')
                        .ilike('user_email', emailFilter)
                        .in('role', ['owner', 'admin', 'staff']),
                    createsByEmail,
                    createsByPlayer,
                    supabase
                        .from('club_claim_requests')
                        .select('id, status, created_at, full_name, clubs(id, name, slug, logo_url, city, status)')
                        .ilike('requester_email', emailFilter)
                        .eq('status', 'pending')
                        .order('created_at', { ascending: false }),
                ]);

                const pendingCreatesMap = new Map();
                [...(pendingByEmail || []), ...(pendingByPlayer || [])].forEach((c) => {
                    if (c?.id) pendingCreatesMap.set(c.id, c);
                });
                const pendingCreates = Array.from(pendingCreatesMap.values());

                const managed = (memberships || [])
                    .filter((m) => m.clubs && isManageableClubStatus(m.clubs.status))
                    .map((m) => ({
                        id: m.clubs.id,
                        role: m.role,
                        club: m.clubs,
                    }));

                const managedIds = new Set(managed.map((m) => m.id));

                const pending = [
                    ...(pendingCreates || [])
                        .filter((c) => !managedIds.has(c.id) && isInReviewClubStatus(c.status))
                        .map((c) => ({
                            id: `create-${c.id}`,
                            type: 'create',
                            status: 'pending',
                            club: c,
                            created_at: c.created_at,
                        })),
                    ...(pendingClaims || []).map((c) => ({
                        id: `claim-${c.id}`,
                        type: 'claim',
                        status: 'pending',
                        club: c.clubs,
                        created_at: c.created_at,
                    })),
                ];

                setMyClubManaged(managed);
                setMyClubPending(pending);
            } catch (err) {
                console.error('Failed to load my clubs:', err);
                setMyClubManaged([]);
                setMyClubPending([]);
            }
        };

        const fetchMyOrganisations = async (email, playerId) => {
            try {
                const emailFilter = String(email || '').trim();
                if (!emailFilter) {
                    setMyOrgPending([]);
                    setMyOrgManaged([]);
                    return;
                }

                const orgSelect = 'id, name, slug, logo_url, status, verified, org_type, created_at, created_by, contact_email';

                const [
                    membershipsRes,
                    pendingByCreatorRes,
                    pendingByEmailRes,
                ] = await Promise.all([
                    supabase
                        .from('organisation_members')
                        .select(`role, organisation_id, organisations(${orgSelect})`)
                        .ilike('user_email', emailFilter)
                        .limit(25),
                    playerId
                        ? supabase
                            .from('organisations')
                            .select(orgSelect)
                            .eq('created_by', playerId)
                            .eq('status', 'pending')
                            .order('created_at', { ascending: false })
                        : Promise.resolve({ data: [], error: null }),
                    supabase
                        .from('organisations')
                        .select(orgSelect)
                        .ilike('contact_email', emailFilter)
                        .eq('status', 'pending')
                        .order('created_at', { ascending: false }),
                ]);

                if (membershipsRes.error) console.warn('Org memberships load failed:', membershipsRes.error.message);
                if (pendingByCreatorRes.error) console.warn('Pending orgs (creator) load failed:', pendingByCreatorRes.error.message);
                if (pendingByEmailRes.error) console.warn('Pending orgs (email) load failed:', pendingByEmailRes.error.message);

                const memberships = membershipsRes.data || [];
                const pendingByCreator = pendingByCreatorRes.data || [];
                const pendingByEmail = pendingByEmailRes.data || [];

                const managedMap = new Map();
                memberships.forEach((m) => {
                    const org = m.organisations;
                    if (org?.id && org.status === 'approved') {
                        managedMap.set(org.id, {
                            id: org.id,
                            role: m.role,
                            org,
                        });
                    }
                });

                // Legacy: approved orgs created by this player (merge any not already via membership)
                if (playerId) {
                    const { data: legacyOrgs, error: legacyError } = await supabase
                        .from('organisations')
                        .select(orgSelect)
                        .eq('created_by', playerId)
                        .eq('status', 'approved')
                        .limit(25);
                    if (legacyError) console.warn('Legacy orgs load failed:', legacyError.message);
                    (legacyOrgs || []).forEach((org) => {
                        if (org?.id && !managedMap.has(org.id)) {
                            managedMap.set(org.id, {
                                id: org.id,
                                role: 'owner',
                                org,
                            });
                        }
                    });
                }

                const managedIds = new Set(managedMap.keys());
                const pendingMap = new Map();
                [...pendingByCreator, ...pendingByEmail].forEach((org) => {
                    if (org?.id && !managedIds.has(org.id)) {
                        pendingMap.set(org.id, {
                            id: `org-pending-${org.id}`,
                            status: 'pending',
                            org,
                            created_at: org.created_at,
                        });
                    }
                });

                // Pending memberships (org still under review)
                memberships.forEach((m) => {
                    const org = m.organisations;
                    if (org?.id && org.status === 'pending' && !managedIds.has(org.id)) {
                        pendingMap.set(org.id, {
                            id: `org-member-pending-${org.id}`,
                            status: 'pending',
                            org,
                            created_at: null,
                        });
                    }
                });

                setMyOrgManaged([...managedMap.values()].sort((a, b) =>
                    String(a.org?.name || '').localeCompare(String(b.org?.name || ''))
                ));
                setMyOrgPending([...pendingMap.values()]);
            } catch (err) {
                console.error('Failed to load my organisations:', err);
                setMyOrgManaged([]);
                setMyOrgPending([]);
            }
        };

        const fetchTransactions = async (email) => {
            setTransactionsLoading(true);
            try {
                const { data: pData } = await supabase.from('players').select('id').ilike('email', email).maybeSingle();
                if (!pData) return;

                let paymentsQuery = supabase
                    .from('payments')
                    .select('*, calendar(event_name)')
                    .order('created_at', { ascending: false })
                    .limit(50);

                paymentsQuery = paymentsQuery.or(`player_id.eq.${pData.id},metadata->>email.ilike.${email},metadata->>registrant_email.ilike.${email}`);

                const { data: paymentsData, error } = await paymentsQuery;
                if (error) throw error;

                const paymentIds = (paymentsData || []).map((p) => p.id);
                const paymentRefs = (paymentsData || [])
                    .map((p) => p.reference)
                    .filter(Boolean);
                const refundQueries = [];

                if (paymentIds.length > 0) {
                    refundQueries.push(
                        supabase
                            .from('payment_refunds')
                            .select('*, payments(*, calendar(event_name))')
                            .in('payment_id', paymentIds),
                    );
                }

                // Partner temp-license (and other ledger splits) are stored on a child
                // payment row attributed to the partner, but the Paystack charge/refund
                // hits the payer's checkout reference. Include those refunds here so
                // the person who paid sees the money coming back.
                if (paymentRefs.length > 0) {
                    refundQueries.push(
                        supabase
                            .from('payment_refunds')
                            .select('*, payments(*, calendar(event_name))')
                            .in('paystack_reference', paymentRefs),
                    );
                }

                refundQueries.push(
                    supabase
                        .from('payment_refunds')
                        .select('*, payments(*, calendar(event_name))')
                        .ilike('initiated_by', email),
                );

                const { data: userRegs } = await supabase
                    .from('event_registrations')
                    .select('id')
                    .ilike('email', email);

                const regIds = (userRegs || []).map((r) => r.id);
                if (regIds.length > 0) {
                    refundQueries.push(
                        supabase
                            .from('payment_refunds')
                            .select('*, payments(*, calendar(event_name))')
                            .in('event_registration_id', regIds),
                    );
                }

                const refundResults = await Promise.all(refundQueries);
                const refundsById = new Map();
                for (const result of refundResults) {
                    for (const rf of result.data || []) {
                        refundsById.set(rf.id, rf);
                    }
                }
                const allRefunds = Array.from(refundsById.values());

                const refundsByPaymentId = new Map();
                for (const rf of allRefunds) {
                    if (!rf.payment_id) continue;
                    const list = refundsByPaymentId.get(rf.payment_id) || [];
                    list.push(rf);
                    refundsByPaymentId.set(rf.payment_id, list);
                }

                const paymentsById = new Map((paymentsData || []).map((p) => [p.id, p]));

                const paymentTxns = (paymentsData || [])
                    // Ledger should not treat abandoned/failed/pending as paid contributions.
                    // Still include them so the player can see failed attempts — marked by status.
                    .map((t) => {
                    const refunds = refundsByPaymentId.get(t.id) || [];
                    const refundedTotal = refunds
                        .filter(isCountableRefund)
                        .reduce((sum, rf) => sum + Number(rf.amount || 0), 0);
                    const isFullyRefunded = refundedTotal > 0 && refundedTotal >= Number(t.amount || 0);
                    const rawStatus = String(t.status || 'unknown');

                    return {
                        kind: 'payment',
                        id: t.reference || t.id,
                        paymentId: t.id,
                        date: t.metadata?.original_trx?.date || new Date(t.created_at).toLocaleDateString(),
                        sortDate: new Date(t.created_at).getTime(),
                        amount: formatTransactionAmount(t.amount),
                        status: isFullyRefunded
                            ? 'Refunded'
                            : rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1),
                        payment_type: t.payment_type,
                        event_name: t.calendar?.event_name || t.metadata?.event_name,
                        refunds,
                        refundedTotal,
                        countsTowardTotal: rawStatus.toLowerCase() === 'success' && !isFullyRefunded,
                    };
                });

                const refundTxns = allRefunds.map((rf) => {
                    const linkedPayment = paymentsById.get(rf.payment_id) || rf.payments;
                    const parentRef = rf.metadata?.ledger_split_parent
                        || linkedPayment?.metadata?.parent_reference
                        || null;
                    const parentPayment = parentRef
                        ? [...paymentsById.values()].find((p) => p.reference === parentRef)
                        : null;
                    // Prefer the checkout the payer actually sees (parent), when the
                    // refund row is on a partner-attributed license split.
                    const displayRef = (linkedPayment?.reference && paymentRefs.includes(linkedPayment.reference)
                        ? linkedPayment.reference
                        : null)
                        || (parentRef && paymentRefs.includes(parentRef) ? parentRef : null)
                        || linkedPayment?.reference
                        || rf.paystack_reference;
                    const coverType = rf.metadata?.cover_type;
                    // Prefer Refunded once Paystack has accepted the refund id.
                    const displayStatus = isCountableRefund(rf) && rf.status !== 'failed'
                        ? (rf.status === 'processed' ? 'processed' : 'processing')
                        : rf.status;
                    return {
                        kind: 'refund',
                        id: rf.paystack_reference || rf.paystack_refund_id || rf.id,
                        refundId: rf.id,
                        paymentId: rf.payment_id,
                        date: rf.processed_at
                            ? new Date(rf.processed_at).toLocaleDateString()
                            : new Date(rf.created_at).toLocaleDateString(),
                        sortDate: new Date(rf.processed_at || rf.created_at).getTime(),
                        amount: `-${formatTransactionAmount(rf.amount)}`,
                        status: formatRefundStatus(displayStatus),
                        payment_type: 'refund',
                        event_name: linkedPayment?.calendar?.event_name
                            || linkedPayment?.metadata?.event_name
                            || parentPayment?.calendar?.event_name
                            || parentPayment?.metadata?.event_name,
                        reason: formatRefundReason(rf.reason, coverType),
                        relatedReference: displayRef,
                    };
                });

                const merged = [...paymentTxns, ...refundTxns]
                    .sort((a, b) => b.sortDate - a.sortDate)
                    .slice(0, 50);

                setTransactions(merged);
            } catch (err) {
                console.error("Failed to fetch transactions:", err);
            } finally {
                setTransactionsLoading(false);
            }
        };




        checkUserAndFetchProfile();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [navigate]);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        if (params.get('edit') === 'true') {
            setIsEditing(true);
            setIsEditProfileModalOpen(true);
            setIsMobileEditingProfile(true);
        }
        const tab = params.get('tab');
        if (tab && ['events', 'matches', 'rankings', 'payments', 'club', 'coach'].includes(tab)) {
            setActiveTab(tab);
        }
    }, []);

    const indexOfLastTransaction = currentTransactionPage * transactionsPerPage;
    const indexOfFirstTransaction = indexOfLastTransaction - transactionsPerPage;
    const currentTransactionsList = transactions.slice(indexOfFirstTransaction, indexOfLastTransaction);
    const totalTransactionPages = Math.ceil(transactions.length / transactionsPerPage);

    const matchesPerPage = 5;
    const indexOfLastMatch = currentMatchPage * matchesPerPage;
    const indexOfFirstMatch = indexOfLastMatch - matchesPerPage;
    const currentMatchesHistoryList = (matchHistory.history || []).slice(indexOfFirstMatch, indexOfLastMatch);
    const totalMatchPages = Math.ceil((matchHistory.history || []).length / matchesPerPage);
    const currentMatchesUpcomingList = (matchHistory.upcoming || []).slice(indexOfFirstMatch, indexOfLastMatch);
    const totalUpcomingMatchPages = Math.ceil((matchHistory.upcoming || []).length / matchesPerPage);


    useEffect(() => {
        if (player) {
            const fetchEvents = async () => {
                const events = (player.rankedin_id ? await getPlayerEventsAsync(player.rankedin_id) : []) || [];

                // Fetch local registrations (exclude withdrawn)
                const { data: localRegs } = await supabase
                    .from('event_registrations')
                    .select('*, calendar(*)')
                    .or(`email.ilike.${player.email},partner_email.ilike.${player.email}`)
                    .neq('status', 'withdrawn');

                const activeManualEventIds = new Set(
                    (localRegs || []).map((r) => r.event_id || r.calendar?.id).filter(Boolean),
                );

                let scheduleRows = [];
                try {
                    scheduleRows = await fetchScheduledEventsWithCalendar(player.email);
                } catch (err) {
                    console.warn('Profile schedule fetch failed:', err);
                }
                const scheduledEventIds = new Set(
                    (scheduleRows || []).map((row) => row.event_id || row.calendar?.id).filter(Boolean),
                );

                if (localRegs) {
                    localRegs.forEach(reg => {
                        const cal = reg.calendar;
                        if (!cal) return;
                        // Avoid duplicates if already fetched from Rankedin
                        const rankedinMatch = cal.rankedin_url ? cal.rankedin_url.match(/\/tournament\/(\d+)/) : null;
                        const rId = rankedinMatch ? rankedinMatch[1] : null;
                        const isDuplicate = events.some(e => e.id?.toString() === rId);
                        
                        if (!isDuplicate && !events.some(e => e.db_id === cal.id || e.id === `local_${cal.id}`)) {
                            const isRegistrant = reg.email?.toLowerCase() === player.email?.toLowerCase();
                            const userPaymentStatus = isRegistrant ? reg.payment_status : reg.partner_payment_status;
                            events.push({
                                id: `local_${cal.id}`,
                                db_id: cal.id,
                                start_date: cal.start_date,
                                end_date: cal.end_date,
                                name: cal.event_name,
                                state: 1, // Default to upcoming
                                payment_status: userPaymentStatus,
                                isRegistered: true,
                            });
                        }
                    });
                }

                // Curated My Schedule events (Calendar +)
                (scheduleRows || []).forEach((row) => {
                    const cal = row.calendar;
                    if (!cal) return;
                    const rankedinMatch = cal.rankedin_url ? cal.rankedin_url.match(/\/tournament\/(\d+)/) : null;
                    const rId = rankedinMatch ? rankedinMatch[1] : null;
                    const alreadyListed = events.some((e) => (
                        e.id?.toString() === rId
                        || e.db_id === cal.id
                        || e.id === `local_${cal.id}`
                        || e.id === `schedule_${cal.id}`
                    ));
                    if (alreadyListed) {
                        events.forEach((e) => {
                            if (e.db_id === cal.id || e.id === `local_${cal.id}` || e.id?.toString() === rId) {
                                e.fromSchedule = true;
                            }
                        });
                        return;
                    }
                    events.push({
                        id: `schedule_${cal.id}`,
                        db_id: cal.id,
                        start_date: cal.start_date,
                        end_date: cal.end_date,
                        name: cal.event_name,
                        state: 1,
                        fromSchedule: true,
                        isRegistered: false,
                    });
                });

                const startOfToday = new Date();
                startOfToday.setHours(0, 0, 0, 0);

                const uniqueEventsMap = new Map();
                events.forEach(e => {
                    const isLocalOrSchedule = e.id?.toString().startsWith('local_') || e.id?.toString().startsWith('schedule_');
                    if (isLocalOrSchedule) {
                        const calId = e.db_id;
                        const keep = activeManualEventIds.has(calId) || scheduledEventIds.has(calId) || e.fromSchedule;
                        if (!keep) return;
                    }
                    const key = isLocalOrSchedule ? `local_${e.db_id}` : `rankedin_${e.id}`;
                    if (!uniqueEventsMap.has(key)) {
                        uniqueEventsMap.set(key, e);
                    } else {
                        const existing = uniqueEventsMap.get(key);
                        uniqueEventsMap.set(key, {
                            ...existing,
                            ...e,
                            isRegistered: existing.isRegistered || e.isRegistered,
                            fromSchedule: existing.fromSchedule || e.fromSchedule,
                            isPaid: existing.isPaid || e.isPaid,
                        });
                    }
                });
                const uniqueEvents = Array.from(uniqueEventsMap.values());

                const upcoming = uniqueEvents
                    .filter(e => {
                        const eventEnd = e.end_date ? new Date(e.end_date) : new Date(e.start_date);
                        eventEnd.setHours(23, 59, 59, 999);
                        return eventEnd >= startOfToday && e.state !== 2;
                    })
                    .sort((a, b) => new Date(a.start_date) - new Date(b.start_date));

                // Filter for past events (state === 4 or date is in past, excluding state 2)
                const past = uniqueEvents
                    .filter(e => {
                        const eventEnd = e.end_date ? new Date(e.end_date) : new Date(e.start_date);
                        eventEnd.setHours(23, 59, 59, 999);
                        return e.state === 4 || (eventEnd < startOfToday && e.state !== 2);
                    })
                    .sort((a, b) => new Date(b.start_date) - new Date(a.start_date));

                const allFiltered = [...upcoming, ...past];

                if (allFiltered.length > 0) {
                    const { data: dbEvents } = await supabase
                        .from('calendar')
                        .select('id, slug, rankedin_url, city, venue, registered_players, organiser_name, sapa_status, image_url, entry_fee, category_fees, event_name, is_manual, allow_payments');

                    // Fetch user's registrations (paid and unpaid) — event_registrations is the
                    // authoritative payment record for any event where the user has a registration row.
                    let paidRegs = [];
                    let registeredEventIds = new Set();
                    if (player?.email) {
                        const { data } = await supabase
                            .from('event_registrations')
                            .select('event_id, email, partner_email, payment_status, partner_payment_status')
                            .or(`email.ilike.${player.email},partner_email.ilike.${player.email}`)
                            .neq('status', 'withdrawn');

                        registeredEventIds = new Set((data || []).map((r) => r.event_id));

                        paidRegs = (data || []).filter(r => {
                            const isRegistrant = r.email?.toLowerCase() === player.email.toLowerCase();
                            const isPartner = r.partner_email?.toLowerCase() === player.email.toLowerCase();
                            if (isRegistrant && r.payment_status === 'paid') return true;
                            if (isPartner && r.partner_payment_status === 'paid') return true;
                            return false;
                        });
                    }

                    let paidParticipants = [];
                    const participantQuery = supabase
                        .from('tournament_participants')
                        .select('event_id, class_name, is_paid')
                        .or(`email.ilike.${player.email},profile_id.eq.${player.id}`);
                        
                    const { data: pData } = await participantQuery;
                    paidParticipants = (pData || []).filter((p) => p.is_paid === true);

                    const eventIdsForPayments = Array.from(new Set(allFiltered.map((e) => e.db_id).filter(Boolean)));
                    let directPayments = [];
                    if (eventIdsForPayments.length > 0) {
                        let paymentsQuery = supabase
                            .from('payments')
                            .select('event_id, metadata, player_id')
                            .eq('status', 'success')
                            .eq('payment_type', 'event_entry_fee')
                            .in('event_id', eventIdsForPayments);

                        if (player.id) {
                            paymentsQuery = paymentsQuery.or(`player_id.eq.${player.id},metadata->>email.ilike.${player.email}`);
                        } else {
                            paymentsQuery = paymentsQuery.filter('metadata->>email', 'ilike', player.email);
                        }

                        const { data: paymentRows } = await paymentsQuery;
                        const profileName = player.name?.toLowerCase().trim();
                        const normalizedEmail = player.email?.toLowerCase().trim();

                        directPayments = (paymentRows || []).filter((pay) => {
                            if (player.id && pay.player_id === player.id) return true;
                            const meta = pay.metadata || {};
                            if (normalizedEmail && meta.email?.toLowerCase().trim() === normalizedEmail) return true;
                            if (profileName && Array.isArray(meta.line_items)) {
                                return meta.line_items.some(
                                    (item) =>
                                        (item.type === 'entry_fee' || item.type === 'entry') &&
                                        item.player?.toLowerCase().trim() === profileName,
                                );
                            }
                            return false;
                        });
                    }

                    // For events where the user has an event_registrations row, that row's
                    // payment_status is authoritative (matches the event page's registration widget).
                    // tournament_participants/payments are only used as a fallback signal for events
                    // with no registration row at all (e.g. manually-added participants), so a stale
                    // is_paid flag or a loosely-matched payment can't override a genuinely pending registration.
                    const paidEventIds = new Set([
                        ...(paidRegs || []).map((r) => r.event_id),
                        ...(paidParticipants || []).filter((p) => !registeredEventIds.has(p.event_id)).map((p) => p.event_id),
                        ...(directPayments || []).filter((p) => !registeredEventIds.has(p.event_id)).map((p) => p.event_id),
                    ]);

                    if (dbEvents) {
                        allFiltered.forEach(e => {
                            const match = e.id?.toString().startsWith('local_') || e.id?.toString().startsWith('schedule_')
                                ? dbEvents.find(dbE => dbE.id === e.db_id)
                                : dbEvents.find(dbE => dbE.rankedin_url && dbE.rankedin_url.includes(`/tournament/${e.id}/`));
                                
                            if (match) {
                                e.db_id = match.id;
                                e.slug = match.slug;
                                e.city = match.city;
                                e.venue = match.venue;
                                e.registered_players = match.registered_players;
                                e.organiser_name = match.organiser_name;
                                e.sapa_status = match.sapa_status;
                                e.entry_fee = match.entry_fee;
                                e.category_fees = match.category_fees;
                                e.event_name = match.event_name || e.event_name;
                                e.name = match.event_name || e.name;
                                e.is_manual = match.is_manual;
                                e.allow_payments = match.allow_payments;
                                e.isPaid = paidEventIds.has(match.id);
                                if (e.isPaid && e.payment_status === 'pending') {
                                    e.payment_status = 'paid';
                                }
                                if (paidEventIds.has(match.id) || activeManualEventIds.has(match.id)) {
                                    e.isRegistered = true;
                                }
                            }
                        });
                    }
                }

                setUpcomingEvents(upcoming);
                setPastEvents(past);
            };
            fetchEvents();

            const handleRegistrationsChanged = () => { fetchEvents(); };
            window.addEventListener('4m:registrations-changed', handleRegistrationsChanged);
            window.addEventListener(SCHEDULE_CHANGED_EVENT, handleRegistrationsChanged);
            return () => {
                window.removeEventListener('4m:registrations-changed', handleRegistrationsChanged);
                window.removeEventListener(SCHEDULE_CHANGED_EVENT, handleRegistrationsChanged);
            };
        }
    }, [player, player?.rankedin_id, player?.email, getPlayerEventsAsync]);

    useEffect(() => {
        const controller = new AbortController();
        setMatchHistory({ upcoming: [], history: [] });
        if (player?.id || player?.rankedin_id) {
            const fetchMatches = async () => {
                setLoadingMatches(true);
                try {
                    const { upcoming, history, events, archived, upcomingUnavailable } = await loadProfileMatchSources({
                        client: supabase, playerId: player.id, rankedinId: player.rankedin_id,
                        getPlayerMatches, getPlayerEvents: getPlayerEventsAsync, signal: controller.signal,
                        onArchive: matches => setMatchHistory({ upcoming: [], history: matches, archived: true }),
                    });
                    if (controller.signal.aborted) return;

                    const filterValid = (matches) => {
                        return (matches || []).filter(m => m.Info?.EventName && m.Info.EventName !== 'EventName');
                    };

                    const eventDateByName = new Map(
                        (events || [])
                            .filter((e) => e.event_name && e.start_date)
                            .map((e) => [e.event_name.toLowerCase().trim(), e.start_date]),
                    );

                    const enrichWithEventDate = (match) => {
                        const info = match.Info || {};
                        if (parseProfileMatchDate(info.Date) || info.EventStartDate) return match;
                        const eventStart = eventDateByName.get(info.EventName?.toLowerCase().trim());
                        if (!eventStart) return match;
                        return { ...match, Info: { ...info, EventStartDate: eventStart } };
                    };

                    const enrichedUpcoming = filterValid(upcoming).map(enrichWithEventDate);
                    const enrichedHistory = filterValid(history).map(enrichWithEventDate);

                    const futureUpcoming = enrichedUpcoming.filter(isFutureProfileMatch);
                    const passedFromUpcoming = archived ? [] : enrichedUpcoming.filter((match) => !isFutureProfileMatch(match));

                    const historyKeys = new Set(enrichedHistory.map(getProfileMatchDedupeKey));
                    const mergedHistory = [...enrichedHistory];
                    passedFromUpcoming.forEach((match) => {
                        const key = getProfileMatchDedupeKey(match);
                        if (!historyKeys.has(key)) {
                            historyKeys.add(key);
                            mergedHistory.push(match);
                        }
                    });

                    futureUpcoming.sort((a, b) => getProfileMatchSortTime(a) - getProfileMatchSortTime(b));
                    mergedHistory.sort((a, b) => getProfileMatchSortTime(b) - getProfileMatchSortTime(a));

                    setMatchHistory({ upcoming: futureUpcoming, history: mergedHistory, archived, upcomingUnavailable });
                } catch (err) {
                    if (!controller.signal.aborted) console.error('Match fetch error:', err);
                } finally {
                    if (!controller.signal.aborted) setLoadingMatches(false);
                }
            };
            fetchMatches();
        } else setLoadingMatches(false);
        return () => controller.abort();
    }, [player?.id, player?.rankedin_id, matchRefresh, getPlayerMatches, getPlayerEventsAsync]);

    const handleInitiatePasswordReset = async () => {
        if (!player?.email) return;
        setLoadingReset(true);
        const { error } = await supabase.auth.resetPasswordForEmail(player.email, {
            redirectTo: window.location.origin + '/reset-password',
        });
        if (error) {
            showMessage(error.message, 'error');
        } else {
            showMessage('Password reset email sent! Please check your inbox.', 'success');
        }
        setLoadingReset(false);
    };

    const refetchPlayer = async () => {
        const { data: { session } } = await supabase.auth.getSession();

        // Use impersonated email if available
        const testEmail = sessionStorage.getItem('admin_test_login_email');
        const emailToFetch = testEmail || session?.user?.email;

        if (!emailToFetch) return;
        const { data } = await supabase.from('players').select('*').ilike('email', emailToFetch).maybeSingle();
        if (data) setPlayer(data);
    };

    const handleSave = async (e) => {
        e.preventDefault();
        if (!player && isImpersonating) return;
        if (proofUploading) { showMessage('Wait for your proof to finish uploading.', 'error'); return; }
        if (player && !detailsReady) { showMessage(detailsError || 'Wait for your private profile details to load.', 'error'); return; }
        const detailsIssue = birthDateError(formData.date_of_birth) || playtomicDetailsError(formData);
        if (detailsIssue) { showMessage(detailsIssue, 'error'); return; }
        setSaving(true);
        setMessage(null);

        // Check if email is being changed
        const emailChanged = !!player && !isImpersonating && formData.email !== player.email;

        // Parse sponsors back to JSON array before saving
        let sponsorsArray = [];
        if (formData.sponsors && formData.sponsors.trim() !== '') {
            sponsorsArray = formData.sponsors.split(',').map(s => s.trim()).filter(Boolean);
        }
        const sponsorsJson = JSON.stringify(sponsorsArray);

        const updates = {
            name: formData.name,
            email: formData.email,
            contact_number: formData.contact_number,
            nationality: formData.nationality,
            gender: formData.gender,
            bio: formData.bio,
            home_club: formData.club_id === 'Other' ? formData.custom_club : formData.home_club,
            club_id: formData.club_id === 'Other' ? null : (formData.club_id || null),
            sponsors: sponsorsJson,
            image_url: formData.image_url,
            category: formData.category,
            id_number: formData.id_number,
            instagram_link: formData.instagram_link,
            region: formData.region,
            racket_brand: formData.racket_brand,
            playing_hand: formData.playing_hand || null,
            court_side: formData.court_side || null,
            additional_images: JSON.stringify(formData.additional_images || [])
        };

        try {
            if (!player) {
                if (!formData.name.trim() || !formData.contact_number.trim()) throw new Error('Add your full name and mobile number.');
                const { data: { user }, error: userError } = await supabase.auth.getUser();
                if (userError || !user?.email) throw new Error('Sign in again to complete your player profile.');
                const { error: createError } = await supabase.rpc('create_player_profile_with_details_v3', { p_details: playtomicDetailsPayload(formData), p_profile: {
                    p_email: user.email,
                    p_name: formData.name.trim(),
                    p_contact: formData.contact_number.trim(),
                    p_category: 'Unranked',
                    p_gender: null, p_nationality: null, p_id_number: null, p_bio: null,
                    p_home_club: null, p_sponsors: null, p_region: null,
                    p_paid_registration: false, p_license_type: 'none',
                    p_image_url: null, p_racket_brand: null, p_club_id: null
                } });
                if (createError) throw createError;
                await refetchPlayer();
                showMessage('Player profile saved. You can now choose your license.', 'success');
                return;
            }
            const savedDetails = await saveProfileDetails(supabase, player.id, formData);
            setProfileDetails(savedDetails);
            if (profileDetails?.playtomic_proof_path && profileDetails.playtomic_proof_path !== savedDetails.playtomic_proof_path) {
                void supabase.storage.from(PROOF_BUCKET).remove([profileDetails.playtomic_proof_path]);
            }
            // Update the players table
            const { error: dbError } = await supabase
                .from('players')
                .update(updates)
                .eq('id', player.id);

            if (dbError) throw dbError;

            // If email changed, update it in Supabase Auth as well
            if (emailChanged) {
                const { error: authError } = await supabase.auth.updateUser({ email: formData.email });
                if (authError) {
                    showMessage(`Profile updated, but email change failed: ${authError.message}`, 'error');
                } else {
                    showMessage('Profile updated! Please check your new email for confirmation.', 'success');
                }
            } else {
                showMessage('Profile updated successfully!', 'success');
            }

            setIsEditing(false);
            setIsEditProfileModalOpen(false);
            setIsMobileEditingProfile(false);
            await refetchPlayer();
        } catch (error) {
            console.error("Save profile error:", error);
            if (error.code === '42703') {
                showMessage('Database update required! Please run the SQL migration (add_additional_images_column.sql) in your Supabase SQL editor to support multiple photos.', 'error');
            } else {
                showMessage(error.message, 'error');
            }
        } finally {
            setSaving(false);
        }
    };

    const handleSelectRanking = async (ranking) => {
        if (!player) return;
        setSaving(true);
        try {
            // Store the identifier for the preferred ranking
            // Format: Org|AgeGroup|MatchType
            const rankingId = `${ranking.org}|${ranking.age_group}|${ranking.match_type}`;
            const rankingLabel = `${ranking.org} - ${ranking.age_group || 'Open'}`;

            const { error } = await supabase
                .from('players')
                .update({
                    preferred_ranking: rankingId,
                    rank_label: ranking.rank.toString(),
                    active_ranking_label: rankingLabel,
                    points: parseInt(ranking.points) || 0
                })
                .eq('id', player.id);

            if (error) throw error;

            // Optimistically update local state so header reflects change immediately
            setPlayer(prev => ({
                ...prev,
                preferred_ranking: rankingId,
                rank_label: ranking.rank.toString(),
                active_ranking_label: rankingLabel,
                points: parseInt(ranking.points) || 0
            }));

            showMessage(`Primary ranking updated to ${rankingLabel}`, 'success');
            await refetchPlayer();
        } catch (error) {
            console.error("Failed to update ranking:", error);
            // If the column doesn't exist yet, we still update the labels but won't persist the preference
            if (error.code === '42703') { // undefined_column
                const { error: retryError } = await supabase
                    .from('players')
                    .update({
                        rank_label: ranking.rank.toString(),
                        points: parseInt(ranking.points) || 0
                    })
                    .eq('id', player.id);
                if (retryError) throw retryError;

                setPlayer(prev => ({
                    ...prev,
                    rank_label: ranking.rank.toString(),
                    points: parseInt(ranking.points) || 0
                }));

                showMessage(`Primary ranking updated temporarily.`, 'success');
                await refetchPlayer();
            } else {
                showMessage(error.message, 'error');
            }
        } finally {
            setSaving(false);
        }
    };

    const handleImageUpload = async (event) => {
        try {
            setUploadingImage(true);
            if (!event.target.files || event.target.files.length === 0) {
                throw new Error('You must select an image to upload.');
            }
            const file = event.target.files[0];
            const fileExt = file.name.split('.').pop();
            const fileName = `${Date.now()}.${fileExt}`;
            const filePath = `${player.id}/${fileName}`;

            // Upload to Supabase Storage bucket 'profile-pics'
            let { error: uploadError } = await supabase.storage
                .from('profile-pics')
                .upload(filePath, file, { cacheControl: '3600', upsert: true });

            if (uploadError) {
                console.error("Upload error:", uploadError);
                throw uploadError;
            }

            // Get Public URL
            const { data: publicUrlData } = supabase.storage
                .from('profile-pics')
                .getPublicUrl(filePath);

            if (publicUrlData) {
                console.log("Generated Public URL:", publicUrlData.publicUrl);
                setFormData({ ...formData, image_url: publicUrlData.publicUrl });
                showMessage('Image uploaded successfully! Remember to Save Changes.', 'success');
            }

        } catch (error) {
            showMessage(error.message, 'error');
        } finally {
            setUploadingImage(false);
        }
    };

    const handleGalleryImageUpload = async (event) => {
        try {
            setUploadingGalleryImage(true);
            if (!event.target.files || event.target.files.length === 0) {
                throw new Error('You must select at least one image to upload.');
            }

            const files = Array.from(event.target.files);
            const currentGallery = formData.additional_images || [];
            const remainingSlots = MAX_PLAYER_GALLERY_PHOTOS - currentGallery.length;

            if (remainingSlots <= 0) {
                throw new Error(`You can only have up to ${MAX_PLAYER_GALLERY_PHOTOS} gallery images.`);
            }

            // Take only what fits
            const filesToUpload = files.slice(0, remainingSlots);

            const uploadPromises = filesToUpload.map(async (file, index) => {
                const fileExt = file.name.split('.').pop();
                // Add index and timestamp to ensure unique filename for each uploaded file
                const fileName = `gallery_${Date.now()}_${index}.${fileExt}`;
                const filePath = `${player.id}/${fileName}`;

                // Upload to Supabase Storage bucket 'profile-pics'
                const { error: uploadError } = await supabase.storage
                    .from('profile-pics')
                    .upload(filePath, file, { cacheControl: '3600', upsert: true });

                if (uploadError) throw uploadError;

                // Get Public URL
                const { data: publicUrlData } = supabase.storage
                    .from('profile-pics')
                    .getPublicUrl(filePath);

                if (!publicUrlData) throw new Error('Failed to get public URL');
                return publicUrlData.publicUrl;
            });

            const urls = await Promise.all(uploadPromises);
            const newGallery = [...currentGallery, ...urls].slice(0, MAX_PLAYER_GALLERY_PHOTOS);

            setFormData(prev => ({
                ...prev,
                additional_images: newGallery
            }));

            // Auto-save to Supabase
            const { error: dbError } = await supabase
                .from('players')
                .update({ additional_images: JSON.stringify(newGallery) })
                .eq('id', player.id);

            if (dbError) throw dbError;

            // Sync main player state to instantly reflect on dashboard
            setPlayer(prev => ({ ...prev, additional_images: newGallery }));

            if (files.length > remainingSlots) {
                showMessage(`Uploaded ${urls.length} images. Some images were ignored because the gallery is limited to ${MAX_PLAYER_GALLERY_PHOTOS} images.`, 'success');
            } else {
                showMessage(`Uploaded ${urls.length} gallery image(s) successfully!`, 'success');
            }

        } catch (error) {
            showMessage(error.message, 'error');
        } finally {
            setUploadingGalleryImage(false);
        }
    };

    const handleDeleteGalleryImage = async (index) => {
        try {
            const currentGallery = formData.additional_images || [];
            const updated = currentGallery.filter((_, i) => i !== index);

            setFormData(prev => ({
                ...prev,
                additional_images: updated
            }));

            // Auto-save to Supabase
            const { error: dbError } = await supabase
                .from('players')
                .update({ additional_images: JSON.stringify(updated) })
                .eq('id', player.id);

            if (dbError) throw dbError;

            // Sync main player state
            setPlayer(prev => ({ ...prev, additional_images: updated }));
            showMessage('Gallery photo removed successfully!', 'success');
        } catch (error) {
            showMessage(error.message, 'error');
        }
    };

    const roleLabel = (role) => {
        if (role === 'owner') return 'Owner';
        if (role === 'admin') return 'Admin';
        if (role === 'staff') return 'Staff';
        return role || 'Member';
    };

    const renderMyClubContent = () => (
        <div className="space-y-4">
            <div className="flex items-center gap-4">
                <div className="p-2.5 rounded-xl bg-sky-500/10 border border-sky-500/20 text-sky-400 shadow-[0_0_15px_rgba(14,165,233,0.15)] flex items-center justify-center shrink-0">
                    <Building2 size={24} />
                </div>
                <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg">
                    My Club
                </h4>
            </div>

            {myClubPending.length > 0 && (
                <div className="space-y-3">
                    <p className="text-[9px] font-black uppercase tracking-widest text-amber-400/80">Pending approval</p>
                    {myClubPending.map((item) => {
                        const club = item.club || {};
                        return (
                            <div
                                key={item.id}
                                className="bg-[#0a0a0a]/70 border border-amber-500/20 rounded-2xl p-4 flex items-center gap-3"
                            >
                                {club.logo_url ? (
                                    <img src={club.logo_url} alt="" className="w-12 h-12 rounded-xl object-cover border border-white/10 shrink-0" />
                                ) : (
                                    <div className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
                                        <Building2 size={18} className="text-gray-500" />
                                    </div>
                                )}
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-black text-white truncate">{club.name || 'Club application'}</p>
                                    <p className="text-[10px] text-gray-500 truncate mt-0.5">
                                        {item.type === 'claim' ? 'Club claim request' : 'New club application'}
                                        {club.city ? ` · ${club.city}` : ''}
                                    </p>
                                </div>
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider bg-amber-500/10 text-amber-400 border border-amber-500/20 shrink-0">
                                    <Clock size={10} /> Pending
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}

            {myClubManaged.length > 0 && (
                <div className="space-y-3">
                    {myClubPending.length > 0 && (
                        <p className="text-[9px] font-black uppercase tracking-widest text-sky-400/80 pt-1">Your clubs</p>
                    )}
                    {myClubManaged.map((item) => {
                        const club = item.club || {};
                        return (
                            <div
                                key={item.id}
                                className="bg-[#0a0a0a]/70 border border-sky-500/20 rounded-2xl p-4 space-y-3"
                            >
                                <div className="flex items-center gap-3">
                                    {club.logo_url ? (
                                        <img src={club.logo_url} alt="" className="w-12 h-12 rounded-xl object-cover border border-white/10 shrink-0" />
                                    ) : (
                                        <div className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
                                            <Building2 size={18} className="text-sky-400" />
                                        </div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                        <p className="text-sm font-black text-white truncate">{club.short_name || club.name}</p>
                                        <p className="text-[10px] text-gray-500 truncate mt-0.5">
                                            {[club.city, clubStatusLabel(club.status)].filter(Boolean).join(' · ')}
                                        </p>
                                    </div>
                                    <span className="px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider bg-sky-500/10 text-sky-300 border border-sky-500/20 shrink-0">
                                        {roleLabel(item.role)}
                                    </span>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        onClick={() => navigate('/admin?tab=clubs')}
                                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-sky-500 text-black text-[9px] font-black uppercase tracking-wider hover:bg-sky-400 transition-colors"
                                    >
                                        <LayoutDashboard size={12} /> Club Dashboard
                                    </button>
                                    {club.slug && (
                                        <button
                                            type="button"
                                            onClick={() => navigate(`/clubs/${club.slug}`)}
                                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-white/10 bg-white/5 text-white text-[9px] font-black uppercase tracking-wider hover:bg-white/10 transition-colors"
                                        >
                                            <ExternalLink size={12} /> View page
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );

    const orgStatusLabel = (status) => {
        const raw = String(status || '').toLowerCase();
        if (raw === 'approved') return 'Approved';
        if (raw === 'pending') return 'Pending';
        if (raw === 'rejected') return 'Rejected';
        return status || 'Organisation';
    };

    const renderMyOrganisationContent = () => (
        <div className="space-y-4">
            <div className="flex items-center gap-4">
                <div className="p-2.5 rounded-xl bg-violet-500/10 border border-violet-500/20 text-violet-400 shadow-[0_0_15px_rgba(139,92,246,0.15)] flex items-center justify-center shrink-0">
                    <Building size={24} />
                </div>
                <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg">
                    My Organisation
                </h4>
            </div>

            {myOrgPending.length > 0 && (
                <div className="space-y-3">
                    <p className="text-[9px] font-black uppercase tracking-widest text-amber-400/80">Pending approval</p>
                    {myOrgPending.map((item) => {
                        const org = item.org || {};
                        return (
                            <div
                                key={item.id}
                                className="bg-[#0a0a0a]/70 border border-amber-500/20 rounded-2xl p-4 flex items-center gap-3"
                            >
                                {org.logo_url ? (
                                    <img src={org.logo_url} alt="" className="w-12 h-12 rounded-xl object-cover border border-white/10 shrink-0" />
                                ) : (
                                    <div className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
                                        <Building size={18} className="text-gray-500" />
                                    </div>
                                )}
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-black text-white truncate">{org.name || 'Organisation application'}</p>
                                    <p className="text-[10px] text-gray-500 truncate mt-0.5">
                                        Organisation application
                                        {org.org_type ? ` · ${org.org_type}` : ''}
                                    </p>
                                </div>
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider bg-amber-500/10 text-amber-400 border border-amber-500/20 shrink-0">
                                    <Clock size={10} /> Pending
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}

            {myOrgManaged.length > 0 && (
                <div className="space-y-3">
                    {myOrgPending.length > 0 && (
                        <p className="text-[9px] font-black uppercase tracking-widest text-violet-400/80 pt-1">Your organisations</p>
                    )}
                    {myOrgManaged.map((item) => {
                        const org = item.org || {};
                        return (
                            <div
                                key={item.id}
                                className="bg-[#0a0a0a]/70 border border-violet-500/20 rounded-2xl p-4 space-y-3"
                            >
                                <div className="flex items-center gap-3">
                                    {org.logo_url ? (
                                        <img src={org.logo_url} alt="" className="w-12 h-12 rounded-xl object-cover border border-white/10 shrink-0" />
                                    ) : (
                                        <div className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
                                            <Building size={18} className="text-violet-400" />
                                        </div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                        <p className="text-sm font-black text-white truncate">{org.name}</p>
                                        <p className="text-[10px] text-gray-500 truncate mt-0.5">
                                            {[org.org_type, orgStatusLabel(org.status)].filter(Boolean).join(' · ')}
                                        </p>
                                    </div>
                                    <span className="px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider bg-violet-500/10 text-violet-300 border border-violet-500/20 shrink-0">
                                        {roleLabel(item.role)}
                                    </span>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        onClick={() => navigate(`/admin?tab=organisations&view=host&org=${org.id}`)}
                                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-500 text-black text-[9px] font-black uppercase tracking-wider hover:bg-violet-400 transition-colors"
                                    >
                                        <LayoutDashboard size={12} /> Organisation Dashboard
                                    </button>
                                    {org.slug && (
                                        <button
                                            type="button"
                                            onClick={() => navigate(`/organisations/${org.slug}`)}
                                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-white/10 bg-white/5 text-white text-[9px] font-black uppercase tracking-wider hover:bg-white/10 transition-colors"
                                        >
                                            <ExternalLink size={12} /> View page
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );

    if (loading) {
        return (
            <div className="min-h-screen bg-black flex items-center justify-center pt-24">
                <div className="animate-spin rounded-full h-16 w-16 border-t-2 border-b-2 border-padel-green"></div>
            </div>
        );
    }

    if (hasSession === false) {
        return null;
    }

    const completedMatches = matchHistory.history || [];
    const totalPlayedMatches = completedMatches.length;
    const decidedMatches = completedMatches
        .map(match => profileMatchOutcome(match, matchHistory.archived))
        .filter(outcome => !matchHistory.archived || typeof outcome === 'boolean');
    const winsCount = decidedMatches.filter(Boolean).length;
    const lossesCount = decidedMatches.length - winsCount;
    const winRatio = decidedMatches.length > 0 ? ((winsCount / decidedMatches.length) * 100).toFixed(1) : "0.0";
    
    // Extract the Last 5 Matches form
    let lastFiveForm = [];
    if (player?.match_form) {
        // Use the scraped match_form from Rankedin to ensure 1:1 parity
        lastFiveForm = player.match_form.split(/[\s/]+/).filter(f => f === 'W' || f === 'L');
    } else {
        // Fallback to dynamic calculation
        lastFiveForm = decidedMatches.slice(0, 5).reverse().map(isWinner => isWinner ? 'W' : 'L');
    }

    if (!player) {
        return (
            <div className="min-h-screen bg-black flex items-center justify-center px-5 pt-24 pb-12 text-white">
                <div className="w-full max-w-md">
                    <h2 className="text-2xl font-bold mb-2">Complete your player profile</h2>
                    <p className="text-sm text-gray-400 mb-6">Add your full name, mobile number, date of birth and Playtomic level to complete your player profile.</p>
                    {message && <p role="alert" className="mb-4 text-sm text-red-300">{message.text}</p>}
                    {isImpersonating ? <p className="text-gray-400">We couldn't find a player profile for this account.</p> : <form onSubmit={handleSave} className="space-y-4">
                        <label className="block text-sm">Full name<input required autoComplete="name" value={formData.name} onChange={e => setFormData(previous => ({ ...previous, name: e.target.value }))} className="mt-2 block w-full rounded-md border border-white/20 bg-neutral-950 p-3" /></label>
                        <label className="block text-sm">Email address<input readOnly type="email" autoComplete="email" value={formData.email} className="mt-2 block w-full rounded-md border border-white/20 bg-neutral-950 p-3 text-gray-400" /></label>
                        <label className="block text-sm">Mobile number<input required type="tel" autoComplete="tel" value={formData.contact_number} onChange={e => setFormData(previous => ({ ...previous, contact_number: e.target.value }))} className="mt-2 block w-full rounded-md border border-white/20 bg-neutral-950 p-3" /></label>
                        <BirthDateField value={formData.date_of_birth} onChange={date_of_birth => setFormData(previous => ({ ...previous, date_of_birth }))} />
                        <PlayerProfileDetailsFields signupUserId={signupUserId} value={formData} onChange={setFormData} disabled={saving} onBusyChange={setProofUploading} />
                        <button disabled={saving || proofUploading} type="submit" className="w-full rounded-md bg-padel-green px-4 py-3 font-semibold text-black disabled:opacity-50">{saving ? 'Saving…' : 'Save player profile'}</button>
                    </form>}
                </div>
            </div>
        );
    }

    return (
        <>
            <div className="min-h-screen bg-black text-white selection:bg-padel-green selection:text-black">

                {/* Password Setup Modal (for new invites or recovery) */}
                <AnimatePresence>
                    {isActivationRequired && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="fixed inset-0 z-[1100] flex items-center justify-center p-6 bg-black/90 backdrop-blur-md"
                        >
                            <motion.div
                                initial={{ opacity: 0, scale: 0.9, y: 20 }}
                                animate={{ opacity: 1, scale: 1, y: 0 }}
                                exit={{ opacity: 0, scale: 0.9, y: 20 }}
                                className="w-full max-w-lg bg-[#0a0a0a] border border-white/10 p-8 md:p-12 rounded-[2.5rem] shadow-2xl relative overflow-hidden"
                            >
                                <div className="absolute top-0 right-0 w-64 h-64 bg-padel-green/5 rounded-full blur-[80px] -mr-32 -mt-32" />

                                <div className="relative z-10 text-center">
                                    <div className="w-20 h-20 bg-padel-green/10 rounded-2xl flex items-center justify-center mx-auto mb-8">
                                        <ShieldCheck className="text-padel-green w-10 h-10" />
                                    </div>

                                    <h3 className="text-3xl font-black text-white mb-4 uppercase tracking-tighter">Secure Your Account</h3>
                                    <p className="text-gray-400 mb-10 font-medium text-lg">Please set a permanent password to complete your profile setup and secure your tournament data.</p>

                                    <form onSubmit={handleUpdatePassword} className="space-y-6">
                                        <div className="relative">
                                            <Lock className="absolute left-6 top-1/2 -translate-y-1/2 text-padel-green/75" size={20} />
                                            <input
                                                type="password"
                                                value={newPassword}
                                                onChange={(e) => setNewPassword(e.target.value)}
                                                placeholder="Enter at least 6 characters"
                                                className="w-full bg-black/40 border border-white/10 rounded-2xl pl-16 pr-6 py-5 text-white focus:border-padel-green outline-none transition-all text-lg font-bold"
                                                required
                                            />
                                        </div>

                                        <button
                                            type="submit"
                                            disabled={isUpdatingPassword}
                                            className="w-full bg-padel-green text-black py-5 rounded-2xl font-black uppercase tracking-widest text-lg hover:bg-white hover:scale-[1.02] active:scale-[0.98] transition-all shadow-xl shadow-padel-green/20 disabled:opacity-50"
                                        >
                                            {isUpdatingPassword ? 'Saving Password...' : 'Initialize Account'}
                                        </button>

                                        <p className="text-[10px] text-gray-500 font-bold uppercase tracking-widest pt-4">
                                            This is a one-time requirement for invited players.
                                        </p>
                                    </form>
                                </div>
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {/* MOBILE VIEW (lg:hidden) */}
                <div className="block lg:hidden">
                    {/* The "Neon Court Arena" Curved Header Banner */}
                    <div className="relative w-full h-[90px] bg-[#090D1A] rounded-b-[40px] overflow-hidden shadow-[0_20px_40px_rgba(0,0,0,0.85),0_0_35px_rgba(204,255,0,0.03)] border-b border-white/5 flex flex-col justify-between">
                        
                        {/* Thematic Brand Glow Blobs with Random Fluid Floating Animations */}
                        <div className="absolute -top-12 -left-12 w-48 h-48 rounded-full bg-padel-green/20 blur-[50px] animate-blob-1 pointer-events-none" />
                        <div className="absolute -bottom-24 -right-12 w-56 h-56 rounded-full bg-blue-500/15 blur-[60px] animate-blob-2 pointer-events-none" />
                        <div className="absolute top-6 left-1/3 w-40 h-40 rounded-full bg-purple-500/12 blur-[55px] animate-blob-3 pointer-events-none" />

                        {/* Vector Tactical Padel Court Outline Overlay */}
                        <svg className="absolute inset-0 w-full h-full opacity-[0.05] text-white pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none">
                            {/* Outer Boundary */}
                            <rect x="5" y="10" width="90" height="80" rx="8" fill="none" stroke="currentColor" strokeWidth="0.8" />
                            {/* Net Line (Center Vertical) */}
                            <line x1="50" y1="10" x2="50" y2="90" stroke="currentColor" strokeWidth="1.2" strokeDasharray="3,3" />
                            {/* Service Lines (Horizontal boundaries) */}
                            <line x1="25" y1="10" x2="25" y2="90" stroke="currentColor" strokeWidth="0.8" />
                            <line x1="75" y1="10" x2="75" y2="90" stroke="currentColor" strokeWidth="0.8" />
                            {/* Center Service Line (Horizontal divider) */}
                            <line x1="25" y1="50" x2="75" y2="50" stroke="currentColor" strokeWidth="0.8" />
                        </svg>

                        {/* Radial Glow Overlay */}
                        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,_var(--tw-gradient-stops))] from-padel-green/5 via-transparent to-transparent pointer-events-none" />
                    </div>

                    {/* Avatar & Player Info card overlap - shifted up to where the title used to be */}
                    <div className="px-5 -mt-14 relative z-20 space-y-3 pb-6">
                        <OrgHostBanner player={player} variant="top" />

                        <div className="bg-[#0a0a0a]/70 backdrop-blur-2xl border border-white/10 rounded-3xl p-5 shadow-2xl flex items-center gap-4 sm:gap-6">
                            {/* Avatar Column */}
                            <div className="relative group shrink-0">
                                <div
                                    onClick={() => document.getElementById('imageUploadMobile').click()}
                                    className="w-22 h-22 sm:w-28 sm:h-28 rounded-full bg-slate-900 border-4 border-slate-950 shadow-xl overflow-hidden cursor-pointer relative transition-transform duration-300 hover:scale-105"
                                >
                                    {formData.image_url ? (
                                        <img src={formData.image_url} alt="Profile" className="w-full h-full object-cover" />
                                    ) : (
                                        <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-neutral-800 to-neutral-950 text-white/20 text-xl font-bold">
                                            {player.name ? player.name.charAt(0) : 'P'}
                                        </div>
                                    )}
                                    <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center rounded-full">
                                        <Edit3 size={14} className="text-padel-green" />
                                    </div>
                                    {uploadingImage && (
                                        <div className="absolute inset-0 bg-black/80 flex items-center justify-center rounded-full">
                                            <div className="w-6 h-6 border-2 border-padel-green border-t-transparent rounded-full animate-spin" />
                                        </div>
                                    )}
                                </div>
                                <input
                                    type="file"
                                    id="imageUploadMobile"
                                    accept="image/*"
                                    onChange={handleImageUpload}
                                    disabled={uploadingImage}
                                    className="hidden"
                                />
                                <button
                                    onClick={() => setIsEditProfileModalOpen(true)}
                                    className="absolute bottom-0 right-0 bg-[#CCFF00] hover:bg-white text-black p-2 rounded-full border border-black shadow-lg cursor-pointer flex items-center justify-center z-10 transition-colors"
                                >
                                    <Edit3 size={12} />
                                </button>
                            </div>

                            {/* Player Info Details */}
                            <div className="flex-1 w-full min-w-0 space-y-2">
                                <div className="flex items-center justify-start w-full flex-wrap">
                                    {player.license_type && (
                                        <span className={`border rounded-full px-2 py-0.5 text-[8px] sm:text-[9px] font-black uppercase tracking-wider flex items-center gap-1 ${player.license_type === 'full'
                                            ? 'bg-padel-green/10 border-padel-green/30 text-padel-green'
                                            : player.license_type === 'temporary'
                                                ? 'bg-blue-500/10 border-blue-500/30 text-blue-400'
                                                : 'bg-white/5 border-white/10 text-gray-400'
                                            }`}>
                                            {player.license_type === 'full' && (
                                                <span className="w-1.5 h-1.5 rounded-full bg-padel-green animate-pulse"></span>
                                            )}
                                            {player.license_type === 'full' ? 'Full License Player' : (player.license_type === 'temporary' ? 'Temporary License Player' : 'No License')}
                                        </span>
                                    )}
                                </div>
                                <h3 className="text-xl sm:text-2xl font-extrabold text-white leading-tight uppercase flex items-center justify-start text-left gap-1 w-full break-words">
                                    {player.name}
                                </h3>

                                {/* Followers & Matches Stats row */}
                                <div className="flex items-center justify-between w-full text-sm font-bold text-gray-400 py-1 px-1 sm:px-2">
                                    <div className="flex flex-col items-center">
                                        <span className="text-yellow-500 font-extrabold text-base sm:text-lg leading-none">
                                            {player.rank_label && player.rank_label !== 'Unranked' ? `#${player.rank_label}` : 'Unranked'}
                                        </span>
                                        <span className="text-[8px] sm:text-[9px] uppercase tracking-widest text-gray-500 font-black mt-0.5">Rank</span>
                                    </div>
                                    <div className="border-l border-white/10 h-8 shrink-0" />
                                    <div className="flex flex-col items-center">
                                        <span className="text-padel-green font-extrabold text-base sm:text-lg leading-none">
                                            {player.points !== undefined && player.points !== null ? player.points : '1268'}
                                        </span>
                                        <span className="text-[8px] sm:text-[9px] uppercase tracking-widest text-gray-500 font-black mt-0.5">Points</span>
                                    </div>
                                    <div className="border-l border-white/10 h-8 shrink-0" />
                                    <div className="flex flex-col items-center">
                                        <span className="text-white font-extrabold text-base sm:text-lg leading-none">
                                            {loadingMatches && totalPlayedMatches === 0 && matchHistory.upcoming.length === 0
                                                ? '—'
                                                : matchHistory.history.length + matchHistory.upcoming.length}
                                        </span>
                                        <span className="text-[8px] sm:text-[9px] uppercase tracking-widest text-gray-500 font-black mt-0.5">Matches</span>
                                    </div>
                                </div>

                                {/* Message & Follow buttons row hidden because functionality is not yet available */}
                            </div>
                        </div>

                        <PlayerLicenseCard playerId={player?.id} refreshKey={`${showPaymentModal}:${player?.name}:${player?.contact_number}`} onManage={() => setShowPaymentModal(true)} />
                        {/* Mobile License Purchase / Upgrade CTA */}
                        {player && player.license_type !== 'full' && (
                            <div className={`bg-[#0a0a0a]/70 backdrop-blur-2xl border rounded-3xl p-4 shadow-2xl relative overflow-hidden ${
                                player.license_type === 'temporary'
                                    ? 'border-blue-500/30 border-l-2 border-l-blue-500'
                                    : 'border-white/10 border-l-2 border-l-gray-500'
                            }`}>
                                {/* Ambient glow */}
                                <div className={`absolute top-0 right-0 w-24 h-24 rounded-full blur-[40px] pointer-events-none ${
                                    player.license_type === 'temporary' ? 'bg-blue-500/8' : 'bg-white/5'
                                }`} />

                                <div className="relative z-10 space-y-3">
                                    {/* Status Badge + Description */}
                                    <div className="flex items-start gap-2.5">
                                        <span className={`shrink-0 text-[7px] font-black uppercase tracking-[0.2em] px-2 py-1 rounded-lg ${
                                            player.license_type === 'temporary'
                                                ? 'bg-blue-500/10 border border-blue-500/20 text-blue-400'
                                                : 'bg-white/5 border border-white/10 text-gray-400'
                                        }`}>
                                            {player.license_type === 'temporary' ? 'Temp License Active' : 'License Inactive'}
                                        </span>
                                    </div>

                                    {/* Description text or event info */}
                                    {player.license_type === 'temporary' ? (
                                        tempLicenseDetails && (
                                            <div className="text-white font-bold bg-white/5 border border-white/10 px-2.5 py-1.5 rounded-xl flex items-center gap-1.5 text-[10px] uppercase tracking-wide w-fit">
                                                🏆 {tempLicenseDetails.event_name}
                                                <span className="text-[9px] text-gray-500 font-medium border-l border-white/10 pl-1.5 flex items-center gap-1">
                                                    <CalendarIcon size={9} className="text-gray-400" />
                                                    {new Date(tempLicenseDetails.event_date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                                                </span>
                                            </div>
                                        )
                                    ) : (
                                        <p className="text-[10px] text-gray-400 leading-relaxed">
                                            Activate your elite license to appear on public rankings &amp; track tour statistics.
                                        </p>
                                    )}

                                    {/* Action Buttons */}
                                    <div className="flex items-center gap-2 pt-0.5">
                                        <LicensePurchaseActions
                                            licenseType={player.license_type}
                                            fullEnabled={fullQuote.enabled}
                                            tempEnabled={tempQuote.enabled}
                                            onPay={() => setShowPaymentModal(true)}
                                            compact
                                        />
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Performance Statistics Card */}
                        <div className="bg-[#0a0a0a]/70 backdrop-blur-2xl border border-white/10 rounded-3xl p-5 shadow-2xl">
                            <button
                                type="button"
                                aria-expanded={statsExpanded}
                                aria-controls="profile-performance"
                                onClick={() => setStatsExpanded(open => !open)}
                                className="flex w-full min-h-[44px] items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-padel-green"
                            >
                                <TrendingUp size={16} className="text-gray-400" />
                                <span className="flex-1 text-[11px] font-black uppercase tracking-widest text-gray-400">Stats &amp; Performance</span>
                                <span className="text-sm font-bold text-white">{statsExpanded ? 'Hide' : 'Show'}</span>
                                <ChevronDown size={16} className={`text-gray-400 transition-transform ${statsExpanded ? 'rotate-180' : ''}`} />
                            </button>
                            <div id="profile-performance" hidden={!statsExpanded} className="mt-4 space-y-4">
                            <div className="grid grid-cols-4 gap-2 text-center">
                                <div className="flex flex-col p-1.5 bg-white/[0.02] border border-white/5 rounded-xl">
                                    <span className="text-[7px] font-black text-gray-500 uppercase tracking-widest">Total Match</span>
                                    <span className="text-base font-black text-white mt-1">{totalPlayedMatches}</span>
                                </div>
                                <div className="flex flex-col p-1.5 bg-white/[0.02] border border-white/5 rounded-xl">
                                    <span className="text-[7px] font-black text-padel-green uppercase tracking-widest">Won</span>
                                    <span className="text-base font-black text-white mt-1">{winsCount}</span>
                                </div>
                                <div className="flex flex-col p-1.5 bg-white/[0.02] border border-white/5 rounded-xl">
                                    <span className="text-[7px] font-black text-red-400 uppercase tracking-widest">Lost</span>
                                    <span className="text-base font-black text-white mt-1">{lossesCount}</span>
                                </div>
                                <div className="flex flex-col p-1.5 bg-white/[0.02] border border-white/5 rounded-xl justify-center items-center">
                                    <span className="text-[7px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Last 5</span>
                                    <div className="flex gap-0.5 items-center justify-center">
                                        {lastFiveForm.length > 0 ? (
                                            lastFiveForm.map((f, i) => (
                                                <span
                                                    key={i}
                                                    className={`w-2.5 h-2.5 rounded-full flex items-center justify-center text-[5.5px] font-black ${f === 'W' ? 'bg-[#CCFF00] text-black shadow-[0_0_8px_rgba(204,255,0,0.5)]' : 'bg-red-500 text-white shadow-[0_0_8px_rgba(239,68,68,0.5)]'
                                                        }`}
                                                    title={f === 'W' ? 'Win' : 'Loss'}
                                                >
                                                    ●
                                                </span>
                                            ))
                                        ) : (
                                            <span className="text-[7px] font-bold text-gray-500 uppercase tracking-widest leading-none">None</span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Win Ratio Timeline Progress Bar */}
                            <div className="space-y-1.5">
                                <div className="flex justify-between items-center text-[8px] font-black uppercase tracking-widest text-gray-400">
                                    <span>Win Ratio</span>
                                    <span className="text-padel-green font-extrabold">{winRatio}%</span>
                                </div>
                                <div className="h-1.5 w-full bg-white/5 rounded-full relative overflow-visible mt-1">
                                    <div
                                        className="h-full bg-gradient-to-r from-emerald-600 to-[#CCFF00] rounded-full shadow-[0_0_10px_rgba(204,255,0,0.4)]"
                                        style={{ width: `${winRatio}%` }}
                                    />
                                    {/* Small Padel Ball Icon at end of bar */}
                                    <div
                                        className="w-3.5 h-3.5 bg-[#CCFF00] rounded-full border border-black shadow-[0_2px_8px_rgba(0,0,0,0.5)] absolute -top-1 flex items-center justify-center"
                                        style={{ left: `calc(${winRatio}% - 7px)` }}
                                    >
                                        <span className="w-1.5 h-1.5 bg-black rounded-full" />
                                    </div>
                                </div>
                            </div>
                            </div>
                        </div>

                        {/* Mobile Horizontally Scrollable Tabs */}
                        <div className="relative">
                            <div className="flex gap-1.5 bg-[#0a0a0a]/70 backdrop-blur-2xl border border-white/10 p-1 rounded-2xl overflow-x-auto no-scrollbar scrollbar-none pr-8">
                                {[
                                    { id: 'events', label: 'My Events' },
                                    { id: 'matches', label: 'My Matches' },
                                    { id: 'rankings', label: 'My Rankings' },
                                    { id: 'payments', label: 'Payments' },
                                    ...(hasMyClub ? [{ id: 'club', label: 'My Club' }] : []),
                                    ...(hasMyOrganisation ? [{ id: 'organisation', label: 'My Organisation' }] : []),
                                    ...(coachApplication ? [{ id: 'coach', label: 'Coach Profile' }] : []),
                                    { id: 'profile', label: 'My Profile' },
                                ].map((tab) => {
                                    const isSelected = activeTab === tab.id;
                                    let activeStyles = '';
                                    let inactiveStyles = '';

                                    if (tab.id === 'events') {
                                        activeStyles = 'bg-purple-500 border border-purple-500 text-white shadow-lg shadow-purple-500/20';
                                        inactiveStyles = 'text-white/70 border border-transparent hover:text-white hover:bg-purple-500/10';
                                    } else if (tab.id === 'matches') {
                                        activeStyles = 'bg-orange-500 border border-orange-500 text-white shadow-lg shadow-orange-500/20';
                                        inactiveStyles = 'text-white/70 border border-transparent hover:text-white hover:bg-orange-500/10';
                                    } else if (tab.id === 'rankings') {
                                        activeStyles = 'bg-yellow-500 border border-yellow-500 text-black shadow-lg shadow-yellow-500/20';
                                        inactiveStyles = 'text-white/70 border border-transparent hover:text-white hover:bg-yellow-500/10';
                                    } else if (tab.id === 'payments') {
                                        activeStyles = 'bg-blue-500 border border-blue-500 text-white shadow-lg shadow-blue-500/20';
                                        inactiveStyles = 'text-white/70 border border-transparent hover:text-white hover:bg-blue-500/10';
                                    } else if (tab.id === 'club') {
                                        activeStyles = 'bg-sky-500 border border-sky-500 text-black shadow-lg shadow-sky-500/20';
                                        inactiveStyles = 'text-white/70 border border-transparent hover:text-white hover:bg-sky-500/10';
                                    } else if (tab.id === 'organisation') {
                                        activeStyles = 'bg-violet-500 border border-violet-500 text-white shadow-lg shadow-violet-500/20';
                                        inactiveStyles = 'text-white/70 border border-transparent hover:text-white hover:bg-violet-500/10';
                                    } else if (tab.id === 'coach') {
                                        activeStyles = 'bg-emerald-500 border border-emerald-500 text-black shadow-lg shadow-emerald-500/20';
                                        inactiveStyles = 'text-white/70 border border-transparent hover:text-white hover:bg-emerald-500/10';
                                    } else {
                                        activeStyles = 'bg-padel-green border border-padel-green text-black shadow-lg shadow-padel-green/20';
                                        inactiveStyles = 'text-white/70 border border-transparent hover:text-white hover:bg-padel-green/10';
                                    }

                                    return (
                                        <button
                                            key={tab.id}
                                            onClick={() => setActiveTab(tab.id)}
                                            className={`flex-shrink-0 whitespace-nowrap text-center py-2 px-3 sm:px-4 rounded-xl text-[9px] font-black uppercase tracking-widest transition-all ${isSelected
                                                ? activeStyles + ' font-extrabold'
                                                : inactiveStyles
                                                }`}
                                        >
                                            {tab.label}
                                        </button>
                                    );
                                })}
                            </div>
                            {/* Visual hint for scrolling */}
                            <div className="absolute right-0 top-0 bottom-0 w-12 bg-gradient-to-l from-[#0a0a0a] to-transparent pointer-events-none rounded-r-2xl" />
                        </div>

                        {/* Mobile Tab Contents Grid rendering directly underneath */}
                        <div className={`p-4 rounded-3xl bg-[#0a0a0a]/40 backdrop-blur-2xl border transition-all duration-500 space-y-4 ${
                            activeTab === 'events' ? 'border-purple-500/35 shadow-[0_0_20px_rgba(168,85,247,0.12)]' :
                            activeTab === 'matches' ? 'border-orange-500/35 shadow-[0_0_20px_rgba(249,115,22,0.12)]' :
                            activeTab === 'rankings' ? 'border-yellow-500/35 shadow-[0_0_20px_rgba(234,179,8,0.12)]' :
                            activeTab === 'payments' ? 'border-blue-500/35 shadow-[0_0_20px_rgba(59,130,246,0.12)]' :
                            activeTab === 'club' ? 'border-sky-500/35 shadow-[0_0_20px_rgba(14,165,233,0.12)]' :
                            activeTab === 'organisation' ? 'border-violet-500/35 shadow-[0_0_20px_rgba(139,92,246,0.12)]' :
                            activeTab === 'coach' ? 'border-emerald-500/35 shadow-[0_0_20px_rgba(16,185,129,0.12)]' :
                            'border-padel-green/35 shadow-[0_0_20px_rgba(204,255,0,0.12)]'
                        }`}>
                            {/* Events Tab Content */}
                            {activeTab === 'events' && (
                                <div className="space-y-4">
                                    <div className="flex justify-between items-center">
                                        <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-300">My Tournaments</h4>
                                    </div>

                                    {/* Secondary view tabs inside Tournaments */}
                                    <div className="flex gap-1 bg-white/[0.03] border border-white/10 p-1 rounded-xl w-fit">
                                        {pendingPaymentEvents.length > 0 && (
                                            <button
                                                onClick={() => setEventViewTab('pending')}
                                                className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all cursor-pointer ${currentTab === 'pending'
                                                    ? 'bg-amber-500 text-black shadow-md'
                                                    : 'text-amber-500 hover:text-amber-400'
                                                    }`}
                                            >
                                                Pending Payments ({pendingPaymentEvents.length})
                                            </button>
                                        )}
                                        <button
                                            onClick={() => setEventViewTab('upcoming')}
                                            className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all cursor-pointer ${currentTab === 'upcoming'
                                                ? 'bg-purple-500 text-white shadow-md'
                                                : 'text-white/70 hover:text-white'
                                                }`}
                                        >
                                            Upcoming ({upcomingEvents.length})
                                        </button>
                                        <button
                                            onClick={() => setEventViewTab('past')}
                                            className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all cursor-pointer ${currentTab === 'past'
                                                ? 'bg-purple-500 text-white shadow-md'
                                                : 'text-white/70 hover:text-white'
                                                }`}
                                        >
                                            Complete ({pastEvents.length})
                                        </button>
                                    </div>

                                    {filteredEvents.length > 0 ? (
                                        <div className="space-y-3">
                                            {filteredEvents.map((event, idx) => {
                                                let badgeColor = 'bg-purple-500/10 border border-purple-500/20 text-purple-400';
                                                const status = event.sapa_status || 'None';
                                                const statusLower = status.toLowerCase();

                                                if (statusLower === 'major') {
                                                    badgeColor = 'bg-red-500/10 border border-red-500/20 text-red-400';
                                                } else if (statusLower === 'super gold' || statusLower === 's gold') {
                                                    badgeColor = 'bg-amber-500/10 border border-amber-500/20 text-amber-400';
                                                } else if (statusLower === 'gold') {
                                                    badgeColor = 'bg-yellow-500/10 border border-yellow-500/20 text-yellow-400';
                                                } else if (statusLower === 'silver') {
                                                    badgeColor = 'bg-gray-500/10 border border-gray-500/20 text-gray-300';
                                                } else if (statusLower === 'bronze') {
                                                    badgeColor = 'bg-orange-700/10 border border-orange-700/20 text-orange-400';
                                                } else if (statusLower === 'fip event') {
                                                    badgeColor = 'bg-blue-500/10 border border-blue-500/20 text-blue-400';
                                                } else if (statusLower === 'none' || statusLower === 'unassigned') {
                                                    badgeColor = 'bg-white/5 border border-white/10 text-gray-400';
                                                }

                                                const hasPending = pendingPayments?.some(p => p.id === event.db_id);
                                                const cta = currentTab !== 'past' ? resolveScheduleEntryCta(event) : null;
                                                const accent = getEventStatusColors(event.sapa_status).fill;

                                                return (
                                                    <div key={idx} className="bg-slate-900/60 border border-white/10 rounded-2xl p-4 flex flex-col gap-3 shadow-lg backdrop-blur-xl relative overflow-hidden group">
                                                        <div className="flex items-center justify-between gap-4">
                                                            <div className="min-w-0 space-y-1">
                                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                                    <span className={`text-[7.5px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded ${badgeColor}`}>
                                                                        {status}
                                                                    </span>
                                                                    {event.isPaid && (
                                                                        <span className="text-[7.5px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-padel-green/10 border border-padel-green/20 text-padel-green">
                                                                            Paid
                                                                        </span>
                                                                    )}
                                                                    {event.fromSchedule && !event.isPaid && !event.isRegistered && (
                                                                        <span className="text-[7.5px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-padel-green/10 border border-padel-green/20 text-padel-green">
                                                                            On Schedule
                                                                        </span>
                                                                    )}
                                                                    {hasPending && !event.isPaid && (
                                                                        <span className="text-[7.5px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-500">
                                                                            Pending
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <h5 className="font-extrabold text-xs text-white uppercase tracking-tight truncate leading-tight group-hover:text-padel-green transition-colors">{event.name || event.event_name}</h5>
                                                                <div className="flex items-center gap-1 text-[8px] text-gray-500 font-bold uppercase tracking-wider">
                                                                    <MapPin size={9} className="text-gray-600 shrink-0" />
                                                                    <span className="truncate">{event.venue || 'Club Arena'}</span>
                                                                </div>
                                                            </div>
                                                            <div className="text-right shrink-0 flex items-center gap-3">
                                                                <div>
                                                                    <span className="text-[9px] font-black text-padel-green uppercase tracking-widest block leading-none">
                                                                        {new Date(event.start_date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                                                                    </span>
                                                                </div>
                                                                {cta ? (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleEntryCta(event, cta)}
                                                                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[8.5px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95"
                                                                        style={{ backgroundColor: accent, color: getContrastTextForAccent(accent) }}
                                                                    >
                                                                        {cta.label} <ArrowRight className="w-2.5 h-2.5" />
                                                                    </button>
                                                                ) : (
                                                                    <a
                                                                        href={event.slug ? `/calendar/${event.slug}` : '#'}
                                                                        className="p-2 bg-white/5 border border-white/10 text-white rounded-lg hover:bg-white/10 hover:text-padel-green active:scale-90 transition-all flex items-center justify-center shrink-0"
                                                                    >
                                                                        <ExternalLink size={10} />
                                                                    </a>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    ) : (
                                        <div className="text-center py-10 text-xs text-gray-500 font-black uppercase bg-slate-900/30 border border-white/5 rounded-2xl relative overflow-hidden">
                                            <CalendarIcon className="w-8 h-8 text-gray-700 mx-auto mb-2" />
                                            {currentTab === 'upcoming' ? 'No upcoming tournaments listed' : 'No past tournaments listed'}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Matches Tab Content */}
                            {activeTab === 'matches' && (
                                <div className="space-y-4">
                                    <div className="flex justify-between items-center">
                                        <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-300">My Match Log</h4>
                                    </div>

                                    {/* Secondary view tabs inside Matches */}
                                    <div className="flex gap-1 bg-white/[0.03] border border-white/10 p-1 rounded-xl w-fit">
                                        <button
                                            onClick={() => { setMatchViewTab('upcoming'); setCurrentMatchPage(1); }}
                                            className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all cursor-pointer ${matchViewTab === 'upcoming'
                                                ? 'bg-orange-500 text-white shadow-md'
                                                : 'text-white/70 hover:text-white'
                                                }`}
                                        >
                                            Upcoming ({matchHistory.upcoming.length})
                                        </button>
                                        <button
                                            onClick={() => { setMatchViewTab('past'); setCurrentMatchPage(1); }}
                                            className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all cursor-pointer ${matchViewTab === 'past'
                                                ? 'bg-orange-500 text-white shadow-md'
                                                : 'text-white/70 hover:text-white'
                                                }`}
                                        >
                                            Past ({matchHistory.history.length})
                                        </button>
                                    </div>

                                    {matchViewTab === 'upcoming' && matchHistory.upcomingUnavailable && (
                                        <p role="status" className="mb-3 text-sm text-white/80">
                                            The 4M match schedule could not be loaded. <button type="button" onClick={retryMatches} className="font-bold text-padel-green underline">Retry</button>
                                        </p>
                                    )}
                                    {loadingMatches && (matchViewTab === 'upcoming' || !matchHistory.archived) ? (
                                        <div className="flex items-center justify-center py-12">
                                            <div className="w-6 h-6 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
                                        </div>
                                    ) : (matchViewTab === 'upcoming' ? matchHistory.upcoming : currentMatchesHistoryList).length > 0 ? (
                                        <div className="space-y-3">
                                            {(matchViewTab === 'upcoming' ? currentMatchesUpcomingList : currentMatchesHistoryList).map((match, idx) => {
                                                const info = match.Info || {};
                                                const date = profileFixtureDateLabel(match);
                                                const fixtureHref = nativePlayerFixtureHref(match);
                                                const isArchivedPast = matchViewTab === 'past' && matchHistory.archived;
                                                const isWinner = profileMatchOutcome(match, isArchivedPast);
                                                const hasResult = match.Score?.Score && match.Score.Score.length > 0;
                                                
                                                const team1Won = info.Challenger?.IsWinner !== undefined ? info.Challenger?.IsWinner : (hasResult && (match.Score.Score.filter(s => s.Score1 > s.Score2).length > match.Score.Score.filter(s => s.Score2 > s.Score1).length));
                                                const team2Won = info.Challenged?.IsWinner !== undefined ? info.Challenged?.IsWinner : (hasResult && (match.Score.Score.filter(s => s.Score2 > s.Score1).length > match.Score.Score.filter(s => s.Score1 > s.Score2).length));


                                                return (
                                                    <div key={idx} className="bg-slate-900/60 border border-white/10 rounded-2xl p-4 space-y-3.5 shadow-lg backdrop-blur-xl group">
                                                        {/* Header Details */}
                                                        <div className="flex flex-wrap items-center gap-2 text-[7.5px] font-black uppercase tracking-widest border-b border-white/5 pb-2.5">
                                                            {date && (
                                                                <>
                                                                    <span className="text-gray-500 shrink-0 font-bold">{date}</span>
                                                                    <span className="text-white/30">•</span>
                                                                </>
                                                            )}
                                                            <span className="text-amber-500 min-w-0 break-words">{info.EventName || 'Tour Match'}</span>
                                                        </div>

                                                        {/* Teams Grid */}
                                                        <div className="flex justify-between items-center gap-4">
                                                            <div className="flex-1 min-w-0 space-y-2">
                                                                {/* Team 1 */}
                                                                <div className={`p-2.5 rounded-xl border flex items-start justify-between gap-2 ${hasResult && team1Won ? 'bg-padel-green/[0.05] border-padel-green/30' : 'bg-white/[0.02] border-white/5'
                                                                    }`}>
                                                                    <div className="min-w-0 flex-1">
                                                                        <p className="text-[7px] font-black text-gray-500 uppercase tracking-widest mb-1">Team 1</p>
                                                                        <p className="text-xs font-bold text-white break-words leading-snug">
                                                                            {info.Challenger?.Name || 'TBD'}
                                                                            {info.Challenger1?.Name && ` & ${info.Challenger1.Name}`}
                                                                        </p>
                                                                    </div>
                                                                    {hasResult && team1Won && (
                                                                        <Trophy size={11} className="text-padel-green shrink-0 animate-pulse mt-3" />
                                                                    )}
                                                                </div>

                                                                {/* Team 2 */}
                                                                <div className={`p-2.5 rounded-xl border flex items-start justify-between gap-2 ${hasResult && team2Won ? 'bg-padel-green/[0.05] border-padel-green/30' : 'bg-white/[0.02] border-white/5'
                                                                    }`}>
                                                                    <div className="min-w-0 flex-1">
                                                                        <p className="text-[7px] font-black text-gray-500 uppercase tracking-widest mb-1">Team 2</p>
                                                                        <p className="text-xs font-bold text-gray-300 break-words leading-snug">
                                                                            {info.Challenged?.Name || 'TBD'}
                                                                            {info.Challenged1?.Name && ` & ${info.Challenged1.Name}`}
                                                                        </p>
                                                                    </div>
                                                                    {hasResult && team2Won && (
                                                                        <Trophy size={11} className="text-padel-green shrink-0 animate-pulse mt-3" />
                                                                    )}
                                                                </div>

                                                                {(info.Court || info.Location || info.Venue) && (
                                                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[9px] font-bold text-gray-400 pt-0.5">
                                                                        {(info.Location || info.Venue) && (
                                                                            <div className="flex items-center gap-1.5 min-w-0">
                                                                                <MapPin size={10} className="text-padel-green shrink-0" />
                                                                                <span className="break-words uppercase tracking-wider">{info.Location || info.Venue || 'Location TBD'}</span>
                                                                            </div>
                                                                        )}
                                                                        {info.Court && (
                                                                            <span className="text-[8px] font-black uppercase tracking-widest text-orange-500 bg-orange-500/10 border border-orange-500/25 px-2 py-0.5 rounded-lg shrink-0">
                                                                                {info.Court}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                )}
                                                            </div>

                                                            {/* Right Side Column: Scores & Badge */}
                                                            <div className="shrink-0 flex flex-col items-end justify-center min-w-[70px] border-l border-white/5 pl-4 gap-2">
                                                                {hasResult || isArchivedPast ? (
                                                                    <>
                                                                        {/* Set Scores */}
                                                                        <div className="flex items-center gap-1.5">
                                                                            {match.Score?.Score?.map((set, sIdx) => (
                                                                                <div key={sIdx} className="bg-white/[0.04] backdrop-blur-md px-1.5 py-1 rounded-lg text-[9px] font-black text-white border border-white/5 flex flex-col items-center min-w-[20px] leading-tight">
                                                                                    <span className={set.Score1 > set.Score2 ? 'text-padel-green' : 'text-white/60'}>{set.Score1}</span>
                                                                                    <div className="w-full h-[0.5px] bg-white/10 my-0.5" />
                                                                                    <span className={set.Score2 > set.Score1 ? 'text-padel-green' : 'text-white/60'}>{set.Score2}</span>
                                                                                </div>
                                                                            ))}
                                                                        </div>

                                                                        {/* Status Badge */}
                                                                        {(!isArchivedPast || typeof isWinner === 'boolean') && <span className={`px-2.5 py-0.5 rounded-full text-[7.5px] font-black uppercase tracking-widest shadow-md ${isWinner
                                                                            ? 'bg-padel-green text-black'
                                                                            : 'bg-red-500/10 text-red-500 border border-red-500/20'
                                                                            }`}>
                                                                            {isWinner ? 'Victory' : 'Defeat'}
                                                                        </span>}
                                                                    </>
                                                                ) : (
                                                                    <span className="px-2.5 py-1 rounded-full text-[8px] font-black uppercase tracking-widest bg-orange-500/10 text-orange-500 border border-orange-500/25">
                                                                        {profileFixtureStatusLabel(match)}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {fixtureHref && (
                                                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2 text-xs">
                                                                <span className="text-white/70">{[info.NativeDivisionName, info.NativeRoundLabel, info.Court].filter(Boolean).join(' · ')}</span>
                                                                <Link to={fixtureHref} className="font-bold text-padel-green underline">View fixture</Link>
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}

                                            {(() => {
                                                const isUpcoming = matchViewTab === 'upcoming';
                                                const totalItems = isUpcoming ? matchHistory.upcoming.length : matchHistory.history.length;
                                                const totalPages = isUpcoming ? totalUpcomingMatchPages : totalMatchPages;
                                                if (totalItems <= matchesPerPage) return null;
                                                return (
                                                    <div className="flex justify-between items-center mt-6 px-1">
                                                        <span className="text-gray-500 text-[9px] font-black uppercase tracking-widest">
                                                            Page {currentMatchPage} of {totalPages}
                                                        </span>
                                                        <div className="flex gap-2">
                                                            <button
                                                                onClick={() => setCurrentMatchPage(prev => Math.max(prev - 1, 1))}
                                                                disabled={currentMatchPage === 1}
                                                                className="px-3.5 py-1.5 bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl text-[9px] font-black uppercase tracking-widest text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 shadow-xl cursor-pointer"
                                                            >
                                                                Prev
                                                            </button>
                                                            <button
                                                                onClick={() => setCurrentMatchPage(prev => Math.min(prev + 1, totalPages))}
                                                                disabled={currentMatchPage === totalPages}
                                                                className="px-3.5 py-1.5 bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl text-[9px] font-black uppercase tracking-widest text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 shadow-xl cursor-pointer"
                                                            >
                                                                Next
                                                            </button>
                                                        </div>
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    ) : (
                                        <div className="text-center py-10 text-xs text-gray-500 font-black uppercase bg-slate-900/30 border border-white/5 rounded-2xl relative overflow-hidden">
                                            <Trophy className="w-8 h-8 text-gray-700 mx-auto mb-2" />
                                            {matchViewTab === 'upcoming' ? (matchHistory.upcomingUnavailable ? 'Schedule unavailable' : 'No upcoming matches listed') : 'No past matches listed'}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Rankings Tab Content */}
                            {activeTab === 'rankings' && (
                                <div className="space-y-4">
                                    <div className="flex justify-between items-center">
                                        <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-300">Rankings Points Breakdown</h4>
                                                        {rankingRefreshError && <p role="alert" className="text-xs text-amber-300">Some rankings could not refresh. Showing saved results.</p>}
                                    </div>

                                    {/* Scrollable organizational pills selection */}
                                    {player.rankings && player.rankings.length > 0 && (
                                        <div className="flex gap-1.5 overflow-x-auto no-scrollbar scrollbar-none pb-1 -mx-2 px-2">
                                            {liveRankings.map((r, i) => {
                                                const isSelected = selectedRankingForBreakdown === r
                                                    || (selectedRankingForBreakdown
                                                        && selectedRankingForBreakdown.org === r.org
                                                        && selectedRankingForBreakdown.age_group === r.age_group
                                                        && displayedBreakdown.match_type === r.match_type);
                                                return (
                                                    <button
                                                        key={i}
                                                        onClick={() => setSelectedRankingForBreakdown(r)}
                                                        className={`px-3 py-1.5 rounded-lg text-[8px] font-black uppercase tracking-widest transition-all whitespace-nowrap border shrink-0 cursor-pointer ${isSelected
                                                            ? 'bg-yellow-500 text-black border-yellow-500 font-extrabold shadow-lg shadow-yellow-500/10'
                                                            : 'bg-white/[0.02] border-white/10 text-white/70 hover:text-white'
                                                            }`}
                                                    >
                                                        {r.org || 'SAPA'} ({r.age_group || 'Open'})
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {selectedRankingForBreakdown ? (
                                        <div className="space-y-4">
                                            {isSapaRankingDate(displayedBreakdown.verifiedResultEdition) && <p className="text-xs text-gray-400">
                                                Verified results edition <time dateTime={displayedBreakdown.verifiedResultEdition}>{formatSapaRankingEditionDate(displayedBreakdown.verifiedResultEdition)}</time>
                                            </p>}
                                            {/* Standings Grid Cards */}
                                            <div className="grid grid-cols-3 gap-2">
                                                <div className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-3.5 text-center">
                                                    <p className="text-[7.5px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Standing</p>
                                                    <p className="text-lg font-black text-yellow-500">#{displayedBreakdown.rank}</p>
                                                </div>
                                                <div className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-3.5 text-center">
                                                    <p className="text-[7.5px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Points</p>
                                                    <p className="text-lg font-black text-white">{displayedBreakdown.points}</p>
                                                </div>
                                                <div className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-3.5 text-center flex flex-col justify-center">
                                                    <p className="text-[7.5px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Type</p>
                                                    <p className="text-[9px] font-extrabold text-gray-300 uppercase leading-none mt-1 truncate">{displayedBreakdown.match_type}</p>
                                                </div>
                                            </div>

                                            {/* Contributions List Table */}
                                            <div className="space-y-3">
                                                <h5 className="text-[9px] font-black uppercase tracking-[0.25em] text-gray-500 pl-1">Detailed Breakdown</h5>
                                                {displayedBreakdown.details && displayedBreakdown.details.length > 0 ? (
                                                    displayedBreakdown.details.map((item, idx) => (
                                                        <div key={idx} className="bg-slate-900/60 border border-white/10 rounded-2xl p-4 space-y-3 shadow-lg backdrop-blur-xl">
                                                            <div className="flex justify-between items-start gap-2">
                                                                <div className="min-w-0">
                                                                    <h5 className="font-extrabold text-xs text-white uppercase tracking-tight leading-tight">{item.name}</h5>
                                                                    {item.class && (
                                                                        <span className="inline-block mt-1 text-[7.5px] font-black uppercase tracking-wider text-yellow-500 bg-yellow-500/10 border border-yellow-500/20 px-2 py-0.5 rounded-full">
                                                                            {item.class}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className="text-right shrink-0">
                                                                    <span className="text-xs font-black text-yellow-500">+{item.points} PTS</span>
                                                                </div>
                                                            </div>
                                                            <div className="flex justify-between items-center text-[8px] text-gray-500 font-bold uppercase tracking-wider pt-2.5 border-t border-white/5">
                                                                <div>{item.date}</div>
                                                                <div className="flex gap-2">
                                                                    <span>Standing: {item.place}</span>
                                                                    <span>•</span>
                                                                    <span className="bg-white/5 border border-white/10 text-gray-400 px-1.5 py-0.5 rounded">{item.event_type}</span>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    ))
                                                ) : (
                                                    <div className="text-center py-8 text-xs text-gray-500 font-bold uppercase tracking-wider bg-slate-900/30 border border-white/5 rounded-2xl">
                                                        No detailed stand breakdown listed
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="text-center py-10 text-xs text-gray-500 font-black uppercase bg-slate-900/30 border border-white/5 rounded-2xl">
                                            No rankings details available
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Payments Tab Content */}
                            {activeTab === 'payments' && (
                                <div className="space-y-4">
                                    <div className="flex justify-between items-center">
                                        <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-300">Transaction History</h4>
                                    </div>
                                    {transactionsLoading ? (
                                        <div className="flex items-center justify-center py-12">
                                            <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                                        </div>
                                    ) : transactions.length > 0 ? (
                                        <div className="space-y-3">
                                            {currentTransactionsList.map((t, idx) => (
                                                <div key={`${t.kind}-${t.refundId || t.paymentId || t.id}-${idx}`} className={`bg-slate-900/60 border rounded-2xl p-4 flex items-center justify-between shadow-lg backdrop-blur-xl ${t.kind === 'refund' ? 'border-orange-500/20' : 'border-white/10'}`}>
                                                    <div className="min-w-0 space-y-1">
                                                        <span className={`px-2 py-0.5 rounded text-[8px] font-black uppercase tracking-wider inline-block ${
                                                            t.kind === 'refund'
                                                                ? 'bg-orange-500/10 border border-orange-500/20 text-orange-400'
                                                                : t.status?.toLowerCase() === 'success'
                                                                    ? 'bg-blue-500/10 border border-blue-500/20 text-blue-400'
                                                                    : t.status?.toLowerCase() === 'refunded'
                                                                        ? 'bg-orange-500/10 border border-orange-500/20 text-orange-400'
                                                                        : 'bg-red-500/10 border border-red-500/20 text-red-400'
                                                        }`}>
                                                            {t.status}
                                                        </span>
                                                        <h5 className="font-extrabold text-xs text-white uppercase tracking-tight truncate leading-tight mt-1">
                                                            {t.kind === 'refund' ? (t.reason || 'Refund') : (t.event_name || 'License Fee')}
                                                        </h5>
                                                        <span className="text-[8px] text-gray-500 font-bold uppercase block">{t.date}</span>
                                                        {t.kind === 'refund' && t.relatedReference && (
                                                            <span className="text-[7px] text-gray-600 font-mono block truncate">Ref: {t.relatedReference}</span>
                                                        )}
                                                        {t.kind === 'payment' && t.refundedTotal > 0 && t.status?.toLowerCase() !== 'refunded' && (
                                                            <span className="text-[7px] text-orange-400 font-bold uppercase block">
                                                                Partial refund {formatTransactionAmount(t.refundedTotal)}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-right shrink-0">
                                                        <span className={`text-xs font-black ${
                                                            t.kind === 'refund'
                                                                ? 'text-orange-400'
                                                                : t.status?.toLowerCase() === 'success'
                                                                    ? 'text-blue-400'
                                                                    : 'text-gray-500 line-through'
                                                        }`}>{t.amount}</span>
                                                        <span className="text-[7.5px] text-gray-500 font-semibold block uppercase tracking-widest mt-1">
                                                            {t.kind === 'refund' ? 'refund' : t.payment_type?.replace(/_/g, ' ')}
                                                        </span>
                                                    </div>
                                                </div>
                                            ))}
                                            {transactions.length > transactionsPerPage && (
                                                <div className="flex justify-between items-center mt-6 px-1">
                                                    <span className="text-gray-500 text-[9px] font-black uppercase tracking-widest">
                                                        Page {currentTransactionPage} of {totalTransactionPages}
                                                    </span>
                                                    <div className="flex gap-2">
                                                        <button
                                                            onClick={() => setCurrentTransactionPage(prev => Math.max(prev - 1, 1))}
                                                            disabled={currentTransactionPage === 1}
                                                            className="px-3.5 py-1.5 bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl text-[9px] font-black uppercase tracking-widest text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 shadow-xl cursor-pointer"
                                                        >
                                                            Prev
                                                        </button>
                                                        <button
                                                            onClick={() => setCurrentTransactionPage(prev => Math.min(prev + 1, totalTransactionPages))}
                                                            disabled={currentTransactionPage === totalTransactionPages}
                                                            className="px-3.5 py-1.5 bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl text-[9px] font-black uppercase tracking-widest text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 shadow-xl cursor-pointer"
                                                        >
                                                            Next
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    ) : (
                                        <div className="text-center py-10 text-xs text-gray-500 font-black uppercase bg-slate-900/30 border border-white/5 rounded-2xl">
                                            No transactions found
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* My Club Tab Content (mobile) */}
                            {activeTab === 'club' && hasMyClub && renderMyClubContent()}

                            {/* My Organisation Tab Content (mobile) */}
                            {activeTab === 'organisation' && hasMyOrganisation && renderMyOrganisationContent()}

                            {/* Coach Profile Tab Content (mobile) */}
                            {activeTab === 'coach' && coachApplication && (
                                <div className="space-y-3">
                                    <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-300">Coach Profile</h4>
                                    <CoachProfileModal
                                        app={coachApplication}
                                        embedded
                                        canEdit
                                        onUpdate={(updatedApp) => setCoachApplication(updatedApp)}
                                    />
                                </div>
                            )}

                            {/* Profile Tab Content */}
                            {activeTab === 'profile' && (
                                <div className="space-y-4">
                                    <div className="flex justify-between items-center">
                                        <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-500">Player Profile Details</h4>
                                        {!isMobileEditingProfile && (
                                            <button
                                                onClick={() => setIsMobileEditingProfile(true)}
                                                className="bg-[#CCFF00]/10 border border-[#CCFF00]/30 text-[#CCFF00] hover:bg-[#CCFF00]/20 px-3 py-1.5 rounded-xl text-[8.5px] font-black uppercase tracking-wider transition-all flex items-center gap-1 cursor-pointer"
                                            >
                                                <Edit3 size={10} />
                                                <span>Edit</span>
                                            </button>
                                        )}
                                    </div>

                                    {!isMobileEditingProfile ? (
                                        <div className="space-y-4">
                                            {/* Stats / Info Grid */}
                                            <div className="grid grid-cols-2 gap-3">
                                                {/* Contact Number */}
                                                <div className="bg-[#0a0a0a]/70 border border-white/10 rounded-2xl p-3.5 flex flex-col justify-between min-h-[75px] shadow-lg backdrop-blur-xl">
                                                    <span className="text-[7.5px] font-black text-padel-green uppercase tracking-widest flex items-center gap-1">
                                                        <Phone size={9} />
                                                        Contact
                                                    </span>
                                                    <p className="text-[11px] font-black text-white truncate mt-1">
                                                        {player.contact_number || 'Not Set'}
                                                    </p>
                                                </div>

                                                {/* Age */}
                                                <div className="bg-[#0a0a0a]/70 border border-white/10 rounded-2xl p-3.5 flex flex-col justify-between min-h-[75px] shadow-lg backdrop-blur-xl">
                                                    <span className="text-[7.5px] font-black text-padel-green uppercase tracking-widest flex items-center gap-1">
                                                        <CalendarIcon size={9} />
                                                        Age
                                                    </span>
                                                    <p className="text-[11px] font-black text-white truncate mt-1">
                                                        {profileAge == null ? 'Add date of birth' : `${profileAge} Years`}
                                                    </p>
                                                </div>

                                                {/* Home Club */}
                                                <div className="bg-[#0a0a0a]/70 border border-white/10 rounded-2xl p-3.5 flex flex-col justify-between min-h-[75px] shadow-lg backdrop-blur-xl">
                                                    <span className="text-[7.5px] font-black text-padel-green uppercase tracking-widest flex items-center gap-1">
                                                        <Trophy size={9} />
                                                        Home Club
                                                    </span>
                                                    <p className="text-[11px] font-black text-white truncate mt-1">
                                                        {player.home_club || 'Not Set'}
                                                    </p>
                                                </div>

                                                <PlayerPreferenceDetails player={player} compact />
                                                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5"><p className="text-[10px] font-bold uppercase tracking-widest text-padel-green">Playtomic level</p><p className="mt-1 text-xs font-semibold text-white">{profileDetails?.playtomic_level == null ? 'Not set' : `${Number(profileDetails.playtomic_level).toFixed(2)} · player submitted`}</p></div>

                                                {/* Racket Brand */}
                                                <div className="bg-[#0a0a0a]/70 border border-white/10 rounded-2xl p-3.5 flex flex-col justify-between min-h-[75px] shadow-lg backdrop-blur-xl">
                                                    <span className="text-[7.5px] font-black text-padel-green uppercase tracking-widest flex items-center gap-1">
                                                        <ShieldCheck size={9} />
                                                        Racket
                                                    </span>
                                                    <p className="text-[11px] font-black text-white truncate mt-1">
                                                        {player.racket_brand || 'Not Set'}
                                                    </p>
                                                </div>

                                                {/* Region */}
                                                <div className="bg-[#0a0a0a]/70 border border-white/10 rounded-2xl p-3.5 flex flex-col justify-between min-h-[75px] shadow-lg backdrop-blur-xl">
                                                    <span className="text-[7.5px] font-black text-padel-green uppercase tracking-widest flex items-center gap-1">
                                                        <MapPin size={9} />
                                                        Region
                                                    </span>
                                                    <p className="text-[11px] font-black text-white truncate mt-1">
                                                        {player.region || 'Not Set'}
                                                    </p>
                                                </div>

                                                {/* Category */}
                                                <div className="bg-[#0a0a0a]/70 border border-white/10 rounded-2xl p-3.5 flex flex-col justify-between min-h-[75px] shadow-lg backdrop-blur-xl">
                                                    <span className="text-[7.5px] font-black text-padel-green uppercase tracking-widest flex items-center gap-1">
                                                        <Briefcase size={9} />
                                                        Division
                                                    </span>
                                                    <p className="text-[11px] font-black text-white truncate mt-1">
                                                        {player.category || 'Not Set'}
                                                    </p>
                                                </div>
                                            </div>

                                            {/* Biography Block */}
                                            <div className="bg-[#0a0a0a]/70 border border-white/10 rounded-3xl p-4 shadow-lg backdrop-blur-xl space-y-2">
                                                <span className="text-[7.5px] font-black text-padel-green uppercase tracking-[0.2em] block">Player Biography</span>
                                                <p className="text-[10px] text-gray-300 font-medium leading-relaxed">
                                                    {player.bio || "No biography added yet. Update your profile to tell us about your padel journey!"}
                                                </p>
                                            </div>

                                            {/* Instagram Handle */}
                                            {player.instagram_link && (
                                                <a
                                                    href={player.instagram_link.startsWith('http') ? player.instagram_link : `https://instagram.com/${player.instagram_link.replace('@', '')}`}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="bg-[#0a0a0a]/70 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between shadow-lg backdrop-blur-xl hover:bg-white/[0.02] transition-all cursor-pointer"
                                                >
                                                    <div className="flex items-center gap-2.5">
                                                        <Instagram size={14} className="text-[#CCFF00]" />
                                                        <span className="text-[10px] font-bold text-gray-300">Instagram Handle</span>
                                                    </div>
                                                    <span className="text-[9.5px] font-extrabold text-padel-green uppercase tracking-wider flex items-center gap-1">
                                                        {player.instagram_link.startsWith('@') ? player.instagram_link : `@${player.instagram_link.split('/').pop().replace('@', '')}`}
                                                        <ExternalLink size={9} />
                                                    </span>
                                                </a>
                                            )}

                                            {/* Sponsors Block */}
                                            <div className="bg-[#0a0a0a]/70 border border-white/10 rounded-3xl p-4 shadow-lg backdrop-blur-xl space-y-3">
                                                <span className="text-[7.5px] font-black text-padel-green uppercase tracking-[0.2em] block">Sponsors & Partners</span>
                                                {player.sponsors ? (
                                                    <div className="flex flex-wrap gap-1.5">
                                                        {(() => {
                                                            try {
                                                                const parsed = JSON.parse(player.sponsors);
                                                                if (Array.isArray(parsed) && parsed.length > 0) {
                                                                    return parsed.map((sponsor, sIdx) => (
                                                                        <span
                                                                            key={sIdx}
                                                                            className="bg-[#CCFF00]/10 border border-[#CCFF00]/25 text-[#CCFF00] px-2 py-0.5 rounded-lg text-[8px] font-black uppercase tracking-wider"
                                                                        >
                                                                            {sponsor}
                                                                        </span>
                                                                    ));
                                                                }
                                                            } catch {
                                                                // fall back to string display
                                                            }
                                                            return (
                                                                <span className="bg-[#CCFF00]/10 border border-[#CCFF00]/25 text-[#CCFF00] px-2 py-0.5 rounded-lg text-[8px] font-black uppercase tracking-wider">
                                                                    {player.sponsors}
                                                                </span>
                                                            );
                                                        })()}
                                                    </div>
                                                ) : (
                                                    <p className="text-[9.5px] text-gray-500 font-bold uppercase tracking-wider">No active sponsors listed</p>
                                                )}
                                            </div>

                                            {/* Edit Button at bottom */}
                                            <button
                                                onClick={() => setIsMobileEditingProfile(true)}
                                                className="w-full bg-[#CCFF00] text-black py-3.5 rounded-xl font-black uppercase tracking-widest text-[10px] hover:bg-white active:scale-[0.98] transition-all shadow-md shadow-[#CCFF00]/10 flex items-center justify-center gap-2 cursor-pointer mt-2"
                                            >
                                                <Edit3 size={12} />
                                                <span>Edit Profile Details</span>
                                            </button>
                                        </div>
                                    ) : (
                                        <form onSubmit={(e) => {
                                            handleSave(e);
                                            setIsMobileEditingProfile(false);
                                        }} className="space-y-4 bg-slate-900/60 border border-white/10 rounded-3xl p-5 shadow-lg backdrop-blur-xl">
                                            {/* Inline feedback alert */}
                                            <AnimatePresence>
                                                {message && (
                                                    <motion.div
                                                        initial={{ opacity: 0, y: -10 }}
                                                        animate={{ opacity: 1, y: 0 }}
                                                        exit={{ opacity: 0, y: -10 }}
                                                        className={`flex items-center gap-2 px-4 py-3 rounded-xl shadow-md ${message.type === 'error' ? 'bg-red-500/90 text-white' : 'bg-[#CCFF00] text-black font-black'
                                                            } text-[10px] uppercase tracking-widest font-bold`}
                                                    >
                                                        {message.type === 'error' ? <AlertCircle size={13} /> : <CheckCircle size={13} />}
                                                        {message.text}
                                                    </motion.div>
                                                )}
                                            </AnimatePresence>

                                            {/* Contact Number */}
                                            <div className="space-y-1">
                                                <label className="text-[8.5px] font-black uppercase tracking-wider text-padel-green ml-1">Contact Number</label>
                                                <div className="relative">
                                                    <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-3.5 h-3.5" />
                                                    <input
                                                        type="tel"
                                                        value={formData.contact_number}
                                                        onChange={(e) => setFormData({ ...formData, contact_number: e.target.value })}
                                                        className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl pl-11 pr-4 py-2.5 text-xs text-white focus:outline-none focus:border-padel-green/50 transition-all font-bold placeholder:text-gray-700"
                                                        placeholder="Phone Number"
                                                    />
                                                </div>
                                            </div>

                                            {/* Age */}
                                            <BirthDateField value={formData.date_of_birth} onChange={date_of_birth => setFormData(previous => ({ ...previous, date_of_birth }))} />

                                            {/* Home Club */}
                                            <div className="space-y-1">
                                                <label className="text-[8.5px] font-black uppercase tracking-wider text-padel-green ml-1">Home Club</label>
                                                <SearchableSelect
                                                    options={[...clubs.map(club => ({ label: club.name, value: club.id })), { label: "Other (Type your own)", value: "Other" }]}
                                                    value={formData.club_id}
                                                    onChange={(e) => setFormData({ ...formData, club_id: e.target.value, home_club: e.target.value !== 'Other' ? clubs.find(c => c.id === e.target.value)?.name || '' : formData.home_club })}
                                                    placeholder="Select Home Club"
                                                    icon={Trophy}
                                                />
                                                {formData.club_id === 'Other' && (
                                                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="mt-2">
                                                        <input
                                                            type="text"
                                                            placeholder="Please specify your club name"
                                                            value={formData.custom_club}
                                                            onChange={(e) => setFormData({ ...formData, custom_club: e.target.value })}
                                                            className="w-full bg-black/50 border border-white/10 rounded-xl py-3 px-4 text-white focus:outline-none focus:border-padel-green transition-all text-xs"
                                                            required
                                                        />
                                                    </motion.div>
                                                )}
                                            </div>

                                            <PlayerPreferenceFields value={formData} onChange={setFormData} compact />
                                            {detailsError && <p role="alert" className="text-sm text-red-300">{detailsError} <button type="button" onClick={() => setDetailsRetry(value => value + 1)} className="underline">Retry</button></p>}
                                            <PlayerProfileDetailsFields playerId={player?.id} value={formData} onChange={setFormData} disabled={!detailsReady || saving} onBusyChange={setProofUploading} />

                                            {/* Racket Brand */}
                                            <div className="space-y-1">
                                                <label className="text-[8.5px] font-black uppercase tracking-wider text-padel-green ml-1">Racket Brand</label>
                                                <div className="relative space-y-2">
                                                    <div className="relative">
                                                        <select
                                                            value={['Adidas', 'Babolat', 'Bull Padel', 'Nox', 'Varlion', 'Oxdog', 'Wilson', 'Head', 'Siux'].includes(formData.racket_brand) ? formData.racket_brand : (formData.racket_brand ? 'Other' : '')}
                                                            onChange={(e) => {
                                                                const val = e.target.value;
                                                                if (val === 'Other') {
                                                                    setFormData({ ...formData, racket_brand: 'Other' });
                                                                } else {
                                                                    setFormData({ ...formData, racket_brand: val });
                                                                }
                                                            }}
                                                            className="w-full bg-white/[0.03] border border-white/10 rounded-xl pl-4 pr-10 py-2.5 text-xs text-white focus:outline-none focus:border-padel-green/50 transition-all font-bold appearance-none cursor-pointer"
                                                        >
                                                            <option value="" disabled className="bg-[#0a0a0a] text-white">Select Brand</option>
                                                            <option value="Adidas" className="bg-[#0a0a0a] text-white">Adidas</option>
                                                            <option value="Babolat" className="bg-[#0a0a0a] text-white">Babolat</option>
                                                            <option value="Bull Padel" className="bg-[#0a0a0a] text-white">Bull Padel</option>
                                                            <option value="Nox" className="bg-[#0a0a0a] text-white">Nox</option>
                                                            <option value="Varlion" className="bg-[#0a0a0a] text-white">Varlion</option>
                                                            <option value="Oxdog" className="bg-[#0a0a0a] text-white">Oxdog</option>
                                                            <option value="Wilson" className="bg-[#0a0a0a] text-white">Wilson</option>
                                                            <option value="Head" className="bg-[#0a0a0a] text-white">Head</option>
                                                            <option value="Siux" className="bg-[#0a0a0a] text-white">Siux</option>
                                                            <option value="Other" className="bg-[#0a0a0a] text-white">Other</option>
                                                        </select>
                                                        <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 text-padel-green/75 pointer-events-none w-3.5 h-3.5" />
                                                    </div>

                                                    {(formData.racket_brand === 'Other' || (!['Adidas', 'Babolat', 'Bull Padel', 'Nox', 'Varlion', 'Oxdog', 'Wilson', 'Head', 'Siux', ''].includes(formData.racket_brand))) && (
                                                        <input
                                                            type="text"
                                                            value={formData.racket_brand === 'Other' ? '' : formData.racket_brand}
                                                            onChange={(e) => setFormData({ ...formData, racket_brand: e.target.value })}
                                                            placeholder="Specify your brand"
                                                            className="w-full bg-white/[0.03] border border-white/10 rounded-xl px-4 py-2 text-xs text-white focus:outline-none focus:border-padel-green/50 transition-all font-bold placeholder:text-gray-700"
                                                            required
                                                        />
                                                    )}
                                                </div>
                                            </div>

                                            {/* Region */}
                                            <div className="space-y-1">
                                                <label className="text-[8.5px] font-black uppercase tracking-wider text-padel-green ml-1">Region</label>
                                                <div className="relative">
                                                    <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-3.5 h-3.5" />
                                                    <select
                                                        value={formData.region}
                                                        onChange={(e) => setFormData({ ...formData, region: e.target.value })}
                                                        className="w-full bg-white/[0.03] border border-white/10 rounded-xl pl-11 pr-10 py-2.5 text-xs text-white focus:outline-none focus:border-padel-green/50 transition-all font-bold appearance-none cursor-pointer"
                                                    >
                                                        <option value="" disabled className="bg-[#0a0a0a] text-white">Select Region</option>
                                                        <option value="Eastern Cape" className="bg-[#0a0a0a] text-white">Eastern Cape</option>
                                                        <option value="Free State" className="bg-[#0a0a0a] text-white">Free State</option>
                                                        <option value="Gauteng" className="bg-[#0a0a0a] text-white">Gauteng</option>
                                                        <option value="KwaZulu-Natal" className="bg-[#0a0a0a] text-white">KwaZulu-Natal</option>
                                                        <option value="Limpopo" className="bg-[#0a0a0a] text-white">Limpopo</option>
                                                        <option value="Mpumalanga" className="bg-[#0a0a0a] text-white">Mpumalanga</option>
                                                        <option value="Northern Cape" className="bg-[#0a0a0a] text-white">Northern Cape</option>
                                                        <option value="North West" className="bg-[#0a0a0a] text-white">North West</option>
                                                        <option value="Western Cape" className="bg-[#0a0a0a] text-white">Western Cape</option>
                                                    </select>
                                                    <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 text-padel-green/75 pointer-events-none w-3.5 h-3.5" />
                                                </div>
                                            </div>

                                            {/* Instagram Link / Handle */}
                                            <div className="space-y-1">
                                                <label className="text-[8.5px] font-black uppercase tracking-wider text-padel-green ml-1">Instagram Link / Handle</label>
                                                <div className="relative">
                                                    <Instagram className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-3.5 h-3.5" />
                                                    <input
                                                        type="text"
                                                        value={formData.instagram_link}
                                                        onChange={(e) => setFormData({ ...formData, instagram_link: e.target.value })}
                                                        className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl pl-11 pr-4 py-2.5 text-xs text-white focus:outline-none focus:border-padel-green/50 transition-all font-bold placeholder:text-gray-700"
                                                        placeholder="@username or full URL"
                                                    />
                                                </div>
                                            </div>

                                            {/* Bio */}
                                            <div className="space-y-1">
                                                <label className="text-[8.5px] font-black uppercase tracking-wider text-padel-green ml-1">Biography</label>
                                                <div className="relative">
                                                    <textarea
                                                        value={formData.bio}
                                                        onChange={(e) => setFormData({ ...formData, bio: e.target.value })}
                                                        className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl px-4 py-2.5 text-xs text-white focus:outline-none focus:border-padel-green/50 transition-all font-bold placeholder:text-gray-700 min-h-[70px]"
                                                        placeholder="Tell us about your padel journey..."
                                                    />
                                                </div>
                                            </div>

                                            {/* Save Button */}
                                            <button
                                                type="submit"
                                                disabled={saving}
                                                className="w-full mt-2 bg-[#CCFF00] text-black py-3.5 rounded-xl font-black uppercase tracking-widest text-[10px] hover:bg-white hover:scale-[1.01] active:scale-[0.98] transition-all shadow-md shadow-[#CCFF00]/10 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                                            >
                                                {saving ? (
                                                    <>
                                                        <div className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                                                        <span>Saving...</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <Save size={12} />
                                                        <span>Save Changes</span>
                                                    </>
                                                )}
                                            </button>
                                        </form>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Career Overview Card (Mobile) - Positioned below tab contents */}
                        <div
                            onClick={() => setIsCareerAccordionOpen(!isCareerAccordionOpen)}
                            className="bg-[#0a0a0a]/70 backdrop-blur-2xl border border-white/10 rounded-3xl p-5 shadow-2xl space-y-4 cursor-pointer"
                        >
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="p-2 rounded-xl bg-padel-green/10 border border-padel-green/20 text-padel-green flex items-center justify-center shrink-0">
                                        <Trophy size={16} />
                                    </div>
                                    <h4 className="font-black text-white uppercase tracking-wider text-xs">
                                        Career Overview
                                    </h4>
                                </div>
                                <ChevronDown className={`text-padel-green transition-transform duration-300 ${isCareerAccordionOpen ? 'rotate-180' : ''}`} size={16} />
                            </div>

                            <AnimatePresence mode="wait">
                                {isCareerAccordionOpen && (
                                    <motion.div
                                        initial={{ height: 0, opacity: 0 }}
                                        animate={{ height: "auto", opacity: 1 }}
                                        exit={{ height: 0, opacity: 0 }}
                                        className="overflow-hidden space-y-4 pt-1"
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        {player.skill_rating && (
                                            <div className="bg-padel-green/10 border border-padel-green/20 rounded-2xl p-4 flex items-center gap-4">
                                                <div className="min-w-[4.5rem] px-3 h-14 bg-padel-green text-black rounded-xl flex flex-col items-center justify-center">
                                                    <span className="text-[8px] font-black uppercase">Skill</span>
                                                    <span className="text-xl font-black">{player.skill_rating}</span>
                                                </div>
                                                <div className="flex-1">
                                                    <p className="text-[10px] font-black text-padel-green uppercase tracking-widest">Rankedin Rating</p>
                                                    <div className="h-1.5 w-full bg-white/5 rounded-full mt-1 overflow-hidden">
                                                        <div
                                                            className="h-full bg-padel-green transition-all duration-1000"
                                                            style={{ width: `${Math.min(player.skill_rating * 3.33, 100)}%` }}
                                                        />
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {player.rankings && Array.isArray(player.rankings) && player.rankings.length > 0 && (
                                            <div className="bg-white/5 rounded-2xl p-4 border border-white/5 space-y-4">
                                                <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest">Organizational Rankings</p>
                                                <div className="space-y-2">
                                                    {liveRankings.map((r, i) => {
                                                        const rankingKey = `${r.org || ''}|${r.age_group || ''}|${r.match_type || ''}|${r.rank || ''}|${r.points || ''}`;
                                                        const preferredKey = player.preferred_ranking || '';
                                                        const preferredMatches = preferredKey && preferredKey === `${r.org || ''}|${r.age_group || ''}|${r.match_type || ''}`;
                                                        // Only one card can be preferred — if keys collide (bad/empty org data), first match wins
                                                        const firstPreferredIdx = (player.rankings || []).findIndex(
                                                            (x) => preferredKey && preferredKey === `${x.org || ''}|${x.age_group || ''}|${x.match_type || ''}`
                                                        );
                                                        const isPreferred = preferredMatches
                                                            ? i === firstPreferredIdx
                                                            : (i === 0 && !player.preferred_ranking);
                                                        const isBroll = r.org?.toLowerCase().includes('broll');

                                                        return (
                                                            <div
                                                                key={i}
                                                                onClick={() => handleSelectRanking(r)}
                                                                className={`group/rank relative p-3 rounded-xl border transition-all cursor-pointer ${isPreferred ? 'bg-padel-green/10 border-padel-green/30' : 'bg-black/20 border-white/5 hover:border-white/20'}`}
                                                            >
                                                                <div className="flex justify-between items-start gap-2">
                                                                    <div className="min-w-0">
                                                                        <p className={`text-[8px] font-black uppercase tracking-widest ${isBroll ? 'text-red-500' : 'text-padel-green'}`}>
                                                                            {r.org || 'SAPA RANKING'}
                                                                        </p>
                                                                        <p className="text-xs font-bold text-white truncate uppercase tracking-tight">{r.age_group || r.division || 'Open'}</p>
                                                                        <p className="text-[8px] text-gray-500 font-bold uppercase">{r.match_type}</p>
                                                                    </div>
                                                                    <div className="text-right shrink-0">
                                                                        <div className="flex items-baseline justify-end gap-0.5">
                                                                            <span className="text-[8px] font-black text-padel-green">#</span>
                                                                            <span className="text-sm font-black text-white">{r.rank}</span>
                                                                        </div>
                                                                        <p className="text-[8px] font-black text-gray-500 uppercase tracking-widest">{r.points} PTS</p>
                                                                    </div>
                                                                </div>
                                                                <div className="mt-2 flex justify-end">
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            setSelectedRankingForBreakdown(r);
                                                                            setActiveTab('rankings');
                                                                        }}
                                                                        className="text-[8px] font-black text-padel-green hover:text-white uppercase tracking-widest transition-colors flex items-center gap-0.5"
                                                                    >
                                                                        Show Details →
                                                                    </button>
                                                                </div>
                                                                {isPreferred && (
                                                                    <div className="absolute -top-1 -right-1">
                                                                        <div className="bg-padel-green text-black rounded-full p-0.5 shadow-lg">
                                                                            <CheckCircle2 size={10} />
                                                                        </div>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                                <p className="text-[8px] text-gray-600 font-bold uppercase tracking-widest text-center">Click a ranking to set as primary</p>
                                            </div>
                                        )}

                                        {player.match_form && (
                                            <div className="bg-white/5 rounded-2xl p-4 border border-white/5">
                                                <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-2">Recent Form</p>
                                                <div className="flex gap-1.5">
                                                    {player.match_form.split(/\s+/).filter(Boolean).map((f, i) => (
                                                        <div key={i} className={`w-6 h-6 rounded-md flex items-center justify-center text-[10px] font-black ${f === 'W' ? 'bg-padel-green text-black' : 'bg-red-500 text-white'}`}>
                                                            {f}
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        <div className="bg-white/5 rounded-2xl p-4 border border-white/5">
                                            <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1">Current Points</p>
                                            <p className="text-3xl font-black text-white">{player.points}</p>
                                        </div>

                                        <div className="bg-white/5 rounded-2xl p-4 border border-white/5">
                                            <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1">Division</p>
                                            <p className="text-xl font-bold text-padel-green uppercase">{player.category || 'Unassigned'}</p>
                                        </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>

                        {/* Player Photo Gallery Row (Mobile) - Positioned below tab contents */}
                        <div className="bg-[#0a0a0a]/70 backdrop-blur-2xl border border-white/10 rounded-3xl p-5 shadow-2xl space-y-3">
                            <div className="flex justify-between items-center">
                                <div className="flex items-center gap-2">
                                    <h4 className="text-[10px] font-black uppercase tracking-[0.25em] text-padel-green flex items-center gap-1.5">
                                        <PhotoIcon size={12} className="text-padel-green" />
                                        Player Gallery
                                    </h4>
                                    <span className="bg-white/5 border border-white/10 text-white/50 px-2 py-0.5 rounded-full text-[8px] font-bold">
                                        {(formData.additional_images || []).length} / {MAX_PLAYER_GALLERY_PHOTOS}
                                    </span>
                                </div>
                                {uploadingGalleryImage && (
                                    <span className="text-[9px] font-bold text-padel-green animate-pulse">
                                        Uploading...
                                    </span>
                                )}
                            </div>

                            <div className="flex overflow-x-auto no-scrollbar flex-nowrap gap-3 pb-1">
                                {/* Existing gallery images */}
                                {(formData.additional_images || []).map((imgUrl, index) => (
                                    <div
                                        key={index}
                                        onClick={() => setActiveLightboxImg(imgUrl)}
                                        className="w-18 h-18 shrink-0 rounded-2xl border border-white/10 overflow-hidden relative group cursor-pointer bg-[#0a0a0a] transition-all hover:border-padel-green/50"
                                    >
                                        <img src={imgUrl} alt={`Gallery ${index + 1}`} className="w-full h-full object-cover" />
                                        <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                            <span className="text-[7.5px] font-black uppercase tracking-wider text-white bg-black/60 px-1.5 py-0.5 rounded">View</span>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleDeleteGalleryImage(index);
                                            }}
                                            className="absolute top-1 right-1 p-1 rounded-full bg-red-500/80 hover:bg-red-600 text-white transition-all shadow-lg hover:scale-110 active:scale-90"
                                        >
                                            <X size={8} />
                                        </button>
                                    </div>
                                ))}

                                {/* Upload slot card */}
                                {(formData.additional_images || []).length < MAX_PLAYER_GALLERY_PHOTOS && (
                                    <div
                                        onClick={() => document.getElementById('galleryImageUploadMobile').click()}
                                        className="w-18 h-18 shrink-0 rounded-2xl border border-dashed border-white/20 hover:border-padel-green bg-white/5 flex flex-col items-center justify-center cursor-pointer transition-all gap-0.5 group"
                                    >
                                        {uploadingGalleryImage ? (
                                            <div className="w-4 h-4 border-2 border-padel-green border-t-transparent rounded-full animate-spin" />
                                        ) : (
                                            <>
                                                <PhotoIcon className="w-4 h-4 text-white/40 group-hover:text-padel-green transition-colors" />
                                                <span className="text-[7px] font-black uppercase tracking-widest text-white/40 group-hover:text-white transition-colors text-center">
                                                    Upload
                                                </span>
                                            </>
                                        )}
                                    </div>
                                )}
                            </div>

                            <input
                                type="file"
                                id="galleryImageUploadMobile"
                                accept="image/*"
                                multiple
                                onChange={handleGalleryImageUpload}
                                disabled={uploadingGalleryImage}
                                className="hidden"
                            />
                        </div>
                    </div>
                </div>

                {/* Hero Section */}
                <div className="hidden lg:block relative h-[30vh] md:h-[40vh] min-h-[360px] md:min-h-[400px] overflow-hidden pt-24 md:pt-28">
                    <div className="absolute inset-0">
                        <img
                            src={heroBg}
                            className="w-full h-full object-cover opacity-60 scale-105"
                            alt=""
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent" />
                    </div>

                    <div className="container mx-auto px-6 h-full flex flex-col justify-end pb-6 lg:pb-16 relative z-10">
                        <div className="w-full py-6 md:py-10 border-b border-white/10 flex flex-col md:flex-row items-center gap-6 md:gap-10 relative">
                            {/* Ambient Light Backglow */}
                            <div className="absolute top-1/2 left-1/4 -translate-y-1/2 w-96 h-32 rounded-full bg-gradient-to-r from-padel-green/5 via-white/[0.01] to-transparent blur-[70px] pointer-events-none" />

                            {/* Elegant Circular Avatar Left Column */}
                            <div className="relative group shrink-0">
                                <div
                                    onClick={() => document.getElementById('imageUpload').click()}
                                    className="w-32 h-32 md:w-40 md:h-40 rounded-full bg-neutral-900 border border-white/10 p-1 shadow-xl overflow-hidden cursor-pointer relative transition-transform duration-300 hover:scale-105"
                                >
                                    <div className="w-full h-full rounded-full overflow-hidden border border-white/20 relative">
                                        {formData.image_url ? (
                                            <img src={formData.image_url} alt="Profile" className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" />
                                        ) : (
                                            <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-neutral-800 to-neutral-950">
                                                <User className="w-12 h-12 md:w-18 md:h-18 text-white/20" />
                                            </div>
                                        )}
                                    </div>
                                    <div className="absolute inset-0 rounded-full bg-black/70 opacity-0 group-hover:opacity-100 transition-all duration-300 flex flex-col items-center justify-center backdrop-blur-sm z-10">
                                        <PhotoIcon className="w-5 h-5 text-padel-green mb-1" />
                                        <span className="text-[8px] font-black uppercase tracking-widest text-white">Upload</span>
                                    </div>
                                    {uploadingImage && (
                                        <div className="absolute inset-0 rounded-full bg-black/80 flex items-center justify-center z-20">
                                            <div className="w-6 h-6 border-2 border-padel-green border-t-transparent rounded-full animate-spin" />
                                        </div>
                                    )}
                                </div>
                                <input
                                    type="file"
                                    id="imageUpload"
                                    accept="image/*"
                                    onChange={handleImageUpload}
                                    disabled={uploadingImage}
                                    className="hidden"
                                />

                                <button
                                    onClick={() => setIsEditProfileModalOpen(true)}
                                    className="absolute bottom-1 right-1 bg-white text-black hover:bg-padel-green p-2 rounded-full border border-black shadow-lg transition-all duration-300 hover:scale-110 active:scale-95 cursor-pointer flex items-center justify-center z-10"
                                    title="Edit Profile"
                                >
                                    <Edit3 size={12} className="md:w-3.5 md:h-3.5" />
                                </button>
                            </div>

                            {/* Content Right Column - Horizontal Flow */}
                            <div className="flex-1 min-w-0 text-center md:text-left relative z-10">
                                <motion.div
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ duration: 0.3 }}
                                    className="space-y-3"
                                >
                                    <div className="flex items-center justify-center md:justify-start gap-2">
                                        {player.license_type && (
                                            <span className={`text-[9px] font-black uppercase tracking-[0.2em] px-2.5 py-1 rounded-full border flex items-center gap-1.5 ${player.license_type === 'full'
                                                ? 'bg-padel-green/10 border-padel-green/30 text-padel-green'
                                                : player.license_type === 'temporary'
                                                    ? 'bg-blue-500/10 border-blue-500/30 text-blue-400'
                                                    : 'bg-white/5 border-white/10 text-gray-400'
                                                }`}>
                                                {player.license_type === 'full' && (
                                                    <span className="w-1.5 h-1.5 rounded-full bg-padel-green animate-pulse"></span>
                                                )}
                                                {player.license_type === 'full' ? 'Full License Player' : (player.license_type === 'temporary' ? 'Temporary License Player' : 'No License')}
                                            </span>
                                        )}
                                        {player.rankedin_id && (
                                            <span className="text-[9px] text-white/30 font-bold uppercase tracking-wider pl-2 border-l border-white/20">
                                                ID: {player.rankedin_id}
                                            </span>
                                        )}
                                    </div>

                                    <h1 className="text-4xl md:text-6xl font-black uppercase tracking-tighter text-white flex items-center justify-center md:justify-start gap-2">
                                        {player.name}
                                    </h1>

                                    {/* Linear Dot-Separated Metadata Grid */}
                                    <div className="flex flex-wrap items-center justify-center md:justify-start gap-x-4 gap-y-2 text-xs md:text-sm font-semibold text-gray-400">
                                        {player.rank_label && player.rank_label !== 'Unranked' && (
                                            <div className="flex items-center gap-1.5">
                                                <Trophy size={14} className="text-yellow-500 shrink-0" />
                                                <span className="text-yellow-500 font-black">Rank #{player.rank_label}</span>
                                            </div>
                                        )}

                                        <span className="hidden sm:inline text-white/20">•</span>

                                        {player.points !== undefined && player.points !== null && (
                                            <div className="flex items-center gap-1.5">
                                                <span className="text-padel-green font-black">{player.points} Points</span>
                                            </div>
                                        )}

                                        <span className="hidden sm:inline text-white/20">•</span>

                                        <div className="flex items-center gap-1.5">
                                            <MapPin size={14} className="text-white/40 shrink-0" />
                                            <span><strong className="text-white">{player.home_club || 'Not set'}</strong></span>
                                        </div>

                                        {profileAge != null && (
                                            <>
                                                <span className="hidden sm:inline text-white/20">•</span>
                                                <div>Age {profileAge}</div>
                                            </>
                                        )}
                                    </div>

                                    {player.rank_label && player.rank_label !== 'Unranked' && player.active_ranking_label && (
                                        <p className="text-[9px] text-white/20 font-black uppercase tracking-[0.2em] pt-1">
                                            Active Division: {player.active_ranking_label}
                                        </p>
                                    )}
                                </motion.div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Main Content Area */}
                <div className="hidden lg:block container mx-auto px-6 mt-6 lg:-mt-10 pb-24 relative z-20">
                    {/* Organisation Host Application / Portal Banner */}
                    <OrgHostBanner player={player} />

                    <PlayerLicenseCard playerId={player?.id} refreshKey={`${showPaymentModal}:${player?.name}:${player?.contact_number}`} onManage={() => setShowPaymentModal(true)} />
                    {/* Payment Required Banner - shown when profile is not visible (none or temporary) */}
                    {player && (player.license_type !== 'full') && (
                        <motion.div
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            className={`mb-6 bg-neutral-950/30 backdrop-blur-xl border-y border-r border-white/5 p-4 rounded-2xl shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4 relative overflow-hidden group ${player.license_type === 'temporary'
                                ? 'border-l-2 border-l-blue-500'
                                : 'border-l-2 border-l-gray-500'
                                }`}
                        >
                            {/* Subtle background ambient light */}
                            <div className={`absolute top-0 right-0 w-32 h-32 rounded-full blur-[40px] pointer-events-none ${player.license_type === 'temporary' ? 'bg-blue-500/5' : 'bg-white/5'
                                }`} />

                            <div className="flex flex-col md:flex-row md:items-center gap-3 relative z-10">
                                <div className="flex items-center gap-2 shrink-0">
                                    <span className={`text-[9px] font-black uppercase tracking-[0.2em] px-2 py-0.5 rounded ${player.license_type === 'temporary'
                                        ? 'bg-blue-500/10 border border-blue-500/20 text-blue-400'
                                        : 'bg-white/5 border border-white/10 text-gray-400'
                                        }`}>
                                        {player.license_type === 'temporary' ? 'Temporary License Active' : 'License Inactive'}
                                    </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-xs md:text-sm text-gray-400">
                                    <span>
                                        {player.license_type === 'temporary'
                                            ? ''
                                            : 'Activate your professional elite license to appear on public rankings & track tour statistics.'
                                        }
                                    </span>
                                    {player.license_type === 'temporary' && tempLicenseDetails && (
                                        <span className="text-white font-bold bg-white/5 border border-white/10 px-2.5 py-1 rounded-xl flex items-center gap-1.5 uppercase tracking-wide text-xs">
                                            🏆 {tempLicenseDetails.event_name}
                                            <span className="text-[10px] text-gray-500 font-medium border-l border-white/10 pl-1.5 flex items-center gap-1">
                                                <CalendarIcon size={10} className="text-gray-400" />
                                                {new Date(tempLicenseDetails.event_date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                                            </span>
                                        </span>
                                    )}
                                </div>
                            </div>

                            <div className="shrink-0 flex flex-wrap items-center justify-between md:justify-end gap-2 relative z-10 w-full md:w-auto border-t md:border-t-0 border-white/5 pt-3 md:pt-0">
                                <LicensePurchaseActions
                                    licenseType={player.license_type}
                                    fullEnabled={fullQuote.enabled}
                                    tempEnabled={tempQuote.enabled}
                                    onPay={() => setShowPaymentModal(true)}
                                />
                            </div>
                        </motion.div>
                    )}


                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8">

                        {/* Left Panel: Statistics & Quick Updates */}
                        <div className="lg:col-span-4 space-y-6 order-2 lg:order-1">
                            <motion.div
                                initial={{ opacity: 0, x: -20 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: 0.3 }}
                                onClick={() => {
                                    if (window.innerWidth < 1024 && !isCareerAccordionOpen) {
                                        setIsCareerAccordionOpen(true);
                                    }
                                }}
                                className={`bg-neutral-950/35 backdrop-blur-2xl border-t border-white/12 border-x border-b border-white/5 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85)] rounded-[2.5rem] ${isCareerAccordionOpen ? 'p-8' : 'py-5 px-6 lg:p-8 cursor-pointer lg:cursor-default'} transition-all duration-300 relative overflow-hidden`}
                            >
                                <motion.div
                                    animate={{ scale: [1, 1.15, 0.9, 1], x: [0, 20, -15, 0], y: [0, -15, 10, 0] }}
                                    transition={{ duration: 15, repeat: Infinity, ease: "easeInOut" }}
                                    className="absolute -top-20 left-10 w-72 h-72 rounded-full bg-[#beff00]/5 blur-[90px] pointer-events-none"
                                />
                                <motion.div
                                    animate={{ scale: [1, 0.9, 1.1, 1], x: [0, -15, 20, 0], y: [0, 15, -10, 0] }}
                                    transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
                                    className="absolute -bottom-20 right-10 w-72 h-72 rounded-full bg-[#beff00]/5 blur-[90px] pointer-events-none"
                                />

                                <div
                                    onClick={(e) => {
                                        if (window.innerWidth < 1024) {
                                            e.stopPropagation();
                                            setIsCareerAccordionOpen(!isCareerAccordionOpen);
                                        }
                                    }}
                                    className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 cursor-pointer lg:cursor-default relative z-10 ${isCareerAccordionOpen ? 'mb-6' : 'mb-0'}`}
                                >
                                    <div className="flex items-center justify-between w-full">
                                        <div className="flex items-center gap-4">
                                            <div className="p-2.5 rounded-xl bg-[#beff00]/10 border border-[#beff00]/20 text-[#beff00] shadow-[0_0_15px_rgba(190,255,0,0.15)] flex items-center justify-center shrink-0">
                                                <Trophy size={24} />
                                            </div>
                                            <div className="flex flex-col min-w-0">
                                                <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg truncate">
                                                    CAREER OVERVIEW
                                                </h4>
                                            </div>
                                        </div>
                                        <div className="lg:hidden">
                                            <ChevronDown className={`text-padel-green transition-transform duration-300 ${isCareerAccordionOpen ? 'rotate-180' : ''}`} size={24} />
                                        </div>
                                    </div>
                                </div>

                                <AnimatePresence mode="wait">
                                    {(isCareerAccordionOpen || window.innerWidth >= 1024) && (
                                        <motion.div
                                            initial={{ height: 0, opacity: 0 }}
                                            animate={{ height: "auto", opacity: 1 }}
                                            exit={{ height: 0, opacity: 0 }}
                                            className="overflow-hidden"
                                        >
                                            <div className="space-y-4">
                                                {player.skill_rating && (
                                                    <div className="bg-padel-green/10 border border-padel-green/20 rounded-2xl p-4 flex items-center gap-4">
                                                        <div className="min-w-[4.5rem] px-3 h-14 bg-padel-green text-black rounded-xl flex flex-col items-center justify-center">
                                                            <span className="text-[8px] font-black uppercase">Skill</span>
                                                            <span className="text-xl font-black">{player.skill_rating}</span>
                                                        </div>
                                                        <div className="flex-1">
                                                            <p className="text-[10px] font-black text-padel-green uppercase tracking-widest">Rankedin Rating</p>
                                                            <div className="h-1.5 w-full bg-white/5 rounded-full mt-1 overflow-hidden">
                                                                <div
                                                                    className="h-full bg-padel-green transition-all duration-1000"
                                                                    style={{ width: `${Math.min(player.skill_rating * 3.33, 100)}%` }}
                                                                />
                                                            </div>
                                                        </div>
                                                    </div>
                                                )}

                                                {player.rankings && Array.isArray(player.rankings) && player.rankings.length > 0 && (
                                                    <div className="bg-white/5 rounded-2xl p-4 border border-white/5 space-y-4">
                                                        <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest">Organizational Rankings</p>
                                                        <div className="space-y-2">
                                                            {liveRankings.map((r, i) => {
                                                                const rankingKey = `${r.org || ''}|${r.age_group || ''}|${r.match_type || ''}|${r.rank || ''}|${r.points || ''}`;
                                                        const preferredKey = player.preferred_ranking || '';
                                                        const preferredMatches = preferredKey && preferredKey === `${r.org || ''}|${r.age_group || ''}|${r.match_type || ''}`;
                                                        // Only one card can be preferred — if keys collide (bad/empty org data), first match wins
                                                        const firstPreferredIdx = (player.rankings || []).findIndex(
                                                            (x) => preferredKey && preferredKey === `${x.org || ''}|${x.age_group || ''}|${x.match_type || ''}`
                                                        );
                                                        const isPreferred = preferredMatches
                                                            ? i === firstPreferredIdx
                                                            : (i === 0 && !player.preferred_ranking);
                                                                const isBroll = r.org?.toLowerCase().includes('broll');

                                                                return (
                                                                    <div
                                                                        key={i}
                                                                        onClick={() => handleSelectRanking(r)}
                                                                        className={`group/rank relative p-3 rounded-xl border transition-all cursor-pointer ${isPreferred ? 'bg-padel-green/10 border-padel-green/30' : 'bg-black/20 border-white/5 hover:border-white/20'}`}
                                                                    >
                                                                        <div className="flex justify-between items-start gap-2">
                                                                            <div className="min-w-0">
                                                                                <p className={`text-[8px] font-black uppercase tracking-widest ${isBroll ? 'text-red-500' : 'text-padel-green'}`}>
                                                                                    {r.org || 'SAPA RANKING'}
                                                                                </p>
                                                                                <p className="text-xs font-bold text-white truncate uppercase tracking-tight">{r.age_group || r.division || 'Open'}</p>
                                                                                <p className="text-[8px] text-gray-500 font-bold uppercase">{r.match_type}</p>
                                                                            </div>
                                                                            <div className="text-right shrink-0">
                                                                                <div className="flex items-baseline justify-end gap-0.5">
                                                                                    <span className="text-[8px] font-black text-padel-green">#</span>
                                                                                    <span className="text-sm font-black text-white">{r.rank}</span>
                                                                                </div>
                                                                                <p className="text-[8px] font-black text-gray-500 uppercase tracking-widest">{r.points} PTS</p>
                                                                            </div>
                                                                        </div>
                                                                        <div className="mt-2 flex justify-end">
                                                                            <button
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation();
                                                                                    setSelectedRankingForBreakdown(r);
                                                                                    setActiveTab('rankings');
                                                                                }}
                                                                                className="text-[8px] font-black text-padel-green hover:text-white uppercase tracking-widest transition-colors flex items-center gap-0.5"
                                                                            >
                                                                                Show Details →
                                                                            </button>
                                                                        </div>
                                                                        {isPreferred && (
                                                                            <div className="absolute -top-1 -right-1">
                                                                                <div className="bg-padel-green text-black rounded-full p-0.5 shadow-lg">
                                                                                    <CheckCircle2 size={10} />
                                                                                </div>
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                        <p className="text-[8px] text-gray-600 font-bold uppercase tracking-widest text-center">Click a ranking to set as primary</p>
                                                    </div>
                                                )}

                                                {player.match_form && (
                                                    <div className="bg-white/5 rounded-2xl p-4 border border-white/5">
                                                        <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-2">Recent Form</p>
                                                        <div className="flex gap-1.5">
                                                            {player.match_form.split(/\s+/).filter(Boolean).map((f, i) => (
                                                                <div key={i} className={`w-6 h-6 rounded-md flex items-center justify-center text-[10px] font-black ${f === 'W' ? 'bg-padel-green text-black' : 'bg-red-500 text-white'
                                                                    }`}>
                                                                    {f}
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}

                                                <div className="bg-white/5 rounded-2xl p-4 border border-white/5">
                                                    <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1">Current Points</p>
                                                    <p className="text-3xl font-black text-white">{player.points}</p>
                                                </div>

                                                <div className="bg-white/5 rounded-2xl p-4 border border-white/5">
                                                    <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1">Division</p>
                                                    <p className="text-xl font-bold text-padel-green uppercase">{player.category || 'Unassigned'}</p>
                                                </div>
                                            </div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </motion.div>

                            <div
                                onClick={() => {
                                    if (window.innerWidth < 1024 && !isSecurityAccordionOpen) {
                                        setIsSecurityAccordionOpen(true);
                                    }
                                }}
                                className={`bg-neutral-950/35 backdrop-blur-2xl border-t border-white/12 border-x border-b border-white/5 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85)] rounded-[2.5rem] ${isSecurityAccordionOpen ? 'p-8' : 'py-5 px-6 lg:p-8 cursor-pointer lg:cursor-default'} transition-all duration-300 relative overflow-hidden`}
                            >
                                <motion.div
                                    animate={{ scale: [1, 1.15, 0.9, 1], x: [0, 20, -15, 0], y: [0, -15, 10, 0] }}
                                    transition={{ duration: 15, repeat: Infinity, ease: "easeInOut" }}
                                    className="absolute -top-20 left-10 w-72 h-72 rounded-full bg-[#beff00]/5 blur-[90px] pointer-events-none"
                                />
                                <motion.div
                                    animate={{ scale: [1, 0.9, 1.1, 1], x: [0, -15, 20, 0], y: [0, 15, -10, 0] }}
                                    transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
                                    className="absolute -bottom-20 right-10 w-72 h-72 rounded-full bg-[#beff00]/5 blur-[90px] pointer-events-none"
                                />

                                <div
                                    onClick={(e) => {
                                        if (window.innerWidth < 1024) {
                                            e.stopPropagation();
                                            setIsSecurityAccordionOpen(!isSecurityAccordionOpen);
                                        } else {
                                            setIsSecurityAccordionOpen(!isSecurityAccordionOpen);
                                        }
                                    }}
                                    className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 cursor-pointer relative z-10 ${isSecurityAccordionOpen ? 'mb-6' : 'mb-0'}`}
                                >
                                    <div className="flex items-center justify-between w-full">
                                        <div className="flex items-center gap-4">
                                            <div className="p-2.5 rounded-xl bg-[#beff00]/10 border border-[#beff00]/20 text-[#beff00] shadow-[0_0_15px_rgba(190,255,0,0.15)] flex items-center justify-center shrink-0">
                                                <ShieldCheck size={24} />
                                            </div>
                                            <div className="flex flex-col min-w-0">
                                                <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg truncate">
                                                    ACCOUNT SECURITY
                                                </h4>
                                            </div>
                                        </div>
                                        <div>
                                            <ChevronDown className={`text-padel-green transition-transform duration-300 ${isSecurityAccordionOpen ? 'rotate-180' : ''}`} size={24} />
                                        </div>
                                    </div>
                                </div>

                                <AnimatePresence>
                                    {isSecurityAccordionOpen && (
                                        <motion.div
                                            initial={{ height: 0, opacity: 0 }}
                                            animate={{ height: "auto", opacity: 1 }}
                                            exit={{ height: 0, opacity: 0 }}
                                            className="overflow-hidden"
                                        >
                                            <p className="text-xs text-white/50 leading-relaxed uppercase tracking-wider font-bold mb-6">
                                                To Reset your password, click the button below and follow the instructions on the email.
                                            </p>
                                            <button
                                                onClick={handleInitiatePasswordReset}
                                                disabled={loadingReset}
                                                className="w-full bg-white/5 hover:bg-white/10 border border-white/10 text-white text-[10px] font-black uppercase tracking-widest py-3 rounded-xl transition-all flex items-center justify-center gap-2"
                                            >
                                                <Lock size={14} className="text-padel-green" />
                                                {loadingReset ? 'Sending Email...' : 'Reset Password'}
                                            </button>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        </div>

                        {/* Right Panel: Content */}
                        <div className="lg:col-span-8 space-y-6 lg:space-y-8 order-1 lg:order-2">

                            {/* Player Photo Gallery Row */}
                            <motion.div
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ delay: 0.1 }}
                                className="relative"
                            >
                                <div className="flex justify-between items-center mb-3">
                                    <div className="flex items-center gap-2">
                                        <h4 className="text-[10px] font-black uppercase tracking-[0.25em] text-[#beff00] flex items-center gap-1.5">
                                            <PhotoIcon size={12} className="text-[#beff00]" />
                                            Player Gallery
                                        </h4>
                                        <span className="bg-white/5 border border-white/10 text-white/50 px-2 py-0.5 rounded-full text-[8px] font-bold">
                                            {(formData.additional_images || []).length} / {MAX_PLAYER_GALLERY_PHOTOS}
                                        </span>
                                    </div>
                                    {uploadingGalleryImage && (
                                        <span className="text-[9px] font-bold text-[#beff00] animate-pulse">
                                            Uploading...
                                        </span>
                                    )}
                                </div>

                                <div className="flex overflow-x-auto no-scrollbar flex-nowrap gap-3 pb-1">
                                    {/* Existing gallery images */}
                                    {(formData.additional_images || []).map((imgUrl, index) => (
                                        <div
                                            key={index}
                                            onClick={() => setActiveLightboxImg(imgUrl)}
                                            className="w-20 h-20 sm:w-24 sm:h-24 shrink-0 rounded-2xl border border-white/10 overflow-hidden relative group cursor-pointer bg-[#0a0a0a] transition-all hover:border-[#beff00]/50 hover:shadow-lg hover:shadow-[#beff00]/5"
                                        >
                                            <img src={imgUrl} alt={`Gallery ${index + 1}`} className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110" />
                                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                                <span className="text-[9px] font-black uppercase tracking-wider text-white bg-black/60 px-2 py-1 rounded-md">View</span>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    handleDeleteGalleryImage(index);
                                                }}
                                                className="absolute top-1.5 right-1.5 p-1 rounded-full bg-red-500/80 hover:bg-red-600 text-white transition-all cursor-pointer opacity-0 group-hover:opacity-100 shadow-lg hover:scale-110 active:scale-90"
                                            >
                                                <X size={10} />
                                            </button>
                                        </div>
                                    ))}

                                    {/* Upload slot card */}
                                    {(formData.additional_images || []).length < MAX_PLAYER_GALLERY_PHOTOS && (
                                        <div
                                            onClick={() => document.getElementById('galleryImageUploadDashboard').click()}
                                            className="w-20 h-20 sm:w-24 sm:h-24 shrink-0 rounded-2xl border border-dashed border-white/20 hover:border-[#beff00] bg-white/5 hover:bg-white/10 flex flex-col items-center justify-center cursor-pointer transition-all gap-1 group"
                                        >
                                            {uploadingGalleryImage ? (
                                                <div className="w-5 h-5 border-2 border-[#beff00] border-t-transparent rounded-full animate-spin" />
                                            ) : (
                                                <>
                                                    <PhotoIcon className="w-5 h-5 text-white/40 group-hover:text-[#beff00] transition-colors" />
                                                    <span className="text-[8px] font-black uppercase tracking-widest text-white/40 group-hover:text-white transition-colors text-center px-1">
                                                        Upload
                                                    </span>
                                                </>
                                            )}
                                        </div>
                                    )}
                                </div>

                                <input
                                    type="file"
                                    id="galleryImageUploadDashboard"
                                    accept="image/*"
                                    multiple
                                    onChange={handleGalleryImageUpload}
                                    disabled={uploadingGalleryImage}
                                    className="hidden"
                                />
                            </motion.div>

                            {/* Tab Navigation */}
                            <motion.div
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="flex overflow-x-auto no-scrollbar flex-nowrap gap-2 sm:gap-3 md:gap-4 pb-2 -mx-6 px-6 sm:mx-0 sm:px-0"
                            >
                                <button
                                    onClick={() => setActiveTab('events')}
                                    className={`whitespace-nowrap px-4 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all flex items-center justify-center sm:justify-start gap-3 ${activeTab === 'events' ? 'bg-purple-500 border border-purple-500 text-white shadow-xl shadow-purple-500/20' : 'bg-[#0a0a0a]/80 backdrop-blur-xl border border-white/10 text-gray-400 hover:bg-purple-500/15 hover:text-purple-300 hover:border-purple-500/40'}`}
                                >
                                    <CalendarIcon size={16} /> My Events
                                </button>
                                <button
                                    onClick={() => setActiveTab('matches')}
                                    className={`whitespace-nowrap px-4 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all flex items-center justify-center sm:justify-start gap-3 ${activeTab === 'matches' ? 'bg-orange-500 border border-orange-500 text-white shadow-xl shadow-orange-500/20' : 'bg-[#0a0a0a]/80 backdrop-blur-xl border border-white/10 text-gray-400 hover:bg-orange-500/15 hover:text-orange-300 hover:border-orange-500/40'}`}
                                >
                                    <Trophy size={16} /> My Matches
                                </button>
                                <button
                                    onClick={() => {
                                        setActiveTab('rankings');
                                        if (player.rankings && player.rankings.length > 0 && !selectedRankingForBreakdown) {
                                            setSelectedRankingForBreakdown(player.rankings[0]);
                                        }
                                    }}
                                    className={`whitespace-nowrap px-4 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all flex items-center justify-center sm:justify-start gap-3 ${activeTab === 'rankings' ? 'bg-yellow-500 border border-yellow-500 text-black shadow-xl shadow-yellow-500/20' : 'bg-[#0a0a0a]/80 backdrop-blur-xl border border-white/10 text-gray-400 hover:bg-yellow-500/15 hover:text-yellow-300 hover:border-yellow-500/40'}`}
                                >
                                    <TrendingUp size={16} /> My Rankings
                                </button>
                                <button
                                    onClick={() => setActiveTab('payments')}
                                    className={`whitespace-nowrap px-4 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all flex items-center justify-center sm:justify-start gap-3 ${activeTab === 'payments' ? 'bg-blue-500 border border-blue-500 text-white shadow-xl shadow-blue-500/20' : 'bg-[#0a0a0a]/80 backdrop-blur-xl border border-white/10 text-gray-400 hover:bg-blue-500/15 hover:text-blue-300 hover:border-blue-500/40'}`}
                                >
                                    <CreditCard size={16} /> Payments
                                </button>
                                {hasMyClub && (
                                    <button
                                        onClick={() => setActiveTab('club')}
                                        className={`whitespace-nowrap px-4 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all flex items-center justify-center sm:justify-start gap-3 ${activeTab === 'club' ? 'bg-sky-500 border border-sky-500 text-black shadow-xl shadow-sky-500/20' : 'bg-[#0a0a0a]/80 backdrop-blur-xl border border-white/10 text-gray-400 hover:bg-sky-500/15 hover:text-sky-300 hover:border-sky-500/40'}`}
                                    >
                                        <Building2 size={16} /> My Club
                                    </button>
                                )}
                                {hasMyOrganisation && (
                                    <button
                                        onClick={() => setActiveTab('organisation')}
                                        className={`whitespace-nowrap px-4 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all flex items-center justify-center sm:justify-start gap-3 ${activeTab === 'organisation' ? 'bg-violet-500 border border-violet-500 text-white shadow-xl shadow-violet-500/20' : 'bg-[#0a0a0a]/80 backdrop-blur-xl border border-white/10 text-gray-400 hover:bg-violet-500/15 hover:text-violet-300 hover:border-violet-500/40'}`}
                                    >
                                        <Building size={16} /> My Organisation
                                    </button>
                                )}
                                {coachApplication && (
                                    <button
                                        onClick={() => setActiveTab('coach')}
                                        className={`whitespace-nowrap px-4 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all flex items-center justify-center sm:justify-start gap-3 ${activeTab === 'coach' ? 'bg-emerald-500 border border-emerald-500 text-black shadow-xl shadow-emerald-500/20' : 'bg-[#0a0a0a]/80 backdrop-blur-xl border border-white/10 text-gray-400 hover:bg-emerald-500/15 hover:text-emerald-300 hover:border-emerald-500/40'}`}
                                    >
                                        <Briefcase size={16} /> Coach Profile
                                    </button>
                                )}
                                <button
                                    onClick={() => setActiveTab('personal')}
                                    className={`whitespace-nowrap px-4 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all flex items-center justify-center sm:justify-start gap-3 ${activeTab === 'personal' ? 'bg-padel-green border border-padel-green text-black shadow-xl shadow-padel-green/20' : 'bg-[#0a0a0a]/80 backdrop-blur-xl border border-white/10 text-gray-400 hover:bg-padel-green/15 hover:text-[#beff00] hover:border-padel-green/30'}`}
                                >
                                    <User size={16} /> My Profile
                                </button>
                            </motion.div>

                            <AnimatePresence mode="wait">
                                {activeTab === 'club' && hasMyClub && (
                                    <motion.div
                                        key="club"
                                        initial={{ opacity: 0, x: 20 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        exit={{ opacity: 0, x: -20 }}
                                        transition={{ duration: 0.2 }}
                                        className="bg-neutral-950/35 backdrop-blur-2xl border-t border-sky-500/25 border-x border-sky-500/15 border-b border-sky-500/10 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85),0_0_40px_rgba(14,165,233,0.08)] rounded-[2.5rem] p-6 sm:p-8 lg:p-10 relative overflow-hidden"
                                    >
                                        {renderMyClubContent()}
                                    </motion.div>
                                )}
                                {activeTab === 'organisation' && hasMyOrganisation && (
                                    <motion.div
                                        key="organisation"
                                        initial={{ opacity: 0, x: 20 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        exit={{ opacity: 0, x: -20 }}
                                        transition={{ duration: 0.2 }}
                                        className="bg-neutral-950/35 backdrop-blur-2xl border-t border-violet-500/25 border-x border-violet-500/15 border-b border-violet-500/10 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85),0_0_40px_rgba(139,92,246,0.08)] rounded-[2.5rem] p-6 sm:p-8 lg:p-10 relative overflow-hidden"
                                    >
                                        {renderMyOrganisationContent()}
                                    </motion.div>
                                )}
                                {activeTab === 'coach' && coachApplication && (
                                    <motion.div
                                        key="coach"
                                        initial={{ opacity: 0, x: 20 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        exit={{ opacity: 0, x: -20 }}
                                        transition={{ duration: 0.2 }}
                                        className="bg-neutral-950/35 backdrop-blur-2xl border-t border-emerald-500/25 border-x border-emerald-500/15 border-b border-emerald-500/10 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85),0_0_40px_rgba(16,185,129,0.08)] rounded-[2.5rem] p-6 sm:p-8 lg:p-10 relative overflow-hidden"
                                    >
                                        <CoachProfileModal
                                            app={coachApplication}
                                            embedded
                                            canEdit
                                            onUpdate={(updatedApp) => setCoachApplication(updatedApp)}
                                        />
                                    </motion.div>
                                )}
                                {activeTab === 'personal' && (
                                    <motion.div
                                        key="personal"
                                        initial={{ opacity: 0, x: 20 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        exit={{ opacity: 0, x: -20 }}
                                        transition={{ duration: 0.2 }}
                                        onClick={() => {
                                            if (window.innerWidth < 1024 && !isMobileAccordionOpen) {
                                                setIsMobileAccordionOpen(true);
                                            }
                                        }}
                                        className={`bg-neutral-950/35 backdrop-blur-2xl border-t border-[#beff00]/25 border-x border-[#beff00]/15 border-b border-[#beff00]/10 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85),0_0_40px_rgba(190,255,0,0.08)] rounded-[2.5rem] ${isMobileAccordionOpen ? 'p-8 lg:p-12' : 'py-5 px-6 lg:p-8 cursor-pointer lg:cursor-default'} relative overflow-hidden`}
                                    >
                                        <motion.div
                                            animate={{ scale: [1, 1.15, 0.9, 1], x: [0, 20, -15, 0], y: [0, -15, 10, 0] }}
                                            transition={{ duration: 15, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -top-20 left-10 w-72 h-72 rounded-full bg-[#beff00]/10 blur-[90px] pointer-events-none"
                                        />
                                        <motion.div
                                            animate={{ scale: [1, 0.9, 1.1, 1], x: [0, -15, 20, 0], y: [0, 15, -10, 0] }}
                                            transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -bottom-20 right-10 w-72 h-72 rounded-full bg-[#beff00]/10 blur-[90px] pointer-events-none"
                                        />

                                        <AnimatePresence>
                                            {message && (
                                                <motion.div
                                                    initial={{ opacity: 0, y: -20 }}
                                                    animate={{ opacity: 1, y: 0 }}
                                                    exit={{ opacity: 0, y: -20 }}
                                                    className={`absolute top-8 right-8 flex items-center gap-3 px-6 py-3 rounded-full shadow-2xl z-50 ${message.type === 'error' ? 'bg-red-500/90 text-white' : 'bg-padel-green text-black'
                                                        } font-black text-xs uppercase tracking-widest`}
                                                >
                                                    {message.type === 'error' ? <AlertCircle size={16} /> : <CheckCircle size={16} />}
                                                    {message.text}
                                                </motion.div>
                                            )}
                                        </AnimatePresence>

                                        <div
                                            onClick={(e) => {
                                                if (window.innerWidth < 1024) {
                                                    e.stopPropagation();
                                                    setIsMobileAccordionOpen(!isMobileAccordionOpen);
                                                }
                                            }}
                                            className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 cursor-pointer lg:cursor-default relative z-10 ${isMobileAccordionOpen ? 'mb-10' : 'mb-0'}`}
                                        >
                                            <div className="flex items-center justify-between w-full">
                                                <div className="flex items-center gap-4">
                                                    <div className="p-2.5 rounded-xl bg-[#beff00]/10 border border-[#beff00]/20 text-[#beff00] shadow-[0_0_15px_rgba(190,255,0,0.15)] flex items-center justify-center shrink-0">
                                                        <User size={24} />
                                                    </div>
                                                    <div className="flex flex-col min-w-0">
                                                        <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg truncate">
                                                            PERSONAL MANAGEMENT
                                                        </h4>
                                                    </div>
                                                </div>
                                                <div className="lg:hidden">
                                                    <ChevronDown className={`text-[#beff00] transition-transform duration-300 ${isMobileAccordionOpen ? 'rotate-180' : ''}`} size={24} />
                                                </div>
                                            </div>
                                        </div>

                                        <AnimatePresence mode="wait">
                                            {(isMobileAccordionOpen || window.innerWidth >= 1024) && (
                                                <motion.div
                                                    initial={{ height: 0, opacity: 0 }}
                                                    animate={{ height: "auto", opacity: 1 }}
                                                    exit={{ height: 0, opacity: 0 }}
                                                    className="overflow-hidden"
                                                >
                                                    {!isEditing ? (
                                                        <motion.div
                                                            key="summary"
                                                            initial={{ opacity: 0, y: 10 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                            exit={{ opacity: 0, y: -10 }}
                                                            className="space-y-8"
                                                        >
                                                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Full Name</p>
                                                                    <p className="text-lg font-bold text-white">{player.name || 'Not set'}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Email Address</p>
                                                                    <p className="text-lg font-bold text-white truncate">{player.email}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Gender</p>
                                                                    <p className="text-lg font-bold text-white">{player.gender || 'Not set'}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Age</p>
                                                                    <p className="text-lg font-bold text-white">{profileAge ?? 'Add date of birth'}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Nationality</p>
                                                                    <p className="text-lg font-bold text-white">{player.nationality || 'Not set'}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">ID Number</p>
                                                                    <p className="text-lg font-bold text-white">{player.id_number || 'Not set'}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Phone Number</p>
                                                                    <p className="text-lg font-bold text-white">{player.contact_number || 'Not set'}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Home Club</p>
                                                                    <p className="text-lg font-bold text-white">{player.home_club || 'Not set'}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Category / Division</p>
                                                                    <p className="text-lg font-bold text-padel-green uppercase">{player.category || 'Unassigned'}</p>
                                                                </div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Region</p>
                                                                    <p className="text-lg font-bold text-white uppercase">{player.region || 'Not set'}</p>
                                                                </div>
                                                                <PlayerPreferenceDetails player={player} />
                                                                <div><p className="text-[10px] font-bold uppercase tracking-widest text-padel-green">Playtomic level</p><p className="text-lg font-bold text-white">{profileDetails?.playtomic_level == null ? 'Not set' : Number(profileDetails.playtomic_level).toFixed(2)}</p><p className="text-xs text-gray-400">Player submitted</p></div>
                                                                <div className="space-y-1">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Racket Brand</p>
                                                                    <p className="text-lg font-bold text-white">{player.racket_brand || 'Not set'}</p>
                                                                </div>
                                                                {player.sponsors && (
                                                                    <div className="space-y-1 md:col-span-2 lg:col-span-3">
                                                                        <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Sponsors</p>
                                                                        <p className="text-lg font-bold text-white">{player.sponsors}</p>
                                                                    </div>
                                                                )}
                                                            </div>

                                                            {player.bio && (
                                                                <div className="space-y-2">
                                                                    <p className="text-[10px] font-black uppercase tracking-widest text-padel-green">Biography</p>
                                                                    <p className="text-gray-400 leading-relaxed font-medium">{player.bio}</p>
                                                                </div>
                                                            )}

                                                            <div className="pt-8 border-t border-white/5">
                                                                <div className="flex flex-wrap gap-4">
                                                                    <div className="flex items-center gap-2 bg-white/[0.03] backdrop-blur-md px-4 py-2 rounded-xl border border-white/10 hover:bg-white/[0.08] hover:border-white/20 transition-all">
                                                                        <Phone size={14} className="text-padel-green" />
                                                                        <span className="text-xs font-bold text-white">{player.contact_number || 'No phone'}</span>
                                                                    </div>
                                                                    <div className="flex items-center gap-2 bg-white/[0.03] backdrop-blur-md px-4 py-2 rounded-xl border border-white/10 hover:bg-white/[0.08] hover:border-white/20 transition-all">
                                                                        <Mail size={14} className="text-padel-green" />
                                                                        <span className="text-xs font-bold text-white">{player.email}</span>
                                                                    </div>
                                                                    {player.instagram_link && (
                                                                        <a
                                                                            href={player.instagram_link.startsWith('http') ? player.instagram_link : `https://instagram.com/${player.instagram_link.replace('@', '')}`}
                                                                            target="_blank"
                                                                            rel="noopener noreferrer"
                                                                            className="flex items-center gap-2 bg-white/[0.03] backdrop-blur-md px-4 py-2 rounded-xl border border-white/10 hover:bg-white/[0.08] hover:border-white/20 transition-all group"
                                                                        >
                                                                            <Instagram size={14} className="text-padel-green group-hover:scale-110 transition-transform" />
                                                                            <span className="text-xs font-bold text-white">Instagram</span>
                                                                        </a>
                                                                    )}
                                                                </div>
                                                            </div>


                                                        </motion.div>
                                                    ) : (
                                                        <motion.form
                                                            key="form"
                                                            initial={{ opacity: 0, y: 10 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                            exit={{ opacity: 0, y: -10 }}
                                                            onSubmit={handleSave}
                                                            className="space-y-8"
                                                        >
                                                            <fieldset className="space-y-8">
                                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">Full Name</label>
                                                                        <div className="relative">
                                                                            <User className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75" size={18} />
                                                                            <input
                                                                                type="text"
                                                                                value={formData.name}
                                                                                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-4 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700"
                                                                                placeholder="Enter full name"
                                                                            />
                                                                        </div>
                                                                    </div>

                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">Email Address</label>
                                                                        <div className="relative">
                                                                            <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75" size={18} />
                                                                            <input
                                                                                type="email"
                                                                                value={formData.email}
                                                                                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-4 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700"
                                                                                placeholder="Email Address"
                                                                            />
                                                                        </div>
                                                                    </div>
                                                                </div>

                                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">Gender</label>
                                                                        <div className="relative">
                                                                            <select
                                                                                value={formData.gender}
                                                                                onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl px-6 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold appearance-none cursor-pointer"
                                                                            >
                                                                                <option value="" disabled>Select Gender</option>
                                                                                <option value="Male">Male</option>
                                                                                <option value="Female">Female</option>
                                                                            </select>
                                                                            <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 text-padel-green/75 pointer-events-none" size={18} />
                                                                        </div>
                                                                    </div>

                                                                    <BirthDateField value={formData.date_of_birth} onChange={date_of_birth => setFormData(previous => ({ ...previous, date_of_birth }))} />
                                                                </div>

                                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">Nationality</label>
                                                                        <div className="relative">
                                                                            <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75" size={18} />
                                                                            <input
                                                                                type="text"
                                                                                value={formData.nationality}
                                                                                onChange={(e) => setFormData({ ...formData, nationality: e.target.value })}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-4 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700"
                                                                                placeholder="Nationality"
                                                                            />
                                                                        </div>
                                                                    </div>

                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">ID Number</label>
                                                                        <div className="relative">
                                                                            <ShieldCheck className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75" size={18} />
                                                                            <input
                                                                                type="text"
                                                                                value={formData.id_number}
                                                                                onChange={(e) => setFormData({ ...formData, id_number: e.target.value })}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-4 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700"
                                                                                placeholder="ID Number"
                                                                            />
                                                                        </div>
                                                                    </div>
                                                                </div>

                                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">Phone Number</label>
                                                                        <div className="relative">
                                                                            <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75" size={18} />
                                                                            <input
                                                                                type="tel"
                                                                                value={formData.contact_number}
                                                                                onChange={(e) => setFormData({ ...formData, contact_number: e.target.value })}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-4 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700"
                                                                                placeholder="Phone Number"
                                                                            />
                                                                        </div>
                                                                    </div>

                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">Home Club</label>
                                                                        <SearchableSelect
                                                                            options={[...clubs.map(club => ({ label: club.name, value: club.id })), { label: "Other (Type your own)", value: "Other" }]}
                                                                            value={formData.club_id}
                                                                            onChange={(e) => setFormData({ ...formData, club_id: e.target.value, home_club: e.target.value !== 'Other' ? clubs.find(c => c.id === e.target.value)?.name || '' : formData.home_club })}
                                                                            placeholder="Select Home Club"
                                                                            icon={Trophy}
                                                                        />
                                                                        {formData.club_id === 'Other' && (
                                                                            <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="mt-2">
                                                                                <input
                                                                                    type="text"
                                                                                    placeholder="Please specify your club name"
                                                                                    value={formData.custom_club}
                                                                                    onChange={(e) => setFormData({ ...formData, custom_club: e.target.value })}
                                                                                    className="w-full bg-black/50 border border-white/10 rounded-xl py-3 px-4 text-white focus:outline-none focus:border-padel-green transition-all text-xs"
                                                                                    required
                                                                                />
                                                                            </motion.div>
                                                                        )}
                                                                    </div>

                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">Instagram Link / Handle</label>
                                                                        <div className="relative">
                                                                            <Instagram className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75" size={18} />
                                                                            <input
                                                                                type="text"
                                                                                value={formData.instagram_link}
                                                                                onChange={(e) => setFormData({ ...formData, instagram_link: e.target.value })}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-4 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700"
                                                                                placeholder="@username or full URL"
                                                                            />
                                                                        </div>
                                                                    </div>
                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black text-padel-green uppercase tracking-[0.2em] ml-2">Region</label>
                                                                        <div className="relative">
                                                                            <MapPin className="absolute left-6 top-1/2 -translate-y-1/2 text-padel-green/75" size={20} />
                                                                            <select
                                                                                value={formData.region}
                                                                                onChange={(e) => setFormData({ ...formData, region: e.target.value })}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-16 pr-6 py-5 text-white focus:border-padel-green outline-none hover:border-white/20 transition-all font-bold appearance-none cursor-pointer"
                                                                            >
                                                                                <option value="" disabled>Select Region</option>
                                                                                <option value="Eastern Cape">Eastern Cape</option>
                                                                                <option value="Free State">Free State</option>
                                                                                <option value="Gauteng">Gauteng</option>
                                                                                <option value="KwaZulu-Natal">KwaZulu-Natal</option>
                                                                                <option value="Limpopo">Limpopo</option>
                                                                                <option value="Mpumalanga">Mpumalanga</option>
                                                                                <option value="Northern Cape">Northern Cape</option>
                                                                                <option value="North West">North West</option>
                                                                                <option value="Western Cape">Western Cape</option>
                                                                            </select>
                                                                            <ChevronDown className="absolute right-6 top-1/2 -translate-y-1/2 text-padel-green/75 pointer-events-none" size={20} />
                                                                        </div>
                                                                    </div>
                                                                    <div className="md:col-span-2"><PlayerPreferenceFields value={formData} onChange={setFormData} desktop />
                                            {detailsError && <p role="alert" className="text-sm text-red-300">{detailsError} <button type="button" onClick={() => setDetailsRetry(value => value + 1)} className="underline">Retry</button></p>}
                                            <PlayerProfileDetailsFields playerId={player?.id} value={formData} onChange={setFormData} disabled={!detailsReady || saving} onBusyChange={setProofUploading} /></div>
                                                                    <div className="space-y-2">
                                                                        <label className="text-[10px] font-black text-padel-green uppercase tracking-[0.2em] ml-2">Racket Brand</label>
                                                                        <div className="relative space-y-3">
                                                                            <select
                                                                                value={['Adidas', 'Babolat', 'Bull Padel', 'Nox', 'Varlion', 'Oxdog', 'Wilson', 'Head', 'Siux'].includes(formData.racket_brand) ? formData.racket_brand : (formData.racket_brand ? 'Other' : '')}
                                                                                onChange={(e) => {
                                                                                    const val = e.target.value;
                                                                                    if (val === 'Other') {
                                                                                        setFormData({ ...formData, racket_brand: 'Other' });
                                                                                    } else {
                                                                                        setFormData({ ...formData, racket_brand: val });
                                                                                    }
                                                                                }}
                                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl px-6 py-5 text-white focus:border-padel-green outline-none hover:border-white/20 transition-all font-bold appearance-none cursor-pointer"
                                                                            >
                                                                                <option value="" disabled>Select Brand</option>
                                                                                <option value="Adidas">Adidas</option>
                                                                                <option value="Babolat">Babolat</option>
                                                                                <option value="Bull Padel">Bull Padel</option>
                                                                                <option value="Nox">Nox</option>
                                                                                <option value="Varlion">Varlion</option>
                                                                                <option value="Oxdog">Oxdog</option>
                                                                                <option value="Wilson">Wilson</option>
                                                                                <option value="Head">Head</option>
                                                                                <option value="Siux">Siux</option>
                                                                                <option value="Other">Other</option>
                                                                            </select>
                                                                            <ChevronDown className="absolute right-6 top-6 text-padel-green/75 pointer-events-none" size={20} />

                                                                            {(formData.racket_brand === 'Other' || (!['Adidas', 'Babolat', 'Bull Padel', 'Nox', 'Varlion', 'Oxdog', 'Wilson', 'Head', 'Siux', ''].includes(formData.racket_brand))) && (
                                                                                <input
                                                                                    type="text"
                                                                                    value={formData.racket_brand === 'Other' ? '' : formData.racket_brand}
                                                                                    onChange={(e) => setFormData({ ...formData, racket_brand: e.target.value })}
                                                                                    placeholder="Specify your brand"
                                                                                    className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl px-6 py-4 text-white focus:border-padel-green outline-none hover:border-white/20 transition-all font-bold"
                                                                                    required
                                                                                />
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                </div>

                                                                <div className="space-y-2">
                                                                    <label className="text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-4">Player Biography</label>
                                                                    <div className="relative">
                                                                        <Briefcase className="absolute left-4 top-6 text-padel-green/75" size={18} />
                                                                        <textarea
                                                                            value={formData.bio}
                                                                            onChange={(e) => setFormData({ ...formData, bio: e.target.value })}
                                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-4 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 min-h-[120px]"
                                                                            placeholder="Tell us about your padel journey..."
                                                                        />
                                                                    </div>
                                                                </div>
                                                                <div className="md:col-span-2 space-y-2">
                                                                    <label className="text-[10px] font-black text-gray-500 uppercase tracking-[0.3em] ml-2">Sponsors (comma separated)</label>
                                                                    <div className="relative">
                                                                        <ShieldCheck className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-600" size={18} />
                                                                        <input
                                                                            type="text"
                                                                            value={formData.sponsors}
                                                                            onChange={(e) => setFormData({ ...formData, sponsors: e.target.value })}
                                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-4 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700"
                                                                            placeholder="Babolat, Nike, Red Bull, etc."
                                                                        />
                                                                    </div>
                                                                </div>
                                                                <div className="space-y-2">
                                                                    <label className="text-[10px] font-black text-gray-500 uppercase tracking-[0.3em] ml-2">Category / Division</label>
                                                                    <div className="relative">
                                                                        <Briefcase className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-600" size={18} />
                                                                        <select
                                                                            value={formData.category}
                                                                            onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl pl-12 pr-10 py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold appearance-none cursor-pointer"
                                                                        >
                                                                            <option value="" disabled>Select Category</option>
                                                                            <optgroup label="Men's" className="bg-[#0a0a0a]">
                                                                                <option value="Men's Open (Pro/Elite)">Men's Open (Pro/Elite)</option>
                                                                                <option value="Men's Advanced">Men's Advanced</option>
                                                                                <option value="Men's Intermediate">Men's Intermediate</option>
                                                                            </optgroup>
                                                                            <optgroup label="Ladies" className="bg-[#0a0a0a]">
                                                                                <option value="Ladies Open (Pro/Elite)">Ladies Open (Pro/Elite)</option>
                                                                                <option value="Ladies Advanced">Ladies Advanced</option>
                                                                                <option value="Ladies Intermediate">Ladies Intermediate</option>
                                                                            </optgroup>
                                                                        </select>
                                                                        <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-gray-600">
                                                                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                                                            </svg>
                                                                        </div>
                                                                    </div>
                                                                </div>

                                                                <div className="pt-8 border-t border-white/5 flex flex-col md:flex-row items-center justify-between gap-6">
                                                                    <p className="text-[10px] font-black text-gray-600 uppercase tracking-widest leading-loose">
                                                                        By saving, you agree to updated profile data <br />
                                                                        being displayed on public community leaderboards.
                                                                    </p>
                                                                    <div className="flex flex-col sm:flex-row items-center gap-4 w-full md:w-auto">
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setIsEditing(false)}
                                                                            className="w-full sm:w-auto bg-white/5 text-white font-black uppercase tracking-widest px-10 py-5 rounded-2xl border border-white/10 hover:bg-white/10 transition-all font-bold"
                                                                        >
                                                                            Cancel
                                                                        </button>
                                                                        <button
                                                                            type="submit"
                                                                            disabled={saving}
                                                                            className="w-full sm:w-auto bg-padel-green text-black font-black uppercase tracking-widest px-10 py-5 rounded-2xl flex items-center justify-center gap-3 hover:bg-white hover:scale-105 transition-all shadow-xl shadow-padel-green/10 disabled:opacity-50 group active:scale-95 whitespace-nowrap"
                                                                        >
                                                                            <Save size={20} className="group-hover:rotate-12 transition-transform" />
                                                                            {saving ? 'Syncing...' : 'Save Profile'}
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            </fieldset>
                                                        </motion.form>
                                                    )}
                                                </motion.div>
                                            )}
                                        </AnimatePresence>
                                    </motion.div>
                                )}

                                {/* Payment Transactions Section */}
                                {activeTab === 'rankings' && (
                                    <motion.div
                                        key="rankings"
                                        initial={{ opacity: 0, x: 20 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        exit={{ opacity: 0, x: -20 }}
                                        transition={{ duration: 0.2 }}
                                        onClick={() => {
                                            if (window.innerWidth < 1024 && !isMobileAccordionOpen) {
                                                setIsMobileAccordionOpen(true);
                                            }
                                        }}
                                        className={`bg-neutral-950/35 backdrop-blur-2xl border-t border-yellow-500/25 border-x border-yellow-500/15 border-b border-yellow-500/10 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85),0_0_40px_rgba(234,179,8,0.08)] rounded-[2.5rem] ${isMobileAccordionOpen ? 'p-8 lg:p-12' : 'py-5 px-6 lg:p-8 cursor-pointer lg:cursor-default'} relative overflow-hidden`}
                                    >
                                        <motion.div
                                            animate={{ scale: [1, 1.15, 0.9, 1], x: [0, 20, -15, 0], y: [0, -15, 10, 0] }}
                                            transition={{ duration: 15, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -top-20 left-10 w-72 h-72 rounded-full bg-yellow-500/10 blur-[90px] pointer-events-none"
                                        />
                                        <motion.div
                                            animate={{ scale: [1, 0.9, 1.1, 1], x: [0, -15, 20, 0], y: [0, 15, -10, 0] }}
                                            transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -bottom-20 right-10 w-72 h-72 rounded-full bg-yellow-500/10 blur-[90px] pointer-events-none"
                                        />

                                        <div
                                            onClick={(e) => {
                                                if (window.innerWidth < 1024) {
                                                    e.stopPropagation();
                                                    setIsMobileAccordionOpen(!isMobileAccordionOpen);
                                                }
                                            }}
                                            className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 cursor-pointer lg:cursor-default relative z-10 ${isMobileAccordionOpen ? 'mb-4 lg:mb-8' : 'mb-0'}`}
                                        >
                                            <div className="flex items-center justify-between w-full">
                                                <div className="flex items-center gap-4">
                                                    <div className="p-2.5 rounded-xl bg-yellow-500/10 border border-yellow-500/20 text-yellow-500 shadow-[0_0_15px_rgba(234,179,8,0.15)] flex items-center justify-center shrink-0">
                                                        <TrendingUp size={24} />
                                                    </div>
                                                    <div className="flex flex-col min-w-0">
                                                        <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg truncate">
                                                            RANKINGS POINTS BREAKDOWN
                                                        </h4>
                                                        {rankingRefreshError && <p role="alert" className="text-xs text-amber-300">Some rankings could not refresh. Showing saved results.</p>}
                                                    </div>
                                                </div>
                                                <div className="lg:hidden">
                                                    <ChevronDown className={`text-yellow-500 transition-transform duration-300 ${isMobileAccordionOpen ? 'rotate-180' : ''}`} size={24} />
                                                </div>
                                            </div>
                                        </div>

                                        <AnimatePresence mode="wait">
                                            {(isMobileAccordionOpen || window.innerWidth >= 1024) && (
                                                <motion.div
                                                    initial={{ height: 0, opacity: 0 }}
                                                    animate={{ height: "auto", opacity: 1 }}
                                                    exit={{ height: 0, opacity: 0 }}
                                                    className="overflow-hidden space-y-6 pt-6"
                                                >
                                                    {/* Small ranking list select pills */}
                                                    {player.rankings && player.rankings.length > 0 && (
                                                        <div className="relative z-10 flex flex-wrap gap-1.5 bg-white/[0.03] backdrop-blur-md p-1 rounded-xl w-fit border border-white/10">
                                                            {liveRankings.map((r, i) => {
                                                                const isSelected = selectedRankingForBreakdown === r
                                                                    || (selectedRankingForBreakdown
                                                                        && selectedRankingForBreakdown.org === r.org
                                                                        && selectedRankingForBreakdown.age_group === r.age_group
                                                                        && displayedBreakdown.match_type === r.match_type);
                                                                return (
                                                                    <button
                                                                        key={i}
                                                                        onClick={() => setSelectedRankingForBreakdown(r)}
                                                                        className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all ${isSelected
                                                                            ? 'bg-padel-green text-black font-extrabold shadow-lg shadow-padel-green/20'
                                                                            : 'text-gray-400 hover:text-white hover:bg-white/[0.08]'
                                                                            }`}
                                                                    >
                                                                        {(r.org || 'SAPA').split(' ')[0]} ({r.age_group || 'Open'})
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                    )}

                                                    {selectedRankingForBreakdown ? (
                                                        <div className="relative z-10 space-y-6">
                                                            {isSapaRankingDate(displayedBreakdown.verifiedResultEdition) && <p className="text-xs text-gray-400">
                                                                Verified results edition <time dateTime={displayedBreakdown.verifiedResultEdition}>{formatSapaRankingEditionDate(displayedBreakdown.verifiedResultEdition)}</time>
                                                            </p>}
                                                            {/* Header Stats */}
                                                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                                                <div className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-4 text-center hover:bg-white/[0.06] transition-all duration-300">
                                                                    <p className="text-[9px] font-black text-gray-500 uppercase tracking-widest mb-1">{displayedBreakdown.verifiedResultEdition ? 'Standing' : 'Current Standing'}</p>
                                                                    <p className="text-2xl font-black text-padel-green">#{displayedBreakdown.rank}</p>
                                                                </div>
                                                                <div className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-4 text-center hover:bg-white/[0.06] transition-all duration-300">
                                                                    <p className="text-[9px] font-black text-gray-500 uppercase tracking-widest mb-1">Total Points</p>
                                                                    <p className="text-2xl font-black text-white">{displayedBreakdown.points}</p>
                                                                </div>
                                                                <div className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-4 text-center hover:bg-white/[0.06] transition-all duration-300">
                                                                    <p className="text-[9px] font-black text-gray-500 uppercase tracking-widest mb-1">Match Type</p>
                                                                    <p className="text-xs font-bold text-gray-300 uppercase mt-2">{displayedBreakdown.match_type}</p>
                                                                </div>
                                                            </div>

                                                            {/* Desktop Table View */}
                                                            <div className="hidden md:block bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl overflow-hidden">
                                                                <div className="overflow-x-auto">
                                                                    <table className="w-full text-left border-collapse">
                                                                        <thead>
                                                                            <tr className="bg-white/[0.05] border-b border-white/10">
                                                                                <th className="py-4 px-6 font-black text-[9px] text-gray-400 uppercase tracking-wider">Date</th>
                                                                                <th className="py-4 px-6 font-black text-[9px] text-gray-400 uppercase tracking-wider">Tournament Name | Class</th>
                                                                                <th className="py-4 px-6 font-black text-[9px] text-gray-400 uppercase tracking-wider text-center">Standing</th>
                                                                                <th className="py-4 px-6 font-black text-[9px] text-gray-400 uppercase tracking-wider">Type</th>
                                                                                <th className="py-4 px-6 font-black text-[9px] text-gray-400 uppercase tracking-wider text-right">Points</th>
                                                                            </tr>
                                                                        </thead>
                                                                        <tbody>
                                                                            {displayedBreakdown.details && displayedBreakdown.details.length > 0 ? (
                                                                                displayedBreakdown.details.map((item, idx) => (
                                                                                    <tr key={idx} className="border-b border-white/10 hover:bg-white/[0.05] transition-colors">
                                                                                        <td className="py-4 px-6 text-xs text-gray-400 font-medium whitespace-nowrap">{item.date}</td>
                                                                                        <td className="py-4 px-6">
                                                                                            <div className="font-bold text-xs text-white">{item.name}</div>
                                                                                            {item.class && <div className="text-[9px] text-padel-green font-bold uppercase mt-0.5">{item.class}</div>}
                                                                                        </td>
                                                                                        <td className="py-4 px-6 text-xs font-black text-center text-white">{item.place}</td>
                                                                                        <td className="py-4 px-6">
                                                                                            <span className="inline-block px-2 py-0.5 rounded-full bg-white/[0.05] border border-white/10 text-[9px] font-black text-gray-400 uppercase tracking-wider whitespace-nowrap">
                                                                                                {item.event_type}
                                                                                            </span>
                                                                                        </td>
                                                                                        <td className="py-4 px-6 text-xs font-black text-right text-padel-green whitespace-nowrap">+{item.points}</td>
                                                                                    </tr>
                                                                                ))
                                                                            ) : (
                                                                                <tr>
                                                                                    <td colSpan="5" className="py-12 text-center text-xs text-gray-500 font-bold uppercase tracking-wider">
                                                                                        No tournaments counted yet or detailed breakdown pending sync.
                                                                                    </td>
                                                                                </tr>
                                                                            )}
                                                                        </tbody>
                                                                    </table>
                                                                </div>
                                                            </div>

                                                            {/* Mobile Card list */}
                                                            <div className="block md:hidden space-y-3">
                                                                {displayedBreakdown.details && displayedBreakdown.details.length > 0 ? (
                                                                    displayedBreakdown.details.map((item, idx) => (
                                                                        <div key={idx} className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-4 space-y-3 hover:bg-white/[0.06] transition-all duration-300">
                                                                            <div className="flex justify-between items-start gap-2">
                                                                                <div className="min-w-0">
                                                                                    <h5 className="font-bold text-xs text-white uppercase tracking-tight">{item.name}</h5>
                                                                                    {item.class && <p className="text-[9px] text-padel-green font-black uppercase mt-0.5">{item.class}</p>}
                                                                                </div>
                                                                                <div className="text-right shrink-0">
                                                                                    <span className="text-xs font-black text-padel-green">+{item.points} PTS</span>
                                                                                </div>
                                                                            </div>
                                                                            <div className="flex justify-between items-center text-[9px] text-gray-400 font-bold uppercase tracking-wider pt-2.5 border-t border-white/10">
                                                                                <div>{item.date}</div>
                                                                                <div className="flex gap-2">
                                                                                    <span>Standing: {item.place}</span>
                                                                                    <span>•</span>
                                                                                    <span className="text-gray-500">{item.event_type}</span>
                                                                                </div>
                                                                            </div>
                                                                        </div>
                                                                    ))
                                                                ) : (
                                                                    <div className="text-center py-8 text-xs text-gray-500 font-bold uppercase tracking-wider bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl">
                                                                        No tournaments counted yet or detailed breakdown pending sync.
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <div className="relative z-10 py-12 text-center text-xs text-gray-500 font-bold uppercase tracking-wider">
                                                            No rankings details available.
                                                        </div>
                                                    )}
                                                </motion.div>
                                            )}
                                        </AnimatePresence>
                                    </motion.div>
                                )}

                                {activeTab === 'payments' && (
                                    <motion.div
                                        key="payments"
                                        initial={{ opacity: 0, x: 20 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        exit={{ opacity: 0, x: -20 }}
                                        transition={{ duration: 0.2 }}
                                        onClick={() => {
                                            if (window.innerWidth < 1024 && !isMobileAccordionOpen) {
                                                setIsMobileAccordionOpen(true);
                                            }
                                        }}
                                        className={`bg-neutral-950/35 backdrop-blur-2xl border-t border-blue-500/25 border-x border-blue-500/15 border-b border-blue-500/10 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85),0_0_40px_rgba(59,130,246,0.08)] rounded-[2.5rem] ${isMobileAccordionOpen ? 'p-8 lg:p-12' : 'py-5 px-6 lg:p-8 cursor-pointer lg:cursor-default'} relative overflow-hidden`}
                                    >
                                        <motion.div
                                            animate={{ scale: [1, 1.15, 0.9, 1], x: [0, 20, -15, 0], y: [0, -15, 10, 0] }}
                                            transition={{ duration: 15, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -top-20 left-10 w-72 h-72 rounded-full bg-blue-500/10 blur-[90px] pointer-events-none"
                                        />
                                        <motion.div
                                            animate={{ scale: [1, 0.9, 1.1, 1], x: [0, -15, 20, 0], y: [0, 15, -10, 0] }}
                                            transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -bottom-20 right-10 w-72 h-72 rounded-full bg-blue-500/10 blur-[90px] pointer-events-none"
                                        />

                                        <div
                                            onClick={(e) => {
                                                if (window.innerWidth < 1024) {
                                                    e.stopPropagation();
                                                    setIsMobileAccordionOpen(!isMobileAccordionOpen);
                                                }
                                            }}
                                            className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 cursor-pointer lg:cursor-default relative z-10 ${isMobileAccordionOpen ? 'mb-10' : 'mb-0'}`}
                                        >
                                            <div className="flex items-center justify-between w-full">
                                                <div className="flex items-center gap-4">
                                                    <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400 shadow-[0_0_15px_rgba(59,130,246,0.15)] flex items-center justify-center shrink-0">
                                                        <CreditCard size={24} />
                                                    </div>
                                                    <div className="flex flex-col min-w-0">
                                                        <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg truncate">
                                                            PAYMENT TRANSACTIONS
                                                        </h4>
                                                    </div>
                                                </div>
                                                <div className="lg:hidden">
                                                    <ChevronDown className={`text-blue-400 transition-transform duration-300 ${isMobileAccordionOpen ? 'rotate-180' : ''}`} size={24} />
                                                </div>
                                            </div>
                                        </div>

                                        <AnimatePresence mode="wait">
                                            {(isMobileAccordionOpen || window.innerWidth >= 1024) && (
                                                <motion.div
                                                    initial={{ height: 0, opacity: 0 }}
                                                    animate={{ height: "auto", opacity: 1 }}
                                                    exit={{ height: 0, opacity: 0 }}
                                                    className="overflow-hidden pt-6"
                                                >
                                                    {transactionsLoading ? (
                                                        <div className="flex flex-col items-center justify-center py-12">
                                                            <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mb-4" />
                                                            <p className="text-gray-500 text-xs font-black uppercase tracking-widest">Fetching payment history...</p>
                                                        </div>
                                                    ) : transactions.length === 0 ? (
                                                        <div className="bg-white/[0.03] backdrop-blur-md rounded-3xl p-12 text-center border border-white/10">
                                                            <AlertCircle className="w-12 h-12 text-gray-700 mx-auto mb-4" />
                                                            <p className="text-gray-500 font-bold uppercase tracking-widest text-sm">No transactions found</p>
                                                            <p className="text-gray-600 text-xs mt-2">Payments are processed securely via Paystack</p>
                                                        </div>
                                                    ) : (
                                                        <div className="space-y-4">
                                                            <div className="hidden md:grid grid-cols-5 gap-4 px-6 py-4 bg-white/[0.03] border border-white/10 rounded-2xl text-[10px] font-black uppercase tracking-widest text-gray-500">
                                                                <div>Reference</div>
                                                                <div>Date</div>
                                                                <div>Type</div>
                                                                <div>Amount</div>
                                                                <div className="text-right">Status</div>
                                                            </div>

                                                            {currentTransactionsList.map((trx) => (
                                                                <div key={`${trx.kind}-${trx.refundId || trx.paymentId || trx.id}`} className={`group bg-white/[0.03] backdrop-blur-md border rounded-2xl p-6 transition-all duration-300 flex flex-col md:grid md:grid-cols-5 md:items-center gap-4 hover:bg-white/[0.08] ${trx.kind === 'refund' ? 'border-orange-500/20 hover:border-orange-500/30' : 'border-white/10 hover:border-white/20'}`}>
                                                                    <div className="flex flex-col text-sm border-b md:border-none border-white/10 pb-2 md:pb-0">
                                                                        <span className="md:hidden text-[8px] font-black text-gray-500 uppercase tracking-widest mb-1">Reference</span>
                                                                        <span className="font-mono text-gray-400">{trx.id}</span>
                                                                        {trx.kind === 'refund' && trx.relatedReference && (
                                                                            <span className="text-[9px] text-gray-600 font-mono mt-1">Payment: {trx.relatedReference}</span>
                                                                        )}
                                                                    </div>
                                                                    <div className="flex flex-col text-sm">
                                                                        <span className="md:hidden text-[8px] font-black text-gray-500 uppercase tracking-widest mb-1">Date</span>
                                                                        <span className="text-gray-200">{trx.date}</span>
                                                                    </div>
                                                                    <div className="flex flex-col text-sm">
                                                                        <span className="md:hidden text-[8px] font-black text-gray-500 uppercase tracking-widest mb-1">Type</span>
                                                                        <div className="flex flex-col gap-0.5">
                                                                            <span className="text-white font-black uppercase text-[10px] tracking-tight flex items-center gap-1.5">
                                                                                {trx.kind === 'refund' && <RotateCcw size={12} className="text-orange-400 shrink-0" />}
                                                                                {trx.kind === 'refund'
                                                                                    ? (trx.reason || 'Refund')
                                                                                    : (trx.payment_type?.replace('_', ' ') || 'Payment')}
                                                                            </span>
                                                                            {trx.event_name && (
                                                                                <span className={`text-[10px] font-bold ${trx.kind === 'refund' ? 'text-orange-300/80' : 'text-padel-green'}`}>
                                                                                    {trx.event_name}
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                    <div className="flex flex-col text-sm">
                                                                        <span className="md:hidden text-[8px] font-black text-gray-500 uppercase tracking-widest mb-1">Amount</span>
                                                                        <span className={`font-black ${
                                                                            trx.kind === 'refund'
                                                                                ? 'text-orange-400'
                                                                                : trx.status?.toLowerCase() === 'success'
                                                                                    ? 'text-white'
                                                                                    : 'text-gray-500 line-through'
                                                                        }`}>{trx.amount}</span>
                                                                        {trx.kind === 'payment' && trx.refundedTotal > 0 && trx.status?.toLowerCase() !== 'refunded' && (
                                                                            <span className="text-[9px] text-orange-400 font-bold mt-1">
                                                                                -{formatTransactionAmount(trx.refundedTotal)} refunded
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div className="flex flex-col items-start md:items-end">
                                                                        <span className="md:hidden text-[8px] font-black text-gray-500 uppercase tracking-widest mb-1">Status</span>
                                                                        <span className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest ${
                                                                            trx.kind === 'refund'
                                                                                ? trx.status?.toLowerCase() === 'refunded'
                                                                                    ? 'bg-orange-500/20 text-orange-400 border border-orange-500/20'
                                                                                    : trx.status?.toLowerCase().includes('failed') || trx.status?.toLowerCase().includes('issue')
                                                                                        ? 'bg-red-500/20 text-red-500 border border-red-500/20'
                                                                                        : 'bg-amber-500/20 text-amber-400 border border-amber-500/20'
                                                                                : trx.status?.toLowerCase() === 'success'
                                                                                    ? 'bg-padel-green text-black'
                                                                                    : trx.status?.toLowerCase() === 'refunded'
                                                                                        ? 'bg-orange-500/20 text-orange-400 border border-orange-500/20'
                                                                                        : trx.status?.toLowerCase() === 'failed'
                                                                                            ? 'bg-red-500/20 text-red-500 border border-red-500/20'
                                                                                            : 'bg-yellow-500/20 text-yellow-400 border border-yellow-500/20'
                                                                        }`}>
                                                                            {trx.status}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            ))}

                                                            {transactions.length > transactionsPerPage && (
                                                                <div className="flex justify-between items-center mt-8 px-2">
                                                                    <span className="text-gray-500 text-[10px] font-black uppercase tracking-widest">
                                                                        Page {currentTransactionPage} of {totalTransactionPages}
                                                                    </span>
                                                                    <div className="flex gap-2">
                                                                        <button
                                                                            onClick={() => setCurrentTransactionPage(prev => Math.max(prev - 1, 1))}
                                                                            disabled={currentTransactionPage === 1}
                                                                            className="px-4 py-2 bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl text-[10px] font-black uppercase tracking-widest text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 shadow-xl"
                                                                        >
                                                                            Prev
                                                                        </button>
                                                                        <button
                                                                            onClick={() => setCurrentTransactionPage(prev => Math.min(prev + 1, totalTransactionPages))}
                                                                            disabled={currentTransactionPage === totalTransactionPages}
                                                                            className="px-4 py-2 bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl text-[10px] font-black uppercase tracking-widest text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 shadow-xl"
                                                                        >
                                                                            Next
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            )}

                                                            <p className="text-[10px] text-gray-600 font-bold uppercase tracking-[0.2em] text-center pt-8">
                                                                Only your 50 most recent transactions are displayed.
                                                            </p>
                                                        </div>
                                                    )}
                                                </motion.div>
                                            )}
                                        </AnimatePresence>
                                    </motion.div>
                                )}


                                {activeTab === 'events' && (
                                    <motion.div
                                        key="events"
                                        initial={{ opacity: 0, x: 20 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        exit={{ opacity: 0, x: -20 }}
                                        transition={{ duration: 0.2 }}
                                        onClick={() => {
                                            if (window.innerWidth < 1024 && !isMobileAccordionOpen) {
                                                setIsMobileAccordionOpen(true);
                                            }
                                        }}
                                        className={`bg-neutral-950/35 backdrop-blur-2xl border-t border-purple-500/25 border-x border-purple-500/15 border-b border-purple-500/10 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85),0_0_40px_rgba(168,85,247,0.08)] rounded-[2.5rem] ${isMobileAccordionOpen ? 'p-8 lg:p-12' : 'py-5 px-6 lg:p-8 cursor-pointer lg:cursor-default'} relative overflow-hidden`}
                                    >
                                        <motion.div
                                            animate={{ scale: [1, 1.15, 0.9, 1], x: [0, 20, -15, 0], y: [0, -15, 10, 0] }}
                                            transition={{ duration: 15, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -top-20 left-10 w-72 h-72 rounded-full bg-purple-500/10 blur-[90px] pointer-events-none"
                                        />
                                        <motion.div
                                            animate={{ scale: [1, 0.9, 1.1, 1], x: [0, -15, 20, 0], y: [0, 15, -10, 0] }}
                                            transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -bottom-20 right-10 w-72 h-72 rounded-full bg-purple-500/10 blur-[90px] pointer-events-none"
                                        />

                                        <div className="relative z-10">
                                            <div
                                                onClick={(e) => {
                                                    if (window.innerWidth < 1024) {
                                                        e.stopPropagation();
                                                        setIsMobileAccordionOpen(!isMobileAccordionOpen);
                                                    }
                                                }}
                                                className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 cursor-pointer lg:cursor-default ${isMobileAccordionOpen ? 'mb-4 lg:mb-8' : 'mb-0'}`}
                                            >
                                                <div className="flex items-center justify-between w-full">
                                                    <div className="flex items-center gap-4">
                                                        <div className="p-2.5 rounded-xl bg-purple-500/10 border border-purple-500/20 text-purple-400 shadow-[0_0_15px_rgba(168,85,247,0.15)] flex items-center justify-center shrink-0">
                                                            <CalendarIcon size={24} />
                                                        </div>
                                                        <div className="flex flex-col min-w-0">
                                                            <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg truncate">
                                                                {currentTab === 'upcoming' ? 'MY UPCOMING EVENTS' : currentTab === 'pending' ? 'MY PENDING PAYMENTS' : 'MY PAST EVENTS'}
                                                            </h4>
                                                        </div>
                                                    </div>
                                                    <div className="lg:hidden">
                                                        <ChevronDown className={`text-purple-400 transition-transform duration-300 ${isMobileAccordionOpen ? 'rotate-180' : ''}`} size={24} />
                                                    </div>
                                                </div>
                                            </div>

                                            <AnimatePresence mode="wait">
                                                {(isMobileAccordionOpen || window.innerWidth >= 1024) && (
                                                    <motion.div
                                                        initial={{ height: 0, opacity: 0 }}
                                                        animate={{ height: "auto", opacity: 1 }}
                                                        exit={{ height: 0, opacity: 0 }}
                                                        className="overflow-hidden pt-6"
                                                    >
                                                        {/* Switcher for Upcoming vs Past Events */}
                                                        <div className="flex gap-2 sm:gap-3 md:gap-4 mb-6 border-b border-white/10 pb-4 flex-wrap">
                                                            {pendingPaymentEvents.length > 0 && (
                                                                <button
                                                                    onClick={() => setEventViewTab('pending')}
                                                                    className={`md:px-5 md:py-3 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${currentTab === 'pending'
                                                                        ? 'bg-amber-500 border border-amber-500 text-black shadow-lg shadow-amber-500/20'
                                                                        : 'bg-white/[0.03] text-amber-500 hover:bg-white/[0.08] hover:text-amber-400 border border-amber-500/20 hover:border-amber-500/30'
                                                                        }`}
                                                                >
                                                                    Pending Payments ({pendingPaymentEvents.length})
                                                                </button>
                                                            )}
                                                            <button
                                                                onClick={() => setEventViewTab('upcoming')}
                                                                className={`md:px-5 md:py-3 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${currentTab === 'upcoming'
                                                                    ? 'bg-purple-500 border border-purple-500 text-white shadow-lg shadow-purple-500/20'
                                                                    : 'bg-white/[0.03] text-gray-400 hover:bg-white/[0.08] hover:text-white border border-white/10 hover:border-white/20'
                                                                    }`}
                                                            >
                                                                Upcoming ({upcomingEvents.length})
                                                            </button>
                                                            <button
                                                                onClick={() => setEventViewTab('past')}
                                                                className={`md:px-5 md:py-3 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${currentTab === 'past'
                                                                    ? 'bg-purple-500 border border-purple-500 text-white shadow-lg shadow-purple-500/20'
                                                                    : 'bg-white/[0.03] text-gray-400 hover:bg-white/[0.08] hover:text-white border border-white/10 hover:border-white/20'
                                                                    }`}
                                                            >
                                                                Complete ({pastEvents.length})
                                                            </button>
                                                        </div>

                                                        {loadingEvents ? (
                                                            <div className="flex items-center justify-center py-12">
                                                                <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-padel-green"></div>
                                                            </div>
                                                        ) : filteredEvents && filteredEvents.length > 0 ? (
                                                            <div className={currentTab === 'past' && pastEvents.length > 6 ? "max-h-[580px] overflow-y-auto pr-3 custom-scrollbar" : ""}>
                                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                                    {filteredEvents.map((event) => {
                                                                        let hoverBorder = 'hover:border-padel-green/50';
                                                                        let glowColor = 'bg-padel-green/10';
                                                                        let textColor = 'group-hover:text-padel-green';

                                                                        if (event.sapa_status === 'Major') {
                                                                            hoverBorder = 'hover:border-red-500/50';
                                                                            glowColor = 'bg-red-500/10';
                                                                            textColor = 'group-hover:text-red-400';
                                                                        } else if (event.sapa_status === 'Super Gold' || event.sapa_status === 'S Gold') {
                                                                            hoverBorder = 'hover:border-amber-500/50';
                                                                            glowColor = 'bg-amber-500/10';
                                                                            textColor = 'group-hover:text-amber-400';
                                                                        } else if (event.sapa_status === 'Gold') {
                                                                            hoverBorder = 'hover:border-yellow-500/50';
                                                                            glowColor = 'bg-yellow-500/10';
                                                                            textColor = 'group-hover:text-yellow-400';
                                                                        } else if (event.sapa_status === 'Silver') {
                                                                            hoverBorder = 'hover:border-gray-400/50';
                                                                            glowColor = 'bg-gray-400/10';
                                                                            textColor = 'group-hover:text-gray-300';
                                                                        } else if (event.sapa_status === 'Bronze') {
                                                                            hoverBorder = 'hover:border-orange-700/50';
                                                                            glowColor = 'bg-orange-700/10';
                                                                            textColor = 'group-hover:text-orange-400';
                                                                        } else if (event.sapa_status === 'FIP event') {
                                                                            hoverBorder = 'hover:border-blue-500/50';
                                                                            glowColor = 'bg-blue-500/10';
                                                                            textColor = 'group-hover:text-blue-400';
                                                                        }

                                                                        const hasPending = pendingPayments?.some(p => p.id === event.db_id);
                                                                        const showPendingRibbon = currentTab !== 'past' && event.isPaid && hasPending;
                                                                        const cta = currentTab !== 'past' ? resolveScheduleEntryCta(event) : null;
                                                                        const accent = getEventStatusColors(event.sapa_status).fill;

                                                                        return (
                                                                            <div key={event.id} className={`bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-6 ${hoverBorder} hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 group relative overflow-hidden flex flex-col justify-between`}>
                                                                                <div className={`absolute top-0 right-0 w-32 h-32 ${glowColor} rounded-full blur-3xl -mr-16 -mt-16 group-hover:opacity-100 opacity-50 transition-all`} />

                                                                                {showPendingRibbon ? (
                                                                                    <div className="absolute top-0 right-0 w-20 h-20 overflow-hidden z-20 pointer-events-none rounded-tr-2xl">
                                                                                        <div className="absolute top-0 right-0 translate-x-[30%] translate-y-[20%] rotate-45 bg-amber-500 text-black text-[7.5px] font-black uppercase tracking-wider py-1 w-[140%] text-center shadow-lg flex items-center justify-center gap-1">
                                                                                            <AlertCircle size={8} strokeWidth={4} />
                                                                                            PENDING
                                                                                        </div>
                                                                                    </div>
                                                                                ) : event.isPaid ? (
                                                                                    <div className="absolute top-0 right-0 w-20 h-20 overflow-hidden z-20 pointer-events-none rounded-tr-2xl">
                                                                                        <div className="absolute top-0 right-0 translate-x-[30%] translate-y-[20%] rotate-45 bg-[#ccff00] text-black text-[8px] font-black uppercase tracking-widest py-1 w-[140%] text-center shadow-lg flex items-center justify-center gap-1">
                                                                                            <CheckCircle2 size={8} strokeWidth={4} />
                                                                                            PAID
                                                                                        </div>
                                                                                    </div>
                                                                                ) : event.fromSchedule && !event.isRegistered ? (
                                                                                    <div className="absolute top-0 right-0 w-20 h-20 overflow-hidden z-20 pointer-events-none rounded-tr-2xl">
                                                                                        <div className="absolute top-0 right-0 translate-x-[30%] translate-y-[20%] rotate-45 bg-[#ccff00] text-black text-[7.5px] font-black uppercase tracking-wider py-1 w-[140%] text-center shadow-lg flex items-center justify-center gap-1">
                                                                                            <CalendarIcon size={8} strokeWidth={4} />
                                                                                            SCHEDULE
                                                                                        </div>
                                                                                    </div>
                                                                                ) : null}

                                                                                <div className="relative z-10 flex-1">
                                                                                    <div className="flex justify-between items-start mb-4">
                                                                                        <div className="flex flex-col">
                                                                                            <span className="text-[10px] font-black text-gray-500 uppercase tracking-[0.2em] mb-1">Date</span>
                                                                                            <span className="text-xs font-bold text-white">
                                                                                                {new Date(event.start_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                                                                                            </span>
                                                                                        </div>
                                                                                        <button
                                                                                            onClick={() => {
                                                                                                if (event.slug || event.db_id) {
                                                                                                    navigate(`/calendar/${event.slug || event.db_id}`);
                                                                                                } else {
                                                                                                    window.open(`https://www.rankedin.com/en/tournament/${event.id}`, '_blank');
                                                                                                }
                                                                                            }}
                                                                                            className="w-8 h-8 rounded-lg bg-white/[0.05] border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all hover:bg-padel-green/20 hover:border-padel-green/30 group/btn"
                                                                                        >
                                                                                            <ExternalLink size={14} className="group-hover/btn:scale-110 transition-transform" />
                                                                                        </button>
                                                                                    </div>

                                                                                    <h4 className={`text-lg font-black text-white mb-4 line-clamp-2 uppercase tracking-tight ${textColor} transition-colors`}>
                                                                                        {event.name || event.event_name}
                                                                                    </h4>

                                                                                    {cta && (
                                                                                        <motion.button
                                                                                            whileHover={{ scale: 1.02 }}
                                                                                            whileTap={{ scale: 0.98 }}
                                                                                            onClick={() => handleEntryCta(event, cta)}
                                                                                            className="w-full font-black uppercase tracking-widest text-[10px] py-3 rounded-xl hover:brightness-110 transition-all shadow-lg flex items-center justify-center gap-2 mt-2 group/pay"
                                                                                            style={{ backgroundColor: accent, color: getContrastTextForAccent(accent) }}
                                                                                        >
                                                                                            {cta.label}
                                                                                            <ArrowRight size={14} className="group-hover/pay:translate-x-0.5 transition-transform" />
                                                                                        </motion.button>
                                                                                    )}
                                                                                </div>
                                                                            </div>
                                                                        );
                                                                    })}
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            <div className="text-center py-16 bg-white/[0.03] backdrop-blur-md rounded-3xl border border-white/10 relative overflow-hidden">
                                                                <div className="absolute inset-0 bg-gradient-to-br from-padel-green/5 to-transparent opacity-50" />
                                                                <div className="relative z-10">
                                                                    <CalendarIcon className="w-12 h-12 text-white/5 mx-auto mb-4" />
                                                                    <p className="text-gray-500 font-black uppercase tracking-[0.2em] text-[10px]">
                                                                        {currentTab === 'upcoming' ? 'No upcoming events listed' : currentTab === 'pending' ? 'No pending payments listed' : 'No past events listed'}
                                                                    </p>
                                                                    <p className="text-gray-600 text-[9px] mt-2 font-bold uppercase tracking-widest">Connect your Rankedin profile to see your schedule</p>
                                                                </div>
                                                            </div>
                                                        )}
                                                    </motion.div>
                                                )}
                                            </AnimatePresence>
                                        </div>
                                    </motion.div>
                                )}

                                {activeTab === 'matches' && (
                                    <motion.div
                                        key="matches"
                                        initial={{ opacity: 0, x: 20 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        exit={{ opacity: 0, x: -20 }}
                                        transition={{ duration: 0.2 }}
                                        onClick={() => {
                                            if (window.innerWidth < 1024 && !isMobileAccordionOpen) {
                                                setIsMobileAccordionOpen(true);
                                            }
                                        }}
                                        className={`bg-neutral-950/35 backdrop-blur-2xl border-t border-orange-500/25 border-x border-orange-500/15 border-b border-orange-500/10 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.85),0_0_40px_rgba(249,115,22,0.08)] rounded-[2.5rem] ${isMobileAccordionOpen ? 'p-8 lg:p-12' : 'py-5 px-6 lg:p-8 cursor-pointer lg:cursor-default'} relative overflow-hidden`}
                                    >
                                        <motion.div
                                            animate={{ scale: [1, 1.15, 0.9, 1], x: [0, 20, -15, 0], y: [0, -15, 10, 0] }}
                                            transition={{ duration: 15, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -top-20 left-10 w-72 h-72 rounded-full bg-orange-500/10 blur-[90px] pointer-events-none"
                                        />
                                        <motion.div
                                            animate={{ scale: [1, 0.9, 1.1, 1], x: [0, -15, 20, 0], y: [0, 15, -10, 0] }}
                                            transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
                                            className="absolute -bottom-20 right-10 w-72 h-72 rounded-full bg-orange-500/10 blur-[90px] pointer-events-none"
                                        />

                                        <div className="relative z-10">
                                            <div
                                                onClick={(e) => {
                                                    if (window.innerWidth < 1024) {
                                                        e.stopPropagation();
                                                        setIsMobileAccordionOpen(!isMobileAccordionOpen);
                                                    }
                                                }}
                                                className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 cursor-pointer lg:cursor-default ${isMobileAccordionOpen ? 'mb-4 lg:mb-8' : 'mb-0'}`}
                                            >
                                                <div className="flex items-center justify-between w-full">
                                                    <div className="flex items-center gap-4">
                                                        <div className="p-2.5 rounded-xl bg-orange-500/10 border border-orange-500/20 text-orange-500 shadow-[0_0_15px_rgba(249,115,22,0.15)] flex items-center justify-center shrink-0">
                                                            <Trophy size={24} />
                                                        </div>
                                                        <div className="flex flex-col min-w-0">
                                                            <h4 className="font-black text-white uppercase tracking-wider text-sm sm:text-base lg:text-lg truncate">
                                                                {matchViewTab === 'upcoming' ? 'MY UPCOMING MATCHES' : 'MY PAST MATCHES'}
                                                            </h4>
                                                        </div>
                                                    </div>
                                                    <div className="lg:hidden">
                                                        <ChevronDown className={`text-orange-500 transition-transform duration-300 ${isMobileAccordionOpen ? 'rotate-180' : ''}`} size={24} />
                                                    </div>
                                                </div>
                                            </div>

                                            <AnimatePresence mode="wait">
                                                {(isMobileAccordionOpen || window.innerWidth >= 1024) && (
                                                    <motion.div
                                                        initial={{ height: 0, opacity: 0 }}
                                                        animate={{ height: "auto", opacity: 1 }}
                                                        exit={{ height: 0, opacity: 0 }}
                                                        className="overflow-hidden pt-6"
                                                    >
                                                        {loadingMatches && (matchViewTab === 'upcoming' || !matchHistory.archived) ? (
                                                            <div className="flex items-center justify-center py-12">
                                                                <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-orange-500"></div>
                                                            </div>
                                                        ) : (
                                                            <>
                                                                {/* Switcher for Upcoming vs Past Matches */}
                                                                <div className="flex gap-2 sm:gap-3 md:gap-4 mb-6 border-b border-white/10 pb-4">
                                                                    <button
                                                                        onClick={() => { setMatchViewTab('upcoming'); setCurrentMatchPage(1); }}
                                                                        className={`md:px-5 md:py-3 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${matchViewTab === 'upcoming'
                                                                            ? 'bg-orange-500 border border-orange-500 text-white shadow-lg shadow-orange-500/20'
                                                                            : 'bg-white/[0.03] text-gray-400 hover:bg-white/[0.08] hover:text-white border border-white/10 hover:border-white/20'
                                                                            }`}
                                                                    >
                                                                        Upcoming ({matchHistory.upcoming.length})
                                                                    </button>
                                                                    <button
                                                                        onClick={() => { setMatchViewTab('past'); setCurrentMatchPage(1); }}
                                                                        className={`md:px-5 md:py-3 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${matchViewTab === 'past'
                                                                            ? 'bg-orange-500 border border-orange-500 text-white shadow-lg shadow-orange-500/20'
                                                                            : 'bg-white/[0.03] text-gray-400 hover:bg-white/[0.08] hover:text-white border border-white/10 hover:border-white/20'
                                                                            }`}
                                                                    >
                                                                        Past ({matchHistory.history.length})
                                                                    </button>
                                                                </div>

                                                                {matchViewTab === 'upcoming' && matchHistory.upcomingUnavailable && (
                                                                    <p role="status" className="mb-3 text-sm text-white/80">
                                                                        The 4M match schedule could not be loaded. <button type="button" onClick={retryMatches} className="font-bold text-padel-green underline">Retry</button>
                                                                    </p>
                                                                )}
                                                                {(matchViewTab === 'upcoming' ? matchHistory.upcoming : matchHistory.history).length > 0 ? (
                                                                    <div className="space-y-4 max-h-[800px] overflow-y-auto pr-2 sm:pr-4 custom-scrollbar scroll-smooth">
                                                                        {matchViewTab === 'upcoming' ? (
                                                                            matchHistory.upcoming.map((match, idx) => {
                                                                                const info = match.Info || {};
                                                                                const date = profileFixtureDateLabel(match);
                                                                                const fixtureHref = nativePlayerFixtureHref(match);

                                                                                return (
                                                                                    <div key={`upcoming-${idx}`} className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-6 hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 group">
                                                                                        <div className="flex flex-col lg:flex-row justify-between gap-6">
                                                                                            <div className="flex-1 min-w-0">
                                                                                                <div className="flex items-center gap-3 mb-3 flex-wrap">
                                                                                                    {date && (
                                                                                                        <>
                                                                                                            <span className="text-[10px] font-black text-gray-500 uppercase tracking-widest">{date}</span>
                                                                                                            <span className="text-[10px] font-black text-white/30 uppercase tracking-widest">•</span>
                                                                                                        </>
                                                                                                    )}
                                                                                                    <span className="text-[10px] font-black text-orange-500 uppercase tracking-widest truncate max-w-[400px]">{info.EventName}</span>
                                                                                                </div>

                                                                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                                                                    <div className="p-3.5 rounded-xl border bg-white/[0.04] border-white/10 transition-colors duration-300 group-hover:bg-white/[0.08]">
                                                                                                        <p className="text-[8px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Team 1</p>
                                                                                                        <p className="text-sm font-bold text-white truncate">
                                                                                                            {info.Challenger?.Name || 'TBD'}
                                                                                                            {info.Challenger1?.Name && ` & ${info.Challenger1.Name}`}
                                                                                                        </p>
                                                                                                    </div>
                                                                                                    <div className="p-3.5 rounded-xl border bg-white/[0.04] border-white/10 transition-colors duration-300 group-hover:bg-white/[0.08]">
                                                                                                        <p className="text-[8px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Team 2</p>
                                                                                                        <p className="text-sm font-bold text-white truncate">
                                                                                                            {info.Challenged?.Name || 'TBD'}
                                                                                                            {info.Challenged1?.Name && ` & ${info.Challenged1.Name}`}
                                                                                                        </p>
                                                                                                    </div>
                                                                                                </div>

                                                                                                {(info.Court || info.Location || info.Venue) && (
                                                                                                    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-bold text-gray-400">
                                                                                                        {(info.Location || info.Venue) && (
                                                                                                            <div className="flex items-center gap-2 min-w-0 flex-1">
                                                                                                                <MapPin size={12} className="text-padel-green shrink-0" />
                                                                                                                <span className="truncate max-w-[500px] uppercase tracking-wider">{info.Location || info.Venue || 'Location TBD'}</span>
                                                                                                            </div>
                                                                                                        )}
                                                                                                        {info.Court && (
                                                                                                            <div className="flex items-center gap-1.5 bg-orange-500/[0.08] text-orange-500 px-2.5 py-1 rounded-lg border border-orange-500/30 backdrop-blur-sm shadow-lg shadow-orange-500/5">
                                                                                                                <span className="text-[10px] font-black uppercase tracking-widest whitespace-nowrap">{info.Court}</span>
                                                                                                            </div>
                                                                                                        )}
                                                                                                    </div>
                                                                                                )}
                                                                                            </div>

                                                                                            <div className="flex flex-col items-center lg:items-end justify-center min-w-[140px] pt-4 lg:pt-0 border-t lg:border-t-0 border-white/10">
                                                                                                <div className="px-5 py-2 rounded-full text-[10px] font-black uppercase tracking-[0.15em] bg-orange-500/[0.08] text-orange-500 border border-orange-500/30 shadow-lg backdrop-blur-sm">
                                                                                                    {profileFixtureStatusLabel(match)}
                                                                                                </div>
                                                                                                {fixtureHref && (
                                                                                                    <div className="mt-2 flex flex-col items-center gap-1 text-xs lg:items-end">
                                                                                                        <span className="text-white/70">{[info.NativeDivisionName, info.NativeRoundLabel].filter(Boolean).join(' · ')}</span>
                                                                                                        <Link to={fixtureHref} className="font-bold text-padel-green underline">View fixture</Link>
                                                                                                    </div>
                                                                                                )}
                                                                                            </div>
                                                                                        </div>
                                                                                    </div>
                                                                                );
                                                                            })
                                                                        ) : (
                                                                            <>
                                                                                {currentMatchesHistoryList.map((match, idx) => {
                                                                                    const info = match.Info || {};
                                                                                    const team1Won = info.Challenger?.IsWinner === true;
                                                                                    const team2Won = info.Challenged?.IsWinner === true;
                                                                                    const playerName = player?.name?.toLowerCase().trim();
                                                                                    const isOnTeam1 = info.Challenger?.Name?.toLowerCase().trim() === playerName || info.Challenger1?.Name?.toLowerCase().trim() === playerName;
                                                                                    const isOnTeam2 = info.Challenged?.Name?.toLowerCase().trim() === playerName || info.Challenged1?.Name?.toLowerCase().trim() === playerName;
                                                                                    // Fallback: if somehow we can't map the user, we just check if Team 1 won (old behavior)
                                                                                    const isProfileOwnerWinner = (isOnTeam1 || isOnTeam2) 
                                                                                        ? ((isOnTeam1 && team1Won) || (isOnTeam2 && team2Won))
                                                                                        : team1Won;
                                                                                    const date = info.Date;
                                                                                    const hasResult = match.Score?.Score && match.Score.Score.length > 0;

                                                                                    return (
                                                                                        <div key={`history-${idx}`} className="bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-2xl p-6 hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 group">
                                                                                            <div className="flex flex-col lg:flex-row justify-between gap-6">
                                                                                                <div className="flex-1 min-w-0">
                                                                                                    <div className="flex items-center gap-3 mb-3 flex-wrap">
                                                                                                        {date && (
                                                                                                            <>
                                                                                                                <span className="text-[10px] font-black text-gray-500 uppercase tracking-widest">{date}</span>
                                                                                                                <span className="text-[10px] font-black text-white/30 uppercase tracking-widest">•</span>
                                                                                                            </>
                                                                                                        )}
                                                                                                        <span className="text-[10px] font-black text-orange-500 uppercase tracking-widest truncate max-w-[400px]">{info.EventName}</span>
                                                                                                    </div>

                                                                                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                                                                        <div className={`p-3.5 rounded-xl border transition-colors duration-300 ${hasResult && team1Won ? 'bg-padel-green/[0.05] border-padel-green/30 ring-1 ring-padel-green/20' : 'bg-white/[0.04] border-white/10'}`}>
                                                                                                            <div className="flex justify-between items-center mb-1.5">
                                                                                                                <p className="text-[8px] font-black text-gray-500 uppercase tracking-widest">Team 1</p>
                                                                                                                {hasResult && team1Won && <Trophy size={10} className="text-padel-green" />}
                                                                                                            </div>
                                                                                                            <p className="text-sm font-bold text-white truncate">
                                                                                                                {info.Challenger?.Name || 'TBD'}
                                                                                                                {info.Challenger1?.Name && ` & ${info.Challenger1.Name}`}
                                                                                                            </p>
                                                                                                        </div>
                                                                                                        <div className={`p-3.5 rounded-xl border transition-colors duration-300 ${hasResult && team2Won ? 'bg-padel-green/[0.05] border-padel-green/30 ring-1 ring-padel-green/20' : 'bg-white/[0.04] border-white/10'}`}>
                                                                                                            <div className="flex justify-between items-center mb-1.5">
                                                                                                                <p className="text-[8px] font-black text-gray-500 uppercase tracking-widest">Team 2</p>
                                                                                                                {hasResult && team2Won && <Trophy size={10} className="text-padel-green" />}
                                                                                                            </div>
                                                                                                            <p className="text-sm font-bold text-white truncate">
                                                                                                                {info.Challenged?.Name || 'TBD'}
                                                                                                                {info.Challenged1?.Name && ` & ${info.Challenged1.Name}`}
                                                                                                            </p>
                                                                                                        </div>
                                                                                                    </div>

                                                                                                    {(info.Court || info.Location || info.Venue) && (
                                                                                                        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-bold text-gray-400">
                                                                                                            {(info.Location || info.Venue) && (
                                                                                                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                                                                                                    <MapPin size={12} className="text-padel-green shrink-0" />
                                                                                                                    <span className="truncate max-w-[500px] uppercase tracking-wider">{info.Location || info.Venue || 'Location TBD'}</span>
                                                                                                                </div>
                                                                                                            )}
                                                                                                            {info.Court && (
                                                                                                                <div className="flex items-center gap-1.5 bg-white/[0.05] text-gray-300 px-2.5 py-1 rounded-lg border border-white/10 backdrop-blur-sm">
                                                                                                                    <span className="text-[10px] font-black uppercase tracking-widest whitespace-nowrap">{info.Court}</span>
                                                                                                                </div>
                                                                                                            )}
                                                                                                        </div>
                                                                                                    )}
                                                                                                </div>

                                                                                                <div className="flex flex-col items-center lg:items-end justify-center min-w-[140px] pt-4 lg:pt-0 border-t lg:border-t-0 border-white/10">
                                                                                                    {hasResult ? (
                                                                                                        <div className="flex flex-col items-center lg:items-end w-full gap-3">
                                                                                                            <div className="flex items-center gap-1.5">
                                                                                                                {match.Score?.Score?.map((set, sIdx) => (
                                                                                                                    <div key={sIdx} className="bg-white/[0.05] backdrop-blur-md px-2.5 py-1.5 rounded-lg text-xs font-black text-white border border-white/10 shadow-inner flex flex-col items-center min-w-[32px]">
                                                                                                                        <span className={set.Score1 > set.Score2 ? 'text-padel-green' : 'text-white/60'}>{set.Score1}</span>
                                                                                                                        <div className="w-full h-[1px] bg-white/10 my-0.5" />
                                                                                                                        <span className={set.Score2 > set.Score1 ? 'text-padel-green' : 'text-white/60'}>{set.Score2}</span>
                                                                                                                    </div>
                                                                                                                ))}
                                                                                                            </div>
                                                                                                            <div className={`px-5 py-2 rounded-full text-[10px] font-black uppercase tracking-[0.15em] shadow-lg ${isProfileOwnerWinner
                                                                                                                ? 'bg-padel-green text-black ring-1 ring-white/20'
                                                                                                                : 'bg-red-500/10 text-red-500 border border-red-500/20'
                                                                                                                }`}>
                                                                                                                {isProfileOwnerWinner ? 'Victory' : 'Defeat'}
                                                                                                            </div>
                                                                                                        </div>
                                                                                                    ) : (
                                                                                                        <div className="flex items-center gap-2 text-gray-500 bg-white/[0.03] backdrop-blur-md px-4 py-2 rounded-full border border-white/10">
                                                                                                            <CheckCircle2 size={12} />
                                                                                                            <span className="text-[10px] font-black uppercase tracking-widest">Played</span>
                                                                                                        </div>
                                                                                                    )}
                                                                                                </div>
                                                                                            </div>
                                                                                        </div>
                                                                                    );
                                                                                })}

                                                                                {matchHistory.history.length > matchesPerPage && (
                                                                                    <div className="flex justify-between items-center mt-8 px-2">
                                                                                        <span className="text-gray-500 text-[10px] font-black uppercase tracking-widest">
                                                                                            Page {currentMatchPage} of {totalMatchPages}
                                                                                        </span>
                                                                                        <div className="flex gap-2">
                                                                                            <button
                                                                                                onClick={() => setCurrentMatchPage(prev => Math.max(prev - 1, 1))}
                                                                                                disabled={currentMatchPage === 1}
                                                                                                className="px-4 py-2 bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl text-[10px] font-black uppercase tracking-widest text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 shadow-xl cursor-pointer"
                                                                                            >
                                                                                                Prev
                                                                                            </button>
                                                                                            <button
                                                                                                onClick={() => setCurrentMatchPage(prev => Math.min(prev + 1, totalMatchPages))}
                                                                                                disabled={currentMatchPage === totalMatchPages}
                                                                                                className="px-4 py-2 bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl text-[10px] font-black uppercase tracking-widest text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.08] hover:border-white/20 transition-all duration-300 shadow-xl cursor-pointer"
                                                                                            >
                                                                                                Next
                                                                                            </button>
                                                                                        </div>
                                                                                    </div>
                                                                                )}
                                                                            </>
                                                                        )}
                                                                    </div>
                                                                ) : (
                                                                    <div className="text-center py-16 bg-white/[0.03] backdrop-blur-md rounded-3xl border border-white/10 relative overflow-hidden">
                                                                        <div className="absolute inset-0 bg-gradient-to-br from-orange-500/5 to-transparent opacity-50" />
                                                                        <div className="relative z-10">
                                                                            <Trophy className="w-12 h-12 text-white/5 mx-auto mb-4" />
                                                                            <p className="text-gray-500 font-black uppercase tracking-[0.2em] text-[10px]">
                                                                                {matchViewTab === 'upcoming' ? (matchHistory.upcomingUnavailable ? 'Schedule unavailable' : 'No upcoming matches listed') : 'No past matches listed'}
                                                                            </p>
                                                                            <p className="text-gray-600 text-[9px] mt-2 font-bold uppercase tracking-widest">Linked ID: {player?.rankedin_id || 'Not Linked'}</p>
                                                                        </div>
                                                                    </div>
                                                                )}
                                                            </>
                                                        )}
                                                    </motion.div>
                                                )}
                                            </AnimatePresence>
                                        </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>
                    </div>
                </div>

                <LicensePaymentModal
                    isOpen={showPaymentModal}
                    onClose={() => setShowPaymentModal(false)}
                    beneficiaryPlayerId={player?.id}
                    onEditProfile={() => { setShowPaymentModal(false); setIsEditProfileModalOpen(true); setIsMobileEditingProfile(true); setIsEditing(true); }}
                    userEmail={player?.email}
                    userName={player?.name}
                    onPaymentSuccess={refetchPlayer}
                />

                {/* Edit Profile Modal */}
                <AnimatePresence>
                    {isEditProfileModalOpen && (
                        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 md:p-6">
                            {/* Backdrop overlay */}
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                onClick={() => setIsEditProfileModalOpen(false)}
                                className="absolute inset-0 bg-black/80 backdrop-blur-md"
                            />

                            {/* Modal Container */}
                            <motion.div
                                initial={{ opacity: 0, scale: 0.95, y: 20 }}
                                animate={{ opacity: 1, scale: 1, y: 0 }}
                                exit={{ opacity: 0, scale: 0.95, y: 20 }}
                                transition={{ type: 'spring', duration: 0.5 }}
                                className="relative w-full max-w-4xl max-h-[85vh] md:max-h-[90vh] bg-[#0a0a0a]/95 border border-white/10 backdrop-blur-xl rounded-[2rem] md:rounded-[2.5rem] p-5 md:p-10 shadow-2xl z-10 flex flex-col my-auto overflow-hidden"
                            >
                                {/* Glow accent */}
                                <div className="absolute top-0 right-0 w-64 h-64 bg-padel-green/5 rounded-full blur-[80px] -mr-32 -mt-32 pointer-events-none" />
                                <div className="absolute bottom-0 left-0 w-64 h-64 bg-purple-500/5 rounded-full blur-[80px] -ml-32 -mb-32 pointer-events-none" />

                                {/* Header */}
                                <div className="flex items-center justify-between mb-5 pb-4 border-b border-white/5 flex-shrink-0 relative z-10">
                                    <div className="flex flex-col gap-0.5">
                                        <h3 className="text-lg md:text-2xl font-black uppercase tracking-tight text-white flex items-center gap-3">
                                            <Edit3 className="text-padel-green w-5 h-5 md:w-6 md:h-6" />
                                            Edit Profile Details
                                        </h3>
                                        <p className="text-gray-500 text-[8px] md:text-xs uppercase tracking-widest">Update your personal information and play preferences</p>
                                    </div>
                                    <button
                                        onClick={() => setIsEditProfileModalOpen(false)}
                                        className="p-2 md:p-2.5 rounded-full bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white transition-all cursor-pointer"
                                    >
                                        <X className="w-4 h-4 md:w-5 md:h-5" />
                                    </button>
                                </div>

                                {/* Message alerts */}
                                <AnimatePresence>
                                    {message && (
                                        <motion.div
                                            initial={{ opacity: 0, y: -10 }}
                                            animate={{ opacity: 1, y: 0 }}
                                            exit={{ opacity: 0, y: -10 }}
                                            className={`mb-4 flex items-center gap-2 px-5 py-3 rounded-xl shadow-xl flex-shrink-0 ${message.type === 'error' ? 'bg-red-500/90 text-white' : 'bg-padel-green text-black'
                                                } font-black text-[10px] md:text-xs uppercase tracking-widest`}
                                        >
                                            {message.type === 'error' ? <AlertCircle size={14} /> : <CheckCircle size={14} />}
                                            {message.text}
                                        </motion.div>
                                    )}
                                </AnimatePresence>

                                {/* Form content */}
                                <form
                                    onSubmit={handleSave}
                                    className="flex flex-col flex-1 overflow-hidden"
                                >
                                    {/* Scrollable inputs container */}
                                    <div className="flex-1 overflow-y-auto pr-1 md:pr-3 space-y-5 custom-scrollbar pb-3">
                                        <fieldset className="space-y-5">
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">Full Name</label>
                                                    <div className="relative">
                                                        <User className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-4 h-4 md:w-5 md:h-5" />
                                                        <input
                                                            type="text"
                                                            value={formData.name}
                                                            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 text-xs md:text-sm"
                                                            placeholder="Enter full name"
                                                        />
                                                    </div>
                                                </div>

                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">Email Address</label>
                                                    <div className="relative">
                                                        <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-4 h-4 md:w-5 md:h-5" />
                                                        <input
                                                            type="email"
                                                            value={formData.email}
                                                            onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 text-xs md:text-sm"
                                                            placeholder="Email Address"
                                                        />
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">Gender</label>
                                                    <div className="relative">
                                                        <select
                                                            value={formData.gender}
                                                            onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl px-4 md:px-6 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold appearance-none cursor-pointer text-xs md:text-sm"
                                                        >
                                                            <option value="" disabled className="bg-[#0a0a0a] text-white">Select Gender</option>
                                                            <option value="Male" className="bg-[#0a0a0a] text-white">Male</option>
                                                            <option value="Female" className="bg-[#0a0a0a] text-white">Female</option>
                                                        </select>
                                                        <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 text-padel-green/75 pointer-events-none w-4 h-4 md:w-5 md:h-5" />
                                                    </div>
                                                </div>

                                                <BirthDateField value={formData.date_of_birth} onChange={date_of_birth => setFormData(previous => ({ ...previous, date_of_birth }))} />
                                            </div>

                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">Nationality</label>
                                                    <div className="relative">
                                                        <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-4 h-4 md:w-5 md:h-5" />
                                                        <input
                                                            type="text"
                                                            value={formData.nationality}
                                                            onChange={(e) => setFormData({ ...formData, nationality: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 text-xs md:text-sm"
                                                            placeholder="Nationality"
                                                        />
                                                    </div>
                                                </div>

                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">ID Number</label>
                                                    <div className="relative">
                                                        <ShieldCheck className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-4 h-4 md:w-5 md:h-5" />
                                                        <input
                                                            type="text"
                                                            value={formData.id_number}
                                                            onChange={(e) => setFormData({ ...formData, id_number: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 text-xs md:text-sm"
                                                            placeholder="ID Number"
                                                        />
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">Phone Number</label>
                                                    <div className="relative">
                                                        <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-4 h-4 md:w-5 md:h-5" />
                                                        <input
                                                            type="tel"
                                                            value={formData.contact_number}
                                                            onChange={(e) => setFormData({ ...formData, contact_number: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 text-xs md:text-sm"
                                                            placeholder="Phone Number"
                                                        />
                                                    </div>
                                                </div>

                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">Home Club</label>
                                                    <SearchableSelect
                                                        options={[...clubs.map(club => ({ label: club.name, value: club.id })), { label: "Other (Type your own)", value: "Other" }]}
                                                        value={formData.club_id}
                                                        onChange={(e) => setFormData({ ...formData, club_id: e.target.value, home_club: e.target.value !== 'Other' ? clubs.find(c => c.id === e.target.value)?.name || '' : formData.home_club })}
                                                        placeholder="Select Home Club"
                                                        icon={Trophy}
                                                    />
                                                    {formData.club_id === 'Other' && (
                                                        <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="mt-2">
                                                            <input
                                                                type="text"
                                                                placeholder="Please specify your club name"
                                                                value={formData.custom_club}
                                                                onChange={(e) => setFormData({ ...formData, custom_club: e.target.value })}
                                                                className="w-full bg-black/50 border border-white/10 rounded-xl py-3 px-4 text-white focus:outline-none focus:border-padel-green transition-all text-[11px]"
                                                                required
                                                            />
                                                        </motion.div>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">Instagram Link / Handle</label>
                                                    <div className="relative">
                                                        <Instagram className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-4 h-4 md:w-5 md:h-5" />
                                                        <input
                                                            type="text"
                                                            value={formData.instagram_link}
                                                            onChange={(e) => setFormData({ ...formData, instagram_link: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 text-xs md:text-sm"
                                                            placeholder="@username or full URL"
                                                        />
                                                    </div>
                                                </div>

                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black text-padel-green uppercase tracking-[0.2em] ml-3 md:ml-4">Region</label>
                                                    <div className="relative">
                                                        <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-padel-green/75 w-4 h-4 md:w-5 md:h-5" />
                                                        <select
                                                            value={formData.region}
                                                            onChange={(e) => setFormData({ ...formData, region: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-10 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold appearance-none cursor-pointer text-xs md:text-sm"
                                                        >
                                                            <option value="" disabled className="bg-[#0a0a0a] text-white">Select Region</option>
                                                            <option value="Eastern Cape" className="bg-[#0a0a0a] text-white">Eastern Cape</option>
                                                            <option value="Free State" className="bg-[#0a0a0a] text-white">Free State</option>
                                                            <option value="Gauteng" className="bg-[#0a0a0a] text-white">Gauteng</option>
                                                            <option value="KwaZulu-Natal" className="bg-[#0a0a0a] text-white">KwaZulu-Natal</option>
                                                            <option value="Limpopo" className="bg-[#0a0a0a] text-white">Limpopo</option>
                                                            <option value="Mpumalanga" className="bg-[#0a0a0a] text-white">Mpumalanga</option>
                                                            <option value="Northern Cape" className="bg-[#0a0a0a] text-white">Northern Cape</option>
                                                            <option value="North West" className="bg-[#0a0a0a] text-white">North West</option>
                                                            <option value="Western Cape" className="bg-[#0a0a0a] text-white">Western Cape</option>
                                                        </select>
                                                        <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 text-padel-green/75 pointer-events-none w-4 h-4 md:w-5 md:h-5" />
                                                    </div>
                                                </div>
                                            </div>

                                            <PlayerPreferenceFields value={formData} onChange={setFormData} />
                                            {detailsError && <p role="alert" className="text-sm text-red-300">{detailsError} <button type="button" onClick={() => setDetailsRetry(value => value + 1)} className="underline">Retry</button></p>}
                                            <PlayerProfileDetailsFields playerId={player?.id} value={formData} onChange={setFormData} disabled={!detailsReady || saving} onBusyChange={setProofUploading} />

                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black text-padel-green uppercase tracking-[0.2em] ml-3 md:ml-4">Racket Brand</label>
                                                    <div className="relative space-y-2">
                                                        <div className="relative">
                                                            <select
                                                                value={['Adidas', 'Babolat', 'Bull Padel', 'Nox', 'Varlion', 'Oxdog', 'Wilson', 'Head', 'Siux'].includes(formData.racket_brand) ? formData.racket_brand : (formData.racket_brand ? 'Other' : '')}
                                                                onChange={(e) => {
                                                                    const val = e.target.value;
                                                                    if (val === 'Other') {
                                                                        setFormData({ ...formData, racket_brand: 'Other' });
                                                                    } else {
                                                                        setFormData({ ...formData, racket_brand: val });
                                                                    }
                                                                }}
                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl px-4 md:px-6 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold appearance-none cursor-pointer text-xs md:text-sm"
                                                            >
                                                                <option value="" disabled className="bg-[#0a0a0a] text-white">Select Brand</option>
                                                                <option value="Adidas" className="bg-[#0a0a0a] text-white">Adidas</option>
                                                                <option value="Babolat" className="bg-[#0a0a0a] text-white">Babolat</option>
                                                                <option value="Bull Padel" className="bg-[#0a0a0a] text-white">Bull Padel</option>
                                                                <option value="Nox" className="bg-[#0a0a0a] text-white">Nox</option>
                                                                <option value="Varlion" className="bg-[#0a0a0a] text-white">Varlion</option>
                                                                <option value="Oxdog" className="bg-[#0a0a0a] text-white">Oxdog</option>
                                                                <option value="Wilson" className="bg-[#0a0a0a] text-white">Wilson</option>
                                                                <option value="Head" className="bg-[#0a0a0a] text-white">Head</option>
                                                                <option value="Siux" className="bg-[#0a0a0a] text-white">Siux</option>
                                                                <option value="Other" className="bg-[#0a0a0a] text-white">Other</option>
                                                            </select>
                                                            <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 text-padel-green/75 pointer-events-none w-4 h-4 md:w-5 md:h-5" />
                                                        </div>

                                                        {(formData.racket_brand === 'Other' || (!['Adidas', 'Babolat', 'Bull Padel', 'Nox', 'Varlion', 'Oxdog', 'Wilson', 'Head', 'Siux', ''].includes(formData.racket_brand))) && (
                                                            <input
                                                                type="text"
                                                                value={formData.racket_brand === 'Other' ? '' : formData.racket_brand}
                                                                onChange={(e) => setFormData({ ...formData, racket_brand: e.target.value })}
                                                                placeholder="Specify your brand"
                                                                className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl px-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold text-xs md:text-sm"
                                                                required
                                                            />
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="space-y-1.5">
                                                    <label className="text-[9px] md:text-[10px] font-black text-gray-500 uppercase tracking-[0.3em] ml-3 md:ml-4">Category / Division</label>
                                                    <div className="relative">
                                                        <Briefcase className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-600 w-4 h-4 md:w-5 md:h-5" />
                                                        <select
                                                            value={formData.category}
                                                            onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                                                            className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-10 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold appearance-none cursor-pointer text-xs md:text-sm"
                                                        >
                                                            <option value="" disabled className="bg-[#0a0a0a] text-white">Select Category</option>
                                                            <optgroup label="Men's" className="bg-[#0a0a0a]">
                                                                <option value="Men's Open (Pro/Elite)" className="bg-[#0a0a0a] text-white">Men's Open (Pro/Elite)</option>
                                                                <option value="Men's Advanced" className="bg-[#0a0a0a] text-white">Men's Advanced</option>
                                                                <option value="Men's Intermediate" className="bg-[#0a0a0a] text-white">Men's Intermediate</option>
                                                            </optgroup>
                                                            <optgroup label="Ladies" className="bg-[#0a0a0a]">
                                                                <option value="Ladies Open (Pro/Elite)" className="bg-[#0a0a0a] text-white">Ladies Open (Pro/Elite)</option>
                                                                <option value="Ladies Advanced" className="bg-[#0a0a0a] text-white">Ladies Advanced</option>
                                                                <option value="Ladies Intermediate" className="bg-[#0a0a0a] text-white">Ladies Intermediate</option>
                                                            </optgroup>
                                                        </select>
                                                        <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 text-padel-green/75 pointer-events-none w-4 h-4 md:w-5 md:h-5" />
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="space-y-1.5">
                                                <label className="text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] text-padel-green ml-3 md:ml-4">Player Biography</label>
                                                <div className="relative">
                                                    <Briefcase className="absolute left-4 top-4 text-padel-green/75 w-4 h-4 md:w-5 md:h-5" />
                                                    <textarea
                                                        value={formData.bio}
                                                        onChange={(e) => setFormData({ ...formData, bio: e.target.value })}
                                                        className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 min-h-[80px] md:min-h-[100px] text-xs md:text-sm"
                                                        placeholder="Tell us about your padel journey..."
                                                    />
                                                </div>
                                            </div>

                                            <div className="space-y-1.5">
                                                <label className="text-[9px] md:text-[10px] font-black text-gray-500 uppercase tracking-[0.3em] ml-3 md:ml-4">Sponsors (comma separated)</label>
                                                <div className="relative">
                                                    <ShieldCheck className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-600 w-4 h-4 md:w-5 md:h-5" />
                                                    <input
                                                        type="text"
                                                        value={formData.sponsors}
                                                        onChange={(e) => setFormData({ ...formData, sponsors: e.target.value })}
                                                        className="w-full bg-white/[0.03] backdrop-blur-md border border-white/10 rounded-xl md:rounded-2xl pl-11 md:pl-12 pr-4 py-3 md:py-4 text-white focus:outline-none focus:border-padel-green/50 focus:bg-white/[0.05] hover:border-white/20 transition-all font-bold placeholder:text-gray-700 text-xs md:text-sm"
                                                        placeholder="Babolat, Nike, Red Bull, etc."
                                                    />
                                                </div>
                                            </div>
                                        </fieldset>
                                    </div>

                                    {/* Fixed Footer */}
                                    <div className="pt-4 mt-3 border-t border-white/5 flex flex-col sm:flex-row items-center justify-between gap-4 flex-shrink-0 relative z-10 bg-[#0a0a0a]/40 backdrop-blur-md">
                                        <p className="text-[8px] md:text-[9px] font-medium text-gray-500 uppercase tracking-widest leading-relaxed text-center sm:text-left">
                                            By saving, you agree to updated profile data being <br className="hidden sm:block" /> displayed on public leaderboards.
                                        </p>
                                        <div className="flex items-center gap-3 w-full sm:w-auto">
                                            <button
                                                type="button"
                                                onClick={() => setIsEditProfileModalOpen(false)}
                                                className="w-1/2 sm:w-auto bg-white/[0.03] text-white font-black uppercase tracking-widest px-6 py-3.5 md:px-8 md:py-4 rounded-lg md:rounded-xl border border-white/10 hover:bg-white/[0.08] hover:border-white/20 transition-all backdrop-blur-md text-[10px] md:text-xs"
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="submit"
                                                disabled={saving}
                                                className="w-1/2 sm:w-auto bg-padel-green text-black font-black uppercase tracking-widest px-6 py-3.5 md:px-8 md:py-4 rounded-lg md:rounded-xl flex items-center justify-center gap-2 hover:bg-white hover:scale-105 transition-all shadow-xl shadow-padel-green/10 disabled:opacity-50 group active:scale-95 text-[10px] md:text-xs whitespace-nowrap"
                                            >
                                                <Save className="w-4 h-4" />
                                                {saving ? 'Syncing...' : 'Save Changes'}
                                            </button>
                                        </div>
                                    </div>
                                </form>
                            </motion.div>
                        </div>
                    )}
                </AnimatePresence>

                {/* Lightbox for Gallery Photos */}
                <AnimatePresence>
                    {activeLightboxImg && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onClick={() => setActiveLightboxImg(null)}
                            className="fixed inset-0 z-[100] bg-black/95 backdrop-blur-2xl flex items-center justify-center p-4 md:p-8"
                        >
                            <button
                                onClick={() => setActiveLightboxImg(null)}
                                className="absolute top-6 right-6 p-3 rounded-full bg-white/5 border border-white/10 text-white hover:bg-white/10 hover:scale-105 active:scale-95 transition-all cursor-pointer z-[110]"
                            >
                                <X size={20} />
                            </button>
                            <motion.div
                                initial={{ scale: 0.9, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0.9, opacity: 0 }}
                                transition={{ type: "spring", damping: 25, stiffness: 200 }}
                                onClick={(e) => e.stopPropagation()}
                                className="relative max-w-full max-h-[85vh] flex items-center justify-center"
                            >
                                <img
                                    src={activeLightboxImg}
                                    alt="Gallery Preview"
                                    className="max-w-full max-h-[85vh] object-contain block rounded-2xl shadow-2xl shadow-black/80"
                                />
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        </>
    );
};

export default PlayerProfile;
