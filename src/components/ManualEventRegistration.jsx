import { trackWebEvent, trackWebPaymentConfirmed } from '../lib/web-analytics.js';
import { entryWithdrawalAnalytics } from '../../mobile/src/lib/entry-analytics.js';
import { reportRegistrationError, reportWebError } from '../lib/web-monitoring.js';
import { eventLicense } from '../utils/licenses';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import {
    X, Check, CreditCard, Loader2, Users, Calendar as CalendarIcon, Trophy,
    AlertCircle, ChevronRight, ChevronDown, ChevronUp, ArrowRight, Award, MapPin, User,
    Search, ChevronLeft, Info, Layout, Upload, Image as ImageIcon, ExternalLink, ArrowRightLeft
} from 'lucide-react';
import PaystackPop from '@paystack/inline-js';
import { supabase } from '../supabaseClient';
import { sendEmail } from '../utils/emails';
import { toPaystackAmount } from '../constants/fees';
import { useCommerceConfig } from '../hooks/useCommerceConfig';
import {
    availableLicenseTypes,
    coerceLicenseChoice,
    commerceSnapshot,
    eventEntryQuote,
    formatPercent,
    licenseQuote,
} from '../utils/commerce';
import { getEventImage } from '../utils/imageUtils';
import sapaLogo from '../assets/sapa-logo.svg';

import { isPaystackConfigured, isPaystackTestMode } from '../utils/paystackConfig';
import { buildPaystackCheckoutConfig, isInAppBrowser } from '../utils/paystackCheckout';
import { openEventPayment, prepareWebEventPayment } from '../utils/organisationPaystack';
import { eventPaymentReference } from '../utils/eventPaymentReference';
import PartnerProfileInvite from './PartnerProfileInvite';
import ManualRegistrationEntryCard from './ManualRegistrationEntryCard';
import ReplacePartnerDialog from './ReplacePartnerDialog';
import { usePaidPartnerReplacements } from '../hooks/usePaidPartnerReplacements';
import { useMembersOnly } from '../context/MembersOnlyContext';
import { sanitizeHtml } from '../utils/sanitizeHtml';
import { isRegistrationClosed, isRegistrationPaymentClosed } from '../utils/registrationClose';
import { resolvePartnerPaid, isPartnerBookingOwner, pendingPartnerEntryFee } from '../utils/partnerPaymentStatus';
import { isEarlyBirdActive, resolveDivisionEntryFee } from '../utils/eventEntryFee';
import {
    WEEKLY_OPEN_DIVISION,
    buildWeeklyOpenDivision,
    buildWeeklyRegistrationRows,
    computeWeeklySubtotal,
    countWeeklyEntries,
    formatWeeklyDateLabel,
    getWeeklyCapacity,
    weeklySpotsRemaining,
} from '../utils/weeklyRegistration';
import { addEventToSchedule } from '../utils/playerSchedule';
import { countDivisionPlaces, divisionTeamLimit, reserveDivisionPlaces } from '../utils/divisionCapacity';
import { registrationMatchesDivision } from '../utils/registrationDivision';
import { manageRegistrationTeam } from '../utils/registrationTeams';

const STEPS = [
    { id: 1, label: 'Profile' },
    { id: 2, label: 'Division' },
    { id: 3, label: 'Partner' },
    { id: 4, label: 'Review & Pay' },
    { id: 5, label: 'Confirmed' },
];

const WEEKLY_STEPS = [
    { id: 1, label: 'Profile' },
    { id: 2, label: 'Dates' },
    { id: 3, label: 'Entry' },
    { id: 4, label: 'Review & Pay' },
    { id: 5, label: 'Confirmed' },
];

/** Incomplete Paystack checkouts older than this are marked abandoned. */
const ABANDONED_CHECKOUT_AFTER_MS = 24 * 60 * 60 * 1000;

const TSHIRT_SIZES = {
    Men: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'],
    Ladies: ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
    Juniors: ['Youth XS', 'Youth S', 'Youth M', 'Youth L', 'Youth XL', 'XS', 'S', 'M'],
};

const isJuniorDivision = (division) => {
    const gender = String(division?.gender || '').toLowerCase();
    const name = String(division?.name || '').toLowerCase();
    const age = String(division?.age_category || '').toLowerCase();
    return gender === 'junior'
        || age === 'junior'
        || name.includes('junior')
        || name.includes('boys')
        || name.includes('girls')
        || /\bu\d+/.test(name);
};

/**
 * Pick Men / Ladies / Juniors size chart from player gender + selected divisions.
 */
const resolveTshirtChart = (player, divisions = []) => {
    const list = Array.isArray(divisions) ? divisions : [];
    if (list.length > 0 && list.every(isJuniorDivision)) return 'Juniors';
    if (list.some(isJuniorDivision) && list.every((d) => isJuniorDivision(d) || !d.gender || d.gender === 'Mixed')) {
        return 'Juniors';
    }
    const gender = String(player?.gender || '').toLowerCase();
    if (gender === 'female' || gender === 'f' || gender === 'lady' || gender === 'ladies') return 'Ladies';
    if (gender === 'male' || gender === 'm' || gender === 'men' || gender === "men's") return 'Men';
    if (list.some((d) => String(d.gender || '').toLowerCase() === 'ladies')) return 'Ladies';
    if (list.some((d) => String(d.gender || '').toLowerCase() === 'men')) return 'Men';
    if (list.some(isJuniorDivision)) return 'Juniors';
    return 'Men';
};

const fmtR = (n) => `R ${Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtRWhole = (n) => `R ${Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 0 })}`;

/**
 * Upload a T-shirt sponsor logo to public storage and return its public URL.
 * @param {File} file
 * @param {{ eventId: string|number, emailKey: string }} opts
 */
const uploadTshirtLogo = async (file, { eventId, emailKey }) => {
    if (!file?.type?.startsWith('image/')) {
        throw new Error('Please choose an image file (PNG, JPG, or SVG).');
    }
    if (file.size > 2 * 1024 * 1024) {
        throw new Error('Logo must be smaller than 2MB.');
    }
    const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
    const safeEmail = String(emailKey || 'player').replace(/[^a-z0-9@._-]/gi, '_').slice(0, 80);
    const filePath = `tshirt-logos/${eventId}/${safeEmail}_${Date.now()}.${ext}`;
    const { error } = await supabase.storage
        .from('profile-pics')
        .upload(filePath, file, { cacheControl: '3600', upsert: true });
    if (error) throw error;
    const { data } = supabase.storage.from('profile-pics').getPublicUrl(filePath);
    return data?.publicUrl || '';
};

const stripHtml = (html) => {
    if (!html) return '';
    const raw = String(html);
    if (typeof document !== 'undefined') {
        const tmp = document.createElement('div');
        tmp.innerHTML = raw;
        const text = (tmp.textContent || tmp.innerText || '').replace(/\u00a0/g, ' ').trim();
        if (text) return text;
    }
    return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/\u00a0/g, ' ').trim();
};

const getDivisionDetailsHtml = (division) => {
    const raw = (division?.details ?? division?.Details ?? '').trim();
    return raw || null;
};

const getDivisionSavedDetails = (division) =>
    stripHtml(division?.details ?? division?.Details ?? '').trim();

const DivisionDetails = ({ division, event = null, className = 'text-xs text-slate-600 font-normal leading-snug mt-1 rich-text max-w-none' }) => {
    const html = getDivisionDetailsHtml(division);
    if (html) {
        return <div className={className} dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }} />;
    }
    const fallback = [
        division.format,
        fmtRWhole(resolveDivisionEntryFee(division, event)),
        division.license_required ? 'License req.' : null,
    ].filter(Boolean).join(' · ');
    if (!fallback) return null;
    return <p className={className.replace(' rich-text max-w-none', '')}>{fallback}</p>;
};

const getEventCalendarData = (ev) => {
    if (!ev) return null;

    const dateParts = ev.start_date ? ev.start_date.split('-') : [];
    let year = dateParts[0];
    let month = dateParts[1];
    let day = dateParts[2];

    if (!year) {
        const now = new Date();
        year = now.getFullYear();
        month = String(now.getMonth() + 1).padStart(2, '0');
        day = String(now.getDate()).padStart(2, '0');
    }

    let startHour = 9;
    let startMinute = 0;

    if (ev.start_time) {
        const timeMatch = ev.start_time.match(/(\d+):(\d+)\s*(AM|PM)?/i);
        if (timeMatch) {
            let h = parseInt(timeMatch[1], 10);
            startMinute = parseInt(timeMatch[2], 10);
            const ampm = timeMatch[3];
            if (ampm) {
                if (ampm.toLowerCase() === 'pm' && h < 12) h += 12;
                if (ampm.toLowerCase() === 'am' && h === 12) h = 0;
            }
            startHour = h;
        }
    }

    const startDate = new Date(year, month - 1, day, startHour, startMinute);
    const endDate = new Date(startDate.getTime() + (2 * 60 * 60 * 1000));

    return {
        title: ev.event_name,
        description: stripHtml(ev.description || 'Padel Tournament Event'),
        location: [ev.venue, ev.address].filter(Boolean).join(', '),
        start: startDate,
        end: endDate,
    };
};

const getEntryPaymentLabel = (reg, userEmail) => {
    if (reg.payment_status !== 'paid') return 'Payment pending';
    const selfEmail = (reg.email || userEmail || '').toLowerCase();
    const registeredBy = (reg.registered_by || '').toLowerCase();
    if (!registeredBy || registeredBy === selfEmail) return 'Paid';
    const payerName = reg._payerName || (
        (reg.partner_email || '').toLowerCase() === registeredBy ? reg.partner_name : null
    );
    return payerName ? `Paid for by ${payerName}` : 'Paid for by partner';
};

const isClosed = (division, event) => isRegistrationClosed(division, event);

const normEmail = (value) => (value || '').trim().toLowerCase();

const resolveRegPartnerName = (divRegs, partnerEmail, fallbackName) => {
    if (fallbackName?.trim()) return fallbackName.trim();
    const em = normEmail(partnerEmail);
    if (!em) return 'another player';
    const match = divRegs.find((r) => normEmail(r.email) === em);
    return match?.full_name || 'another player';
};

/** Whether a player can be selected as partner for a division (solo entries can be linked). */
const getPartnerAvailability = (regs, divisionId, player, divisionName, currentUserEmail) => {
    const email = normEmail(player?.email);
    const name = player?.name || player?.full_name || 'This player';
    const divLabel = divisionName || 'this division';
    if (!email || !divisionId) return { ok: true };

    const divRegs = (regs || []).filter(
        (r) => r.division_id === divisionId && r.status !== 'withdrawn',
    );

    const viewerEmail = normEmail(currentUserEmail);
    // One-way partner links reserve the pair even before both entries exist.
    // Booking attribution (registered_by) alone does not reserve a partner.
    const otherInviter = divRegs.find(
        (r) => normEmail(r.partner_email) === email && normEmail(r.email) !== viewerEmail,
    );
    if (otherInviter) {
        return {
            ok: false,
            message: `${name} is already partnered with ${otherInviter.full_name || 'another player'} for ${divLabel}`,
        };
    }

    const viewerConflict = viewerEmail && divRegs.find((r) =>
        (normEmail(r.email) === viewerEmail && normEmail(r.partner_email) && normEmail(r.partner_email) !== email)
        || (normEmail(r.partner_email) === viewerEmail && normEmail(r.email) !== email),
    );
    if (viewerConflict) {
        const partnerName = normEmail(viewerConflict.email) === viewerEmail
            ? resolveRegPartnerName(divRegs, viewerConflict.partner_email, viewerConflict.partner_name)
            : viewerConflict.full_name || 'another player';
        return { ok: false, message: `You are already partnered with ${partnerName} for ${divLabel}` };
    }

    const primary = divRegs.find((r) => normEmail(r.email) === email);
    if (primary) {
        if (primary.partner_name?.trim() || primary.partner_email?.trim()) {
            const partnerEm = normEmail(primary.partner_email);
            // The named partner can join without already having a reciprocal row.
            if (partnerEm && partnerEm === viewerEmail) {
                return { ok: true };
            }
            return {
                ok: false,
                message: `${name} is already partnered with ${resolveRegPartnerName(divRegs, primary.partner_email, primary.partner_name)} for ${divLabel}`,
            };
        }
        return { ok: true, linkSoloRegId: primary.id, isSoloLink: true };
    }

    return { ok: true };
};

const PartnerSearchOption = ({ player, onSelect, compact = false }) => {
    if (player._unavailable) {
        return (
            <div className={`${compact ? 'px-3 py-2.5' : 'px-4 py-3'} text-xs bg-red-50 border-b border-red-100 last:border-0 cursor-not-allowed flex items-start gap-2.5`}>
                <div className={`${compact ? 'w-8 h-8' : 'w-9 h-9'} rounded-full bg-red-100 overflow-hidden shrink-0 flex items-center justify-center`}>
                    <User className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} text-red-400`} />
                </div>
                <div className="min-w-0 flex-1">
                    <p className="font-medium text-slate-900 truncate">{player.name}</p>
                    <p className="text-red-700 leading-snug mt-0.5">{player._unavailableMessage}</p>
                </div>
            </div>
        );
    }

    return (
        <button
            type="button"
            onClick={() => onSelect(player)}
            className={`w-full text-left ${compact ? 'px-3 py-2.5 text-xs' : 'px-4 py-3 text-sm'} hover:bg-gray-50 flex items-center gap-2.5 border-b border-gray-50 last:border-0`}
        >
            <div className={`${compact ? 'w-8 h-8' : 'w-9 h-9'} rounded-full bg-gray-100 overflow-hidden shrink-0 flex items-center justify-center`}>
                {player.image_url ? (
                    <img src={player.image_url} alt="" className="w-full h-full object-cover" />
                ) : (
                    <User className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} text-gray-400`} />
                )}
            </div>
            <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
                <span className="font-medium text-slate-900 truncate">{player.name}</span>
                {player._isSoloRegistrant ? (
                    <span className="text-[10px] font-medium text-emerald-700 shrink-0">Solo entry</span>
                ) : (
                    !compact && <span className="text-slate-600 text-xs truncate">{player.email}</span>
                )}
            </div>
        </button>
    );
};

const Card = ({ children, className = '', allowOverflow = false }) => (
    <div className={`bg-white rounded-2xl border border-gray-100 shadow-sm ${allowOverflow ? 'overflow-visible' : 'overflow-hidden'} ${className}`}>{children}</div>
);

const CardHeader = ({ title, subtitle, soft = false }) => (
    <div className="px-4 py-2.5 border-b border-gray-50">
        <h3 className={`text-sm text-slate-900 ${soft ? 'font-semibold tracking-normal' : 'font-bold'}`}>{title}</h3>
        {subtitle && <p className="text-[11px] text-slate-600 mt-0.5 font-normal leading-snug">{subtitle}</p>}
    </div>
);

const CardBody = ({ children, className = '' }) => (
    <div className={`px-4 py-3 ${className}`}>{children}</div>
);

const WizardStepWrap = ({ children }) => (
    <div className="space-y-2 font-sans">{children}</div>
);

const WizardStepTitle = ({ title, subtitle }) => (
    <div className="pb-0.5">
        <h2 className="text-base font-semibold text-slate-900 tracking-normal">{title}</h2>
        {subtitle && <p className="text-xs text-slate-600 mt-0.5 font-normal leading-snug">{subtitle}</p>}
    </div>
);

const ProgressBar = ({ step, theme, steps = STEPS }) => (
    <div className="flex items-start px-1">
        {steps.map((s, i) => {
            const active = step === s.id;
            const done = step > s.id;
            const accentColor = theme.fill || '#CCFF00';
            const activeTextColor = theme.primaryText?.includes('text-white') ? '#fff' : '#0a0a0a';
            return (
                <React.Fragment key={s.id}>
                    <div className="flex flex-col items-center min-w-0 shrink-0" style={{ width: `${100 / steps.length}%` }}>
                        <div
                            className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-black shrink-0 transition-colors ${done || active ? '' : 'bg-gray-100 text-gray-400'}`}
                            style={done || active ? { backgroundColor: accentColor, color: activeTextColor } : undefined}
                        >
                            {done ? <Check size={14} /> : s.id}
                        </div>
                        <span className={`text-[9px] font-bold mt-1 truncate w-full text-center leading-tight ${active ? 'text-slate-900' : 'text-slate-500'}`}>
                            {s.label}
                        </span>
                    </div>
                    {i < steps.length - 1 && (
                        <div
                            className="h-px flex-1 mt-3.5 mx-0.5"
                            style={{ backgroundColor: done || active ? accentColor : '#E5E7EB' }}
                        />
                    )}
                </React.Fragment>
            );
        })}
    </div>
);

const resolvePaystackReference = (response, fallbackRef) => {
    if (typeof response === 'string' && response.trim()) return response.trim();
    return response?.reference || response?.trxref || fallbackRef;
};

const confirmManualPayment = async (paidRef, attempts = 10) => {
    for (let i = 0; i < attempts; i++) {
        const { data, error } = await supabase.functions.invoke('confirm-manual-payment', {
            body: { reference: paidRef },
        });

        let payload = data;
        if (error) {
            try {
                if (error.context && typeof error.context.json === 'function') {
                    payload = await error.context.json();
                }
            } catch {
                // ignore parse errors
            }
            if (!payload) {
                if (i < attempts - 1) {
                    await new Promise((r) => setTimeout(r, 2500));
                    continue;
                }
                throw error;
            }
        }

        if (payload?.needsReview) throw Object.assign(new Error(payload.message || 'Payment received after checkout closed. Contact support before paying again.'), { code: 'PAYMENT_REVIEW' });
        if (payload?.processed || payload?.alreadyProcessed) return payload;

        if (payload?.retry || payload?.error === 'Payment not verified') {
            if (i < attempts - 1) {
                await new Promise((r) => setTimeout(r, 2500));
                continue;
            }
            throw Object.assign(new Error('Awaiting payment. Your registration is not confirmed.'), { code: 'PAYMENT_NOT_CONFIRMED' });
        }

        if (payload?.error) throw new Error(payload.message || payload.error);
        return payload;
    }
    return null;
};

const ManualEventRegistration = ({ event, userEmail, theme, initialPlayer = null, fourMPlayers = {}, onStatusChange, onParticipantsChange, registrationActionsRef, highlightClassName = '', accessGrantId = null, onAccessRequired = null, existingEntriesOnly = false }) => {
    const navigate = useNavigate();
    const { promptMembersOnly } = useMembersOnly();
    const { config: commerce, loading: commerceLoading } = useCommerceConfig(Number(String(event.start_date || '').slice(0, 4)) || 2026);
    const eventPaymentMethod = event?.payment_method || (event?.allow_payments === false ? 'free' : 'platform');
    const usesManualEntryPayment = eventPaymentMethod === 'eft' || eventPaymentMethod === 'external';
    const manualPaymentLabel = eventPaymentMethod === 'eft' ? 'EFT' : 'external payment';
    const [divisions, setDivisions] = useState([]);
    const [divisionRegs, setDivisionRegs] = useState([]);
    const [loading, setLoading] = useState(true);
    const [profile, setProfile] = useState(null);
    const [myRegs, setMyRegs] = useState([]);
    const [showWizard, setShowWizard] = useState(false);
    const [wizardStep, setWizardStep] = useState(1);
    const trackedWizard = useRef(null);
    const [processing, setProcessing] = useState(false);
    const [partnerPaymentEntryId, setPartnerPaymentEntryId] = useState(null);
    const partnerPaymentInProgress = useRef(false);
    const [withdrawTarget, setWithdrawTarget] = useState(null);
    const [withdrawing, setWithdrawing] = useState(false);
    const [withdrawAll, setWithdrawAll] = useState(false);
    const [removePartnerTarget, setRemovePartnerTarget] = useState(null);
    const [replacePartnerTarget, setReplacePartnerTarget] = useState(null);
    const { replacements, refresh: refreshReplacements } = usePaidPartnerReplacements(event.id, !!userEmail);
    const [removingPartner, setRemovingPartner] = useState(false);
    const [switchMode, setSwitchMode] = useState(false);
    const [switchWholeTeam, setSwitchWholeTeam] = useState(false);
    const [switchTargetDivId, setSwitchTargetDivId] = useState('');
    const [switchQuote, setSwitchQuote] = useState(null);
    const capturedSwitchRefs = useRef(new Map());
    const [switching, setSwitching] = useState(false);

    const [selected, setSelected] = useState({});
    const [hasPartner, setHasPartner] = useState(false);
    const [buyLicenseSelf, setBuyLicenseSelf] = useState(false);
    const [licenseSelfChoice, setLicenseSelfChoice] = useState('temporary');
    const [buyLicensePartner, setBuyLicensePartner] = useState(false);
    const [licensePartnerChoice, setLicensePartnerChoice] = useState('temporary');
    const [partnerLicenseOption, setPartnerLicenseOption] = useState('none'); // annual | temporary | none
    const [payMode, setPayMode] = useState('both'); // both | self

    const [licenseInfo, setLicenseInfo] = useState({ active: false, label: 'No active license' });

    const [hasRankedinAccount, setHasRankedinAccount] = useState(null);
    const [selfPlaytomicLevel, setSelfPlaytomicLevel] = useState('');

    const [agreeRules, setAgreeRules] = useState(false);
    const [agreeComplete, setAgreeComplete] = useState(false);
    const [agreeSapa, setAgreeSapa] = useState(false);
    const requiresSapaAgreement = !event?.is_weekly;
    const [showRulesModal, setShowRulesModal] = useState(false);
    const [showPartnerPayAck, setShowPartnerPayAck] = useState(false);
    const [partnerPayAckChecked, setPartnerPayAckChecked] = useState(false);
    const [partnerPayAckAccepted, setPartnerPayAckAccepted] = useState(false);
    const [tshirtSize, setTshirtSize] = useState('');
    const [tshirtSponsorName, setTshirtSponsorName] = useState('');
    const [tshirtLogoUrl, setTshirtLogoUrl] = useState('');
    const [tshirtLogoUploading, setTshirtLogoUploading] = useState(false);
    const [partnerTshirtSizes, setPartnerTshirtSizes] = useState({});
    const [partnerTshirtSponsors, setPartnerTshirtSponsors] = useState({});
    const [partnerTshirtLogos, setPartnerTshirtLogos] = useState({});
    const [partnerTshirtLogoUploading, setPartnerTshirtLogoUploading] = useState({});

    const [partnerSearch, setPartnerSearch] = useState({ query: '', results: [] });
    const [expandedDivisions, setExpandedDivisions] = useState({});
    const [divisionsBlockOpen, setDivisionsBlockOpen] = useState(false);
    const [divisionPartnerSearch, setDivisionPartnerSearch] = useState({});
    const [partnerLicenseCache, setPartnerLicenseCache] = useState({});
    const partnerSearchSeq = useRef(0);
    const partnerSearchTimeout = useRef(null);
    const divisionPartnerSearchSeq = useRef({});
    const divisionPartnerSearchTimeout = useRef({});
    const paymentRetryRef = useRef(false);
    const checkoutPrepRef = useRef(null);
    const openWizardRef = useRef(null);
    const [checkoutPreparing, setCheckoutPreparing] = useState(false);
    const [wizardMode, setWizardMode] = useState('register'); // register | addPartner | payOnly
    const [addPartnerTarget, setAddPartnerTarget] = useState(null);
    const [confirmedPaidTotal, setConfirmedPaidTotal] = useState(null);
    const [isCalendarMenuOpen, setIsCalendarMenuOpen] = useState(false);

    // Weekly series multi-date registration
    const isWeeklyEvent = !!event?.is_weekly;
    const allowPayLater = eventPaymentMethod === 'platform' && event?.weekly_payment_policy === 'allow_reserve' && wizardMode === 'register';
    const [seriesWeeks, setSeriesWeeks] = useState([]);
    const [selectedWeekIds, setSelectedWeekIds] = useState(() => new Set(event?.id ? [event.id] : []));
    const [registeredWeekIds, setRegisteredWeekIds] = useState(() => new Set());
    /** @type {[Record<string|number, number>, Function]} weekId → entry (team) count */
    const [weekEntryCounts, setWeekEntryCounts] = useState({});
    const [weeklyEntryMode, setWeeklyEntryMode] = useState('single'); // single | partner
    const [weeklyCheckoutIntent, setWeeklyCheckoutIntent] = useState('pay'); // pay | reserve
    const isPayLater = allowPayLater && weeklyCheckoutIntent === 'reserve';
    const wizardSteps = isWeeklyEvent ? WEEKLY_STEPS : STEPS;
    const weeklyCapacity = getWeeklyCapacity(event);

    const accent = theme?.fill || '#CCFF00';
    const btnTextColor = theme?.primaryText?.includes('text-white') ? '#ffffff' : '#0a0a0a';
    // Tier-aware gradient shared with the hero "Registered" chip on EventDetails —
    // used for all primary CTA buttons so logged-in/out states look identical.
    const accentGradientStyle = {
        background: `linear-gradient(145deg, color-mix(in srgb, ${accent} 68%, white 32%) 0%, ${accent} 50%, color-mix(in srgb, ${accent} 82%, black 18%) 100%)`,
        color: btnTextColor,
        boxShadow: `inset 0 1px 0 rgba(255,255,255,${btnTextColor === '#ffffff' ? 0.28 : 0.45}), 0 2px 12px color-mix(in srgb, ${accent} 40%, transparent)`,
    };

    const hasLicense = licenseInfo.active;

    const displayProfile = profile || initialPlayer;
    const inviterDisplayName = useMemo(
        () => profile?.name || displayProfile?.name || (userEmail ? userEmail.split('@')[0] : 'A 4M Padel player'),
        [profile?.name, displayProfile?.name, userEmail],
    );
    const profileImageUrl = displayProfile?.image_url?.trim() || null;

    const sapaPoints = displayProfile?.points ?? null;

    useEffect(() => {
        const level = displayProfile?.level?.trim();
        if (level) setSelfPlaytomicLevel((prev) => prev || level);
    }, [displayProfile?.level]);

    const resolveLicense = useCallback(async (player, eventId) => {
        if (!player) return { active: false, label: 'No active license' };

        return eventLicense(player.id, eventId);
    }, []);

    const loadDivisions = useCallback(async () => {
        setLoading(true);
        const { data, error } = await supabase
            .from('tournament_divisions')
            .select('id, event_id, name, entry_fee, format, entries_close_at, license_required, age_category, gender, sort_order, is_active, details')
            .eq('event_id', event.id)
            .eq('is_active', true)
            .order('sort_order', { ascending: true });
        if (error) {
            console.error('[ManualEventRegistration] loadDivisions failed:', error.message);
        }
        // Weekly socials have no real divisions — always use the synthetic Open row
        // (ignore leftover tournament_divisions from earlier publishes).
        let list = event.is_weekly
            ? [buildWeeklyOpenDivision(event)]
            : (data || []);
        setDivisions(list);
        setLoading(false);
    }, [event]);

    const loadSeriesWeeks = useCallback(async () => {
        if (!event?.is_weekly || !event?.series_id) {
            setSeriesWeeks(event?.is_weekly ? [{
                id: event.id,
                start_date: event.start_date,
                start_time: event.start_time,
                entry_fee: event.entry_fee,
                early_bird_fee: event.early_bird_fee,
                early_bird_ends_at: event.early_bird_ends_at,
                registration_opens_at: event.registration_opens_at,
                registration_closes_at: event.registration_closes_at,
                paystack_subaccount_checkout: event.paystack_subaccount_checkout,
                event_name: event.event_name,
                slug: event.slug,
            }] : []);
            return;
        }
        const columns = 'id, start_date, start_time, end_time, entry_fee, early_bird_fee, early_bird_ends_at, registration_opens_at, registration_closes_at, event_name, slug, is_weekly, series_id, weekly_payment_policy, max_teams_capacity';
        const query = (projection) => supabase
            .from('calendar')
            .select(projection)
            .eq('series_id', event.series_id)
            .eq('is_weekly', true)
            .order('start_date', { ascending: true });
        let { data, error } = await query(`${columns}, paystack_subaccount_checkout`);
        if (error?.code === '42703') ({ data, error } = await query(columns));
        if (error) {
            console.error('[ManualEventRegistration] loadSeriesWeeks failed:', error.message);
            setSeriesWeeks([]);
            return;
        }
        setSeriesWeeks(data || []);
    }, [event]);

    const loadRegisteredWeekIds = useCallback(async () => {
        if (!event?.is_weekly) {
            setRegisteredWeekIds(new Set());
            setWeekEntryCounts({});
            return;
        }
        const weekIds = seriesWeeks.map((w) => w.id);
        if (weekIds.length === 0) {
            setRegisteredWeekIds(new Set());
            setWeekEntryCounts({});
            return;
        }

        const { data: allRegs } = await supabase
            .from('event_registrations_public')
            .select('event_id, email_hash, registered_by_hash, status')
            .in('event_id', weekIds)
            .eq('division', WEEKLY_OPEN_DIVISION);

        const counts = {};
        for (const id of weekIds) counts[id] = 0;
        const byWeek = new Map();
        for (const reg of allRegs || []) {
            if (!byWeek.has(reg.event_id)) byWeek.set(reg.event_id, []);
            byWeek.get(reg.event_id).push({ email: reg.email_hash, registered_by: reg.registered_by_hash, status: reg.status });
        }
        byWeek.forEach((regs, eventId) => {
            counts[eventId] = countWeeklyEntries(regs);
        });
        setWeekEntryCounts(counts);

        if (!userEmail) {
            setRegisteredWeekIds(new Set());
            return;
        }
        const { data: mine } = await supabase.rpc('get_my_weekly_registration_ids', {
            p_event_ids: weekIds,
            p_email: userEmail,
        });
        setRegisteredWeekIds(new Set((mine || []).map((r) => r.event_id)));
    }, [userEmail, event?.is_weekly, seriesWeeks]);

    const loadDivisionRegs = useCallback(async () => {
        const { data } = await supabase.rpc('get_event_registrations_for_matching', { p_event_id: event.id });
        setDivisionRegs(data || []);
    }, [event.id]);

    const loadMyRegs = useCallback(async () => {
        if (!userEmail) { setMyRegs([]); return; }
        const { data } = await supabase
            .from('event_registrations')
            .select('*')
            .eq('event_id', event.id)
            .ilike('email', userEmail)
            .neq('status', 'withdrawn');
        let regs = data || [];

        const payerEmails = [...new Set(
            regs
                .map((r) => (r.registered_by || '').toLowerCase())
                .filter((em) => em && em !== userEmail.toLowerCase())
        )];

        const payerNames = {};
        if (payerEmails.length > 0) {
            const { data: payerRows } = await supabase
                .from('event_registrations')
                .select('email, full_name')
                .eq('event_id', event.id)
                .in('email', payerEmails);
            for (const row of payerRows || []) {
                const em = (row.email || '').toLowerCase();
                if (em && row.full_name) payerNames[em] = row.full_name;
            }
            for (const em of payerEmails.filter((e) => !payerNames[e])) {
                const { data: pRows } = await supabase.rpc('find_registration_partner', { p_email: em });
                if (pRows?.[0]?.name) payerNames[em] = pRows[0].name;
            }
        }

        regs = regs.map((r) => {
            const rb = (r.registered_by || '').toLowerCase();
            if (!rb || rb === userEmail.toLowerCase()) return r;
            let name = r.partner_name;
            if (!name || (r.partner_email || '').toLowerCase() !== rb) name = payerNames[rb] || null;
            return { ...r, _payerName: name };
        });

        setMyRegs(regs);
    }, [event.id, userEmail]);

    const loadProfile = useCallback(async () => {
        if (!userEmail) {
            setProfile(null);
            setLicenseInfo({ active: false, label: 'No active license' });
            return;
        }
        const { data, error } = await supabase
            .from('players')
            .select('id, name, contact_number, email, license_type, paid_registration, image_url, points, level, approved, rankedin_id, temporary_licenses(event_id, event_date)')
            .ilike('email', userEmail)
            .maybeSingle();
        if (error) {
            console.error('[ManualEventRegistration] profile load failed:', error.message);
        }
        setProfile(data || null);
        const lic = await resolveLicense(data, event.id);
        setLicenseInfo(lic);
    }, [userEmail, event.id, resolveLicense]);

    useEffect(() => {
        if (!initialPlayer || !userEmail) return;
        if (initialPlayer.email?.toLowerCase() !== userEmail.toLowerCase()) return;
        if (!profile) {
            setProfile(initialPlayer);
            resolveLicense(initialPlayer, event.id).then(setLicenseInfo);
        }
    }, [initialPlayer, userEmail, event.id, profile, resolveLicense]);

    useEffect(() => {
        loadDivisions();
        loadDivisionRegs();
        loadProfile();
        loadMyRegs();
        loadSeriesWeeks();
    }, [loadDivisions, loadDivisionRegs, loadProfile, loadMyRegs, loadSeriesWeeks]);

    useEffect(() => {
        loadRegisteredWeekIds();
    }, [loadRegisteredWeekIds]);

    useEffect(() => {
        if (profile?.rankedin_id) {
            setHasRankedinAccount((prev) => (prev === null ? true : prev));
        }
    }, [profile?.rankedin_id]);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const token = params.get('pay_token');
        if (!token) return;
        (async () => {
            const { data: rows } = await supabase
                .rpc('get_registration_by_pay_token', { p_token: token, p_event_id: event.id });
            const data = Array.isArray(rows) ? rows[0] : rows;
            if (data && data.payment_status !== 'paid') {
                setShowWizard(true);
                setWizardStep(4);
                toast.info(`Complete your payment for ${data.division}`);
                const div = (await supabase.from('tournament_divisions').select('*').eq('id', data.division_id).maybeSingle()).data;
                if (div) {
                    setSelected({ [div.id]: { partnerName: data.partner_name || '', partnerEmail: data.partner_email || '', partnerId: null, partnerProfile: null, payForSelf: true, payForPartner: false } });
                }
            }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [event.id]);

    const registeredDivisionIds = useMemo(() => new Set(
        myRegs
            .filter((reg) => {
                if (reg.payment_status === 'paid') return true;
                const div = divisions.find((d) => d.id === reg.division_id);
                return div && resolveDivisionEntryFee(div, event) === 0;
            })
            .map((r) => r.division_id),
    ), [myRegs, divisions, event]);

    const confirmedRegs = useMemo(
        () => myRegs.filter((reg) => {
            if (reg.payment_status === 'paid') return true;
            const div = divisions.find((d) => d.id === reg.division_id);
            return div && resolveDivisionEntryFee(div, event) === 0;
        }),
        [myRegs, divisions, event],
    );

    const pendingPaymentRegs = useMemo(
        () => myRegs.filter((reg) => {
            if (reg.payment_status === 'paid') return false;
            const div = divisions.find((d) => d.id === reg.division_id);
            return div && resolveDivisionEntryFee(div, event) > 0;
        }),
        [myRegs, divisions, event]
    );

    const hasPendingPayment = pendingPaymentRegs.length > 0;
    const canPayPending = pendingPaymentRegs.some((reg) => !isRegistrationPaymentClosed(divisions.find((d) => d.id === reg.division_id), event));
    const paymentsClosed = pendingPaymentRegs.some((reg) => isRegistrationPaymentClosed(divisions.find((d) => d.id === reg.division_id), event));
    const hasRegistrations = confirmedRegs.length > 0;
    const allRegistrationsPaid = hasRegistrations && confirmedRegs.every((reg) => {
        if (reg.payment_status === 'paid') return true;
        const div = divisions.find((d) => d.id === reg.division_id);
        return !div || resolveDivisionEntryFee(div, event) === 0;
    });
    const hasAnyRegistration = myRegs.length > 0;

    const refreshPartnerPaymentEntries = useCallback(async () => {
        await Promise.all([loadMyRegs(), loadDivisionRegs()]);
        onParticipantsChange?.();
    }, [loadMyRegs, loadDivisionRegs, onParticipantsChange]);

    const completePartnerPayment = useCallback(async (reference, amount, partnerName) => {
        const result = await confirmManualPayment(reference);
        if (!result?.processed && !result?.alreadyProcessed) {
            throw new Error('Partner payment is awaiting confirmation. Check the entry status before trying again.');
        }
        if (!isPaystackTestMode) trackWebPaymentConfirmed(reference, amount);
        await refreshPartnerPaymentEntries();
        toast.success(`${partnerName || 'Your partner'}’s entry has been paid.`);
    }, [refreshPartnerPaymentEntries]);

    const registrationEntries = useMemo(
        () => myRegs.map((reg) => {
            const div = divisions.find((d) => d.id === reg.division_id)
                || divisions.find((d) => d.name === reg.division);
            const fee = resolveDivisionEntryFee(div, event);
            const isPaid = reg.payment_status === 'paid' || fee === 0;
            const reversePartnerReg = divisionRegs.find((r) =>
                r.id !== reg.id
                && r.status !== 'withdrawn'
                && (r.division_id === reg.division_id || r.division === reg.division)
                && normEmail(r.partner_email) === normEmail(reg.email)
            ) || null;
            const resolvedPartnerEmail = reg.partner_email?.trim() || reversePartnerReg?.email?.trim() || null;
            const resolvedPartnerName = reg.partner_name?.trim() || reversePartnerReg?.full_name?.trim() || null;
            const hasPartner = !!(resolvedPartnerName || resolvedPartnerEmail);
            const partnerReg = resolvedPartnerEmail
                ? divisionRegs.find((r) =>
                    r.status !== 'withdrawn'
                    && (r.division_id === reg.division_id || r.division === reg.division)
                    && normEmail(r.email) === normEmail(resolvedPartnerEmail)
                ) || reversePartnerReg
                : reversePartnerReg;
            const partnerPaid = hasPartner && (
                resolvePartnerPaid(reg, partnerReg)
            );
            const partnerEntryFee = pendingPartnerEntryFee(reg, partnerReg, div, event);
            const regClosed = isWeeklyEvent
                ? isRegistrationClosed(null, event)
                : (!div || isClosed(div, event));
            const canAddPartner = isPaid
                && !hasPartner
                && reg.status !== 'withdrawn'
                && !!div
                && !regClosed;
            const selfEm = normEmail(userEmail);
            const registeredBy = normEmail(reg.registered_by);
            const wasAddedByPartner = !!(registeredBy && registeredBy !== selfEm);
            const addedByName = wasAddedByPartner
                ? (reg._payerName || reg.partner_name || 'your partner')
                : null;
            return {
                id: reg.id,
                division: div?.name || reg.division,
                divisionId: reg.division_id,
                partnerName: resolvedPartnerName || partnerReg?.full_name || null,
                partnerEntryFee,
                partnerRegistrationId: partnerEntryFee === null ? null : partnerReg.id,
                partnerDivision: partnerEntryFee === null ? null : partnerReg.division,
                partnerEmail: resolvedPartnerEmail,
                hasPartner,
                partnerPaid,
                wasAddedByPartner,
                addedByName,
                partnerPaymentLabel: !hasPartner
                    ? null
                    : partnerPaid
                        ? 'Paid & Confirmed'
                        : 'Payment Pending',
                paymentLabel: getEntryPaymentLabel(reg, userEmail),
                isPaid,
                statusText: isPaid ? 'Paid & Confirmed' : 'Payment Pending',
                statusClassName: isPaid ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700',
                partnerStatusClassName: partnerPaid ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700',
                canAddPartner,
                canReplacePartner: !regClosed && replacements.some((item) => item.owner_registration_id === reg.id),
                isBookingOwner: isPartnerBookingOwner(reg, userEmail),
                canWithdraw: reg.status !== 'withdrawn' && !regClosed,
            };
        }),
        [myRegs, divisions, divisionRegs, userEmail, event, isWeeklyEvent, replacements],
    );

    const isPartnerPayment = partnerPaymentEntryId !== null;
    const partnerPaymentEntry = registrationEntries.find((entry) => entry.id === partnerPaymentEntryId);

    const submitPartnerPayment = async () => {
        if (processing || commerceLoading || partnerPaymentInProgress.current
            || !agreeRules || !agreeComplete || (requiresSapaAgreement && !agreeSapa)) return;
        const entry = partnerPaymentEntry;
        if (!entry?.partnerRegistrationId) {
            toast.error('This partner entry is no longer available for payment.');
            return;
        }
        if (!isPaystackConfigured()) {
            toast.error('Online payments are temporarily unavailable.');
            return;
        }

        const reference = eventPaymentReference(event);
        const payerName = profile?.name || displayProfile?.name;
        const quote = eventEntryQuote(entry.partnerEntryFee, commerce);
        const amount = quote.total;
        const description = `${entry.partnerName || 'Partner'} — ${entry.partnerDivision}`;
        const paymentMetadata = {
            source: 'manual_event',
            event_id: event.id,
            event_name: event.event_name,
            event_url: `${window.location.origin}/calendar/${event.slug || event.id}`,
            registrant_email: userEmail,
            registrant_name: payerName,
            email: userEmail,
            reference,
            is_test: isPaystackTestMode,
            covers: [{
                type: 'entry',
                email: entry.partnerEmail,
                division: entry.partnerDivision,
                registration_id: entry.partnerRegistrationId,
                payer_registration_id: entry.id,
            }],
            division_names: entry.partnerDivision,
            primary_partner_name: entry.partnerName,
            division_entry_fees: { [entry.partnerDivision]: entry.partnerEntryFee },
            line_items: [
                { label: description, amount: quote.base },
                ...(quote.fee > 0 ? [{ label: quote.feeLabel, amount: quote.fee }] : []),
            ],
            commerce: commerceSnapshot(commerce),
        };

        partnerPaymentInProgress.current = true;
        setProcessing(true);
        let closing = false;
        const finish = async (action) => {
            if (closing) return;
            closing = true;
            try {
                await action();
            } catch (error) {
                toast.error(error.message || 'Could not confirm the partner payment. Check the entry before trying again.');
            } finally {
                partnerPaymentInProgress.current = false;
                setProcessing(false);
            }
        };
        const cancel = async () => {
            const { error } = await supabase.from('payments').update({ status: 'cancelled' })
                .eq('reference', reference).eq('status', 'processing');
            if (error) throw error;
        };

        try {
            const checkout = await prepareWebEventPayment({
                player_id: profile?.id || null,
                event_id: event.id,
                amount,
                currency: 'ZAR',
                status: 'processing',
                payment_type: 'event_entry_fee',
                payment_method: 'paystack',
                reference,
                is_test: isPaystackTestMode,
                metadata: paymentMetadata,
            }, event.paystack_subaccount_checkout === true);
            const options = buildPaystackCheckoutConfig({
                reference, email: userEmail, amount, fullName: payerName, metadata: paymentMetadata,
            });
            trackWebEvent('begin_checkout', { item_category: 'event_registration', currency: 'ZAR', value: amount });
            await openEventPayment(new PaystackPop(), checkout, options, {
                onSuccess: (response) => finish(async () => {
                    await completePartnerPayment(resolvePaystackReference(response, reference), amount, entry.partnerName);
                    setConfirmedPaidTotal(amount);
                    setWizardStep(5);
                }),
                onCancel: () => finish(async () => {
                    await cancel();
                    toast.info('Partner payment cancelled.');
                }),
                onError: () => finish(async () => {
                    await cancel();
                    toast.error('Could not open checkout. Try again.');
                }),
            });
        } catch (error) {
            await finish(async () => {
                await cancel();
                await refreshPartnerPaymentEntries();
                throw error;
            });
        }
    };

    const panelEntries = registrationEntries;

    const divisionsAvailableToRegister = useMemo(
        () => {
            if (isWeeklyEvent) return [];
            return divisions.filter((d) => !registeredDivisionIds.has(d.id) && !isClosed(d, event));
        },
        [divisions, registeredDivisionIds, event, isWeeklyEvent]
    );
    /** Weekly events have no divisions — never show "Add Division". */
    const canAddDivision = !existingEntriesOnly && !isWeeklyEvent && divisionsAvailableToRegister.length > 0;

    /** True when no new entries can be started (all divisions / event closed). */
    const registrationFullyClosed = useMemo(() => {
        if (isWeeklyEvent) return isRegistrationClosed(null, event);
        if (divisions.length === 0) return isRegistrationClosed(null, event);
        return divisions.every((d) => isClosed(d, event));
    }, [isWeeklyEvent, divisions, event]);

    const canStartRegistration = useMemo(() => {
        if (existingEntriesOnly || registrationFullyClosed) return false;
        if (isWeeklyEvent) {
            if (event?.id && registeredWeekIds.has(event.id)) return false;
            return true;
        }
        return divisionsAvailableToRegister.length > 0;
    }, [
        existingEntriesOnly,
        registrationFullyClosed,
        isWeeklyEvent,
        event?.id,
        registeredWeekIds,
        divisionsAvailableToRegister.length,
    ]);

    const divisionMetaLine = (d) => {
        const saved = getDivisionSavedDetails(d);
        if (saved) return saved;
        return [d.format, fmtRWhole(resolveDivisionEntryFee(d, event)), d.license_required ? 'License req.' : null].filter(Boolean).join(' · ');
    };

    const formatDivisionCloseDate = (d) => {
        const closeAt = d.entries_close_at || event?.registration_closes_at;
        if (!closeAt) return null;
        return new Date(closeAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    };

    const restoreSelectedFromPending = useCallback(async () => {
        const pendingSelf = myRegs.filter((reg) => {
            if (reg.payment_status === 'paid') return false;
            const div = divisions.find((d) => d.id === reg.division_id);
            return div && resolveDivisionEntryFee(div, event) > 0 && !isRegistrationPaymentClosed(div, event);
        });
        if (pendingSelf.length === 0) return false;

        const { data: partnerRows } = await supabase
            .from('event_registrations')
            .select('*')
            .eq('event_id', event.id)
            .eq('registered_by', userEmail)
            .neq('status', 'withdrawn')
            .neq('email', userEmail);

        const pendingPartner = (partnerRows || []).filter((reg) => {
            if (reg.payment_status === 'paid') return false;
            const div = divisions.find((d) => d.id === reg.division_id);
            return div && resolveDivisionEntryFee(div, event) > 0 && !isRegistrationPaymentClosed(div, event);
        });

        const hasPartnerEntry = pendingSelf.some((r) => r.partner_name || r.partner_email) || pendingPartner.length > 0;
        setHasPartner(hasPartnerEntry);
        setPayMode(pendingPartner.length > 0 ? 'both' : 'self');

        const next = {};
        for (const reg of pendingSelf) {
            const div = divisions.find((d) => d.id === reg.division_id);
            if (!div) continue;

            let partnerProfile = null;
            if (reg.partner_email) {
                const { data: pRows } = await supabase.rpc('find_registration_partner', { p_email: reg.partner_email });
                partnerProfile = pRows?.[0] || null;
            }

            const partnerRow = pendingPartner.find((p) => p.division_id === reg.division_id);
            next[reg.division_id] = {
                partnerName: reg.partner_name || partnerRow?.full_name || '',
                partnerEmail: reg.partner_email || partnerRow?.email || '',
                partnerId: partnerProfile?.id || null,
                partnerProfile,
                payForSelf: true,
                payForPartner: !!partnerRow,
            };
        }
        setSelected(next);
        return true;
    }, [myRegs, divisions, event, userEmail]);

    const openPayWizard = useCallback(async () => {
        if (!userEmail) { promptMembersOnly(); return; }
        const restored = await restoreSelectedFromPending();
        if (!restored) { toast.error(paymentsClosed ? 'Payments have closed. Contact the organiser.' : 'No outstanding payment found'); return; }
        setWizardMode('payOnly');
        setAddPartnerTarget(null);
        paymentRetryRef.current = true;
        setAgreeRules(false);
        setAgreeComplete(false);
        setAgreeSapa(false);
        setTshirtSize('');
        setPartnerTshirtSizes({});
        await loadProfile();
        setWizardStep(4);
        setShowWizard(true);
    }, [userEmail, restoreSelectedFromPending, loadProfile, promptMembersOnly, paymentsClosed]);

    const openAddPartnerWizard = useCallback(async (reg) => {
        if (!userEmail) { promptMembersOnly(); return; }
        const div = divisions.find((d) => d.id === reg.division_id);
        if (!div) {
            toast.error('Division not found');
            return;
        }
        if (isClosed(div, event)) {
            toast.error('Entries have closed for this division');
            return;
        }
        if (reg.partner_name?.trim() || reg.partner_email?.trim()) {
            toast.error('This entry already has a partner');
            return;
        }

        setWizardMode('addPartner');
        setAddPartnerTarget(reg);
        paymentRetryRef.current = false;
        setHasPartner(true);
        setPayMode('both');
        setPartnerLicenseOption('none');
        setBuyLicenseSelf(false);
        setBuyLicensePartner(false);
        setSelected({
            [reg.division_id]: {
                partnerName: '',
                partnerEmail: '',
                partnerId: null,
                partnerProfile: null,
                payForSelf: false,
                payForPartner: true,
                partnerLicenseChoice: null,
                partnerPlaytomicLevel: '',
                linkSoloRegId: null,
            },
        });
        setExpandedDivisions({ [reg.division_id]: true });
        setAgreeRules(false);
        setAgreeComplete(false);
        setAgreeSapa(false);
        setTshirtSize('');
        setPartnerTshirtSizes({});
        await loadProfile();
        await loadDivisionRegs();
        setWizardStep(2);
        setShowWizard(true);
    }, [userEmail, divisions, event, loadProfile, loadDivisionRegs, promptMembersOnly]);

    useEffect(() => {
        onStatusChange?.({
            hasPendingPayment,
            canPayPending,
            paymentsClosed,
            hasRegistrations,
            allRegistrationsPaid,
            hasAnyRegistration,
            entries: registrationEntries,
            canAddDivision,
            registrationFullyClosed,
            canStartRegistration,
        });
        if (registrationActionsRef) {
            registrationActionsRef.current = {
                openPayFlow: openPayWizard,
                openAddPartner: (regId) => {
                    const reg = myRegs.find((r) => r.id === regId);
                    if (reg) openAddPartnerWizard(reg);
                },
                openWithdraw: (regId) => {
                    const reg = myRegs.find((r) => r.id === regId);
                    if (!reg) return;
                    const div = divisions.find((d) => d.id === reg.division_id || d.name === reg.division);
                    const closed = isWeeklyEvent
                        ? isRegistrationClosed(null, event)
                        : isClosed(div, event);
                    if (closed) {
                        toast.error('Registration has closed — withdrawals are no longer available.');
                        return;
                    }
                    setWithdrawAll(false);
                    setSwitchMode(false);
                    setSwitchTargetDivId('');
                    setWithdrawTarget(reg);
                },
                openSwitch: (regId) => {
                    const reg = myRegs.find((r) => r.id === regId);
                    if (!reg || isWeeklyEvent) return;
                    const div = divisions.find((d) => d.id === reg.division_id || d.name === reg.division);
                    if (isClosed(div, event)) {
                        toast.error('Registration has closed — division changes are no longer available.');
                        return;
                    }
                    setWithdrawAll(false);
                    setSwitchMode(true);
                    setSwitchWholeTeam(false);
                    setSwitchTargetDivId('');
                    setWithdrawTarget(reg);
                },
                openRemovePartner: (regId) => {
                    const reg = myRegs.find((r) => r.id === regId);
                    const entry = registrationEntries.find((item) => item.id === regId);
                    if (!reg || !entry?.isBookingOwner) return;
                    const div = divisions.find((d) => d.id === reg.division_id || d.name === reg.division);
                    const closed = isWeeklyEvent
                        ? isRegistrationClosed(null, event)
                        : isClosed(div, event);
                    if (closed) {
                        toast.error('Registration has closed — partner changes are no longer available.');
                        return;
                    }
                    setRemovePartnerTarget({ ...reg, partner_payment_status: entry.partnerPaid ? 'paid' : 'pending' });
                },
                openReplacePartner: (regId) => {
                    const entry = registrationEntries.find((item) => item.id === regId);
                    const reg = myRegs.find((item) => item.id === regId);
                    if (reg && entry?.canReplacePartner) setReplacePartnerTarget(reg);
                },
                openManageEntry: () => {
                    setDivisionsBlockOpen(true);
                    requestAnimationFrame(() => {
                        document.getElementById('manual-registration')?.scrollIntoView({
                            behavior: 'smooth',
                            block: 'start',
                        });
                    });
                },
                openRegistration: () => {
                    if (existingEntriesOnly) return;
                    if (event?.registration_access === 'code' && !accessGrantId) {
                        onAccessRequired?.();
                        return;
                    }
                    // Deferred via ref so this effect does not depend on openWizard
                    // (defined below) and hit a TDZ ReferenceError on render.
                    openWizardRef.current?.();
                },
            };
        }
    }, [
        hasPendingPayment,
        canPayPending,
        paymentsClosed,
        hasRegistrations,
        allRegistrationsPaid,
        hasAnyRegistration,
        registrationEntries,
        canAddDivision,
        existingEntriesOnly,
        registrationFullyClosed,
        canStartRegistration,
        isWeeklyEvent,
        registeredWeekIds,
        onStatusChange,
        registrationActionsRef,
        openPayWizard,
        openAddPartnerWizard,
        myRegs,
        loadProfile,
        loadDivisionRegs,
        loadDivisions,
        divisions,
        event,
        accessGrantId,
        onAccessRequired,
        promptMembersOnly,
        userEmail,
    ]);

    const resetWizardState = () => {
        setWizardStep(1);
        setSelected({});
        setHasPartner(false);
        setConfirmedPaidTotal(null);
        setAgreeRules(false);
        setAgreeComplete(false);
        setAgreeSapa(false);
        setShowPartnerPayAck(false);
        setPartnerPayAckChecked(false);
        setPartnerPayAckAccepted(false);
        setTshirtSize('');
        setPartnerTshirtSizes({});
        setBuyLicenseSelf(false);
        setBuyLicensePartner(false);
        setPartnerLicenseOption('none');
        setPayMode('both');
        setExpandedDivisions({});
        setDivisionPartnerSearch({});
        setIsCalendarMenuOpen(false);
        paymentRetryRef.current = false;
        checkoutPrepRef.current = null;
        setCheckoutPreparing(false);
        setWizardMode('register');
        setAddPartnerTarget(null);
        setPartnerPaymentEntryId(null);
    };

    const openPartnerPayment = (registrationId) => {
        if (processing || commerceLoading) return;
        resetWizardState();
        setPartnerPaymentEntryId(registrationId);
        setWizardMode('payOnly');
        setWizardStep(4);
        setShowWizard(true);
    };

    const openWizard = () => {
        if (existingEntriesOnly) return;
        if (!userEmail) {
            promptMembersOnly();
            return;
        }
        if (event?.registration_access === 'code' && !accessGrantId) {
            onAccessRequired?.();
            return;
        }
        // Check already-registered before the generic canStartRegistration gate so
        // weekly users get a clear message (canStartRegistration is false for them).
        if (isWeeklyEvent && event?.id && registeredWeekIds.has(event.id)) {
            toast.error('You are already registered for this event');
            return;
        }
        if (!canStartRegistration) {
            toast.error(registrationFullyClosed
                ? 'Registration has closed for this event'
                : isWeeklyEvent
                    ? 'Registration is not available for this event'
                    : 'No divisions are open for registration');
            return;
        }
        setWizardMode('register');
        setAddPartnerTarget(null);
        paymentRetryRef.current = false;
        setConfirmedPaidTotal(null);
        setWizardStep(1);
        setHasRankedinAccount(isWeeklyEvent ? false : null);
        setSelfPlaytomicLevel('');
        setAgreeRules(false);
        setAgreeComplete(false);
        setAgreeSapa(false);
        setShowPartnerPayAck(false);
        setPartnerPayAckChecked(false);
        setPartnerPayAckAccepted(false);
        setTshirtSize('');
        setPartnerTshirtSizes({});
        setWeeklyEntryMode('single');
        setWeeklyCheckoutIntent('pay');
        const initialWeeks = new Set();
        if (event?.id && !registeredWeekIds.has(event.id)) {
            const capacity = weeklyCapacity;
            const filled = weekEntryCounts[event.id] || 0;
            const spotsLeft = weeklySpotsRemaining(filled, capacity);
            if (spotsLeft == null || spotsLeft > 0) {
                initialWeeks.add(event.id);
            }
        }
        setSelectedWeekIds(initialWeeks);
        loadProfile();
        loadDivisionRegs();
        loadDivisions();
        loadSeriesWeeks();
        setShowWizard(true);
    };
    openWizardRef.current = openWizard;

    useEffect(() => {
        if (!showWizard) { trackedWizard.current = null; return; }
        if (wizardStep < 1 || wizardStep > 4) return;
        const key = `${event.id}:${wizardMode}:${wizardStep}`;
        if (trackedWizard.current === key) return;
        trackedWizard.current = key;
        trackWebEvent('registration_step', { step: wizardStep, flow: wizardMode === 'payOnly' ? 'pay' : 'register' });
    }, [showWizard, event.id, wizardMode, wizardStep]);

    const closeWizard = () => {
        if (processing) return;
        if (wizardStep < 5) trackWebEvent('checkout_exit', {
            step: wizardStep, flow: wizardMode === 'payOnly' ? 'pay' : 'register',
        });
        resetWizardState();
        setShowWizard(false);
    };

    const finishRegistrationWizard = () => {
        const stayOnEvent = wizardMode === 'addPartner' || isPartnerPayment;
        resetWizardState();
        setShowWizard(false);
        if (!stayOnEvent) {
            navigate('/profile?tab=events');
        }
    };

    const toggleDivision = (div) => {
        if (isClosed(div, event)) { toast.error('Entries have closed for this division'); return; }
        if (registeredDivisionIds.has(div.id)) return;
        setSelected((prev) => {
            const next = { ...prev };
            if (next[div.id]) delete next[div.id];
            else next[div.id] = {
                partnerName: '',
                partnerEmail: '',
                partnerId: null,
                partnerProfile: null,
                payForSelf: true,
                payForPartner: true,
                partnerLicenseChoice: null,
                partnerPlaytomicLevel: '',
                linkSoloRegId: null,
            };
            return next;
        });
        setExpandedDivisions((prev) => {
            const next = { ...prev };
            if (next[div.id]) delete next[div.id];
            else next[div.id] = true;
            return next;
        });
    };

    const setDivisionPayFlag = (divId, field, value) => {
        setSelected((prev) => ({
            ...prev,
            [divId]: { ...prev[divId], [field]: value },
        }));
    };

    const isSelfDivisionPaid = (divisionId) =>
        myRegs.some((r) => r.division_id === divisionId && r.email?.toLowerCase() === userEmail?.toLowerCase() && r.payment_status === 'paid');

    // True when the selected partner already has their own active, paid entry in
    // this division (e.g. they registered solo and paid). Used to avoid charging
    // the registrant for a partner who is already entered.
    const partnerHasOwnPaidEntry = (divisionId, partnerEmail) => {
        if (!partnerEmail) return false;
        return divisionRegs.some(
            (r) => r.division_id === divisionId
                && normEmail(r.email) === normEmail(partnerEmail)
                && r.status !== 'withdrawn'
                && r.payment_status === 'paid',
        );
    };

    const isPartnerDivisionPaid = (divisionId) => {
        const sel = selected[divisionId];
        const partnerEmail = sel?.partnerEmail
            || myRegs.find((r) => r.division_id === divisionId)?.partner_email;
        // Only trust the partner's own payment_status — never the denormalized
        // partner_payment_status on the viewer's row (can be stale/wrong).
        return partnerHasOwnPaidEntry(divisionId, partnerEmail);
    };

    const isSelfPayingDivision = (divId, sel) => {
        if (isSelfDivisionPaid(divId)) return false;
        return sel?.payForSelf !== false;
    };

    const syncPartnerAll = (patch) => {
        setSelected((prev) => {
            const next = { ...prev };
            Object.keys(next).forEach((id) => { next[id] = { ...next[id], ...patch }; });
            return next;
        });
    };

    const primaryPartner = useMemo(() => {
        const firstKey = Object.keys(selected)[0];
        return firstKey ? selected[firstKey] : { partnerName: '', partnerEmail: '', partnerId: null, partnerProfile: null, payForPartner: false };
    }, [selected]);

    const [partnerLicenseInfo, setPartnerLicenseInfo] = useState({ active: false, label: 'No active license' });

    const resolvePartnerLicense = useCallback(async (player) => {
        if (!player) return { active: false, label: 'No active license' };

        return eventLicense(player.id, event.id);
    }, [event.id]);

    const clearPartner = () => {
        partnerSearchSeq.current += 1;
        if (partnerSearchTimeout.current) clearTimeout(partnerSearchTimeout.current);
        syncPartnerAll({ partnerName: '', partnerEmail: '', partnerId: null, partnerProfile: null, linkSoloRegId: null });
        setPartnerSearch({ query: '', results: [] });
    };

    const runPartnerSearch = useCallback(async (searchTerm) => {
        if (!searchTerm || searchTerm.length < 2) {
            setPartnerSearch((p) => ({ ...p, results: [], hasSearched: false }));
            return;
        }

        const seq = ++partnerSearchSeq.current;
        const excludeId = profile?.id || displayProfile?.id;
        const { data } = await supabase.rpc('find_registration_partner', {
            p_search: searchTerm.trim(),
            p_exclude_id: excludeId || null,
        });
        if (seq !== partnerSearchSeq.current) return;

        const results = (data || []).map((p) => {
            const divs = divisions.filter((d) => selected[d.id]);
            for (const d of divs) {
                const check = getPartnerAvailability(divisionRegs, d.id, p, d.name, userEmail);
                if (!check.ok) {
                    return { ...p, _unavailable: true, _unavailableMessage: check.message };
                }
            }
            return { ...p, _unavailable: false, _unavailableMessage: null };
        });

        setPartnerSearch((p) => (p.query === searchTerm ? { ...p, results, hasSearched: true } : p));
    }, [profile?.id, displayProfile?.id, divisionRegs, divisions, selected, userEmail]);

    const handlePartnerSearchInput = (value) => {
        setPartnerSearch((prev) => ({ ...prev, query: value, results: value.length < 2 ? [] : prev.results }));

        if (primaryPartner.partnerId) {
            syncPartnerAll({ partnerName: '', partnerEmail: '', partnerId: null, partnerProfile: null, linkSoloRegId: null });
        }

        if (partnerSearchTimeout.current) clearTimeout(partnerSearchTimeout.current);

        if (!value || value.length < 2) {
            partnerSearchSeq.current += 1;
            setPartnerSearch((prev) => ({ ...prev, results: [] }));
            return;
        }

        partnerSearchTimeout.current = setTimeout(() => {
            runPartnerSearch(value);
        }, 350);
    };

    useEffect(() => () => {
        if (partnerSearchTimeout.current) clearTimeout(partnerSearchTimeout.current);
    }, []);

    const selectPartner = (p) => {
        if (p._unavailable) {
            toast.error(p._unavailableMessage || 'This player is not available for the selected divisions');
            return;
        }

        for (const d of selectedDivisions) {
            const check = getPartnerAvailability(divisionRegs, d.id, p, d.name, userEmail);
            if (!check.ok) {
                toast.error(check.message);
                return;
            }
        }

        setSelected((prev) => {
            const next = { ...prev };
            Object.keys(next).forEach((divId) => {
                const div = divisions.find((d) => d.id === divId);
                const check = getPartnerAvailability(divisionRegs, divId, p, div?.name, userEmail);
                let inheritedLicenseChoice = null;
                for (const id of Object.keys(prev)) {
                    if (id !== divId && prev[id]?.partnerId === p.id && prev[id]?.partnerLicenseChoice) {
                        inheritedLicenseChoice = prev[id].partnerLicenseChoice;
                        break;
                    }
                }
                next[divId] = {
                    ...next[divId],
                    partnerName: p.name,
                    partnerEmail: p.email || '',
                    partnerId: p.id,
                    partnerProfile: p,
                    partnerLicenseChoice: inheritedLicenseChoice,
                    partnerPlaytomicLevel: p.level?.trim() || '',
                    linkSoloRegId: check.linkSoloRegId || null,
                };
            });
            return next;
        });
        setPartnerSearch({ query: '', results: [] });
        cachePartnerLicense(p);
    };

    const getDivisionMeta = (division) => {
        const parts = [];
        const fee = resolveDivisionEntryFee(division, event);
        if (fee > 0) parts.push(`Entry fee: ${fmtRWhole(fee)} per player`);
        if (division.format) parts.push(`Format: ${division.format}`);
        if (division.license_required) parts.push('SAPA license required');
        return parts.join(' · ');
    };

    const getPartnerLicenseInfo = (partnerId) =>
        (partnerId ? partnerLicenseCache[partnerId] : null) || { active: false, label: 'No active license' };

    const cachePartnerLicense = useCallback(async (player) => {
        if (!player?.id) return { active: false, label: 'No active license' };
        const lic = await resolvePartnerLicense(player);
        setPartnerLicenseCache((prev) => (prev[player.id] ? prev : { ...prev, [player.id]: lic }));
        return lic;
    }, [resolvePartnerLicense]);

    const setDivisionPartner = (divId, player) => {
        if (player._unavailable) {
            toast.error(player._unavailableMessage || 'This player is not available for this division');
            return;
        }

        const div = divisions.find((d) => d.id === divId);
        const check = getPartnerAvailability(divisionRegs, divId, player, div?.name, userEmail);
        if (!check.ok) {
            toast.error(check.message);
            return;
        }

        setSelected((prev) => {
            let inheritedLicenseChoice = null;
            for (const id of Object.keys(prev)) {
                if (id !== divId && prev[id]?.partnerId === player.id && prev[id]?.partnerLicenseChoice) {
                    inheritedLicenseChoice = prev[id].partnerLicenseChoice;
                    break;
                }
            }
            return {
                ...prev,
                [divId]: {
                    ...prev[divId],
                    partnerName: player.name,
                    partnerEmail: player.email || '',
                    partnerId: player.id,
                    partnerProfile: player,
                    partnerLicenseChoice: inheritedLicenseChoice,
                    partnerPlaytomicLevel: player.level?.trim() || '',
                    linkSoloRegId: check.linkSoloRegId || player._soloRegId || null,
                },
            };
        });
        setDivisionPartnerSearch((prev) => ({ ...prev, [divId]: { query: '', results: [], open: false } }));
        if (player.id) cachePartnerLicense(player);
    };

    const clearDivisionPartner = (divId) => {
        divisionPartnerSearchSeq.current[divId] = (divisionPartnerSearchSeq.current[divId] || 0) + 1;
        if (divisionPartnerSearchTimeout.current[divId]) {
            clearTimeout(divisionPartnerSearchTimeout.current[divId]);
        }
        setSelected((prev) => ({
            ...prev,
            [divId]: {
                ...prev[divId],
                partnerName: '',
                partnerEmail: '',
                partnerId: null,
                partnerProfile: null,
                partnerLicenseChoice: null,
                partnerPlaytomicLevel: '',
                payForPartner: true,
                linkSoloRegId: null,
            },
        }));
        setDivisionPartnerSearch((prev) => ({
            ...prev,
            [divId]: { query: '', results: [], open: false },
        }));
    };

    const setDivisionPayMode = (divId, mode) => {
        if (mode === 'partner') {
            setPartnerPayAckAccepted(false);
            setPartnerPayAckChecked(false);
        }
        setSelected((prev) => ({
            ...prev,
            [divId]: {
                ...prev[divId],
                payForPartner: mode === 'self',
                partnerLicenseChoice: mode === 'self' ? prev[divId]?.partnerLicenseChoice : null,
            },
        }));
    };

    const setDivisionPartnerLicenseChoice = (divId, choice) => {
        setSelected((prev) => {
            const partnerId = prev[divId]?.partnerId;
            if (!partnerId) {
                return { ...prev, [divId]: { ...prev[divId], partnerLicenseChoice: choice } };
            }
            const next = { ...prev };
            for (const id of Object.keys(next)) {
                if (next[id]?.partnerId === partnerId) {
                    next[id] = { ...next[id], partnerLicenseChoice: choice };
                }
            }
            return next;
        });
    };

    const setDivisionPartnerPlaytomicLevel = (divId, value) => {
        setSelected((prev) => ({
            ...prev,
            [divId]: { ...prev[divId], partnerPlaytomicLevel: value },
        }));
    };

    const runDivisionPartnerSearch = useCallback(async (divId, searchTerm) => {
        if (!searchTerm || searchTerm.length < 2) {
            setDivisionPartnerSearch((prev) => ({
                ...prev,
                [divId]: { ...(prev[divId] || {}), query: searchTerm, results: [], open: true, hasSearched: false },
            }));
            return;
        }

        const seq = (divisionPartnerSearchSeq.current[divId] || 0) + 1;
        divisionPartnerSearchSeq.current[divId] = seq;
        const excludeId = profile?.id || displayProfile?.id;
        const term = searchTerm.trim().toLowerCase();
        const div = divisions.find((d) => d.id === divId);

        const { data } = await supabase.rpc('find_registration_partner', {
            p_search: searchTerm.trim(),
            p_exclude_id: excludeId || null,
        });
        if (seq !== divisionPartnerSearchSeq.current[divId]) return;

        const regMatches = (divisionRegs || [])
            .filter((r) => r.division_id === divId && r.status !== 'withdrawn')
            .filter((r) => normEmail(r.email) !== normEmail(userEmail))
            .filter((r) => `${r.full_name || ''} ${r.email || ''}`.toLowerCase().includes(term))
            .map((r) => ({
                id: null,
                name: r.full_name,
                email: r.email,
                image_url: null,
                level: '',
            }));

        const seen = new Set();
        const merged = [];
        for (const p of [...(data || []), ...regMatches]) {
            const em = normEmail(p.email);
            if (!em || seen.has(em)) continue;
            seen.add(em);
            const check = getPartnerAvailability(divisionRegs, divId, p, div?.name, userEmail);
            merged.push({
                ...p,
                _soloRegId: check.linkSoloRegId || null,
                _isSoloRegistrant: !!check.isSoloLink,
                _unavailable: !check.ok,
                _unavailableMessage: check.ok ? null : check.message,
            });
        }

        setDivisionPartnerSearch((prev) => ({
            ...prev,
            [divId]: { query: searchTerm, results: merged.slice(0, 8), open: true, hasSearched: true },
        }));
    }, [profile?.id, displayProfile?.id, divisionRegs, divisions, userEmail]);

    const handleDivisionPartnerSearch = (divId, value) => {
        setDivisionPartnerSearch((prev) => ({
            ...prev,
            [divId]: { ...(prev[divId] || {}), query: value, open: true, results: value.length < 2 ? [] : (prev[divId]?.results || []) },
        }));

        if (selected[divId]?.partnerId) {
            setSelected((prev) => ({
                ...prev,
                [divId]: {
                    ...prev[divId],
                    partnerName: '',
                    partnerEmail: '',
                    partnerId: null,
                    partnerProfile: null,
                    partnerLicenseChoice: null,
                    partnerPlaytomicLevel: '',
                    linkSoloRegId: null,
                },
            }));
        }

        if (divisionPartnerSearchTimeout.current[divId]) {
            clearTimeout(divisionPartnerSearchTimeout.current[divId]);
        }

        if (!value || value.length < 2) {
            divisionPartnerSearchSeq.current[divId] = (divisionPartnerSearchSeq.current[divId] || 0) + 1;
            setDivisionPartnerSearch((prev) => ({
                ...prev,
                [divId]: { query: value, results: [], open: true, hasSearched: false },
            }));
            return;
        }

        divisionPartnerSearchTimeout.current[divId] = setTimeout(() => {
            runDivisionPartnerSearch(divId, value);
        }, 350);
    };

    const selectedDivisions = useMemo(
        () => divisions.filter((d) => selected[d.id]),
        [divisions, selected]
    );

    const selectedWeeks = useMemo(() => {
        if (!isWeeklyEvent) return [];
        return seriesWeeks
            .filter((w) => selectedWeekIds.has(w.id) && !registeredWeekIds.has(w.id))
            .map((w) => ({
                ...w,
                fee: resolveDivisionEntryFee({ entry_fee: w.entry_fee }, w),
            }));
    }, [isWeeklyEvent, seriesWeeks, selectedWeekIds, registeredWeekIds]);

    const usesSubaccountCheckout = selectedWeeks.length
        ? selectedWeeks.some((week) => week.paystack_subaccount_checkout === true)
        : event?.paystack_subaccount_checkout === true;

    /** Ensure weekly wizard always has the synthetic Open division selected. */
    useEffect(() => {
        if (!isWeeklyEvent || !showWizard || wizardMode !== 'register') return;
        const openDiv = divisions.find((d) => d.name === WEEKLY_OPEN_DIVISION || d._synthetic);
        if (!openDiv) return;
        setSelected((prev) => {
            if (prev[openDiv.id]) return prev;
            return {
                [openDiv.id]: {
                    partnerName: '',
                    partnerEmail: '',
                    partnerId: null,
                    partnerProfile: null,
                    payForSelf: true,
                    payForPartner: weeklyEntryMode === 'partner',
                    partnerLicenseChoice: null,
                    partnerPlaytomicLevel: '',
                    linkSoloRegId: null,
                },
            };
        });
    }, [isWeeklyEvent, showWizard, wizardMode, divisions, weeklyEntryMode]);

    useEffect(() => {
        if (!isWeeklyEvent) return;
        const openDiv = divisions.find((d) => d.name === WEEKLY_OPEN_DIVISION || d._synthetic);
        if (!openDiv) return;
        setSelected((prev) => {
            const cur = prev[openDiv.id];
            if (!cur) return prev;
            if (weeklyEntryMode === 'single') {
                return {
                    ...prev,
                    [openDiv.id]: {
                        ...cur,
                        partnerName: '',
                        partnerEmail: '',
                        partnerId: null,
                        partnerProfile: null,
                        payForPartner: false,
                    },
                };
            }
            return {
                ...prev,
                [openDiv.id]: { ...cur, payForPartner: payMode === 'both' },
            };
        });
        setHasPartner(weeklyEntryMode === 'partner');
    }, [weeklyEntryMode, isWeeklyEvent, divisions, payMode]);

    const toggleWeek = (week) => {
        if (registeredWeekIds.has(week.id)) {
            toast.error('You are already registered for this week');
            return;
        }
        if (isRegistrationClosed(null, week)) {
            toast.error('Registration has closed for this week');
            return;
        }
        const capacity = getWeeklyCapacity(week) ?? weeklyCapacity;
        const filled = weekEntryCounts[week.id] || 0;
        const spotsLeft = weeklySpotsRemaining(filled, capacity);
        setSelectedWeekIds((prev) => {
            const next = new Set(prev);
            if (next.has(week.id)) {
                next.delete(week.id);
                return next;
            }
            if (spotsLeft != null && spotsLeft <= 0) {
                toast.error(`This week is full (${capacity} entries)`);
                return prev;
            }
            next.add(week.id);
            return next;
        });
    };

    // Drop already-registered weeks from the selection (e.g. after loadRegisteredWeekIds).
    useEffect(() => {
        if (!isWeeklyEvent || registeredWeekIds.size === 0) return;
        setSelectedWeekIds((prev) => {
            let changed = false;
            const next = new Set();
            prev.forEach((id) => {
                if (registeredWeekIds.has(id)) {
                    changed = true;
                    return;
                }
                next.add(id);
            });
            return changed ? next : prev;
        });
    }, [isWeeklyEvent, registeredWeekIds]);

    const collectTshirtSize = !!event?.collect_tshirt_size;
    const allowTshirtLogoUpload = collectTshirtSize && !!event?.allow_tshirt_logo_upload;
    const allowTshirtSponsorName = collectTshirtSize && !!event?.allow_tshirt_sponsor_name;

    const selfTshirtChart = useMemo(
        () => resolveTshirtChart(displayProfile || profile, selectedDivisions),
        [displayProfile, profile, selectedDivisions],
    );

    /** Partners we are creating as new registration rows (need their own size). */
    const partnersNeedingTshirt = useMemo(() => {
        if (!collectTshirtSize) return [];
        const seen = new Map();
        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            if (!sel?.partnerName || !sel?.partnerEmail) continue;
            const existingPartnerReg = divisionRegs.find(
                (r) => r.division_id === d.id
                    && String(r.email || '').toLowerCase() === String(sel.partnerEmail).toLowerCase()
                    && r.status !== 'withdrawn',
            );
            if (existingPartnerReg || sel.linkSoloRegId) continue;
            const key = String(sel.partnerEmail).toLowerCase();
            if (seen.has(key)) continue;
            seen.set(key, {
                email: sel.partnerEmail,
                name: sel.partnerName,
                chart: resolveTshirtChart(sel.partnerProfile, [d]),
            });
        }
        return Array.from(seen.values());
    }, [collectTshirtSize, selectedDivisions, selected, divisionRegs]);

    const needsSelfTshirt = collectTshirtSize && wizardMode === 'register';

    useEffect(() => {
        selectedDivisions.forEach((d) => {
            const sel = selected[d.id];
            if (sel?.partnerProfile?.id && !partnerLicenseCache[sel.partnerProfile.id]) {
                cachePartnerLicense(sel.partnerProfile);
            }
        });
    }, [selectedDivisions, selected, partnerLicenseCache, cachePartnerLicense]);

    const anySelectedRequiresLicense = useMemo(
        () => selectedDivisions.some((d) => d.license_required),
        [selectedDivisions]
    );

    const showPartnerLicenseWarning = useMemo(() => {
        if (!anySelectedRequiresLicense || !primaryPartner.partnerName) return false;
        return !partnerLicenseInfo.active;
    }, [anySelectedRequiresLicense, primaryPartner.partnerName, partnerLicenseInfo.active]);

    const showPartnerLicenseOptions = showPartnerLicenseWarning;

    const personLicenseQuote = (choice, partnerId) => { const info = partnerId ? getPartnerLicenseInfo(partnerId) : licenseInfo; return licenseQuote(choice === 'full' ? 'full' : 'temporary', { ...commerce, full_license_price: info.fullPrice ?? commerce.full_license_price }); };
    const licenseFee = (choice, partnerId) => personLicenseQuote(choice, partnerId).total;
    const allowTemporaryLicense = event?.allow_temporary_license !== false;
    const licenseTypes = useMemo(
        () => availableLicenseTypes(commerce, { allowTemporary: allowTemporaryLicense }),
        [commerce, allowTemporaryLicense],
    );
    const licenseSalesOpen = licenseTypes.length > 0;

    useEffect(() => {
        if (!primaryPartner.partnerProfile) {
            setPartnerLicenseInfo({ active: false, label: 'No active license' });
            return;
        }
        resolvePartnerLicense(primaryPartner.partnerProfile).then(setPartnerLicenseInfo);
    }, [primaryPartner.partnerProfile, resolvePartnerLicense]);

    useEffect(() => {
        if (anySelectedRequiresLicense && !hasLicense && licenseSalesOpen) setBuyLicenseSelf(true);
    }, [anySelectedRequiresLicense, hasLicense, licenseSalesOpen]);

    useEffect(() => {
        if (partnerLicenseOption === 'annual' && !licenseTypes.includes('full')) {
            setPartnerLicenseOption(licenseTypes.includes('temporary') ? 'temporary' : 'none');
            return;
        }
        if (partnerLicenseOption === 'temporary' && !licenseTypes.includes('temporary')) {
            setPartnerLicenseOption(licenseTypes.includes('full') ? 'annual' : 'none');
            return;
        }
        if (partnerLicenseOption === 'annual') {
            setBuyLicensePartner(true);
            setLicensePartnerChoice('full');
        } else if (partnerLicenseOption === 'temporary') {
            setBuyLicensePartner(true);
            setLicensePartnerChoice('temporary');
        } else {
            setBuyLicensePartner(false);
        }
    }, [partnerLicenseOption, licenseTypes]);

    useEffect(() => {
        const payForPartner = payMode === 'both';
        setSelected((prev) => {
            const next = { ...prev };
            Object.keys(next).forEach((id) => { next[id] = { ...next[id], payForPartner }; });
            return next;
        });
    }, [payMode]);

    useEffect(() => {
        const anyPartnerPaid = selectedDivisions.some(d => isPartnerDivisionPaid(d.id));
        if (anyPartnerPaid && payMode === 'both') {
            setPayMode('self');
        }
    }, [selectedDivisions, selected, myRegs, divisionRegs, payMode]);

    useEffect(() => {
        const next = coerceLicenseChoice(licenseSelfChoice, commerce, { allowTemporary: allowTemporaryLicense });
        if (next && next !== licenseSelfChoice) setLicenseSelfChoice(next);
        const nextPartner = coerceLicenseChoice(licensePartnerChoice, commerce, { allowTemporary: allowTemporaryLicense });
        if (nextPartner && nextPartner !== licensePartnerChoice) setLicensePartnerChoice(nextPartner);
    }, [commerce, allowTemporaryLicense, licenseSelfChoice, licensePartnerChoice]);

    const partnerLicensePurchases = useMemo(() => {
        const byPartnerId = new Map();
        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            if (!sel?.payForPartner || !sel?.partnerLicenseChoice || !sel?.partnerId) continue;
            if (isPartnerDivisionPaid(d.id)) continue; // partner already entered & paid
            const lic = getPartnerLicenseInfo(sel.partnerId);
            if (lic.active) continue;
            const choice = sel.partnerLicenseChoice === 'full' ? 'full' : 'temporary';
            const existing = byPartnerId.get(sel.partnerId);
            if (!existing) {
                byPartnerId.set(sel.partnerId, {
                    partnerId: sel.partnerId,
                    partnerName: sel.partnerName,
                    partnerEmail: sel.partnerEmail,
                    choice,
                });
            } else if (choice === 'full') {
                existing.choice = 'full';
            }
        }
        return Array.from(byPartnerId.values());
    }, [selectedDivisions, selected, partnerLicenseCache, divisionRegs, myRegs]);

    const getEventPartnerLicenseChoice = (partnerId) => {
        if (!partnerId) return null;
        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            if (sel?.partnerId === partnerId && sel?.partnerLicenseChoice) {
                return sel.partnerLicenseChoice;
            }
        }
        return null;
    };

    const getPrimaryPartnerLicenseDivisionId = (partnerId) => {
        if (!partnerId) return null;
        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            if (sel?.partnerId !== partnerId || sel?.payForPartner === false || !d.license_required) continue;
            const lic = getPartnerLicenseInfo(sel.partnerId);
            if (!lic.active) return d.id;
        }
        return null;
    };

    const subtotal = useMemo(() => {
        if (isWeeklyEvent) {
            const openDiv = selectedDivisions[0];
            const sel = openDiv ? selected[openDiv.id] : null;
            const paySelf = !sel || sel.payForSelf !== false;
            const payPartner = weeklyEntryMode === 'partner' && !!(sel?.partnerName) && !!sel?.payForPartner;
            const entryBase = computeWeeklySubtotal(selectedWeeks, { paySelf, payPartner });
            let t = eventEntryQuote(entryBase, commerce).total;
            if (!isPayLater && buyLicenseSelf) t += licenseFee(licenseSelfChoice);
            for (const purchase of (isPayLater ? [] : partnerLicensePurchases)) {
                t += licenseFee(purchase.choice, purchase.partnerId);
            }
            return t;
        }
        let entryBase = 0;
        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            const fee = resolveDivisionEntryFee(d, event);
            if (isSelfPayingDivision(d.id, sel)) entryBase += fee;
            if (sel?.partnerName && sel?.payForPartner && !isPartnerDivisionPaid(d.id)) entryBase += fee;
        }
        let t = eventEntryQuote(entryBase, commerce).total;
        if (!isPayLater && buyLicenseSelf) t += licenseFee(licenseSelfChoice);
        for (const purchase of (isPayLater ? [] : partnerLicensePurchases)) {
            t += licenseFee(purchase.choice, purchase.partnerId);
        }
        return t;
    }, [isWeeklyEvent, selectedWeeks, weeklyEntryMode, selectedDivisions, selected, myRegs, divisionRegs, buyLicenseSelf, licenseSelfChoice, isPayLater, isPayLater, partnerLicensePurchases, userEmail, event, commerce, licenseInfo, partnerLicenseCache]);

    const total = subtotal;

    const entrySummary = useMemo(() => {
        const selfName = displayProfile?.name || profile?.name || 'You';

        if (isWeeklyEvent) {
            const openDiv = selectedDivisions[0];
            const sel = openDiv ? selected[openDiv.id] : null;
            const selfPays = !sel || sel.payForSelf !== false;
            const payPartner = weeklyEntryMode === 'partner' && !!(sel?.partnerName) && !!sel?.payForPartner;
            const selfDivisions = selfPays
                ? selectedWeeks.map((w) => ({
                    name: formatWeeklyDateLabel(w.start_date, w.start_time),
                    fee: Number(w.fee ?? 0),
                }))
                : [];
            const players = [];
            if (selfDivisions.length > 0) {
                players.push({
                    name: selfName,
                    role: 'You',
                    divisions: selfDivisions,
                    total: selfDivisions.reduce((sum, div) => sum + div.fee, 0),
                });
            }
            if (payPartner && sel?.partnerName) {
                const partnerDivs = selectedWeeks.map((w) => ({
                    name: formatWeeklyDateLabel(w.start_date, w.start_time),
                    fee: Number(w.fee ?? 0),
                }));
                players.push({
                    name: sel.partnerName,
                    role: 'Partner',
                    divisions: partnerDivs,
                    total: partnerDivs.reduce((sum, div) => sum + div.fee, 0),
                });
            }
            return { players, extras: (() => {
                const extras = [];
                if (!isPayLater && buyLicenseSelf) {
                    extras.push({
                        label: licenseSelfChoice === 'full' ? 'Annual SAPA license' : 'Temporary SAPA license',
                        amount: licenseFee(licenseSelfChoice),
                    });
                }
                for (const purchase of (isPayLater ? [] : partnerLicensePurchases)) {
                    extras.push({
                        label: purchase.choice === 'full'
                            ? `Partner annual license — ${purchase.partnerName}`
                            : `Partner temporary license — ${purchase.partnerName}`,
                        amount: licenseFee(purchase.choice, purchase.partnerId),
                    });
                }
                const entryBase = players.reduce((sum, player) => sum + player.total, 0);
                const entryQuote = eventEntryQuote(entryBase, commerce);
                if (entryQuote.fee > 0) {
                    extras.push({
                        label: `${commerce.fee_label} (${formatPercent(entryQuote.percent)}% on entries)`,
                        amount: entryQuote.fee,
                    });
                }
                return extras;
            })() };
        }

        const selfDivisions = [];

        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            const fee = resolveDivisionEntryFee(d, event);
            if (isSelfPayingDivision(d.id, sel)) selfDivisions.push({ name: d.name, fee });
        }

        const players = [];
        if (selfDivisions.length > 0) {
            players.push({
                name: selfName,
                role: 'You',
                divisions: selfDivisions,
                total: selfDivisions.reduce((sum, div) => sum + div.fee, 0),
            });
        }
        const partnerGroups = {};
        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            const fee = resolveDivisionEntryFee(d, event);
            if (sel?.partnerName && sel?.payForPartner && !isPartnerDivisionPaid(d.id)) {
                const key = sel.partnerEmail || sel.partnerName;
                if (!partnerGroups[key]) {
                    partnerGroups[key] = { name: sel.partnerName, divisions: [] };
                }
                partnerGroups[key].divisions.push({ name: d.name, fee });
            }
        }
        for (const group of Object.values(partnerGroups)) {
            players.push({
                name: group.name,
                role: 'Partner',
                divisions: group.divisions,
                total: group.divisions.reduce((sum, div) => sum + div.fee, 0),
            });
        }

        const extras = [];
        if (!isPayLater && buyLicenseSelf) {
            extras.push({
                label: licenseSelfChoice === 'full' ? 'Annual SAPA license' : 'Temporary SAPA license',
                amount: licenseFee(licenseSelfChoice),
            });
        }
        for (const purchase of (isPayLater ? [] : partnerLicensePurchases)) {
            extras.push({
                label: purchase.choice === 'full'
                    ? `Partner annual license — ${purchase.partnerName}`
                    : `Partner temporary license — ${purchase.partnerName}`,
                amount: licenseFee(purchase.choice, purchase.partnerId),
            });
        }

        const entryBase = players.reduce((sum, player) => sum + player.total, 0);
        const entryQuote = eventEntryQuote(entryBase, commerce);
        if (entryQuote.fee > 0) {
            extras.push({
                label: `${commerce.fee_label} (${formatPercent(entryQuote.percent)}% on entries)`,
                amount: entryQuote.fee,
            });
        }

        return { players, extras };
    }, [
        isWeeklyEvent, selectedWeeks, weeklyEntryMode, selectedDivisions, selected, myRegs, divisionRegs,
        buyLicenseSelf, licenseSelfChoice, isPayLater, isPayLater, partnerLicenseCache, partnerLicensePurchases,
        profile?.name, displayProfile?.name, event, commerce, licenseInfo,
    ]);

    const reviewPaySummary = useMemo(() => {
        if (isPartnerPayment) {
            const quote = eventEntryQuote(partnerPaymentEntry?.partnerEntryFee ?? 0, commerce);
            const entries = partnerPaymentEntry?.partnerRegistrationId ? [{
                id: partnerPaymentEntry.id,
                divisionName: partnerPaymentEntry.division,
                selfName: partnerPaymentEntry.partnerName || 'Partner',
                payTag: 'Partner entry',
                entryTotal: quote.base,
            }] : [];
            return {
                entries,
                entryFeesTotal: quote.base,
                entryManagementFee: quote.fee,
                licenseLines: [],
                totalPayable: quote.total,
            };
        }

        const selfName = displayProfile?.name || profile?.name || 'You';

        const licenseLines = [];
        const pushLicenseLine = (choice, label, partnerId) => {
            if (isPayLater) return;
            if (isPayLater) return;
            const quote = personLicenseQuote(choice, partnerId);
            licenseLines.push({
                label,
                base: quote.base,
                fee: quote.fee,
                amount: quote.total,
            });
        };
        if (licenseSalesOpen && (buyLicenseSelf || (!hasLicense && anySelectedRequiresLicense))) {
            pushLicenseLine(
                licenseSelfChoice,
                licenseSelfChoice === 'full' ? 'Your SAPA annual license' : 'Your SAPA temporary license',
            );
        }
        for (const purchase of (isPayLater ? [] : partnerLicensePurchases)) {
            pushLicenseLine(
                purchase.choice,
                purchase.choice === 'full'
                    ? `${purchase.partnerName} annual SAPA license`
                    : `${purchase.partnerName} temporary SAPA license`,
                purchase.partnerId,
            );
        }
        const licensesBase = licenseLines.reduce((sum, line) => sum + line.base, 0);
        const licensesFee = licenseLines.reduce((sum, line) => sum + line.fee, 0);
        const licensesSubtotal = licenseLines.reduce((sum, line) => sum + line.amount, 0);

        if (isWeeklyEvent) {
            const openDiv = selectedDivisions[0];
            const sel = openDiv ? selected[openDiv.id] : null;
            const hasPartnerRow = weeklyEntryMode === 'partner' && !!(sel?.partnerName && sel?.partnerEmail);
            const userPaysPartner = hasPartnerRow && !!sel?.payForPartner;
            const selfPays = !sel || sel.payForSelf !== false;
            const entries = selectedWeeks.map((week) => {
                const fee = Number(week.fee ?? 0);
                const payerCount = (selfPays ? 1 : 0) + (userPaysPartner ? 1 : 0);
                const payTag = !hasPartnerRow
                    ? 'Your Entry'
                    : userPaysPartner
                        ? 'You Paying both Entries'
                        : 'Partner Pays Their Entry';
                return {
                    id: week.id,
                    divisionName: formatWeeklyDateLabel(week.start_date, week.start_time),
                    selfName,
                    partnerName: hasPartnerRow ? sel.partnerName : null,
                    partnerImageUrl: sel?.partnerProfile?.image_url?.trim() || null,
                    hasPartner: hasPartnerRow,
                    payTag,
                    payerCount,
                    fee,
                    entryTotal: payerCount * fee,
                };
            });
            const entryFeesBase = entries.reduce((sum, entry) => sum + entry.entryTotal, 0);
            const entryQuote = eventEntryQuote(entryFeesBase, commerce);
            return {
                entries,
                entryFeesTotal: entryFeesBase,
                entryManagementFee: entryQuote.fee,
                licenseLines,
                licensesBase,
                licensesFee,
                licensesSubtotal,
                totalPayable: entryQuote.total + licensesSubtotal,
            };
        }

        const entries = selectedDivisions.map((d) => {
            const sel = selected[d.id];
            const fee = resolveDivisionEntryFee(d, event);
            const selfPays = isSelfPayingDivision(d.id, sel);
            const partnerAlreadyPaid = isPartnerDivisionPaid(d.id);
            const userPaysPartner = !!(sel?.partnerName && sel?.payForPartner) && !partnerAlreadyPaid;
            const payerCount = (selfPays ? 1 : 0) + (userPaysPartner ? 1 : 0);

            const hasPartner = !!(sel?.partnerName && sel?.partnerEmail);
            const payTag = !hasPartner
                ? 'Your Entry'
                : partnerAlreadyPaid
                    ? 'Partner Already Entered'
                    : userPaysPartner
                        ? 'You Paying both Entries'
                        : 'Partner Pays Their Entry';

            return {
                id: d.id,
                divisionName: d.name,
                selfName,
                partnerName: sel?.partnerName || null,
                partnerImageUrl: sel?.partnerProfile?.image_url?.trim() || null,
                hasPartner,
                payTag,
                payerCount,
                fee,
                entryTotal: payerCount * fee,
            };
        });

        const entryFeesBase = entries.reduce((sum, entry) => sum + entry.entryTotal, 0);
        const entryQuote = eventEntryQuote(entryFeesBase, commerce);

        return {
            entries,
            entryFeesTotal: entryFeesBase,
            entryManagementFee: entryQuote.fee,
            licenseLines,
            licensesBase,
            licensesFee,
            licensesSubtotal,
            totalPayable: entryQuote.total + licensesSubtotal,
        };
    }, [
        isWeeklyEvent, selectedWeeks, weeklyEntryMode, selectedDivisions, selected, myRegs, divisionRegs,
        buyLicenseSelf, licenseSelfChoice, isPayLater, isPayLater, hasLicense, anySelectedRequiresLicense, partnerLicenseCache,
        partnerLicensePurchases, profile?.name, displayProfile?.name, profileImageUrl, event, commerce, licenseInfo,
        isPartnerPayment, partnerPaymentEntry,
    ]);

    const lineItems = useMemo(() => {
        const items = [];
        for (const player of entrySummary.players) {
            for (const div of player.divisions) {
                items.push({
                    label: `${player.name} — ${div.name}`,
                    amount: div.fee,
                });
            }
        }
        for (const extra of entrySummary.extras) {
            items.push({ label: extra.label, amount: extra.amount });
        }
        return items;
    }, [entrySummary]);

    const eventUrl = `${window.location.origin}/calendar/${event.slug || event.id}`;

    const handleGoogleCalendar = useCallback(() => {
        const data = getEventCalendarData(event);
        if (!data) return;
        const formatGDate = (date) => date.toISOString().replace(/-|:|\.\d\d\d/g, '');
        const url = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(data.title)}&dates=${formatGDate(data.start)}/${formatGDate(data.end)}&details=${encodeURIComponent(data.description)}&location=${encodeURIComponent(data.location)}`;
        window.open(url, '_blank');
        setIsCalendarMenuOpen(false);
    }, [event]);

    const handleAppleCalendar = useCallback(() => {
        const data = getEventCalendarData(event);
        if (!data) return;
        const formatDate = (date) => `${date.toISOString().replace(/[-:]/g, '').split('.')[0]}Z`;
        const icsContent = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//SAPA//Event Calendar//EN',
            'BEGIN:VEVENT',
            `UID:${event.id}@4mpadel.co.za`,
            `DTSTAMP:${formatDate(new Date())}`,
            `DTSTART:${formatDate(data.start)}`,
            `DTEND:${formatDate(data.end)}`,
            `SUMMARY:${data.title}`,
            `DESCRIPTION:${data.description}`,
            `LOCATION:${data.location}`,
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');
        const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', `${(event.event_name || 'event').replace(/\s+/g, '_')}.ics`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setIsCalendarMenuOpen(false);
    }, [event]);

    const handleOutlookCalendar = useCallback(() => {
        const data = getEventCalendarData(event);
        if (!data) return;
        const url = `https://outlook.office.com/calendar/0/deeplink/compose?subject=${encodeURIComponent(data.title)}&startdt=${data.start.toISOString()}&enddt=${data.end.toISOString()}&body=${encodeURIComponent(data.description)}&location=${encodeURIComponent(data.location)}`;
        window.open(url, '_blank');
        setIsCalendarMenuOpen(false);
    }, [event]);

    const invokePaystackRefund = async (body) => {
        const { data, error } = await supabase.functions.invoke('paystack-refund', { body });
        if (error) {
            let payload = null;
            try {
                if (error.context && typeof error.context.json === 'function') {
                    payload = await error.context.json();
                }
            } catch {
                // ignore parse errors
            }
            throw new Error(payload?.error || payload?.message || error.message || 'Refund request failed');
        }
        if (data?.error) throw new Error(data.message || data.error);
        if (['withdraw', 'withdraw_all', 'remove_partner'].includes(body.action)) {
            const summary = entryWithdrawalAnalytics(data);
            if (summary) {
                trackWebEvent('entry_withdrawal', { item_count: summary.withdrawn });
                if (summary.refundStarted) trackWebEvent('entry_refund_started', { item_count: summary.refundStarted });
            }
        }
        return data;
    };

    const buildRegistrationRows = () => {
        const selfName = profile?.name || (userEmail ? userEmail.split('@')[0] : 'Player');

        if (isWeeklyEvent) {
            const openDiv = selectedDivisions[0] || divisions.find((d) => d._synthetic || d.name === WEEKLY_OPEN_DIVISION);
            const sel = openDiv ? selected[openDiv.id] : null;
            const isReserve = allowPayLater && weeklyCheckoutIntent === 'reserve';
            const markPaid = !isReserve && total <= 0;
            const built = buildWeeklyRegistrationRows({
                weeks: selectedWeeks,
                userEmail,
                selfName,
                phone: profile?.contact_number || null,
                partnerName: weeklyEntryMode === 'partner' ? (sel?.partnerName || null) : null,
                partnerEmail: weeklyEntryMode === 'partner' ? (sel?.partnerEmail || null) : null,
                payForPartner: weeklyEntryMode === 'partner' && !!sel?.payForPartner,
                paymentStatus: markPaid ? 'paid' : 'pending',
                tshirtSize: tshirtSize || null,
                tshirtSponsorName: allowTshirtSponsorName ? (tshirtSponsorName || '').trim() || null : null,
                tshirtLogoUrl: allowTshirtLogoUpload ? (tshirtLogoUrl || null) : null,
            });
            built.rows = (built.rows || []).map((row) => ({
                ...row,
                payment_method: eventPaymentMethod,
                ...(accessGrantId ? { access_grant_id: accessGrantId } : {}),
            }));
            if (isReserve) return { ...built, covers: [] };
            const covers = [...(built.covers || [])];
            if (!isPayLater && buyLicenseSelf) covers.push({ email: userEmail, type: 'license', license_year: commerce.license_year, license: licenseSelfChoice });
            for (const purchase of (isPayLater ? [] : partnerLicensePurchases)) {
                covers.push({
                    email: purchase.partnerEmail,
                    type: 'license',
                    license_year: commerce.license_year,
                    license: purchase.choice,
                });
            }
            return { ...built, covers };
        }

        const rows = [];
        const soloLinks = [];
        const covers = [];
        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            const fee = resolveDivisionEntryFee(d, event);
            const partnerPays = !!(sel?.partnerName && sel?.payForPartner);
            const selfPays = isSelfPayingDivision(d.id, sel);
            const selfAlreadyPaid = isSelfDivisionPaid(d.id);
            const existingSelfReg = myRegs.find(
                (r) => r.division_id === d.id
                    && normEmail(r.email) === normEmail(userEmail)
                    && r.status !== 'withdrawn',
            );

            rows.push({
                event_id: event.id,
                division_id: d.id,
                division: d.name,
                full_name: existingSelfReg?.full_name || selfName,
                email: userEmail,
                phone: profile?.contact_number || existingSelfReg?.phone || null,
                partner_name: sel?.partnerName || existingSelfReg?.partner_name || null,
                partner_email: sel?.partnerEmail || existingSelfReg?.partner_email || null,
                payment_status: selfAlreadyPaid ? 'paid' : fee === 0 ? 'paid' : 'pending',
                payment_method: fee === 0 ? 'free' : eventPaymentMethod,
                partner_payment_status: (sel?.partnerName || existingSelfReg?.partner_name)
                    ? (isPartnerDivisionPaid(d.id) ? 'paid' : 'pending')
                    : null,
                status: 'registered',
                registered_by: existingSelfReg?.registered_by || userEmail,
                tshirt_size: tshirtSize || existingSelfReg?.tshirt_size || null,
                tshirt_sponsor_name: ((allowTshirtSponsorName ? tshirtSponsorName : '') || existingSelfReg?.tshirt_sponsor_name || '').trim() || null,
                tshirt_logo_url: (allowTshirtLogoUpload ? tshirtLogoUrl : null) || existingSelfReg?.tshirt_logo_url || null,
            });
            if (selfPays && fee > 0) covers.push({ email: userEmail, division: d.name, type: 'entry' });

            if (sel?.partnerName && sel?.partnerEmail) {
                const existingPartnerReg = divisionRegs.find(
                    (r) => r.division_id === d.id
                        && normEmail(r.email) === normEmail(sel.partnerEmail)
                        && r.status !== 'withdrawn',
                );
                if (existingPartnerReg) {
                    if (partnerPays && fee > 0 && existingPartnerReg.payment_status !== 'paid') {
                        covers.push({ email: existingPartnerReg.email, division: d.name, type: 'entry' });
                    }
                    // Link the existing (e.g. solo) partner row back to the registrant so the
                    // pairing shows on both sides instead of leaving them as a solo entry.
                    if (!normEmail(existingPartnerReg.partner_email)) {
                        soloLinks.push({
                            id: existingPartnerReg.id,
                            email: existingPartnerReg.email,
                            division: d.name,
                            partner_name: selfName,
                            partner_email: userEmail,
                            partner_payment_status: (selfAlreadyPaid || fee === 0 || selfPays) ? 'paid' : 'pending',
                        });
                    }
                } else if (sel.linkSoloRegId) {
                    soloLinks.push({
                        id: sel.linkSoloRegId,
                        email: sel.partnerEmail,
                        division: d.name,
                        partner_name: selfName,
                        partner_email: userEmail,
                        partner_payment_status: null,
                    });
                    if (partnerPays && fee > 0) {
                        const soloReg = divisionRegs.find((r) => r.id === sel.linkSoloRegId);
                        if (soloReg && soloReg.payment_status !== 'paid') {
                            covers.push({ email: soloReg.email, division: d.name, type: 'entry' });
                        }
                    }
                } else if (wizardMode !== 'payOnly' || (eventPaymentMethod === 'platform' && (
                    partnerPays || (selfPays && !isClosed(d, event)
                        && (!['code', 'protected'].includes(event.registration_access) || accessGrantId))
                ))) {
                    const partnerEmailKey = String(sel.partnerEmail).toLowerCase();
                    rows.push({
                        event_id: event.id,
                        division_id: d.id,
                        division: d.name,
                        full_name: sel.partnerName,
                        email: sel.partnerEmail,
                        phone: null,
                        partner_name: selfName,
                        partner_email: userEmail,
                        payment_status: 'pending',
                        payment_method: eventPaymentMethod,
                        status: 'registered',
                        registered_by: userEmail,
                        tshirt_size: partnerTshirtSizes[partnerEmailKey] || null,
                        tshirt_sponsor_name: allowTshirtSponsorName ? (partnerTshirtSponsors[partnerEmailKey] || '').trim() || null : null,
                        tshirt_logo_url: allowTshirtLogoUpload ? (partnerTshirtLogos[partnerEmailKey] || null) : null,
                    });
                    if (partnerPays && fee > 0) covers.push({ email: sel.partnerEmail, division: d.name, type: 'entry' });
                }
            }
        }
        if (!isPayLater && buyLicenseSelf) covers.push({ email: userEmail, type: 'license', license_year: commerce.license_year, license: licenseSelfChoice });
        for (const purchase of (isPayLater ? [] : partnerLicensePurchases)) {
            covers.push({
                email: purchase.partnerEmail,
                type: 'license',
                    license_year: commerce.license_year,
                license: purchase.choice,
            });
        }
        return {
            rows: rows.map((row) => ({
                ...row,
                ...(accessGrantId ? { access_grant_id: accessGrantId } : {}),
            })),
            covers: isPayLater ? [] : covers,
            soloLinks,
        };
    };

    const buildManualPaymentPayload = useCallback(() => {
        const { rows, covers, soloLinks } = buildRegistrationRows();
        const reference = eventPaymentReference(event);
        const divisionEntryFees = isWeeklyEvent
            ? { [WEEKLY_OPEN_DIVISION]: Number(selectedWeeks[0]?.fee ?? resolveDivisionEntryFee(null, event)) }
            : Object.fromEntries(
                selectedDivisions.map((d) => [d.name, resolveDivisionEntryFee(d, event)]),
            );
        const paymentMetadata = {
            source: 'manual_event',
            is_test: isPaystackTestMode,
            event_id: event.id,
            event_name: event.event_name,
            is_weekly: !!isWeeklyEvent,
            series_id: event.series_id || null,
            registrant_email: userEmail,
            registrant_name: profile?.name || '',
            covers,
            line_items: lineItems,
            event_url: eventUrl,
            registration_rows: rows,
            ...(wizardMode === 'register' ? { new_entry_count: rows.length } : {}),
            solo_link_updates: soloLinks,
            division_names: isWeeklyEvent
                ? selectedWeeks.map((w) => formatWeeklyDateLabel(w.start_date, w.start_time)).join(', ')
                : selectedDivisions.map((d) => d.name).join(', '),
            primary_partner_name: hasPartner ? (primaryPartner.partnerName || 'TBD') : 'TBD',
            event_dates: event.event_dates || '',
            event_venue: [event.venue, event.city].filter(Boolean).join(', '),
            division_entry_fees: divisionEntryFees,
            commerce: commerceSnapshot(commerce),
            reference,
        };
        const payUrl = `${eventUrl}?pay_ref=${encodeURIComponent(reference)}`;
        return {
            reference,
            paymentMetadata,
            payUrl,
            rows,
            covers,
            soloLinks,
            amount: total,
        };
    }, [
        event.id,
        event.event_name,
        event.event_dates,
        event.venue,
        event.city,
        event.series_id,
        eventUrl,
        userEmail,
        profile?.name,
        profile?.contact_number,
        lineItems,
        total,
        hasPartner,
        primaryPartner.partnerName,
        selectedDivisions,
        selected,
        divisionRegs,
        buyLicenseSelf,
        licenseSelfChoice,
        partnerLicensePurchases,
        tshirtSize,
        tshirtSponsorName,
        tshirtLogoUrl,
        allowTshirtLogoUpload,
        allowTshirtSponsorName,
        partnerTshirtSizes,
        partnerTshirtSponsors,
        partnerTshirtLogos,
        isWeeklyEvent,
        selectedWeeks,
        weeklyEntryMode,
        weeklyCheckoutIntent,
        allowPayLater,
        divisions,
        commerce,
        wizardMode,
        accessGrantId,
    ]);

    const persistRegistrations = async (rows, soloLinks = [], covers = []) => {
        const entryCoverSet = new Set(
            covers
                .filter((c) => c.type === 'entry')
                .map((c) => `${String(c.email).toLowerCase()}|${c.division}`),
        );

        for (const link of soloLinks) {
            const updates = {
                partner_name: link.partner_name,
                partner_email: link.partner_email,
                partner_payment_status: link.partner_payment_status ?? null,
            };
            const soloKey = `${String(link.email).toLowerCase()}|${link.division}`;
            if (entryCoverSet.has(soloKey)) {
                updates.payment_status = 'paid';
            }
            const { error: linkError } = await supabase
                .from('event_registrations')
                .update(updates)
                .eq('id', link.id);
            if (linkError) throw linkError;
        }

        if (!rows.length) return [];

        const securedRows = rows.map((row) => ({
            ...row,
            ...(accessGrantId ? { access_grant_id: accessGrantId } : {}),
        }));

        const { data, error } = await supabase
            .from('event_registrations')
            .upsert(securedRows, { onConflict: 'event_id,email,division' })
            .select('*');
        if (error) throw error;
        return data || [];
    };

    const savePayLaterRegistrations = async (rows, soloLinks) => {
        const { data, error } = await supabase.rpc('register_event_pay_later', { p_rows: rows, p_solo_links: soloLinks });
        if (error) throw error;
        return data || [];
    };

    const sendRegistrationEmails = async (savedRows, paid) => {
        if (!paid) return; // Starting checkout is not a confirmed registration.
        const selfName = profile?.name || 'Player';
        const divisionNames = selectedDivisions.map((d) => d.name).join(', ');
        sendEmail(userEmail, 'event_registration', {
            eventId: event.id,
            playerName: selfName,
            eventName: event.event_name,
            division: divisionNames,
            partnerName: hasPartner ? (primaryPartner.partnerName || 'TBD') : 'TBD',
            eventDates: event.event_dates || '',
            venue: [event.venue, event.city].filter(Boolean).join(', '),
            paid,
            amountDue: paid ? 'R 0.00' : fmtR(usesManualEntryPayment ? reviewPaySummary.entryFeesTotal : total),
            paymentMethod: eventPaymentMethod,
            externalPaymentUrl: event.external_payment_url || null,
            eventUrl,
        });
        for (const d of selectedDivisions) {
            const sel = selected[d.id];
            if (!hasPartner || !sel?.partnerName || !sel?.partnerEmail) continue;
            if (sel?.payForPartner) {
                sendEmail(sel.partnerEmail, 'partner_entry_paid', {
                    eventId: event.id,
                    playerName: sel.partnerName,
                    payerName: selfName,
                    eventName: event.event_name,
                    division: d.name,
                    eventUrl,
                    pendingPayment: !paid,
                    paymentMethod: eventPaymentMethod,
                    externalPaymentUrl: event.external_payment_url || null,
                });
            } else {
                const partnerRow = savedRows.find((r) => r.email === sel.partnerEmail && r.division === d.name);
                const payUrl = partnerRow?.pay_token ? `${eventUrl}?pay_token=${partnerRow.pay_token}` : eventUrl;
                sendEmail(sel.partnerEmail, 'partner_invite', {
                    eventId: event.id,
                    playerName: sel.partnerName,
                    inviterName: selfName,
                    eventName: event.event_name,
                    division: d.name,
                    eventDates: event.event_dates || '',
                    amountDue: fmtRWhole(resolveDivisionEntryFee(d, event)),
                    paymentMethod: eventPaymentMethod,
                    externalPaymentUrl: event.external_payment_url || null,
                    payUrl,
                });
            }
        }
    };

    /**
     * Snapshot weeks from selectedWeekIds (not selectedWeeks) so schedule sync
     * is not affected by loadRegisteredWeekIds filtering selectedWeeks empty.
     */
    const snapshotSelectedWeeksForSchedule = useCallback(() => {
        if (!isWeeklyEvent) return null;
        return seriesWeeks.filter((w) => selectedWeekIds.has(w.id));
    }, [isWeeklyEvent, seriesWeeks, selectedWeekIds]);

    const addRegisteredWeeksToSchedule = useCallback(async (weeks) => {
        if (!userEmail) return;
        const weekList = weeks ?? snapshotSelectedWeeksForSchedule() ?? [];
        const ids = isWeeklyEvent
            ? (weekList.length ? weekList.map((w) => w.id) : [event.id])
            : [event.id];
        await Promise.all(
            [...new Set(ids.filter(Boolean))].map((id) =>
                addEventToSchedule(userEmail, id).catch((err) => {
                    console.warn('Could not add event to My Schedule:', err);
                }),
            ),
        );
    }, [userEmail, isWeeklyEvent, snapshotSelectedWeeksForSchedule, event?.id]);

    const handlePaymentSuccess = useCallback(async (paidRef, paidAmount) => {
        try {
            const data = await confirmManualPayment(paidRef);
            if (!data?.processed && !data?.alreadyProcessed) {
                throw new Error('Awaiting payment. Your registration is not confirmed.');
            }
        } catch (confirmErr) {
            trackWebEvent('checkout_outcome', { item_category: 'event_registration', status: 'unconfirmed' });
            if (confirmErr?.code !== 'PAYMENT_NOT_CONFIRMED') reportWebError(new Error('Event payment verification failed'), 'payment_confirmation');
            console.error('Payment confirmation error:', confirmErr);
            toast.error(confirmErr.message || 'Payment received but confirmation failed. Try refreshing or contact support.');
            setProcessing(false);
            return;
        }
        // Show the amount actually charged, not the client-side `total` captured
        // when the checkout was preloaded — that value can drift if the cart/fees
        // changed between preload and completion. The payments row is the source of
        // truth (it's what Paystack charged and what the receipt/emails report).
        let confirmedAmount = paidAmount ?? 0;
        let newEntries;
        let isTestPayment = isPaystackTestMode;
        try {
            const { data: payRow } = await supabase
                .from('payments')
                .select('amount, is_test, metadata')
                .eq('reference', paidRef)
                .maybeSingle();
            if (payRow?.amount != null) confirmedAmount = Number(payRow.amount);
            if (payRow?.is_test === true) isTestPayment = true;
            newEntries = payRow?.metadata?.new_entry_count;
        } catch (amountErr) {
            console.error('Could not load charged amount, falling back to client total:', amountErr);
        }
        // Capture weeks before registeredWeekIds refresh can empty selectedWeeks.
        const weeksToSchedule = snapshotSelectedWeeksForSchedule();
        if (!isTestPayment) trackWebPaymentConfirmed(paidRef, confirmedAmount, newEntries);
        setConfirmedPaidTotal(confirmedAmount);
        setProcessing(false);
        setWizardStep(5);
        await loadMyRegs();
        loadDivisionRegs();
        await addRegisteredWeeksToSchedule(weeksToSchedule);
        await loadRegisteredWeekIds();
        onParticipantsChange?.();
    }, [
        loadMyRegs,
        loadDivisionRegs,
        loadRegisteredWeekIds,
        onParticipantsChange,
        addRegisteredWeeksToSchedule,
        snapshotSelectedWeeksForSchedule,
    ]);

    const cancelUnpaidCheckout = useCallback(async (reference) => {
        const { data, error } = await supabase.rpc('cancel_event_checkout', { p_reference: reference });
        if (error) { setProcessing(false); toast.error('Could not cancel checkout. Please check payment status before trying again.'); return; }
        if (data?.paymentReceived) { await handlePaymentSuccess(reference); return; }
        trackWebEvent('checkout_outcome', { item_category: 'event_registration', status: 'cancelled' });
        checkoutPrepRef.current = null;
        setProcessing(false);
        if (wizardMode === 'payOnly') setWizardStep(2);
        else { setSelected({}); setWizardStep(1); }
        toast.info(hasRegistrations ? 'Payment cancelled. Your saved entries remain available to pay later.' : 'You are not registered. No payment was completed. Start registration again.');
        await loadMyRegs(); await loadDivisionRegs();
    }, [handlePaymentSuccess, loadMyRegs, loadDivisionRegs, hasRegistrations, wizardMode]);

    const launchPaystackCheckout = useCallback(async (reference, amount, paymentMetadata, checkout) => {
        if (!isPaystackConfigured()) {
            toast.error('Payments not configured');
            return;
        }
        const pop = new PaystackPop();
        const checkoutConfig = buildPaystackCheckoutConfig({
            reference,
            email: userEmail,
            amount,
            fullName: profile?.name || displayProfile?.name,
            metadata: paymentMetadata || {
                event_id: event.id,
                event_name: event.event_name,
                reference,
                source: 'manual_event',
            },
        });
        await openEventPayment(pop, checkout, checkoutConfig, {
            onSuccess: async (response) => {
                const paidRef = resolvePaystackReference(response, reference);
                await handlePaymentSuccess(paidRef, amount);
            },
            onCancel: () => { void cancelUnpaidCheckout(reference); },
            onError: () => { setProcessing(false); toast.error('Could not load checkout. Please try again.'); },
        });
    }, [userEmail, event.id, event.event_name, profile?.name, displayProfile?.name, handlePaymentSuccess, cancelUnpaidCheckout]);

    const expireAbandonedCheckouts = useCallback(async () => {
        const cutoff = new Date(Date.now() - ABANDONED_CHECKOUT_AFTER_MS).toISOString();
        await supabase
            .from('payments')
            .update({ status: 'abandoned' })
            .eq('event_id', event.id)
            .eq('status', 'processing')
            .lt('created_at', cutoff);
    }, [event.id]);

    useEffect(() => {
        expireAbandonedCheckouts();
    }, [expireAbandonedCheckouts]);

    const prepareProcessingPayment = (payload) => {
        const metadata = {
            ...(payload.paymentMetadata || {}),
            // RLS ownership keys — must match auth JWT email for insert policy.
            email: userEmail,
            registrant_email: userEmail,
        };
        return prepareWebEventPayment({
            player_id: profile?.id || null,
            event_id: event.id,
            amount: payload.amount,
            currency: 'ZAR',
            status: 'processing',
            payment_type: 'event_entry_fee',
            payment_method: 'paystack',
            reference: payload.reference,
            is_test: isPaystackTestMode,
            metadata,
        }, usesSubaccountCheckout);
    };

    useEffect(() => {
        if (
            (existingEntriesOnly && wizardMode === 'register')
            || usesSubaccountCheckout
            || isPartnerPayment
            || wizardStep !== 4
            || total <= 0
            || usesManualEntryPayment
            || !userEmail
            || !isPaystackConfigured()
            || (allowPayLater && weeklyCheckoutIntent === 'reserve')
        ) {
            checkoutPrepRef.current = null;
            setCheckoutPreparing(false);
            return;
        }

        let cancelled = false;
        setCheckoutPreparing(true);
        checkoutPrepRef.current = null;

        const prepareCheckout = async () => {
            const payload = buildManualPaymentPayload();

            if (cancelled) return;

            try {
                const pop = new PaystackPop();
                const checkoutConfig = buildPaystackCheckoutConfig({
                    reference: payload.reference,
                    email: userEmail,
                    amount: payload.amount,
                    fullName: profile?.name || displayProfile?.name,
                    metadata: payload.paymentMetadata,
                });
                const launcher = pop.preloadTransaction({
                    ...checkoutConfig,
                    onSuccess: async (response) => {
                        const paidRef = resolvePaystackReference(response, payload.reference);
                        await handlePaymentSuccess(paidRef, payload.amount);
                    },
                    onCancel: () => { void cancelUnpaidCheckout(payload.reference); },
                });
                if (!cancelled) {
                    checkoutPrepRef.current = { ...payload, launcher };
                    setCheckoutPreparing(false);
                }
            } catch (err) {
                console.error('Paystack preload failed:', err);
                if (!cancelled) setCheckoutPreparing(false);
            }
        };

        prepareCheckout();

        return () => {
            cancelled = true;
            checkoutPrepRef.current = null;
            setCheckoutPreparing(false);
        };
    }, [
        existingEntriesOnly,
        wizardMode,
        usesSubaccountCheckout,
        isPartnerPayment,
        wizardStep,
        total,
        userEmail,
        event.id,
        usesManualEntryPayment,
        profile?.id,
        profile?.name,
        displayProfile?.name,
        buildManualPaymentPayload,
        handlePaymentSuccess,
        loadMyRegs,
        loadDivisionRegs,
        allowPayLater,
        weeklyCheckoutIntent,
        cancelUnpaidCheckout,
    ]);

    const resumePaymentByReference = useCallback(async (reference) => {
        if (!userEmail) {
            toast.error('Please log in to complete payment');
            return;
        }
        const { data: payment, error } = await supabase
            .from('payments')
            .select('*')
            .eq('reference', reference)
            .eq('event_id', event.id)
            .maybeSingle();
        if (error || !payment) {
            toast.error('Payment not found');
            return;
        }
        if (payment.status === 'success') {
            toast.info('This payment has already been completed');
            return;
        }
        if (['abandoned', 'cancelled'].includes(payment.status)) {
            toast.error('This payment link has expired. Please start registration again.');
            return;
        }
        const meta = typeof payment.metadata === 'string'
            ? JSON.parse(payment.metadata)
            : (payment.metadata || {});
        if (String(meta.registrant_email || '').toLowerCase() !== userEmail.toLowerCase()) {
            toast.error('This payment link belongs to a different account');
            return;
        }
        const partnerOnly = meta.source === 'manual_event' && !!meta.covers?.[0]?.payer_registration_id;
        setProcessing(true);
        try {
            // A return link can confirm an existing payment, but must never
            // resurrect an expired or cancelled cart and charge it again.
            if (partnerOnly) {
                await completePartnerPayment(reference, Number(payment.amount), meta.primary_partner_name);
                return;
            }
            await confirmManualPayment(reference, 1);
            await handlePaymentSuccess(reference, Number(payment.amount));
        } catch (err) {
            if (err.code === 'PAYMENT_NOT_CONFIRMED' && !partnerOnly) await cancelUnpaidCheckout(reference);
            else toast.error(err.message || 'Could not check your payment.');
        } finally {
            setProcessing(false);
        }
    }, [userEmail, event.id, handlePaymentSuccess, cancelUnpaidCheckout, completePartnerPayment]);

    const pendingPayRefRef = useRef(null);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const payRef = params.get('pay_ref');
        if (!payRef) return;
        pendingPayRefRef.current = payRef;
        params.delete('pay_ref');
        const newSearch = params.toString();
        window.history.replaceState(
            {},
            '',
            `${window.location.pathname}${newSearch ? `?${newSearch}` : ''}${window.location.hash || ''}`,
        );
    }, [event.id]);

    useEffect(() => {
        if (!pendingPayRefRef.current || !userEmail) return;
        const payRef = pendingPayRefRef.current;
        pendingPayRefRef.current = null;
        resumePaymentByReference(payRef);
    }, [userEmail, resumePaymentByReference]);

    const handleRegister = async () => {
        if (existingEntriesOnly && wizardMode === 'register') return;
        if (!userEmail) { toast.error('Please log in to register'); return; }
        if (selectedDivisions.some((division) => isRegistrationPaymentClosed(division, event))) {
            toast.error('Payments have closed. Contact the organiser.');
            return;
        }
        if (event?.registration_access === 'code' && !accessGrantId) {
            setShowWizard(false);
            onAccessRequired?.();
            return;
        }
        if (isWeeklyEvent) {
            if (selectedWeeks.length === 0) { toast.error('Select at least one week'); return; }
            // Re-check capacity before charging / writing (counts may have changed).
            for (const week of selectedWeeks) {
                const capacity = getWeeklyCapacity(week) ?? weeklyCapacity;
                if (capacity == null) continue;
                const filled = weekEntryCounts[week.id] || 0;
                if (filled >= capacity) {
                    toast.error(`${formatWeeklyDateLabel(week.start_date, week.start_time)} is full (${capacity} entries)`);
                    return;
                }
            }
            if (weeklyEntryMode === 'partner') {
                const openDiv = selectedDivisions[0];
                const sel = openDiv ? selected[openDiv.id] : null;
                if (!sel?.partnerName || !sel?.partnerEmail) {
                    toast.error('Search and select your partner');
                    return;
                }
            }
        } else if (selectedDivisions.length === 0) {
            toast.error('Select at least one division');
            return;
        }
        if (!isPayLater && !isWeeklyEvent && anySelectedRequiresLicense && !hasLicense && !licenseSalesOpen) {
            toast.error('License sales are closed. You cannot enter this division until a license type is available.');
            return;
        }
        if (!isPayLater && !isWeeklyEvent && anySelectedRequiresLicense && !hasLicense && !buyLicenseSelf) {
            toast.error('A selected division requires a license'); return;
        }
        if (!agreeRules || !agreeComplete || (requiresSapaAgreement && !agreeSapa)) {
            toast.error('Please accept all agreements'); return;
        }
        if (needsSelfTshirt && !tshirtSize) {
            toast.error('Please select your T-shirt size'); return;
        }
        for (const partner of partnersNeedingTshirt) {
            const key = String(partner.email).toLowerCase();
            if (!partnerTshirtSizes[key]) {
                toast.error(`Please select a T-shirt size for ${partner.name}`);
                return;
            }
        }

        setProcessing(true);
        let paystackHandoff = false;
        let registrationStep = 'prepare_entry';
        let entrySaved = false;
        try {
            if (!isWeeklyEvent) {
                for (const d of selectedDivisions) {
                    const sel = selected[d.id];
                    if (wizardMode === 'payOnly' && !sel?.payForPartner
                        && (eventPaymentMethod !== 'platform' || isClosed(d, event))) continue;
                    if (sel?.payForPartner && sel.partnerName && !sel.partnerEmail) {
                        toast.error('Select a player profile for your partner before paying for their entry.');
                        return;
                    }
                    if (!sel?.partnerEmail) continue;
                    const check = getPartnerAvailability(
                        divisionRegs,
                        d.id,
                        { email: sel.partnerEmail, name: sel.partnerName },
                        d.name,
                        userEmail,
                    );
                    if (!check.ok) {
                        toast.error(check.message);
                        return;
                    }
                }
            }

            const { rows, covers, soloLinks } = buildRegistrationRows();
            const isReserve = isPayLater;

            if (event.is_quick_event && Number(event.max_players) > 0) {
                const activeEmails = new Set(
                    divisionRegs
                        .filter((reg) => reg.status !== 'withdrawn')
                        .map((reg) => normEmail(reg.email))
                        .filter(Boolean),
                );
                const newEmails = new Set(
                    rows
                        .map((row) => normEmail(row.email))
                        .filter((email) => email && !activeEmails.has(email)),
                );
                if (activeEmails.size + newEmails.size > Number(event.max_players)) {
                    toast.error(`This event only has space for ${event.max_players} players.`);
                    return;
                }
            }

            if (usesManualEntryPayment && reviewPaySummary.entryFeesTotal > 0 && !isReserve) {
                if (buyLicenseSelf || partnerLicensePurchases.length > 0) {
                    toast.error('Purchase the required SAPA licence through your profile before registering for an EFT or external-payment event.');
                    return;
                }
                const weeksToSchedule = snapshotSelectedWeeksForSchedule();
                // Entry-fee cover rows are deliberately omitted: the organiser must
                // verify the off-platform payment before changing payment_status.
                registrationStep = 'save_entries';
                const savedRows = await persistRegistrations(rows, soloLinks, []);
                entrySaved = true;
                registrationStep = 'send_confirmation';
                if (wizardMode === 'register') trackWebEvent('registration_complete', { payment_state: 'pending', item_count: rows.length });
                await sendRegistrationEmails(savedRows, false);
                setConfirmedPaidTotal(null);
                setWizardStep(5);
                loadMyRegs();
                loadDivisionRegs();
                registrationStep = 'update_schedule';
                await addRegisteredWeeksToSchedule(weeksToSchedule);
                registrationStep = 'refresh_entry';
                await loadRegisteredWeekIds();
                onParticipantsChange?.();
                toast.success(`Registration received — ${manualPaymentLabel} payment is pending.`);
                return;
            }

            if (total > 0 && !isReserve) {
                if (!isPaystackConfigured()) {
                    toast.error('Payments not configured');
                    return;
                }
                paymentRetryRef.current = false;

                if (usesSubaccountCheckout && selectedWeeks.some((week) => String(week.id) !== String(event.id))) {
                    toast.error('Pay for this tournament separately from its event page.');
                    return;
                }
                const prep = usesSubaccountCheckout ? null : checkoutPrepRef.current;
                const payload = prep?.reference ? prep : buildManualPaymentPayload();

                registrationStep = 'reserve_places';
                await expireAbandonedCheckouts();
                await reserveDivisionPlaces(supabase, (payload.rows || []).map((row) => ({
                    ...row,
                    ...(accessGrantId ? { access_grant_id: accessGrantId } : {}),
                })), payload.soloLinks || []);
                registrationStep = 'save_checkout';
                const checkout = await prepareProcessingPayment(payload);
                trackWebEvent('begin_checkout', { item_category: 'event_registration', currency: 'ZAR', value: payload.amount });

                // Keep processing=true until Paystack onSuccess / onCancel clears it.
                registrationStep = 'open_checkout';
                if (prep?.launcher) {
                    prep.launcher();
                    paystackHandoff = true;
                    return;
                }
                await launchPaystackCheckout(payload.reference, payload.amount, payload.paymentMetadata, checkout);
                paystackHandoff = true;
                return;
            }

            const weeksToSchedule = snapshotSelectedWeeksForSchedule();
            registrationStep = isReserve ? 'save_pay_later' : 'save_entries';
            const paidPartner = wizardMode === 'addPartner' && addPartnerTarget?.payment_status === 'paid' && total === 0
                ? divisionRegs.find((reg) => reg.division_id === addPartnerTarget.division_id
                    && normEmail(reg.email) === normEmail(selected[addPartnerTarget.division_id]?.partnerEmail)
                    && reg.status === 'registered' && reg.payment_status === 'paid')
                : null;
            let savedRows = [];
            if (paidPartner) {
                await manageRegistrationTeam(supabase, 'link_paid', addPartnerTarget, paidPartner, divisions);
            } else {
                savedRows = isReserve
                    ? await savePayLaterRegistrations(rows, soloLinks)
                    : await persistRegistrations(rows, soloLinks, covers);
            }
            entrySaved = true;
            registrationStep = 'send_confirmation';
            if (wizardMode === 'register') trackWebEvent('registration_complete', { payment_state: isReserve ? 'pending' : 'paid', item_count: rows.length });
            await sendRegistrationEmails(savedRows, isReserve ? false : (wizardMode === 'addPartner' ? total > 0 : true));
            setConfirmedPaidTotal(isReserve ? null : 0);
            setWizardStep(5);
            loadMyRegs();
            loadDivisionRegs();
            registrationStep = 'update_schedule';
            await addRegisteredWeeksToSchedule(weeksToSchedule);
            registrationStep = 'refresh_entry';
            await loadRegisteredWeekIds();
            onParticipantsChange?.();
            if (isReserve) {
                toast.success('Entry saved — return to your entry to pay later.');
            }
        } catch (err) {
            trackWebEvent('action_error', { feature: 'registration' });
            reportRegistrationError(err, registrationStep, entrySaved);
            console.error('Manual registration error:', err);
            toast.error(`Registration failed: ${err.message}`);
        } finally {
            // Paystack owns the spinner until success/cancel callbacks fire.
            if (!paystackHandoff) setProcessing(false);
        }
    };

    // Refund/withdrawal is processed server-side by the paystack-refund edge
    // function (handles refund initiation, partner unlinking, ownership transfer,
    // temp-license cancellation, and emails). The frontend only invokes + reloads.
    const confirmWithdraw = async () => {
        const reg = withdrawTarget;
        if (!reg || withdrawing) return;

        const div = divisions.find((d) => d.id === reg.division_id || d.name === reg.division);
        const closed = isWeeklyEvent
            ? isRegistrationClosed(null, event)
            : isClosed(div, event);
        if (closed) {
            toast.error('Registration has closed — please contact the organiser.');
            return;
        }

        setWithdrawing(true);
        try {
            const result = await invokePaystackRefund(
                !isWeeklyEvent && withdrawAll
                    ? { action: 'withdraw_all', event_id: event.id }
                    : { action: 'withdraw', registration_id: reg.id },
            );

            const refunded = Number(result?.total_refunded_rands || 0);
            if (refunded > 0) {
                toast.success(`Withdrawn — R ${refunded.toLocaleString('en-ZA')} refund initiated (3–10 business days).`);
            } else if (isWeeklyEvent) {
                toast.success('Withdrawn from this event');
            } else {
                toast.success(withdrawAll ? 'Withdrawn from all divisions' : `Withdrawn from ${reg.division}`);
            }

            setWithdrawTarget(null);
            setWithdrawAll(false);
            loadMyRegs();
            loadDivisionRegs();
            loadRegisteredWeekIds();
            onParticipantsChange?.();
        } catch (err) {
            console.error('Withdraw failed:', err);
            toast.error(err.message || 'Failed to withdraw');
        } finally {
            setWithdrawing(false);
        }
    };

    const removePartner = async () => {
        const reg = removePartnerTarget;
        if (!reg || removingPartner) return;

        const div = divisions.find((d) => d.id === reg.division_id || d.name === reg.division);
        if (isClosed(div, event)) {
            toast.error('Registration has closed — partner changes are no longer available.');
            return;
        }

        setRemovingPartner(true);
        try {
            if (!isPartnerBookingOwner(reg, userEmail)) throw new Error('Only the booking owner can remove a partner.');
            const result = await invokePaystackRefund({ action: 'remove_partner', registration_id: reg.id });
            if (!result?.processed || result.refunds?.some(item => String(item.status || '').startsWith('skipped'))) throw new Error('Partner entry could not be cancelled. Please refresh and try again.');
            const refunded = Number(result?.total_refunded_rands || 0);
            if (refunded > 0) {
                toast.success(`Partner removed — R ${refunded.toLocaleString('en-ZA')} refund initiated.`);
            } else {
                toast.success('Partner removed');
            }
            setRemovePartnerTarget(null);
            loadMyRegs();
            loadDivisionRegs();
            onParticipantsChange?.();
        } catch (err) {
            console.error('Remove partner failed:', err);
            toast.error(err.message || 'Failed to remove partner');
        } finally {
            setRemovingPartner(false);
        }
    };

    // Divisions a withdrawing player can switch their paid entry into instead of
    // refunding: open, active, not already entered, gender-matched, not current.
    const switchEligibleDivisions = useMemo(() => {
        if (!withdrawTarget || isWeeklyEvent) return [];
        const cur = divisions.find((d) => d.id === withdrawTarget.division_id || d.name === withdrawTarget.division);
        return divisions.filter((d) => {
            if (cur && d.id === cur.id) return false;          // not the current division
            if (d.is_active === false) return false;            // not disabled divisions
            if (isClosed(d, event)) return false;               // not closed for entries
            if (registeredDivisionIds.has(d.id)) return false;  // not already entered
            return true;
        });
    }, [withdrawTarget, divisions, event, registeredDivisionIds, isWeeklyEvent]);

    const switchPartnerRegistration = useMemo(() => {
        if (!withdrawTarget) return null;
        const directPartner = withdrawTarget.partner_email && divisionRegs.find((r) =>
            r.status !== 'withdrawn'
            && r.division === withdrawTarget.division
            && normEmail(r.email) === normEmail(withdrawTarget.partner_email)
        );
        if (directPartner) return directPartner;
        return divisionRegs.find((r) =>
            r.status !== 'withdrawn'
            && r.division === withdrawTarget.division
            && normEmail(r.partner_email) === normEmail(withdrawTarget.email)
        ) || null;
    }, [withdrawTarget, divisionRegs]);

    const finishSwitch = () => {
        setSwitching(false);
        setSwitchMode(false);
        setSwitchWholeTeam(false);
        setSwitchTargetDivId('');
        setSwitchQuote(null);
        setWithdrawTarget(null);
        loadMyRegs();
        loadDivisionRegs();
        onParticipantsChange?.();
    };

    const confirmSwitch = async () => {
        const reg = withdrawTarget;
        const targetDiv = divisions.find((d) => d.id === switchTargetDivId);
        if (!reg || !targetDiv || switching) return;

        const currentDiv = divisions.find((d) => d.id === reg.division_id || d.name === reg.division);
        const oldFee = resolveDivisionEntryFee(currentDiv, event);
        const newFee = resolveDivisionEntryFee(targetDiv, event);
        const listedDelta = Math.round((newFee - oldFee) * 100) / 100;
        const selection = `${reg.id}:${targetDiv.id}`;
        const receiptKey = `4m:captured-division-switch:${normEmail(userEmail)}:${event.id}:${selection}`;
        const capturedReference = () => {
            if (capturedSwitchRefs.current.has(receiptKey)) return capturedSwitchRefs.current.get(receiptKey);
            try { return window.sessionStorage.getItem(receiptKey); } catch { return null; }
        };
        const rememberCapture = (reference) => {
            capturedSwitchRefs.current.set(receiptKey, reference);
            try { window.sessionStorage.setItem(receiptKey, reference); } catch { /* In-memory recovery remains available. */ }
        };
        const finalizeTopUp = async (reference) => {
            const result = await invokePaystackRefund({
                action: 'switch_division', registration_id: reg.id, target_division_id: targetDiv.id,
                top_up_reference: reference, move_team: false,
            });
            if (!result?.switched) throw new Error('Payment verification is pending. Check this switch again before paying.');
            capturedSwitchRefs.current.delete(receiptKey);
            try { window.sessionStorage.removeItem(receiptKey); } catch { /* Exact receipt replays are safe. */ }
            toast.success(`Switched to ${targetDiv.name}`);
            finishSwitch();
        };

        setSwitching(true);
        try {
            const savedReference = !switchWholeTeam && capturedReference();
            if (savedReference) {
                await finalizeTopUp(savedReference);
                return;
            }
            const { quote } = !switchWholeTeam && reg.payment_status === 'paid'
                ? await invokePaystackRefund({ action: 'switch_division_quote', registration_id: reg.id, target_division_id: targetDiv.id })
                : {};
            const delta = quote ? Number(quote.delta) : listedDelta;
            const shownDelta = switchQuote?.selection === selection ? switchQuote.delta : listedDelta;
            if (delta !== shownDelta) {
                setSwitchQuote(quote ? { selection, delta, newFee: Number(quote.new_fee) } : null);
                setSwitching(false);
                return;
            }
            if (delta > 0 && reg.payment_status === 'paid' && !switchWholeTeam) {
                if (!isPaystackConfigured()) { toast.error('Payments not configured'); setSwitching(false); return; }
                const reference = `SWITCH-${String(reg.id).slice(0, 8)}-${Date.now()}`;
                const metadata = {
                    source: 'division_switch',
                    registration_id: reg.id,
                    event_id: event.id,
                    event_name: event.event_name,
                    target_division_id: targetDiv.id,
                    target_division: targetDiv.name,
                    from_division: reg.division,
                    ...(quote && currentDiv?.id ? { from_division_id: currentDiv.id } : {}),
                    email: userEmail,
                    registrant_email: userEmail,
                    registrant_name: profile?.name,
                    reference,
                };
                const checkout = await prepareWebEventPayment({
                    player_id: profile?.id || null,
                    event_id: event.id,
                    amount: delta,
                    currency: 'ZAR',
                    status: 'processing',
                    payment_type: 'event_entry_fee',
                    payment_method: 'paystack',
                    reference,
                    is_test: isPaystackTestMode,
                    metadata,
                }, event.paystack_subaccount_checkout === true);

                const pop = new PaystackPop();
                const cfg = buildPaystackCheckoutConfig({
                    reference, email: userEmail, amount: delta,
                    fullName: profile?.name || displayProfile?.name, metadata,
                });
                await openEventPayment(pop, checkout, cfg, {
                    onSuccess: async (response) => {
                        try {
                            const paidRef = resolvePaystackReference(response, reference);
                            if (quote) rememberCapture(paidRef);
                            await finalizeTopUp(paidRef);
                        } catch (err) {
                            console.error('Switch finalize failed:', err);
                            toast.error(err.message || 'Payment taken but switch failed — contact support.');
                            setSwitching(false);
                        }
                    },
                    onCancel: () => {
                        setSwitching(false);
                        toast.info('Payment cancelled — division not changed.');
                    },
                    onError: () => { setSwitching(false); toast.error('Could not load checkout. Please try again.'); },
                });
            } else {
                const res = await invokePaystackRefund({
                    action: 'switch_division',
                    registration_id: reg.id,
                    target_division_id: targetDiv.id,
                    move_team: switchWholeTeam,
                });
                const refunded = Number(res?.refunded_rands || 0);
                toast.success(switchWholeTeam
                    ? `Team switched to ${targetDiv.name}`
                    : refunded > 0
                    ? `Switched to ${targetDiv.name} — R ${refunded.toLocaleString('en-ZA')} refund initiated`
                    : res?.refund_status
                    ? `Switched to ${targetDiv.name} — refund awaiting review`
                    : `Switched to ${targetDiv.name}`);
                finishSwitch();
            }
        } catch (err) {
            console.error('Switch division failed:', err);
            toast.error(err.message || 'Failed to switch division');
            setSwitching(false);
        }
    };

    const hasPartnerPaysSelection = useCallback(() => (
        selectedDivisions.some((d) => {
            const sel = selected[d.id];
            return !!(sel?.partnerId && sel?.partnerEmail && sel?.payForPartner === false);
        })
    ), [selectedDivisions, selected]);

    const goNext = () => {
        if (wizardMode === 'addPartner' && wizardStep === 2) {
            if (selectedDivisions.length === 0) { toast.error('Division not found'); return; }
            for (const d of selectedDivisions) {
                const sel = selected[d.id];
                if (!sel?.partnerName || !sel?.partnerEmail) {
                    toast.error('Search and select your partner');
                    return;
                }
                const check = getPartnerAvailability(
                    divisionRegs,
                    d.id,
                    { email: sel.partnerEmail, name: sel.partnerName },
                    d.name,
                    userEmail,
                );
                if (!check.ok) {
                    toast.error(check.message);
                    return;
                }
                if (!isPayLater && sel.payForPartner && d.license_required) {
                    const lic = getPartnerLicenseInfo(sel.partnerId);
                    if (!lic.active && !getEventPartnerLicenseChoice(sel.partnerId)) {
                        toast.error(`Select a SAPA license for ${sel.partnerName}`);
                        return;
                    }
                }
            }
            if (hasPartnerPaysSelection() && !partnerPayAckAccepted) {
                setPartnerPayAckChecked(false);
                setShowPartnerPayAck(true);
                return;
            }
            setWizardStep(4);
            return;
        }
        if (wizardStep === 1) {
            if (!userEmail) { toast.error('Please log in to continue'); return; }
            if (!isWeeklyEvent && hasRankedinAccount === null) {
                toast.error('Please confirm whether you have a Rankedin account');
                return;
            }
            setWizardStep(2);
            return;
        }
        if (wizardStep === 2) {
            if (isWeeklyEvent) {
                if (selectedWeeks.length === 0) {
                    toast.error('Select at least one week');
                    return;
                }
                for (const week of selectedWeeks) {
                    const capacity = getWeeklyCapacity(week) ?? weeklyCapacity;
                    if (capacity == null) continue;
                    const filled = weekEntryCounts[week.id] || 0;
                    if (filled >= capacity) {
                        toast.error(`${formatWeeklyDateLabel(week.start_date, week.start_time)} is full (${capacity} entries)`);
                        return;
                    }
                }
                setWizardStep(3);
                return;
            }
            if (selectedDivisions.length === 0) { toast.error('Select at least one division'); return; }
            for (const d of selectedDivisions) {
                const sel = selected[d.id];
                if (sel?.partnerEmail) {
                    const check = getPartnerAvailability(
                        divisionRegs,
                        d.id,
                        { email: sel.partnerEmail, name: sel.partnerName },
                        d.name,
                        userEmail,
                    );
                    if (!check.ok) {
                        toast.error(check.message);
                        return;
                    }
                }
                if (!sel?.partnerId || !sel?.partnerEmail) continue;
                if (!isPayLater && sel.payForPartner && d.license_required) {
                    const lic = getPartnerLicenseInfo(sel.partnerId);
                    if (!lic.active && !getEventPartnerLicenseChoice(sel.partnerId)) {
                        toast.error(`Select a SAPA license for ${sel.partnerName}`);
                        return;
                    }
                }
            }
            const anyPartner = selectedDivisions.some((d) => {
                const sel = selected[d.id];
                return !!(sel?.partnerId && sel?.partnerEmail);
            });
            setHasPartner(anyPartner);
            if (hasPartnerPaysSelection() && !partnerPayAckAccepted) {
                setPartnerPayAckChecked(false);
                setShowPartnerPayAck(true);
                return;
            }
            setWizardStep(4);
            return;
        }
        if (wizardStep === 3) {
            if (isWeeklyEvent) {
                if (weeklyEntryMode === 'partner') {
                    const openDiv = selectedDivisions[0];
                    const sel = openDiv ? selected[openDiv.id] : null;
                    if (!sel?.partnerName || !sel?.partnerEmail) {
                        toast.error('Search and select your partner');
                        return;
                    }
                    if (sel.payForPartner === false && !partnerPayAckAccepted) {
                        setPartnerPayAckChecked(false);
                        setShowPartnerPayAck(true);
                        return;
                    }
                }
                setHasPartner(weeklyEntryMode === 'partner');
                setWizardStep(4);
                return;
            }
            if (hasPartner && (!primaryPartner.partnerId || !primaryPartner.partnerEmail)) {
                toast.error('Search and select your partner from their 4M profile'); return;
            }
        }
        if (wizardStep === 4) {
            if (needsSelfTshirt && !tshirtSize) {
                toast.error('Please select your T-shirt size'); return;
            }
            for (const partner of partnersNeedingTshirt) {
                const key = String(partner.email).toLowerCase();
                if (!partnerTshirtSizes[key]) {
                    toast.error(`Please select a T-shirt size for ${partner.name}`);
                    return;
                }
            }
            if (!isWeeklyEvent) {
                const hasPayableSelection = selectedDivisions.some((d) => {
                    const sel = selected[d.id];
                    const fee = resolveDivisionEntryFee(d, event);
                    if (fee === 0) return true;
                    if (isSelfPayingDivision(d.id, sel)) return true;
                    if (sel?.partnerName && sel?.payForPartner) return true;
                    return false;
                });
                if (!hasPayableSelection && total === 0 && !buyLicenseSelf && !buyLicensePartner) {
                    toast.error('Select at least one entry to pay for'); return;
                }
            }
        }
        setWizardStep((s) => Math.min(5, s + 1));
    };

    const confirmPartnerPayAck = () => {
        if (!partnerPayAckChecked) {
            toast.error('Please confirm you understand and accept responsibility');
            return;
        }
        setPartnerPayAckAccepted(true);
        setShowPartnerPayAck(false);
        if (isWeeklyEvent) {
            setHasPartner(weeklyEntryMode === 'partner');
            setWizardStep(4);
            return;
        }
        const anyPartner = selectedDivisions.some((d) => {
            const sel = selected[d.id];
            return !!(sel?.partnerId && sel?.partnerEmail);
        });
        setHasPartner(anyPartner);
        setWizardStep(4);
    };

    const goBack = () => {
        if (isPartnerPayment || (wizardMode === 'addPartner' && wizardStep === 2)) {
            closeWizard();
            return;
        }
        if (wizardStep === 4) {
            setWizardStep(isWeeklyEvent ? 3 : (wizardMode === 'addPartner' ? 2 : 2));
            return;
        }
        setWizardStep((s) => Math.max(1, s - 1));
    };

    const eventPoster = getEventImage(event);

    const EventSummaryCard = ({ compact = false, variant = 'default' }) => {
        const accentClass = theme?.accentBg || 'bg-[#CCFF00]/10 border-[#CCFF00]/20';
        const venueLabel = [event.venue, event.city].filter(Boolean).join(', ') || 'Venue TBC';
        const organiserLabel = event.organiser_name || '4M Padel';
        const courtsLabel = event.courts ? `${event.courts} Indoor Courts` : null;

        if (variant === 'profile') {
            const eventDetailLines = (
                <>
                    <p className="flex items-center gap-2.5">
                        <CalendarIcon size={15} className="text-slate-600 shrink-0" />
                        {event.event_dates || 'Dates TBC'}
                    </p>
                    <p className="flex items-center gap-2.5">
                        <MapPin size={15} className="text-slate-600 shrink-0" />
                        {venueLabel}
                    </p>
                    {courtsLabel && (
                        <p className="flex items-center gap-2.5">
                            <Layout size={15} className="text-slate-600 shrink-0" />
                            {courtsLabel}
                        </p>
                    )}
                    <p className="flex items-center gap-2.5">
                        <Users size={15} className="text-slate-600 shrink-0" />
                        Organised by {organiserLabel}
                    </p>
                </>
            );
            const eventPosterImage = (className = '') => (
                <div className={`shrink-0 rounded-xl overflow-hidden bg-[#0a0a0a] aspect-[3/4] ${className}`}>
                    <img src={eventPoster} alt={event.event_name} className="w-full h-full object-cover" />
                </div>
            );

            return (
                <Card className="shadow-sm bg-[#FAF7F2] border-[#F0EBE3]">
                    <div className="md:hidden px-4 py-3">
                        <div className="flex items-start gap-3">
                            <div className="min-w-0 flex-1">
                                <h3 className="text-sm text-slate-900 font-semibold tracking-normal mb-2">Event Summary</h3>
                                <div className="space-y-2 text-xs text-slate-700 font-normal leading-snug">
                                    {eventDetailLines}
                                </div>
                            </div>
                            {eventPosterImage('w-20')}
                        </div>
                    </div>
                    <div className="hidden md:block">
                        <CardHeader title="Event Summary" soft />
                        <CardBody>
                            <div className="flex items-start gap-3">
                                <div className="space-y-2 text-xs text-slate-700 min-w-0 flex-1 font-normal leading-snug">
                                    {eventDetailLines}
                                </div>
                                {eventPosterImage('w-24')}
                            </div>
                        </CardBody>
                    </div>
                </Card>
            );
        }

        if (variant === 'confirm') {
            return (
                <Card className={`shadow-sm ${accentClass}`}>
                    <CardHeader title="Event Summary" soft />
                    <CardBody>
                        <div className="flex items-start justify-between gap-2">
                            <div className="space-y-1.5 text-xs text-slate-600 min-w-0 flex-1 font-normal leading-snug">
                                <p className="flex items-center gap-2.5">
                                    <CalendarIcon size={15} className="text-slate-400 shrink-0" />
                                    {event.event_dates || 'Dates TBC'}
                                </p>
                                <p className="flex items-center gap-2.5">
                                    <MapPin size={15} className="text-slate-400 shrink-0" />
                                    {[event.venue, event.city].filter(Boolean).join(' / ') || 'Venue TBC'}
                                </p>
                                {event.courts && (
                                    <p className="flex items-center gap-2.5">
                                        <Layout size={15} className="text-slate-400 shrink-0" />
                                        {event.courts} courts
                                    </p>
                                )}
                                <p className="flex items-center gap-2.5">
                                    <Trophy size={15} className="text-slate-400 shrink-0" />
                                    {event.event_name || 'Tournament'}
                                </p>
                            </div>
                            {event.sapa_status && event.sapa_status !== 'None' && (
                                <span
                                    className={`text-[10px] font-semibold uppercase tracking-wide px-2.5 py-1 rounded-full shrink-0 ${theme.badgeBg}`}
                                    style={{ color: btnTextColor }}
                                >
                                    {event.sapa_status}
                                </span>
                            )}
                        </div>
                    </CardBody>
                </Card>
            );
        }

        return (
            <Card className={`shadow-sm ${compact ? 'mb-4' : ''} ${accentClass}`}>
                <CardHeader title="Event Summary" soft />
                <CardBody className="space-y-2.5">
                    <div className="relative rounded-xl overflow-hidden bg-[#0a0a0a] aspect-[16/7]">
                        <img src={eventPoster} alt={event.event_name} className="w-full h-full object-cover" />
                        {event.sapa_status && event.sapa_status !== 'None' && (
                            <span
                                className={`absolute top-2 right-2 text-[9px] font-black uppercase tracking-wide px-2 py-1 rounded-full shadow ${theme.badgeBg}`}
                                style={{ color: btnTextColor }}
                            >
                                {event.sapa_status}
                            </span>
                        )}
                    </div>
                    <div className="space-y-1.5 text-xs text-gray-600">
                        <p className="flex items-center gap-2"><CalendarIcon size={14} className="text-gray-400 shrink-0" /> {event.event_dates || 'Dates TBC'}</p>
                        <p className="flex items-center gap-2"><MapPin size={14} className="text-gray-400 shrink-0" /> {[event.venue, event.city].filter(Boolean).join(' / ') || 'Venue TBC'}</p>
                        {event.courts && (
                            <p className="flex items-center gap-2"><Layout size={14} className="text-gray-400 shrink-0" /> {event.courts} courts</p>
                        )}
                        <p className="flex items-center gap-2"><User size={14} className="text-gray-400 shrink-0" /> Organiser: {event.organiser_name || 'SAPA'}</p>
                    </div>
                </CardBody>
            </Card>
        );
    };

    const PrimaryBtn = ({ children, onClick, disabled, className = '' }) => (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            className={`w-full font-bold text-sm py-3.5 rounded-xl flex items-center justify-center gap-2 transition-all hover:brightness-110 disabled:opacity-40 ${theme.glow || ''} ${className}`}
            style={accentGradientStyle}
        >
            {children}
        </button>
    );

    const PaymentPolicyOptions = () => allowPayLater ? (
                            <Card>
                                <CardHeader title="Payment option" soft />
                                <CardBody className="space-y-2">
                                    <button
                                        type="button"
                                        onClick={() => setWeeklyCheckoutIntent('pay')}
                                        className={`w-full text-left rounded-xl border px-4 py-3 ${
                                            weeklyCheckoutIntent === 'pay' ? 'border-slate-900 bg-slate-50' : 'border-gray-200'
                                        }`}
                                    >
                                        <p className="text-sm font-semibold text-slate-900">Pay now</p>
                                        <p className="text-[11px] text-slate-500 mt-0.5">Pay for your selected entries now</p>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setWeeklyCheckoutIntent('reserve')}
                                        className={`w-full text-left rounded-xl border px-4 py-3 ${
                                            weeklyCheckoutIntent === 'reserve' ? 'border-slate-900 bg-slate-50' : 'border-gray-200'
                                        }`}
                                    >
                                        <p className="text-sm font-semibold text-slate-900">Register now, pay later</p>
                                        <p className="text-[11px] text-slate-500 mt-0.5">Save an unpaid entry and return to pay later. Required licences are reviewed when you pay.</p>
                                    </button>
                                </CardBody>
                            </Card>
                        ) : null;

    const renderStep = () => {
        switch (wizardStep) {
            case 1:
                return (
                    <WizardStepWrap>
                        <EventSummaryCard variant="profile" />

                        <Card className="border-2" style={{ borderColor: accent }}>
                            <CardHeader title="My 4M Profile" soft />
                            <CardBody>
                                {!userEmail ? (
                                    <div className="flex items-start gap-2.5 text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs font-normal">
                                        <AlertCircle size={16} className="shrink-0 mt-0.5" />
                                        <p>Please log in to register. Your 4M profile is required to enter this tournament.</p>
                                    </div>
                                ) : (
                                    <div className="flex items-center gap-3">
                                        <div className="w-14 h-14 rounded-full bg-gray-100 overflow-hidden shrink-0 flex items-center justify-center">
                                            {profileImageUrl ? (
                                                <img src={profileImageUrl} alt="" className="w-full h-full object-cover" />
                                            ) : (
                                                <User className="w-6 h-6 text-gray-400" />
                                            )}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <p className="font-semibold text-slate-900 text-sm">{displayProfile?.name || userEmail.split('@')[0]}</p>
                                            <p className="text-[11px] text-slate-600 font-normal">SAPA Points</p>
                                        </div>
                                        <div className="shrink-0 min-w-[4.5rem] px-3 py-2 rounded-lg border border-gray-200 bg-white text-center">
                                            <span className="text-sm font-semibold text-slate-900 tabular-nums">
                                                {sapaPoints != null ? Number(sapaPoints).toLocaleString() : '—'}
                                            </span>
                                        </div>
                                    </div>
                                )}
                            </CardBody>
                        </Card>

                        {userEmail && (
                            <>
                                <Card>
                                    <CardBody className="flex items-center justify-between gap-3 py-3.5">
                                        <p className="text-xs text-slate-700 font-normal leading-snug">
                                            What is your current Playtomic level?
                                        </p>
                                        <div className="shrink-0 w-16 px-2 py-1.5 rounded-lg border border-gray-200 bg-white text-center">
                                            <input
                                                type="text"
                                                inputMode="decimal"
                                                value={selfPlaytomicLevel}
                                                onChange={(e) => setSelfPlaytomicLevel(e.target.value)}
                                                placeholder="—"
                                                className="w-full text-sm font-semibold text-slate-900 tabular-nums text-center bg-transparent outline-none placeholder:text-slate-500 placeholder:font-normal"
                                            />
                                        </div>
                                    </CardBody>
                                </Card>

                                <Card>
                                    <CardHeader title="SAPA license status" soft />
                                    <CardBody>
                                        <div className="flex items-center gap-4">
                                            <div className="w-[5.5rem] h-[5.5rem] rounded-full bg-white border border-gray-100 flex items-center justify-center shrink-0">
                                                <img src={sapaLogo} alt="SAPA" className="w-[4.5rem] h-[4.5rem] object-contain" />
                                            </div>
                                            {hasLicense ? (
                                                <div className="flex items-start gap-2.5 text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs font-normal leading-snug flex-1 min-w-0">
                                                    <Check size={16} className="shrink-0 mt-0.5 text-emerald-600" />
                                                    <p>{licenseInfo.label}</p>
                                                </div>
                                            ) : (
                                                <div className="flex-1 min-w-0 rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-snug">
                                                    <div className="flex items-start gap-2 text-red-700">
                                                        <AlertCircle size={16} className="shrink-0 mt-0.5 text-red-600" />
                                                        <p className="font-semibold text-red-800">
                                                            You do not have an active SAPA license.
                                                        </p>
                                                    </div>
                                                    <p className="mt-2 text-slate-700 font-normal pl-6">
                                                        If a license is required for this tournament, you will be prompted at checkout to add a temporary or annual SAPA license when sales are open.
                                                    </p>
                                                </div>
                                            )}
                                        </div>
                                    </CardBody>
                                </Card>

                                {!isWeeklyEvent && (
                                <Card>
                                    <CardHeader title="Rankedin Account" soft />
                                    <CardBody className="space-y-3">
                                        <p className="text-xs text-slate-600 font-normal">Do you have a Rankedin account?</p>
                                        <div className="flex rounded-full border border-gray-200 overflow-hidden p-0.5 bg-white">
                                            {[
                                                [true, 'Yes'],
                                                [false, 'No'],
                                            ].map(([val, label]) => {
                                                const isSelected = hasRankedinAccount === val;
                                                return (
                                                    <button
                                                        key={String(val)}
                                                        type="button"
                                                        onClick={() => setHasRankedinAccount(val)}
                                                        className={`flex-1 px-4 py-2 rounded-full text-xs font-semibold transition-colors ${isSelected ? '' : 'bg-white text-slate-600'}`}
                                                        style={isSelected ? { backgroundColor: accent, color: btnTextColor } : undefined}
                                                    >
                                                        {label}
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        {hasRankedinAccount === false && (
                                            <div className="flex items-start gap-2.5 text-blue-800 bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs font-normal leading-snug">
                                                <Info size={16} className="shrink-0 mt-0.5 text-blue-600" />
                                                <p>If you do not have a Rankedin account, please create one if you want ranking points.</p>
                                            </div>
                                        )}

                                        {hasRankedinAccount === true && displayProfile?.rankedin_id && (
                                            <div className="flex items-start gap-2.5 text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs font-normal leading-snug">
                                                <Check size={16} className="shrink-0 mt-0.5 text-emerald-600" />
                                                <p>
                                                    Rankedin ID linked to your 4M profile:{' '}
                                                    <span className="font-mono font-medium">{displayProfile.rankedin_id}</span>
                                                </p>
                                            </div>
                                        )}
                                    </CardBody>
                                </Card>
                                )}
                            </>
                        )}
                    </WizardStepWrap>
                );

            case 2:
                if (isWeeklyEvent) {
                    const bookableWeeks = seriesWeeks.filter((w) => {
                        const closed = isRegistrationClosed(null, w);
                        const past = w.start_date && new Date(`${w.start_date}T23:59:59`) < new Date();
                        return !past || selectedWeekIds.has(w.id);
                    });
                    return (
                        <WizardStepWrap>
                            <WizardStepTitle
                                title="Choose your weeks"
                                subtitle="Select one or more nights. Each week is booked and paid separately (you can pay several at once)."
                            />
                            <div className="space-y-2">
                                {(bookableWeeks.length ? bookableWeeks : seriesWeeks).map((week) => {
                                    const alreadyIn = registeredWeekIds.has(week.id);
                                    const checked = !alreadyIn && selectedWeekIds.has(week.id);
                                    const closed = isRegistrationClosed(null, week);
                                    const fee = resolveDivisionEntryFee({ entry_fee: week.entry_fee }, week);
                                    const capacity = getWeeklyCapacity(week) ?? weeklyCapacity;
                                    const filled = weekEntryCounts[week.id] || 0;
                                    const spotsLeft = weeklySpotsRemaining(filled, capacity);
                                    const isFull = spotsLeft != null && spotsLeft <= 0 && !alreadyIn;
                                    const disabled = alreadyIn || closed || isFull;
                                    return (
                                        <button
                                            key={week.id}
                                            type="button"
                                            disabled={disabled}
                                            onClick={() => toggleWeek(week)}
                                            className={`w-full text-left rounded-xl border px-4 py-3 flex items-center gap-3 transition-colors ${
                                                checked
                                                    ? 'border-slate-900 bg-slate-50'
                                                    : disabled
                                                        ? 'border-gray-100 bg-gray-50 opacity-60 cursor-not-allowed'
                                                        : 'border-gray-200 bg-white hover:border-gray-300'
                                            }`}
                                        >
                                            <div
                                                className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                                                    checked ? 'border-transparent' : 'border-gray-300'
                                                }`}
                                                style={checked ? { backgroundColor: accent, color: btnTextColor } : undefined}
                                            >
                                                {checked ? <Check size={14} /> : null}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-semibold text-slate-900">
                                                    {formatWeeklyDateLabel(week.start_date, week.start_time)}
                                                </p>
                                                <p className="text-[11px] text-slate-500 mt-0.5">
                                                    {alreadyIn
                                                        ? 'Already registered'
                                                        : closed
                                                            ? 'Registration closed'
                                                            : isFull
                                                                ? `Full · ${filled}/${capacity}`
                                                                : capacity != null
                                                                    ? `${fmtRWhole(fee)} per player · ${filled}/${capacity} (${spotsLeft} left)`
                                                                    : `${fmtRWhole(fee)} per player`}
                                                </p>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                            {selectedWeeks.length > 0 && (
                                <p className="text-xs text-slate-600 pt-2">
                                    {selectedWeeks.length} week{selectedWeeks.length === 1 ? '' : 's'} selected
                                </p>
                            )}
                        </WizardStepWrap>
                    );
                }
                return (
                    <WizardStepWrap>
                        <WizardStepTitle
                            title={wizardMode === 'addPartner' ? `Add partner — ${addPartnerTarget?.division || 'your entry'}` : 'Choose your division(s)'}
                            subtitle={wizardMode === 'addPartner'
                                ? 'Search for your partner and choose who pays their entry fee.'
                                : 'Select one or more divisions. Adding a partner is optional — leave it blank to enter on your own.'}
                        />

                        <PaymentPolicyOptions />
                        {isEarlyBirdActive(event) && (
                            <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[12px] text-emerald-900">
                                <span className="font-bold">Early bird:</span>{' '}
                                {fmtRWhole(event.early_bird_fee)} per player until{' '}
                                {new Date(event.early_bird_ends_at).toLocaleString('en-ZA', {
                                    day: 'numeric', month: 'short', year: 'numeric',
                                    hour: '2-digit', minute: '2-digit',
                                })}
                                . Standard division prices apply after that.
                            </div>
                        )}

                        <div className="space-y-2">
                            {(wizardMode === 'addPartner'
                                ? divisions.filter((d) => d.id === addPartnerTarget?.division_id)
                                : divisions
                            ).map((d) => {
                                const closed = isClosed(d, event);
                                const reged = registeredDivisionIds.has(d.id);
                                const sel = selected[d.id];
                                const teamLimit = !event.is_quick_event ? divisionTeamLimit(d) : null;
                                const usedPlaces = teamLimit == null ? null : countDivisionPlaces(divisionRegs.filter((r) => registrationMatchesDivision(r, d, divisions)));
                                const addPartnerLocked = wizardMode === 'addPartner';
                                const isSelected = addPartnerLocked ? true : !!sel;
                                const isExpanded = addPartnerLocked ? true : (isSelected && expandedDivisions[d.id] !== false);
                                const myReg = reged ? myRegs.find((r) => r.division_id === d.id) : null;
                                const enteredByName = myReg?._payerName || null;
                                const searchState = divisionPartnerSearch[d.id] || { query: '', results: [], open: false, hasSearched: false };
                                const partnerLic = sel?.partnerId ? getPartnerLicenseInfo(sel.partnerId) : null;
                                const payModeSelf = sel?.payForPartner !== false;
                                const partnerAlreadyEntered = !!sel?.partnerName && isPartnerDivisionPaid(d.id);
                                const eventPartnerLicenseChoice = getEventPartnerLicenseChoice(sel?.partnerId);
                                const primaryPartnerLicenseDivisionId = sel?.partnerId
                                    ? getPrimaryPartnerLicenseDivisionId(sel.partnerId)
                                    : null;
                                const isPrimaryPartnerLicenseDivision = primaryPartnerLicenseDivisionId === d.id;
                                const showPartnerLicenseWarning = isSelected
                                    && payModeSelf
                                    && d.license_required
                                    && sel?.partnerName
                                    && partnerLic
                                    && !partnerLic.active;
                                const showPartnerLicensePicker = showPartnerLicenseWarning && isPrimaryPartnerLicenseDivision;
                                const showPartnerLicenseAlreadySelected = showPartnerLicenseWarning
                                    && !isPrimaryPartnerLicenseDivision
                                    && !!eventPartnerLicenseChoice;

                                return (
                                    <Card
                                        key={d.id}
                                        className={`${isSelected ? 'border-2' : ''} ${closed && !addPartnerLocked ? 'opacity-70' : ''}`}
                                        style={isSelected ? { borderColor: accent } : undefined}
                                        allowOverflow={isExpanded}
                                    >
                                        <div className="px-4 py-3">
                                            <div className="flex items-center gap-3">
                                                {!addPartnerLocked && (
                                                <button
                                                    type="button"
                                                    disabled={closed || reged}
                                                    onClick={() => {
                                                        if (closed || reged) return;
                                                        toggleDivision(d);
                                                    }}
                                                    className={`w-5 h-5 rounded border-2 flex items-center justify-center shrink-0 transition-colors ${closed || reged ? 'cursor-not-allowed border-gray-200 bg-gray-50' : isSelected ? 'border-transparent' : 'border-gray-300 bg-white'}`}
                                                    style={isSelected && !closed && !reged ? { backgroundColor: accent, borderColor: accent } : undefined}
                                                    aria-label={`Select ${d.name}`}
                                                >
                                                    {isSelected && !reged && <Check size={12} style={{ color: btnTextColor }} />}
                                                </button>
                                                )}

                                                <button
                                                    type="button"
                                                    disabled={closed || reged}
                                                    onClick={() => {
                                                        if (closed || reged) return;
                                                        if (!isSelected) toggleDivision(d);
                                                        else setExpandedDivisions((prev) => ({ ...prev, [d.id]: prev[d.id] === false }));
                                                    }}
                                                    className="flex-1 min-w-0 text-left"
                                                >
                                                    <p className="font-semibold text-slate-900 text-sm leading-snug">
                                                        {d.name}
                                                    </p>
                                                    <DivisionDetails division={d} event={event} className="text-[11px] text-slate-600 font-normal leading-snug mt-1 rich-text max-w-none" />
                                                    {teamLimit != null && (
                                                        <p className="text-[11px] text-slate-600 mt-1">
                                                            {usedPlaces}/{teamLimit} team places reserved · {usedPlaces >= teamLimit ? 'Full — you can still join an existing solo entry' : `${teamLimit - usedPlaces} available`}
                                                        </p>
                                                    )}
                                                    {reged && (
                                                        <p className="text-[10px] text-emerald-600 font-normal mt-0.5">
                                                            {enteredByName ? `Entered by ${enteredByName}` : 'Already entered'}
                                                        </p>
                                                    )}
                                                    {closed && !reged && (
                                                        <p className="text-[10px] text-red-400 font-normal mt-0.5">Registration closed</p>
                                                    )}
                                                </button>

                                                {isSelected && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setExpandedDivisions((prev) => ({ ...prev, [d.id]: prev[d.id] === false }))}
                                                        className="p-1 text-slate-400 hover:text-slate-600 shrink-0"
                                                        aria-label={isExpanded ? 'Collapse division' : 'Expand division'}
                                                    >
                                                        {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                                                    </button>
                                                )}
                                                {!isSelected && !closed && !reged && (
                                                    <ChevronDown size={18} className="text-slate-300 shrink-0" />
                                                )}
                                            </div>

                                            {isExpanded && (
                                                <div className="mt-3 pt-3 border-t border-gray-100 space-y-3">
                                                    {getDivisionMeta(d) && (
                                                        <p className="text-[11px] text-slate-600 leading-snug font-normal">
                                                            {getDivisionMeta(d)}
                                                        </p>
                                                    )}

                                                    {!sel?.partnerName && (
                                                        <p className="text-[11px] text-slate-600 font-normal leading-snug">
                                                            Entering solo — only your entry will be registered for this division.
                                                        </p>
                                                    )}

                                                    <div className="flex items-end gap-3">
                                                        <div className="relative flex-1 min-w-0">
                                                            <label className="block text-xs text-rose-600 font-semibold mb-1">{addPartnerLocked ? 'Search for your partner' : 'Add a partner (optional)'}</label>
                                                            <div className="relative">
                                                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400 pointer-events-none" />
                                                                <input
                                                                    value={searchState.open ? searchState.query : (sel?.partnerName || '')}
                                                                    onChange={(e) => handleDivisionPartnerSearch(d.id, e.target.value)}
                                                                    onFocus={() => setDivisionPartnerSearch((prev) => ({
                                                                        ...prev,
                                                                        [d.id]: {
                                                                            query: sel?.partnerName || prev[d.id]?.query || '',
                                                                            results: prev[d.id]?.results || [],
                                                                            open: true,
                                                                        },
                                                                    }))}
                                                                    placeholder="Search partner name or email (optional)"
                                                                    className="w-full border border-gray-200 rounded-lg pl-9 pr-8 py-2 text-xs text-slate-900 bg-white placeholder:text-slate-500 font-normal"
                                                                />
                                                                {sel?.partnerName ? (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => clearDivisionPartner(d.id)}
                                                                        className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-50"
                                                                        aria-label="Remove partner"
                                                                    >
                                                                        <X size={14} />
                                                                    </button>
                                                                ) : (
                                                                    <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                                                                )}
                                                            </div>
                                                            {searchState.open && searchState.query.length >= 2 && searchState.hasSearched && (
                                                                <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto">
                                                                    {searchState.results.length === 0 ? (
                                                                        <PartnerProfileInvite
                                                                            compact
                                                                            event={event}
                                                                            inviterName={inviterDisplayName}
                                                                            inviterEmail={userEmail}
                                                                            searchName={searchState.query}
                                                                            divisionName={d.name}
                                                                        />
                                                                    ) : (
                                                                        searchState.results.map((p) => (
                                                                            <PartnerSearchOption
                                                                                key={p.id || p.email}
                                                                                player={p}
                                                                                onSelect={(player) => setDivisionPartner(d.id, player)}
                                                                                compact
                                                                            />
                                                                        ))
                                                                    )}
                                                                </div>
                                                            )}
                                                        </div>

                                                        {sel?.partnerName && (
                                                            <div className="shrink-0 w-20">
                                                                <label className="block text-[11px] text-slate-600 font-normal mb-1 leading-tight">Playtomic level</label>
                                                                <input
                                                                    type="text"
                                                                    inputMode="decimal"
                                                                    value={sel?.partnerPlaytomicLevel ?? ''}
                                                                    onChange={(e) => setDivisionPartnerPlaytomicLevel(d.id, e.target.value)}
                                                                    placeholder="—"
                                                                    className="w-full border border-gray-200 rounded-lg px-2 py-2 text-xs text-slate-900 bg-white tabular-nums text-center outline-none placeholder:text-slate-500"
                                                                />
                                                            </div>
                                                        )}
                                                    </div>

                                                    {partnerAlreadyEntered && (
                                                        <div className="flex items-start gap-2.5 text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs font-normal leading-snug">
                                                            <Check size={16} className="shrink-0 mt-0.5 text-emerald-600" />
                                                            <p>
                                                                <span className="font-semibold">{sel.partnerName} has already entered and paid</span> for this division. You won't be charged for their entry — only your own.
                                                            </p>
                                                        </div>
                                                    )}

                                                    {sel?.partnerName && !partnerAlreadyEntered && (
                                                        <div>
                                                            <div className="flex w-full rounded-full border border-gray-200 overflow-hidden p-0.5 bg-white">
                                                                {[
                                                                    ['self', 'I pay'],
                                                                    ['partner', 'Partner pays'],
                                                                ].map(([mode, label]) => {
                                                                    const active = mode === 'self' ? payModeSelf : !payModeSelf;
                                                                    return (
                                                                        <button
                                                                            key={mode}
                                                                            type="button"
                                                                            onClick={() => setDivisionPayMode(d.id, mode)}
                                                                            className={`flex-1 px-4 py-2 rounded-full text-xs font-semibold transition-colors ${active ? '' : 'bg-white text-slate-600'}`}
                                                                            style={active ? { backgroundColor: accent, color: btnTextColor } : undefined}
                                                                        >
                                                                            {label}
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                        </div>
                                                    )}

                                                    {showPartnerLicensePicker && (
                                                        <div className="rounded-xl border border-red-200 bg-red-50 p-3 space-y-2.5">
                                                            <div className="flex items-start gap-2">
                                                                <AlertCircle size={16} className="shrink-0 mt-0.5 text-red-600" />
                                                                <p className="text-xs leading-snug font-normal text-slate-700">
                                                                    <span className="font-semibold text-slate-900">{sel.partnerName} does not have an active SAPA license.</span>
                                                                    {' '}Because you are paying for this partner, add a SAPA license for this event — it covers all divisions they enter with you.
                                                                </p>
                                                            </div>
                                                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pl-6">
                                                                {[
                                                                    licenseTypes.includes('temporary') && ['temporary', `Temporary SAPA license (${fmtRWhole(licenseFee('temporary', sel.partnerId))})`],
                                                                    licenseTypes.includes('full') && ['full', `Annual SAPA license (${fmtRWhole(licenseFee('full', sel.partnerId))})`],
                                                                ].filter(Boolean).map(([val, label]) => (
                                                                    <label key={val} className="flex items-center gap-2 text-xs text-slate-900 cursor-pointer font-normal whitespace-nowrap">
                                                                        <input
                                                                            type="radio"
                                                                            name={`partner-license-${sel.partnerId}`}
                                                                            checked={eventPartnerLicenseChoice === val}
                                                                            onChange={() => setDivisionPartnerLicenseChoice(d.id, val)}
                                                                            className="w-3.5 h-3.5 shrink-0"
                                                                            style={{ accentColor: accent }}
                                                                        />
                                                                        {label}
                                                                    </label>
                                                                ))}
                                                            </div>
                                                        </div>
                                                    )}

                                                    {showPartnerLicenseAlreadySelected && (
                                                        <div className="flex items-start gap-2.5 text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs font-normal leading-snug">
                                                            <Check size={16} className="shrink-0 mt-0.5 text-emerald-600" />
                                                            <p>
                                                                SAPA license already selected for {sel.partnerName}
                                                                {' '}({eventPartnerLicenseChoice === 'full' ? `annual — ${fmtRWhole(licenseFee('full', sel.partnerId))}` : `temporary — ${fmtRWhole(licenseFee('temporary', sel.partnerId))}`}).
                                                                {' '}One license covers all divisions for this event.
                                                            </p>
                                                        </div>
                                                    )}

                                                    {!payModeSelf && sel?.partnerName && partnerLic?.active && (
                                                        <div className="flex items-start gap-2.5 text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs font-normal leading-snug">
                                                            <Check size={16} className="shrink-0 mt-0.5 text-emerald-600" />
                                                            <p>Partner has an active SAPA license</p>
                                                        </div>
                                                    )}

                                                    {!payModeSelf && sel?.partnerName && !partnerAlreadyEntered && (
                                                        <div className="flex items-start gap-2.5 text-blue-800 bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs font-normal leading-snug">
                                                            <Check size={16} className="shrink-0 mt-0.5 text-blue-600" />
                                                            <p>A payment request will be sent to your partner</p>
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    </Card>
                                );
                            })}
                        </div>
                    </WizardStepWrap>
                );

            case 3:
                if (isWeeklyEvent) {
                    const openDiv = selectedDivisions[0] || divisions.find((d) => d._synthetic || d.name === WEEKLY_OPEN_DIVISION);
                    const sel = openDiv ? selected[openDiv.id] : null;
                    const searchState = openDiv
                        ? (divisionPartnerSearch[openDiv.id] || { query: '', results: [], open: false, hasSearched: false })
                        : { query: '', results: [], open: false, hasSearched: false };
                    return (
                        <WizardStepWrap>
                            <WizardStepTitle
                                title="How are you entering?"
                                subtitle="Most social nights allow single entries. Bring a partner if you want to play as a pair."
                            />
                            <div className="grid grid-cols-1 gap-2">
                                {[
                                    ['single', 'Single entry', 'Enter on your own'],
                                    ['partner', 'With partner', 'Play as a pair'],
                                ].map(([mode, label, hint]) => {
                                    const active = weeklyEntryMode === mode;
                                    return (
                                        <button
                                            key={mode}
                                            type="button"
                                            onClick={() => setWeeklyEntryMode(mode)}
                                            className={`text-left rounded-xl border px-4 py-3 ${
                                                active ? 'border-slate-900 bg-slate-50' : 'border-gray-200 bg-white'
                                            }`}
                                        >
                                            <p className="text-sm font-semibold text-slate-900">{label}</p>
                                            <p className="text-[11px] text-slate-500 mt-0.5">{hint}</p>
                                        </button>
                                    );
                                })}
                            </div>

                            {weeklyEntryMode === 'partner' && openDiv && (
                                <Card allowOverflow>
                                    <CardHeader title="Partner" soft subtitle="Search their 4M profile" />
                                    <CardBody className="space-y-3 overflow-visible">
                                        <div className="relative z-20">
                                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400 pointer-events-none" />
                                            <input
                                                value={searchState.open ? searchState.query : (sel?.partnerName || '')}
                                                onChange={(e) => handleDivisionPartnerSearch(openDiv.id, e.target.value)}
                                                onFocus={() => setDivisionPartnerSearch((prev) => ({
                                                    ...prev,
                                                    [openDiv.id]: {
                                                        query: sel?.partnerName || prev[openDiv.id]?.query || '',
                                                        results: prev[openDiv.id]?.results || [],
                                                        open: true,
                                                        hasSearched: prev[openDiv.id]?.hasSearched || false,
                                                    },
                                                }))}
                                                placeholder="Search partner name or email"
                                                className="w-full border border-gray-200 rounded-lg pl-9 pr-8 py-2 text-xs text-slate-900 bg-white placeholder:text-slate-500 font-normal"
                                            />
                                            {sel?.partnerName ? (
                                                <button
                                                    type="button"
                                                    onClick={() => clearDivisionPartner(openDiv.id)}
                                                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-50"
                                                    aria-label="Remove partner"
                                                >
                                                    <X size={14} />
                                                </button>
                                            ) : null}
                                            {searchState.open && searchState.query.length >= 2 && searchState.hasSearched && (
                                                <div className="absolute z-[60] left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto">
                                                    {searchState.results.length === 0 ? (
                                                        <PartnerProfileInvite
                                                            compact
                                                            event={event}
                                                            inviterName={inviterDisplayName}
                                                            inviterEmail={userEmail}
                                                            searchName={searchState.query}
                                                            divisionName={WEEKLY_OPEN_DIVISION}
                                                        />
                                                    ) : (
                                                        searchState.results.map((p) => (
                                                            <PartnerSearchOption
                                                                key={p.id || p.email}
                                                                player={p}
                                                                onSelect={(player) => setDivisionPartner(openDiv.id, player)}
                                                                compact
                                                            />
                                                        ))
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                        {sel?.partnerName && (
                                            <div className="flex w-full rounded-full border border-gray-200 overflow-hidden p-0.5 bg-white">
                                                {[
                                                    ['self', 'I pay both'],
                                                    ['partner', 'Partner pays own'],
                                                ].map(([mode, label]) => {
                                                    const active = mode === 'self' ? !!sel.payForPartner : !sel.payForPartner;
                                                    return (
                                                        <button
                                                            key={mode}
                                                            type="button"
                                                            onClick={() => setDivisionPayMode(openDiv.id, mode)}
                                                            className={`flex-1 px-4 py-2 rounded-full text-xs font-semibold transition-colors ${active ? '' : 'bg-white text-slate-600'}`}
                                                            style={active ? { backgroundColor: accent, color: btnTextColor } : undefined}
                                                        >
                                                            {label}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </CardBody>
                                </Card>
                            )}
                        </WizardStepWrap>
                    );
                }
                return (
                    <WizardStepWrap>
                        <WizardStepTitle title="Partner entry" subtitle="Add your partner and confirm license requirements" />

                        {anySelectedRequiresLicense && hasLicense && (
                            <Card>
                                <CardHeader title="License Check" soft />
                                <CardBody>
                                    <div className="flex items-center gap-2.5">
                                        <div className="w-8 h-8 rounded-full bg-emerald-50 flex items-center justify-center shrink-0">
                                            <Check size={16} className="text-emerald-600" />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <p className="font-semibold text-slate-900 text-sm leading-tight">Your license is valid.</p>
                                            <p className="text-xs text-slate-600 font-normal leading-snug">You are eligible for this division.</p>
                                        </div>
                                        <span className="inline-flex shrink-0 text-[10px] font-medium px-2 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 whitespace-nowrap">
                                            {licenseInfo.label}
                                        </span>
                                    </div>
                                </CardBody>
                            </Card>
                        )}

                        {!isPayLater && anySelectedRequiresLicense && !hasLicense && (
                            <Card>
                                <CardHeader title="License Check" soft />
                                <CardBody className="space-y-2.5">
                                    <div className="flex items-center gap-2.5">
                                        <div className="w-8 h-8 rounded-full bg-orange-50 flex items-center justify-center shrink-0">
                                            <AlertCircle size={16} className="text-orange-500" />
                                        </div>
                                        <div className="min-w-0">
                                            <p className="font-semibold text-slate-900 text-sm leading-tight">A SAPA license is required.</p>
                                            <p className="text-xs text-slate-600 font-normal leading-snug">
                                                {licenseSalesOpen
                                                    ? 'Add a license to enter this division.'
                                                    : 'License sales are closed. You cannot enter this division until a license type is available.'}
                                            </p>
                                        </div>
                                    </div>
                                    {licenseSalesOpen && (
                                    <>
                                    <label className="flex items-center gap-2 text-xs cursor-pointer text-slate-900 font-normal">
                                        <input type="checkbox" checked={buyLicenseSelf} disabled={anySelectedRequiresLicense} onChange={(e) => setBuyLicenseSelf(e.target.checked)} className="w-3.5 h-3.5" style={{ accentColor: accent }} />
                                        Add a SAPA license to my entry
                                    </label>
                                    {buyLicenseSelf && (
                                        <div className="flex flex-col sm:flex-row gap-1.5">
                                            {[
                                                licenseTypes.includes('temporary') && ['temporary', 'Temporary', licenseFee('temporary')],
                                                licenseTypes.includes('full') && ['full', 'Annual', licenseFee('full')],
                                            ].filter(Boolean).map(([val, label, fee]) => (
                                                <button
                                                    key={val}
                                                    type="button"
                                                    onClick={() => setLicenseSelfChoice(val)}
                                                    className={`flex-1 rounded-lg border px-2.5 py-2 text-xs font-medium ${licenseSelfChoice === val ? 'border-transparent' : 'border-gray-200 text-slate-600'}`}
                                                    style={licenseSelfChoice === val ? { backgroundColor: accent, color: btnTextColor } : undefined}
                                                >
                                                    {label} · {fmtRWhole(fee)}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                    </>
                                    )}
                                </CardBody>
                            </Card>
                        )}

                        <Card allowOverflow>
                            <CardHeader title="Partner Entry" soft />
                            <CardBody className="space-y-2.5">
                                <div className="flex items-center justify-between gap-3">
                                    <p className="text-xs text-slate-600 font-normal">Entering with a partner?</p>
                                    <div className="flex gap-1.5 shrink-0">
                                        {[
                                            [false, 'No'],
                                            [true, 'Yes'],
                                        ].map(([val, label]) => (
                                            <button
                                                key={String(val)}
                                                type="button"
                                                onClick={() => {
                                                    setHasPartner(val);
                                                    if (!val) {
                                                        clearPartner();
                                                    }
                                                }}
                                                className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-colors ${hasPartner === val ? '' : 'bg-gray-100 text-slate-600'}`}
                                                style={hasPartner === val ? { backgroundColor: accent, color: btnTextColor } : undefined}
                                            >
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {hasPartner && (
                                    <>
                                        <div className="relative">
                                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
                                            <input
                                                value={partnerSearch.query}
                                                onChange={(e) => handlePartnerSearchInput(e.target.value)}
                                                placeholder="Search by partner name, email or 4M profile"
                                                className="w-full border border-gray-200 rounded-lg pl-9 pr-3 py-2 text-xs text-slate-900 bg-white placeholder:text-slate-500 font-normal"
                                            />
                                            {partnerSearch.hasSearched && partnerSearch.query.length >= 2 && (
                                                <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto">
                                                    {partnerSearch.results.length === 0 ? (
                                                        <PartnerProfileInvite
                                                            event={event}
                                                            inviterName={inviterDisplayName}
                                                            inviterEmail={userEmail}
                                                            searchName={partnerSearch.query}
                                                        />
                                                    ) : (
                                                        partnerSearch.results.map((p) => (
                                                            <PartnerSearchOption
                                                                key={p.id || p.email}
                                                                player={p}
                                                                onSelect={selectPartner}
                                                            />
                                                        ))
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {primaryPartner.partnerName && (
                                            <div className="border border-gray-200 rounded-xl p-3 relative">
                                                <button
                                                    type="button"
                                                    onClick={clearPartner}
                                                    className="absolute top-2 right-2 p-0.5 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-50"
                                                    aria-label="Remove partner"
                                                >
                                                    <X size={16} />
                                                </button>
                                                <div className="flex items-center gap-2.5 pr-6">
                                                    <div className="w-10 h-10 rounded-full bg-gray-100 overflow-hidden shrink-0 flex items-center justify-center">
                                                        {primaryPartner.partnerProfile?.image_url ? (
                                                            <img src={primaryPartner.partnerProfile.image_url} alt="" className="w-full h-full object-cover" />
                                                        ) : (
                                                            <User className="w-4 h-4 text-gray-400" />
                                                        )}
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                        <p className="font-semibold text-slate-900 text-sm leading-tight">{primaryPartner.partnerName}</p>
                                                        {primaryPartner.partnerEmail && (
                                                            <p className="text-[11px] text-slate-600 truncate font-normal">{primaryPartner.partnerEmail}</p>
                                                        )}
                                                    </div>
                                                    {primaryPartner.partnerId && (
                                                        <span
                                                            className={`inline-flex items-center gap-1 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium whitespace-nowrap ${partnerLicenseInfo.active
                                                                ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                                                                : showPartnerLicenseWarning
                                                                    ? 'bg-orange-50 border border-orange-100 text-orange-800'
                                                                    : 'bg-gray-50 border border-gray-200 text-slate-600'
                                                                }`}
                                                        >
                                                            {partnerLicenseInfo.active ? (
                                                                <Check size={11} className="text-emerald-600 shrink-0" />
                                                            ) : (
                                                                <AlertCircle size={11} className={`shrink-0 ${showPartnerLicenseWarning ? 'text-orange-500' : 'text-gray-400'}`} />
                                                            )}
                                                            {partnerLicenseInfo.label}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </>
                                )}
                            </CardBody>
                        </Card>

                        {hasPartner && primaryPartner.partnerName && showPartnerLicenseOptions && (
                            <Card>
                                <CardHeader title="Partner License Options" soft />
                                <CardBody className="space-y-2">
                                    <p className="text-[11px] text-slate-600 leading-snug font-normal">
                                        Your partner does not have an active SAPA license.
                                        You can add a license now or allow your partner to complete it later.
                                    </p>
                                    <div className="rounded-lg border border-gray-200 divide-y divide-gray-100 overflow-hidden">
                                        {[
                                            licenseTypes.includes('full') && ['annual', `Add annual SAPA license for partner — ${fmtRWhole(licenseFee('full', primaryPartner.partnerProfile?.id))}`],
                                            licenseTypes.includes('temporary') && ['temporary', `Add temporary SAPA license for partner — ${fmtRWhole(licenseFee('temporary', primaryPartner.partnerProfile?.id))}`],
                                            ['none', 'Do not add now — notify partner to complete later'],
                                        ].filter(Boolean).map(([val, label]) => (
                                            <label key={val} className="flex items-center gap-2 px-2.5 py-2 cursor-pointer hover:bg-gray-50 min-h-0">
                                                <input
                                                    type="radio"
                                                    name="partnerLicense"
                                                    checked={partnerLicenseOption === val}
                                                    onChange={() => setPartnerLicenseOption(val)}
                                                    className="w-3.5 h-3.5 shrink-0"
                                                    style={{ accentColor: accent }}
                                                />
                                                <span className="text-[11px] text-slate-900 font-normal leading-none whitespace-nowrap">{label}</span>
                                            </label>
                                        ))}
                                    </div>
                                </CardBody>
                            </Card>
                        )}
                    </WizardStepWrap>
                );

            case 4: {
                const sapaHighlightClass = theme?.accentBg || 'bg-[#CCFF00]/10 border-[#CCFF00]/20';

                return (
                    <WizardStepWrap>
                        <WizardStepTitle
                            title={usesManualEntryPayment ? 'Review & payment instructions' : 'Review & Pay'}
                            subtitle={isPartnerPayment
                                ? (partnerPaymentEntry?.partnerRegistrationId
                                    ? 'Review your partner’s entry fee before paying.'
                                    : 'This partner entry is no longer available for payment.')
                                : isWeeklyEvent
                                    ? 'Review the weeks you selected. Each week is a separate booking.'
                                    : usesManualEntryPayment
                                        ? `Submit your registration, then complete ${manualPaymentLabel}. Your entry remains pending until the organiser confirms payment.`
                                        : 'Please review your entries and fees below. Registration is only confirmed once payment is completed successfully.'}
                        />

                        {!isWeeklyEvent && !isPartnerPayment && (
                        <div className={`rounded-2xl border px-4 py-3 flex items-center justify-between ${sapaHighlightClass}`}>
                            <span className="text-xs text-slate-700 font-normal">Your current SAPA Points</span>
                            <span className="text-sm font-bold text-slate-900 tabular-nums">
                                {sapaPoints != null ? Number(sapaPoints).toLocaleString() : '—'}
                            </span>
                        </div>
                        )}

                        <Card className={sapaHighlightClass}>
                            <CardHeader title={isPartnerPayment ? 'Partner entry' : isWeeklyEvent ? 'Selected weeks' : 'Entries'} soft />
                            <CardBody className="space-y-0">
                                {reviewPaySummary.entries.map((entry) => (
                                    <div key={entry.id} className="py-3 border-b border-gray-100 last:border-b-0">
                                        <div className="flex items-start gap-3">
                                            <div className="flex shrink-0 -space-x-2 pt-0.5">
                                                <div
                                                    className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center ring-2 ring-white relative z-10"
                                                    style={profileImageUrl && !isPartnerPayment ? undefined : { backgroundColor: accent }}
                                                >
                                                    {profileImageUrl && !isPartnerPayment ? (
                                                        <img src={profileImageUrl} alt="" className="w-full h-full object-cover" />
                                                    ) : (
                                                        <User className="w-4 h-4" style={{ color: btnTextColor }} />
                                                    )}
                                                </div>
                                                {entry.partnerName && (
                                                    <div
                                                        className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center ring-2 ring-white bg-gray-100 relative z-0"
                                                        style={!entry.partnerImageUrl ? { backgroundColor: `${accent}40` } : undefined}
                                                    >
                                                        {entry.partnerImageUrl ? (
                                                            <img src={entry.partnerImageUrl} alt="" className="w-full h-full object-cover" />
                                                        ) : (
                                                            <User className="w-4 h-4 text-slate-600" />
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <p className="font-semibold text-slate-900 text-sm leading-snug truncate whitespace-nowrap">{entry.divisionName}</p>
                                                <p className="text-[11px] text-slate-600 mt-1 font-normal truncate whitespace-nowrap">
                                                    {entry.selfName}{entry.partnerName ? `, ${entry.partnerName}` : ''}
                                                </p>
                                            </div>
                                            <div className="shrink-0 flex flex-col items-end gap-1 self-center min-w-[5.5rem]">
                                                <span className={`inline-flex text-[10px] font-semibold px-2 py-0.5 rounded-md border whitespace-nowrap ${
                                                    entry.payTag === 'You Paying both Entries'
                                                        ? 'bg-red-50 border-red-200 text-red-700'
                                                        : entry.payTag === 'Partner Pays Their Entry'
                                                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                                            : 'bg-slate-50 border-slate-200 text-slate-700'
                                                }`}>
                                                    {entry.payTag}
                                                </span>
                                                <p className="font-semibold text-slate-900 text-sm tabular-nums leading-tight">{fmtR(entry.entryTotal)}</p>
                                                {entry.fee > 0 && entry.payerCount > 0 && (
                                                    <p className="text-[10px] text-slate-600 font-normal tabular-nums">
                                                        ({entry.payerCount} x {fmtRWhole(entry.fee)})
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                                <div className="flex justify-between items-center pt-3 mt-1 border-t border-dashed border-gray-200">
                                    <span className="text-xs font-semibold text-slate-900">Total entry fees</span>
                                    <span className="text-sm font-bold text-slate-900 tabular-nums">{fmtR(reviewPaySummary.entryFeesTotal)}</span>
                                </div>
                                {!usesManualEntryPayment && reviewPaySummary.entryManagementFee > 0 && (
                                    <div className="flex justify-between items-start gap-3 pt-2">
                                        <span className="text-xs text-slate-600 font-normal">
                                            {commerce.fee_label} ({formatPercent(commerce.event_fee_percent)}% of {fmtR(reviewPaySummary.entryFeesTotal)})
                                        </span>
                                        <span className="text-sm font-semibold text-slate-900 tabular-nums shrink-0">{fmtR(reviewPaySummary.entryManagementFee)}</span>
                                    </div>
                                )}
                            </CardBody>
                        </Card>

                        {eventPaymentMethod === 'eft' && (
                            <Card>
                                <CardHeader title="EFT payment details" subtitle="Use these details after submitting your registration." soft />
                                <CardBody className="space-y-2 text-xs">
                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                        <p className="text-slate-700"><span className="text-slate-500">Bank:</span> <strong className="text-slate-900">{event.payment_bank_name || 'Contact organiser'}</strong></p>
                                        <p className="text-slate-700"><span className="text-slate-500">Account:</span> <strong className="text-slate-900">{event.payment_account_name || '—'}</strong></p>
                                        <p className="text-slate-700"><span className="text-slate-500">Account number:</span> <strong className="text-slate-900">{event.payment_account_number || '—'}</strong></p>
                                        <p className="text-slate-700"><span className="text-slate-500">Branch code:</span> <strong className="text-slate-900">{event.payment_branch_code || '—'}</strong></p>
                                    </div>
                                    {event.payment_reference_note && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900"><strong>Reference:</strong> {event.payment_reference_note}</p>}
                                </CardBody>
                            </Card>
                        )}

                        {eventPaymentMethod === 'external' && (
                            <Card>
                                <CardHeader title="External payment" subtitle="Submit your registration, then pay using the organiser’s payment page." soft />
                                <CardBody>
                                    <a href={event.external_payment_url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white hover:bg-slate-800">
                                        Open payment page <ExternalLink size={16} />
                                    </a>
                                </CardBody>
                            </Card>
                        )}

                        {usesManualEntryPayment && reviewPaySummary.licenseLines.length > 0 && (
                            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900">
                                SAPA licence purchases cannot be included in an organiser’s {manualPaymentLabel}. Purchase the required licence from your profile before completing this registration.
                            </div>
                        )}

                        <PaymentPolicyOptions />

                        {!isPayLater && !usesManualEntryPayment && reviewPaySummary.licenseLines.length > 0 && (
                            <Card>
                                <CardHeader title="Licenses" soft />
                                <CardBody className="space-y-0">
                                    {!hasLicense && anySelectedRequiresLicense && (
                                        <div className="pb-3 mb-3 border-b border-gray-100">
                                            <p className="text-[11px] text-slate-600 font-normal mb-2">Your SAPA license</p>
                                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                                                {[
                                                    licenseTypes.includes('temporary') && ['temporary', `Temporary SAPA license (${fmtRWhole(licenseFee('temporary'))})`],
                                                    licenseTypes.includes('full') && ['full', `Annual SAPA license (${fmtRWhole(licenseFee('full'))})`],
                                                ].filter(Boolean).map(([val, label]) => (
                                                    <label key={val} className="flex items-center gap-2 text-xs text-slate-900 cursor-pointer font-normal whitespace-nowrap">
                                                        <input
                                                            type="radio"
                                                            name="self-license-choice"
                                                            checked={licenseSelfChoice === val}
                                                            onChange={() => {
                                                                setLicenseSelfChoice(val);
                                                                setBuyLicenseSelf(true);
                                                            }}
                                                            className="w-3.5 h-3.5 shrink-0"
                                                            style={{ accentColor: accent }}
                                                        />
                                                        {label}
                                                    </label>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    {reviewPaySummary.licenseLines.map((line, i) => (
                                        <div key={`${line.label}-${i}`} className="flex justify-between items-center py-2 text-xs">
                                            <span className="text-slate-700 font-normal">{line.label}</span>
                                            <span className="font-medium text-slate-900 tabular-nums">{fmtR(line.base)}</span>
                                        </div>
                                    ))}
                                    {reviewPaySummary.licensesFee > 0 && (
                                        <div className="flex justify-between items-start gap-3 py-2 text-xs">
                                            <span className="text-slate-600 font-normal">
                                                {commerce.fee_label} ({formatPercent(commerce.license_fee_percent)}% of {fmtR(reviewPaySummary.licensesBase)})
                                            </span>
                                            <span className="font-medium text-slate-900 tabular-nums shrink-0">{fmtR(reviewPaySummary.licensesFee)}</span>
                                        </div>
                                    )}
                                    <div className="flex justify-between items-center pt-3 mt-1 border-t border-dashed border-gray-200">
                                        <span className="text-xs font-medium text-slate-600">Subtotal</span>
                                        <span className="text-sm font-semibold text-slate-900 tabular-nums">{fmtR(reviewPaySummary.licensesSubtotal)}</span>
                                    </div>
                                </CardBody>
                            </Card>
                        )}

                        <Card className={`border-2 ${sapaHighlightClass}`} style={{ borderColor: accent }}>
                            <CardBody className="flex justify-between items-center py-4">
                                <span className="text-sm font-semibold text-slate-900">
                                    {allowPayLater && weeklyCheckoutIntent === 'reserve'
                                        ? 'Amount due later'
                                        : 'Total payable'}
                                </span>
                                <span className="text-xl font-bold text-slate-900 tabular-nums">{fmtR(usesManualEntryPayment ? reviewPaySummary.entryFeesTotal : reviewPaySummary.totalPayable)}</span>
                            </CardBody>
                        </Card>

                        {(needsSelfTshirt || partnersNeedingTshirt.length > 0) && (
                            <Card>
                                <CardHeader title="T-shirt size" soft />
                                <CardBody className="space-y-4">
                                    <p className="text-[11px] text-slate-600 font-normal leading-snug">
                                        This event gifts a T-shirt to entrants. Select the correct size chart for each player.
                                        {allowTshirtSponsorName && ' You can also add an optional sponsor name.'}
                                        {allowTshirtLogoUpload && ' Logo uploads are optional.'}
                                    </p>
                                    {needsSelfTshirt && (
                                        <div className="space-y-3">
                                            <div>
                                                <label className="block text-[11px] font-semibold text-slate-800 mb-1.5">
                                                    Your size ({selfTshirtChart})
                                                </label>
                                                <select
                                                    value={tshirtSize}
                                                    onChange={(e) => setTshirtSize(e.target.value)}
                                                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-offset-0"
                                                    style={{ accentColor: accent }}
                                                >
                                                    <option value="">Select size</option>
                                                    {(TSHIRT_SIZES[selfTshirtChart] || TSHIRT_SIZES.Men).map((size) => (
                                                        <option key={size} value={size}>{size}</option>
                                                    ))}
                                                </select>
                                            </div>
                                            {allowTshirtSponsorName && (
                                                <div>
                                                    <label className="block text-[11px] font-semibold text-slate-800 mb-1.5">
                                                        Sponsor name <span className="font-normal text-slate-500">(optional)</span>
                                                    </label>
                                                    <input
                                                        type="text"
                                                        value={tshirtSponsorName}
                                                        onChange={(e) => setTshirtSponsorName(e.target.value)}
                                                        placeholder="e.g. NOX"
                                                        maxLength={80}
                                                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-offset-0"
                                                    />
                                                </div>
                                            )}
                                            {allowTshirtLogoUpload && (
                                                <div>
                                                    <label className="block text-[11px] font-semibold text-slate-800 mb-1.5">
                                                        Logo <span className="font-normal text-slate-500">(optional)</span>
                                                    </label>
                                                    <div className="flex items-center gap-3">
                                                        <div className="w-14 h-14 rounded-xl border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center shrink-0">
                                                            {tshirtLogoUrl ? (
                                                                <img src={tshirtLogoUrl} alt="T-shirt logo" className="w-full h-full object-contain" />
                                                            ) : (
                                                                <ImageIcon className="w-5 h-5 text-slate-400" />
                                                            )}
                                                        </div>
                                                        <div className="flex-1 min-w-0 space-y-1.5">
                                                            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 cursor-pointer hover:bg-slate-50">
                                                                {tshirtLogoUploading ? (
                                                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                                ) : (
                                                                    <Upload className="w-3.5 h-3.5" />
                                                                )}
                                                                {tshirtLogoUploading ? 'Uploading…' : (tshirtLogoUrl ? 'Replace logo' : 'Upload logo')}
                                                                <input
                                                                    type="file"
                                                                    accept="image/*"
                                                                    className="hidden"
                                                                    disabled={tshirtLogoUploading}
                                                                    onChange={async (e) => {
                                                                        const file = e.target.files?.[0];
                                                                        e.target.value = '';
                                                                        if (!file) return;
                                                                        setTshirtLogoUploading(true);
                                                                        try {
                                                                            const url = await uploadTshirtLogo(file, {
                                                                                eventId: event.id,
                                                                                emailKey: userEmail || 'self',
                                                                            });
                                                                            setTshirtLogoUrl(url);
                                                                            toast.success('Logo uploaded');
                                                                        } catch (err) {
                                                                            toast.error(err.message || 'Logo upload failed');
                                                                        } finally {
                                                                            setTshirtLogoUploading(false);
                                                                        }
                                                                    }}
                                                                />
                                                            </label>
                                                            {tshirtLogoUrl && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setTshirtLogoUrl('')}
                                                                    className="block text-[11px] text-slate-500 underline hover:text-slate-800"
                                                                >
                                                                    Remove logo
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                    {partnersNeedingTshirt.map((partner) => {
                                        const key = String(partner.email).toLowerCase();
                                        const partnerLogo = partnerTshirtLogos[key] || '';
                                        const partnerUploading = !!partnerTshirtLogoUploading[key];
                                        return (
                                            <div key={key} className="space-y-3 pt-2 border-t border-slate-100">
                                                <div>
                                                    <label className="block text-[11px] font-semibold text-slate-800 mb-1.5">
                                                        {partner.name} ({partner.chart})
                                                    </label>
                                                    <select
                                                        value={partnerTshirtSizes[key] || ''}
                                                        onChange={(e) => setPartnerTshirtSizes((prev) => ({
                                                            ...prev,
                                                            [key]: e.target.value,
                                                        }))}
                                                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-offset-0"
                                                        style={{ accentColor: accent }}
                                                    >
                                                        <option value="">Select size</option>
                                                        {(TSHIRT_SIZES[partner.chart] || TSHIRT_SIZES.Men).map((size) => (
                                                            <option key={size} value={size}>{size}</option>
                                                        ))}
                                                    </select>
                                                </div>
                                                {allowTshirtSponsorName && (
                                                    <div>
                                                        <label className="block text-[11px] font-semibold text-slate-800 mb-1.5">
                                                            Sponsor name for {partner.name}{' '}
                                                            <span className="font-normal text-slate-500">(optional)</span>
                                                        </label>
                                                        <input
                                                            type="text"
                                                            value={partnerTshirtSponsors[key] || ''}
                                                            onChange={(e) => setPartnerTshirtSponsors((prev) => ({
                                                                ...prev,
                                                                [key]: e.target.value,
                                                            }))}
                                                            placeholder="e.g. NOX"
                                                            maxLength={80}
                                                            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-offset-0"
                                                        />
                                                    </div>
                                                )}
                                                {allowTshirtLogoUpload && (
                                                    <div>
                                                        <label className="block text-[11px] font-semibold text-slate-800 mb-1.5">
                                                            Logo for {partner.name}{' '}
                                                            <span className="font-normal text-slate-500">(optional)</span>
                                                        </label>
                                                        <div className="flex items-center gap-3">
                                                            <div className="w-14 h-14 rounded-xl border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center shrink-0">
                                                                {partnerLogo ? (
                                                                    <img src={partnerLogo} alt="" className="w-full h-full object-contain" />
                                                                ) : (
                                                                    <ImageIcon className="w-5 h-5 text-slate-400" />
                                                                )}
                                                            </div>
                                                            <div className="flex-1 min-w-0 space-y-1.5">
                                                                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 cursor-pointer hover:bg-slate-50">
                                                                    {partnerUploading ? (
                                                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                                    ) : (
                                                                        <Upload className="w-3.5 h-3.5" />
                                                                    )}
                                                                    {partnerUploading ? 'Uploading…' : (partnerLogo ? 'Replace logo' : 'Upload logo')}
                                                                    <input
                                                                        type="file"
                                                                        accept="image/*"
                                                                        className="hidden"
                                                                        disabled={partnerUploading}
                                                                        onChange={async (e) => {
                                                                            const file = e.target.files?.[0];
                                                                            e.target.value = '';
                                                                            if (!file) return;
                                                                            setPartnerTshirtLogoUploading((prev) => ({ ...prev, [key]: true }));
                                                                            try {
                                                                                const url = await uploadTshirtLogo(file, {
                                                                                    eventId: event.id,
                                                                                    emailKey: key,
                                                                                });
                                                                                setPartnerTshirtLogos((prev) => ({ ...prev, [key]: url }));
                                                                                toast.success(`Logo uploaded for ${partner.name}`);
                                                                            } catch (err) {
                                                                                toast.error(err.message || 'Logo upload failed');
                                                                            } finally {
                                                                                setPartnerTshirtLogoUploading((prev) => ({ ...prev, [key]: false }));
                                                                            }
                                                                        }}
                                                                    />
                                                                </label>
                                                                {partnerLogo && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setPartnerTshirtLogos((prev) => ({ ...prev, [key]: '' }))}
                                                                        className="block text-[11px] text-slate-500 underline hover:text-slate-800"
                                                                    >
                                                                        Remove logo
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </CardBody>
                            </Card>
                        )}

                        <div className="space-y-2.5 pt-1">
                            {[
                                [
                                    agreeRules,
                                    setAgreeRules,
                                    event?.rules_regs ? (
                                        <span>
                                            I agree to the{' '}
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    setShowRulesModal(true);
                                                }}
                                                className="font-bold underline hover:text-slate-900 focus:outline-none bg-transparent border-0 p-0 cursor-pointer text-slate-800"
                                            >
                                                tournament rules, code of conduct
                                            </button>
                                            , and terms & conditions.
                                        </span>
                                    ) : (
                                        'I agree to the tournament rules, code of conduct, and terms & conditions.'
                                    ),
                                ],
                                [agreeComplete, setAgreeComplete, isPartnerPayment
                                    ? 'I confirm that this payment covers my partner’s entry.'
                                    : requiresSapaAgreement
                                        ? 'I confirm that my registration is only complete once all required license and payment obligations are met.'
                                        : 'I confirm that my registration is only complete once payment obligations are met.'],
                                ...(requiresSapaAgreement
                                    ? [[agreeSapa, setAgreeSapa, 'This is a SAPA sanctioned event and I agree to all SAPA rules and regulations.']]
                                    : []),
                            ].map(([checked, setter, label], i) => (
                                <label key={i} className="flex items-start gap-2 cursor-pointer text-xs text-slate-600 font-normal leading-snug">
                                    <input type="checkbox" checked={checked} onChange={(e) => setter(e.target.checked)} className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ accentColor: accent }} />
                                    <span>{label}</span>
                                </label>
                            ))}
                        </div>
                    </WizardStepWrap>
                );
            }

            case 5: {
                const confirmSelfName = displayProfile?.name || profile?.name || 'You';
                const confirmEntries = isWeeklyEvent
                    ? selectedWeeks.map((week) => {
                        const openDiv = selectedDivisions[0];
                        const sel = openDiv ? selected[openDiv.id] : null;
                        const fee = Number(week.fee ?? resolveDivisionEntryFee(openDiv, event) ?? 0);
                        const userPaysPartner = !!(sel?.partnerName && sel?.payForPartner);
                        const partnerPaysSelf = !!(sel?.partnerName && !sel?.payForPartner);
                        const partnerUnpaid = partnerPaysSelf && fee > 0;
                        const namesLine = sel?.partnerName
                            ? `${confirmSelfName} + ${sel.partnerName}`
                            : confirmSelfName;
                        return {
                            id: week.id,
                            divisionName: formatWeeklyDateLabel(week.start_date, week.start_time),
                            namesLine,
                            partnerName: sel?.partnerName || null,
                            partnerImageUrl: sel?.partnerProfile?.image_url?.trim() || null,
                            hasPartner: !!sel?.partnerName,
                            payBadge: !sel?.partnerName || userPaysPartner ? 'You Pay' : 'Partner Pays',
                            payBadgeVariant: partnerPaysSelf ? 'partner' : 'you',
                            showPartnerReminder: partnerUnpaid,
                        };
                    })
                    : selectedDivisions.map((d) => {
                    const sel = selected[d.id];
                    const fee = resolveDivisionEntryFee(d, event);
                    const userPaysPartner = !!(sel?.partnerName && sel?.payForPartner);
                    const partnerPaysSelf = !!(sel?.partnerName && !sel?.payForPartner);
                    const partnerUnpaid = partnerPaysSelf && fee > 0 && !isPartnerDivisionPaid(d.id);
                    const namesLine = sel?.partnerName
                        ? `${confirmSelfName} + ${sel.partnerName}`
                        : confirmSelfName;
                    return {
                        id: d.id,
                        divisionName: d.name,
                        namesLine,
                        partnerName: sel?.partnerName || null,
                        partnerImageUrl: sel?.partnerProfile?.image_url?.trim() || null,
                        hasPartner: !!sel?.partnerName,
                        payBadge: !sel?.partnerName || userPaysPartner ? 'You Pay' : 'Partner Pays',
                        payBadgeVariant: partnerPaysSelf ? 'partner' : 'you',
                        showPartnerReminder: partnerUnpaid,
                    };
                });
                const paidAmount = confirmedPaidTotal ?? 0;
                const hasPaid = paidAmount > 0;
                const calendarOptions = [
                    {
                        label: 'Google Calendar',
                        fn: handleGoogleCalendar,
                        icon: (
                            <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 flex-shrink-0">
                                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
                                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.16v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.16C1.43 8.55 1 10.22 1 12s.43 3.45 1.16 4.93l3.68-2.84z" fill="#FBBC05" />
                                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.16 7.07l3.68 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
                            </svg>
                        ),
                    },
                    {
                        label: 'Apple Calendar',
                        fn: handleAppleCalendar,
                        icon: (
                            <svg viewBox="0 0 384 512" className="w-3.5 h-3.5 flex-shrink-0" fill="#64748B">
                                <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
                            </svg>
                        ),
                    },
                    {
                        label: 'Outlook / Other',
                        fn: handleOutlookCalendar,
                        icon: (
                            <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 flex-shrink-0 text-[#0078D4]" fill="currentColor">
                                <path d="M1 4.5l8.7-2.6v19.4L1 18.5V4.5z" />
                                <path d="M10.4 2.8h12v18.4h-12V2.8zM14 9c0-.9.7-1.6 1.6-1.6h.8c.9 0 1.6.7 1.6 1.6v6c0 .9-.7 1.6-1.6 1.6h-.8c-.9 0-1.6-.7-1.6-1.6V9z" />
                            </svg>
                        ),
                    },
                ];

                return (
                    <WizardStepWrap>
                        <div className="flex flex-col items-center text-center pt-2 pb-1">
                            <div className={`w-16 h-16 rounded-full flex items-center justify-center mb-4 ${usesManualEntryPayment || isPayLater ? 'bg-amber-500' : 'bg-emerald-500'}`}>
                                {usesManualEntryPayment || isPayLater ? <AlertCircle size={32} className="text-white" strokeWidth={2.5} /> : <Check size={32} className="text-white" strokeWidth={2.5} />}
                            </div>
                            <h2 className="text-lg font-bold text-slate-900 tracking-normal">
                                {isPartnerPayment ? 'Partner entry paid' : isPayLater ? 'Entry saved — awaiting payment' : usesManualEntryPayment ? 'Registration received — payment pending' : wizardMode === 'addPartner' ? 'Partner Added!' : 'Registration Confirmed!'}
                            </h2>
                            <p className="text-xs text-slate-600 mt-1.5 font-normal leading-snug max-w-sm">
                                {isPartnerPayment
                                    ? `${partnerPaymentEntry?.partnerName || 'Your partner'}’s entry fee has been paid.`
                                    : isPayLater
                                    ? 'Your unpaid entry is saved. Return to this entry to pay later.'
                                    : usesManualEntryPayment
                                    ? `Complete ${manualPaymentLabel}. The organiser will confirm your entry after verifying payment.`
                                    : wizardMode === 'addPartner'
                                    ? (hasPaid
                                        ? 'Your partner has been linked and payment was successful.'
                                        : confirmEntries.some((e) => e.showPartnerReminder)
                                            ? 'Your partner has been linked. Ask them to complete their payment.'
                                            : 'Your partner has been linked to your entry.')
                                    : (hasPaid
                                        ? 'Your registration and payment were successful. We can\'t wait to see you on court!'
                                        : 'Your registration was successful. We can\'t wait to see you on court!')}
                            </p>
                        </div>

                        {eventPaymentMethod === 'eft' && (
                            <Card>
                                <CardHeader title="Pay by EFT" soft />
                                <CardBody className="space-y-2 text-xs text-slate-700">
                                    <p><span className="text-slate-500">Bank:</span> <strong className="text-slate-900">{event.payment_bank_name || 'Contact organiser'}</strong></p>
                                    <p><span className="text-slate-500">Account:</span> <strong className="text-slate-900">{event.payment_account_name || '—'}</strong></p>
                                    <p><span className="text-slate-500">Account number:</span> <strong className="text-slate-900">{event.payment_account_number || '—'}</strong></p>
                                    <p><span className="text-slate-500">Branch code:</span> <strong className="text-slate-900">{event.payment_branch_code || '—'}</strong></p>
                                    {event.payment_reference_note && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900"><strong>Reference:</strong> {event.payment_reference_note}</p>}
                                </CardBody>
                            </Card>
                        )}
                        {eventPaymentMethod === 'external' && event.external_payment_url && (
                            <a href={event.external_payment_url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white hover:bg-slate-800">
                                Complete payment <ExternalLink size={16} />
                            </a>
                        )}

                        {!isPartnerPayment && (
                        <Card allowOverflow>
                            <CardHeader title="Your entries" soft />
                            <CardBody className="space-y-0">
                                {confirmEntries.map((entry) => (
                                    <div key={entry.id} className="py-3 border-b border-gray-100 last:border-b-0">
                                        <div className="flex items-start gap-3">
                                            <div className="flex shrink-0 -space-x-2 pt-0.5">
                                                <div
                                                    className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center ring-2 ring-white relative z-10"
                                                    style={profileImageUrl ? undefined : { backgroundColor: accent }}
                                                >
                                                    {profileImageUrl ? (
                                                        <img src={profileImageUrl} alt="" className="w-full h-full object-cover" />
                                                    ) : (
                                                        <User className="w-4 h-4" style={{ color: btnTextColor }} />
                                                    )}
                                                </div>
                                                {entry.hasPartner && (
                                                    <div
                                                        className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center ring-2 ring-white bg-gray-100 relative z-0"
                                                        style={!entry.partnerImageUrl ? { backgroundColor: `${accent}40` } : undefined}
                                                    >
                                                        {entry.partnerImageUrl ? (
                                                            <img src={entry.partnerImageUrl} alt="" className="w-full h-full object-cover" />
                                                        ) : (
                                                            <User className="w-4 h-4 text-slate-600" />
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                            <div className="flex-1 min-w-0 flex items-start justify-between gap-2">
                                                <div className="min-w-0 text-left">
                                                    <p className="font-semibold text-slate-900 text-sm leading-snug">{entry.divisionName}</p>
                                                    <p className="text-[11px] text-slate-600 mt-0.5 font-normal truncate">{entry.namesLine}</p>
                                                </div>
                                                <span className={`inline-flex shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-md border whitespace-nowrap ${
                                                    entry.payBadgeVariant === 'partner'
                                                        ? 'bg-orange-50 border-orange-200 text-orange-700'
                                                        : 'bg-red-50 border-red-200 text-red-700'
                                                }`}>
                                                    {entry.payBadge}
                                                </span>
                                            </div>
                                        </div>
                                        {entry.showPartnerReminder && entry.partnerName && (
                                            <div className="mt-2.5 w-full rounded-xl border border-orange-100 bg-orange-50 px-3 py-2.5 text-left">
                                                <p className="text-[11px] text-orange-900 font-normal leading-snug">
                                                    Reminder: please remind your partner ({entry.partnerName}) to complete their registration by paying their entry fee.
                                                </p>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </CardBody>
                        </Card>
                        )}

                        {hasPaid && (
                            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 flex items-center gap-3">
                                <div className="w-8 h-8 rounded-full bg-emerald-500 flex items-center justify-center shrink-0">
                                    <Check size={16} className="text-white" />
                                </div>
                                <div className="min-w-0 text-left">
                                    <p className="text-sm font-semibold text-emerald-800">Payment successful</p>
                                    <p className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">Total paid: {fmtR(paidAmount)}</p>
                                </div>
                            </div>
                        )}

                        <Card>
                            <CardHeader title="What's next" soft />
                            <CardBody className="space-y-3">
                                {[
                                    'A confirmation email has been sent to your email address.',
                                    'Draws will be published closer to the event.',
                                    'See you on court!',
                                ].map((line) => (
                                    <div key={line} className="flex items-start gap-2.5">
                                        <div className="w-5 h-5 rounded-full bg-emerald-500 flex items-center justify-center shrink-0 mt-0.5">
                                            <Check size={11} className="text-white" strokeWidth={3} />
                                        </div>
                                        <p className="text-xs text-slate-700 font-normal leading-snug text-left">{line}</p>
                                    </div>
                                ))}
                            </CardBody>
                        </Card>

                        <div className="relative">
                            <button
                                type="button"
                                onClick={() => setIsCalendarMenuOpen((open) => !open)}
                                className="w-full flex items-center justify-center gap-2 px-4 py-3.5 rounded-xl border border-gray-200 bg-white text-slate-900 hover:bg-gray-50 transition-colors shadow-sm"
                            >
                                <CalendarIcon className="w-4 h-4 shrink-0 text-slate-600" />
                                <span className="text-xs font-semibold tracking-normal">Add to Calendar</span>
                            </button>
                            <AnimatePresence>
                                {isCalendarMenuOpen && (
                                    <motion.div
                                        initial={{ opacity: 0, y: -8, scale: 0.95 }}
                                        animate={{ opacity: 1, y: 0, scale: 1 }}
                                        exit={{ opacity: 0, y: -8, scale: 0.95 }}
                                        className="absolute top-full mt-2 left-0 right-0 bg-white rounded-2xl shadow-xl border border-gray-200 overflow-hidden z-50"
                                    >
                                        {calendarOptions.map(({ label, icon, fn }) => (
                                            <button
                                                key={label}
                                                type="button"
                                                onClick={() => { fn(); setIsCalendarMenuOpen(false); }}
                                                className="w-full flex items-center gap-3 px-4 py-3 text-xs font-semibold text-slate-800 hover:bg-gray-50 transition-colors text-left border-b border-gray-100 last:border-0"
                                            >
                                                {icon}
                                                {label}
                                            </button>
                                        ))}
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>
                    </WizardStepWrap>
                );
            }

            default:
                return null;
        }
    };

    const stepCtaLabel = () => {
        if (wizardStep === 5) return isPartnerPayment || wizardMode === 'addPartner' ? 'Done' : 'Back to My Events';
        if (wizardMode === 'addPartner' && wizardStep === 2) return 'Continue to Review';
        if (wizardStep === 4) {
            if (processing) return 'Processing...';
            if (isPartnerPayment) return 'Pay with Paystack';
            if (checkoutPreparing && total > 0 && weeklyCheckoutIntent !== 'reserve') return 'Preparing payment...';
            if (usesManualEntryPayment && reviewPaySummary.entryFeesTotal > 0) return 'Register — payment pending';
            if (wizardMode === 'addPartner') {
                return total > 0 ? 'Pay & Add Partner' : 'Add Partner';
            }
            if (isPayLater) {
                return isWeeklyEvent ? 'Reserve weeks' : 'Register now, pay later';
            }
            return total > 0 ? 'Pay & Complete Registration' : 'Complete Registration';
        }
        if (wizardStep === 3) return isWeeklyEvent ? 'Continue to Review' : (usesManualEntryPayment ? 'Continue to payment instructions' : 'Continue to Payment');
        if (wizardStep === 2) return isWeeklyEvent ? 'Continue to Entry' : 'Continue to Review & Pay';
        return isWeeklyEvent ? 'Continue to Dates' : 'Continue to Division';
    };

    const handleWizardPrimaryAction = () => {
        if (wizardStep === 5) {
            finishRegistrationWizard();
            return;
        }
        if (wizardStep === 4) {
            if (isPartnerPayment) submitPartnerPayment();
            else handleRegister();
            return;
        }
        if (wizardMode === 'addPartner' && wizardStep === 2) {
            goNext();
        }
    };

    if (existingEntriesOnly && !hasAnyRegistration && !hasPendingPayment) return null;

    if (loading) {
        return (
            <div className="bg-white rounded-2xl border border-gray-100 p-6 flex items-center justify-center">
                <Loader2 className="animate-spin text-gray-400" />
            </div>
        );
    }

    if (divisions.length === 0 && !isWeeklyEvent) return null;

    return (
        <>
            {/* Overview card on event page */}
            <div className={`bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden ${highlightClassName}`}>
                <div
                    onClick={() => setDivisionsBlockOpen((open) => !open)}
                    className="flex items-center justify-between px-6 py-4 border-b border-gray-100 cursor-pointer hover:bg-gray-50/50 select-none transition-colors"
                >
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: `${accent}20` }}>
                            <Trophy className="w-4 h-4 text-[#0a0a0a]" />
                        </div>
                        <h2 className="text-sm font-semibold text-slate-900 tracking-normal">
                            {hasAnyRegistration
                                ? registrationEntries.length > 1
                                    ? `${allRegistrationsPaid ? 'Your registration is confirmed' : 'Awaiting payment'} (${registrationEntries.length} ${isWeeklyEvent ? 'entries' : 'divisions'})`
                                    : (allRegistrationsPaid ? 'Your registration is confirmed' : 'Awaiting payment')
                                : hasPendingPayment
                                    ? 'Complete Your Registration'
                                    : isWeeklyEvent
                                        ? 'Registration'
                                        : 'Divisions'}
                        </h2>
                    </div>
                    <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform duration-300 shrink-0 ${divisionsBlockOpen ? '' : '-rotate-90'}`} />
                </div>

                <AnimatePresence initial={false}>
                    {divisionsBlockOpen && (
                        <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: 'auto', opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.2 }}
                            className="overflow-hidden"
                        >
                            <div className="px-6 py-4">
                    {hasAnyRegistration || hasPendingPayment ? (
                        <>
                            {hasPendingPayment && (
                                <div className="flex items-start gap-2.5 mb-4 p-3 rounded-xl bg-amber-50/80 border border-amber-100">
                                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                                    <p className="text-xs text-amber-900 leading-relaxed">
                                        {!canPayPending && paymentsClosed
                                            ? 'Payments have closed. Contact the organiser about your outstanding entry fees.'
                                            : hasRegistrations
                                            ? 'You have an outstanding payment to complete your registration.'
                                            : 'Complete your payment to secure your spot.'}
                                    </p>
                                </div>
                            )}
                            {!hasPendingPayment && registrationEntries.some((e) => e.isPaid && e.hasPartner && !e.partnerPaid) && (
                                <div className="flex items-start gap-2.5 mb-4 p-3 rounded-xl bg-amber-50/80 border border-amber-100">
                                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                                    <p className="text-xs text-amber-900 leading-relaxed">
                                        Your partner’s payment is still pending. The team entry is confirmed once both players have paid.
                                    </p>
                                </div>
                            )}
                            {panelEntries.length > 0 && (
                                <p className="text-xs font-medium text-slate-500 mb-3">Your entries</p>
                            )}
                            {panelEntries.length > 0 && (
                            <div className="space-y-3 mb-5">
                                {panelEntries.map((entry) => {
                                    const reg = myRegs.find((r) => r.id === entry.id);
                                    const div = divisions.find((d) => d.id === entry.divisionId);
                                    const needsPay = reg && reg.payment_status !== 'paid' && resolveDivisionEntryFee(div, event) > 0;
                                    return (
                                        <ManualRegistrationEntryCard
                                            key={entry.id}
                                            entry={entry}
                                            playerName={profile?.name || displayProfile?.name || 'You'}
                                            playerAvatar={profile?.image_url || displayProfile?.image_url}
                                            partnerAvatar={entry.partnerName ? fourMPlayers[entry.partnerName.toLowerCase().trim()] : null}
                                            variant="panel"
                                            accent={accent}
                                            btnTextColor={btnTextColor}
                                            showActions={!!reg}
                                            hideDivision={isWeeklyEvent}
                                            onAddPartner={() => openAddPartnerWizard(reg)}
                                            onPay={needsPay && !hasPendingPayment ? openPayWizard : undefined}
                                            onPayForPartner={entry.partnerEntryFee === null ? undefined : () => openPartnerPayment(entry.id)}
                                            partnerPaymentDisabled={processing || commerceLoading}
                                            onWithdraw={reg && entry.canWithdraw ? () => { setWithdrawAll(false); setSwitchMode(false); setSwitchTargetDivId(''); setWithdrawTarget(reg); } : undefined}
                                            onSwitch={reg && entry.canWithdraw && !isWeeklyEvent ? () => { setWithdrawAll(false); setSwitchMode(true); setSwitchWholeTeam(false); setSwitchTargetDivId(''); setWithdrawTarget(reg); } : undefined}
                                            onRemovePartner={reg && entry.canWithdraw && entry.isBookingOwner ? () => setRemovePartnerTarget({ ...reg, partner_payment_status: entry.partnerPaid ? 'paid' : 'pending' }) : undefined}
                                            onReplacePartner={reg && entry.canReplacePartner ? () => setReplacePartnerTarget(reg) : undefined}
                                            withdrawLabel={entry.wasAddedByPartner && !entry.isPaid ? 'Decline' : 'Withdraw'}
                                        />
                                    );
                                })}
                            </div>
                            )}
                            {panelEntries.some((e) => e.canAddPartner) && (
                                <p className="text-xs text-slate-500 mb-4 -mt-2">You can add a partner to any solo entry at any time.</p>
                            )}
                            <div className="flex flex-col gap-2.5 pt-1">
                                {canPayPending && (
                                    <PrimaryBtn onClick={openPayWizard}>
                                        Pay Entry <CreditCard className="w-4 h-4" />
                                    </PrimaryBtn>
                                )}
                                {canPayPending && event.allow_payments_after_close !== false && registrationFullyClosed && (
                                    <p className="text-xs text-amber-700 text-center leading-relaxed">
                                        Registration has closed. You can still pay for your existing entries.
                                    </p>
                                )}
                                {canAddDivision && (
                                    <button
                                        type="button"
                                        onClick={openWizard}
                                        className={`w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-semibold transition-colors ${
                                            hasPendingPayment
                                                ? 'border border-gray-200 bg-white text-slate-700 hover:bg-gray-50'
                                                : 'text-white'
                                        }`}
                                        style={hasPendingPayment ? undefined : accentGradientStyle}
                                    >
                                        Add Division <ArrowRight className="w-4 h-4" />
                                    </button>
                                )}
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="flex items-center justify-between gap-4 mb-3">
                                <p className="text-xs font-medium text-slate-600">Available Divisions</p>
                                <p className="text-xs font-medium text-slate-600 shrink-0">Registration closes</p>
                            </div>
                            <div className="space-y-2 mb-4">
                                {divisions.map((d) => {
                                    const closed = isClosed(d, event);
                                    const closeDate = formatDivisionCloseDate(d);
                                    return (
                                        <div
                                            key={d.id}
                                            className={`rounded-xl border px-4 py-3 ${closed ? 'border-gray-100 bg-gray-50 opacity-60' : 'border-gray-100 bg-white'}`}
                                        >
                                            <div className="flex items-start gap-3 min-w-0">
                                                <Users className="w-4 h-4 text-gray-400 shrink-0 mt-0.5" />
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-start justify-between gap-3">
                                                        <p className="font-bold text-[#0a0a0a] text-sm leading-snug min-w-0">
                                                            {d.name}
                                                        </p>
                                                        <span
                                                            className={`text-[11px] font-semibold shrink-0 text-right leading-snug ${closed ? 'text-slate-500 uppercase tracking-wide' : (theme?.accentText || 'text-amber-600')}`}
                                                        >
                                                            {closed ? 'Closed' : closeDate || 'Open'}
                                                        </span>
                                                    </div>
                                                    <DivisionDetails division={d} event={event} />
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                            {canStartRegistration ? (
                                <PrimaryBtn onClick={openWizard}>
                                    Register <ArrowRight className="w-4 h-4" />
                                </PrimaryBtn>
                            ) : (
                                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-center">
                                    <p className="text-sm font-semibold text-slate-800">Registration closed</p>
                                    <p className="text-xs text-slate-500 mt-1 font-normal leading-snug">
                                        Entries are no longer being accepted for this event.
                                    </p>
                                </div>
                            )}
                        </>
                    )}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>

            {/* 5-step registration wizard */}
            <AnimatePresence>
                {showWizard && (!existingEntriesOnly || wizardMode !== 'register' || wizardStep === 5) && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 bg-[#F8FAFC] z-[1100] overflow-y-auto"
                    >
                        <div className="min-h-full flex flex-col">
                            {/* Wizard header */}
                            <div className="sticky top-0 z-10 bg-white border-b border-gray-100 px-4 py-4">
                                <div className="max-w-xl mx-auto flex items-center justify-between gap-4">
                                    <button type="button" onClick={closeWizard} className="p-2 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100">
                                        <X size={22} />
                                    </button>
                                    <p className="font-black text-[#0a0a0a] text-sm truncate flex-1 text-center">{event.event_name}</p>
                                    <div className="w-10" />
                                </div>
                                <div className="max-w-xl mx-auto mt-3">
                                    <ProgressBar step={wizardStep} theme={theme} steps={wizardSteps} />
                                </div>
                            </div>

                            {/* Step content */}
                            <div className="flex-1 px-4 py-4 pb-28">
                                <div className="max-w-xl mx-auto overflow-visible">
                                    <AnimatePresence mode="wait">
                                        <motion.div
                                            key={wizardStep}
                                            initial={{ opacity: 0, x: 16 }}
                                            animate={{ opacity: 1, x: 0 }}
                                            exit={{ opacity: 0, x: -16 }}
                                            transition={{ duration: 0.2 }}
                                            className="overflow-visible"
                                            style={{ overflow: 'visible' }}
                                        >
                                            {renderStep()}
                                        </motion.div>
                                    </AnimatePresence>
                                </div>
                            </div>

                            {/* Wizard footer */}
                            <div className="sticky bottom-0 bg-white border-t border-gray-100 px-4 py-3">
                                <div className="max-w-xl mx-auto flex flex-col gap-3">
                                    {wizardStep === 4 && (isPartnerPayment ? reviewPaySummary.totalPayable : total) > 0 && !usesManualEntryPayment && isInAppBrowser() && (
                                        <div className="bg-amber-50 border border-amber-200 p-3 rounded-xl text-amber-800 text-[11px] leading-snug">
                                            <span className="font-bold block mb-1">Apple Pay unavailable in this browser</span>
                                            Open this page in <span className="font-bold">Safari</span> (tap the menu and choose &quot;Open in Browser&quot;) to use Apple Pay.
                                        </div>
                                    )}
                                    <div className="flex gap-3">
                                    {wizardStep > 1 && wizardStep < 5 && (
                                        <button
                                            type="button"
                                            onClick={goBack}
                                            disabled={processing}
                                            className="px-5 py-3.5 rounded-xl border border-gray-200 font-bold text-sm text-gray-600 flex items-center gap-1 hover:bg-gray-50"
                                        >
                                            <ChevronLeft size={16} /> Back
                                        </button>
                                    )}
                                    <div className="flex-1">
                                        <PrimaryBtn
                                            onClick={wizardStep === 4 || wizardStep === 5 ? handleWizardPrimaryAction : (wizardMode === 'addPartner' && wizardStep === 2 ? goNext : goNext)}
                                            disabled={processing || checkoutPreparing
                                                || (wizardStep === 1 && (!userEmail || (!isWeeklyEvent && hasRankedinAccount === null)))
                                                || (wizardStep === 4 && (!agreeRules || !agreeComplete || (requiresSapaAgreement && !agreeSapa)
                                                    || (isPartnerPayment && (commerceLoading || !partnerPaymentEntry?.partnerRegistrationId))))}
                                        >
                                            {processing && wizardStep === 4 ? <Loader2 className="animate-spin w-5 h-5" /> : (
                                                <>
                                                    {stepCtaLabel()}
                                                    {wizardStep > 1 && wizardStep < 4 && <ChevronRight size={16} />}
                                                </>
                                            )}
                                        </PrimaryBtn>
                                    </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Withdraw confirmation */}
            {replacePartnerTarget && (
                <ReplacePartnerDialog owner={replacePartnerTarget} onClose={() => setReplacePartnerTarget(null)}
                    onReplaced={() => { loadMyRegs(); loadDivisionRegs(); refreshReplacements(); }} />
            )}
            <AnimatePresence>
                {withdrawTarget && (
                    <div className="fixed inset-0 z-[1200] flex items-center justify-center p-4">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                            onClick={() => !withdrawing && setWithdrawTarget(null)}
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 12 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 12 }}
                            className="relative w-full max-w-md bg-white rounded-2xl border border-gray-100 shadow-xl overflow-hidden"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="px-6 py-5 border-b border-gray-50 flex items-start gap-3">
                                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${switchMode ? 'bg-violet-50' : 'bg-red-50'}`}>
                                    {switchMode
                                        ? <ArrowRightLeft className="w-5 h-5 text-violet-700" />
                                        : <AlertCircle className="w-5 h-5 text-red-600" />}
                                </div>
                                <div className="min-w-0">
                                    <h3 className="text-base font-semibold text-slate-900">
                                        {switchMode
                                            ? `Switch from ${withdrawTarget.division}`
                                            : isWeeklyEvent
                                            ? 'Withdraw from this event?'
                                            : `Withdraw from ${withdrawTarget.division}?`}
                                    </h3>
                                    <p className="text-xs text-slate-600 mt-1 font-normal leading-snug">
                                        {(() => {
                                            if (switchMode) {
                                                return 'Choose a new division, then decide whether to move only your entry or your whole team.';
                                            }
                                            const selfEm = normEmail(userEmail);
                                            const addedBy = normEmail(withdrawTarget.registered_by);
                                            const wasAdded = addedBy && addedBy !== selfEm;
                                            const addedByName = withdrawTarget._payerName || withdrawTarget.partner_name || 'your partner';
                                            if (wasAdded) {
                                                return isWeeklyEvent
                                                    ? `${addedByName} added you to this event. Withdrawing removes your entry only — they stay registered and can partner with someone else.`
                                                    : `${addedByName} added you to this division. Withdrawing removes your entry only — they stay registered and can partner with someone else.`;
                                            }
                                            if (withdrawTarget.partner_name) {
                                                return `Your partner ${withdrawTarget.partner_name} will be notified. Their entry will remain active — only your registration will be withdrawn.`;
                                            }
                                            return isWeeklyEvent
                                                ? 'This removes your entry. If you paid, a refund will be initiated to your original payment method.'
                                                : 'This will remove your entry from the event.';
                                        })()}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => !withdrawing && setWithdrawTarget(null)}
                                    className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-gray-100 shrink-0"
                                    disabled={withdrawing}
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            {!switchMode && (() => {
                                const wdDiv = divisions.find((d) => d.id === withdrawTarget.division_id || d.name === withdrawTarget.division);
                                const wdFee = isWeeklyEvent
                                    ? Number(event?.entry_fee ?? resolveDivisionEntryFee(wdDiv, event) ?? 0)
                                    : resolveDivisionEntryFee(wdDiv, event);
                                const wdPaid = withdrawTarget.payment_status === 'paid';
                                if (wdPaid && wdFee > 0) {
                                    return (
                                        <div className="mx-6 mt-4 px-3 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-normal leading-snug">
                                            Your entry fee of {fmtRWhole(wdFee)} will be refunded to your original payment method (3–10 business days).
                                            {!isWeeklyEvent && ' Any temporary SAPA license bought in the same checkout is refunded too; annual licenses are non-refundable.'}
                                        </div>
                                    );
                                }
                                return (
                                    <div className="mx-6 mt-4 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 font-normal leading-snug">
                                        No refund applicable — this entry was not paid.
                                    </div>
                                );
                            })()}

                            {!isWeeklyEvent && !switchMode && panelEntries.length >= 2 && (
                                <label className="mx-6 mt-3 flex items-start gap-2.5 px-3 py-2.5 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50">
                                    <input
                                        type="checkbox"
                                        checked={withdrawAll}
                                        onChange={(e) => setWithdrawAll(e.target.checked)}
                                        className="mt-0.5 accent-red-600"
                                        disabled={withdrawing}
                                    />
                                    <span className="text-xs text-slate-700 font-normal leading-snug">
                                        <span className="font-semibold text-slate-900">Withdraw from all {panelEntries.length} divisions.</span> Each paid entry is refunded to its original payer.
                                    </span>
                                </label>
                            )}

                            {!isWeeklyEvent && switchEligibleDivisions.length > 0 && !withdrawAll && (
                                <div className="mx-6 mt-3">
                                    {!switchMode && (
                                        <button
                                            type="button"
                                            onClick={() => { setSwitchMode(true); setSwitchWholeTeam(false); setSwitchTargetDivId(''); setSwitchQuote(null); }}
                                            disabled={switching || withdrawing}
                                            className="text-xs font-semibold text-violet-700 hover:underline disabled:opacity-50"
                                        >
                                            Switch to another division instead →
                                        </button>
                                    )}
                                    {switchMode && (() => {
                                        const cur = divisions.find((d) => d.id === withdrawTarget.division_id || d.name === withdrawTarget.division);
                                        const oldFee = resolveDivisionEntryFee(cur, event);
                                        const tgt = divisions.find((d) => d.id === switchTargetDivId);
                                        const reviewed = !switchWholeTeam && tgt && switchQuote?.selection === `${withdrawTarget.id}:${tgt.id}` ? switchQuote : null;
                                        const newFee = reviewed?.newFee ?? resolveDivisionEntryFee(tgt, event);
                                        const delta = reviewed?.delta ?? (tgt ? Math.round((newFee - oldFee) * 100) / 100 : 0);
                                        return (
                                            <div className="mt-2 space-y-2">
                                                {switchPartnerRegistration && (
                                                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Who should move divisions">
                                                        <button
                                                            type="button"
                                                            onClick={() => setSwitchWholeTeam(false)}
                                                            disabled={switching}
                                                            className={`rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${!switchWholeTeam ? 'border-violet-500 bg-violet-50 text-violet-800' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                                                        >
                                                            Just me
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setSwitchWholeTeam(true)}
                                                            disabled={switching}
                                                            className={`rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${switchWholeTeam ? 'border-violet-500 bg-violet-50 text-violet-800' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                                                        >
                                                            Whole team
                                                        </button>
                                                    </div>
                                                )}
                                                <select
                                                    value={switchTargetDivId}
                                                    onChange={(e) => { setSwitchTargetDivId(e.target.value); setSwitchQuote(null); }}
                                                    disabled={switching}
                                                    className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm text-slate-900 bg-white outline-none focus:border-emerald-400"
                                                >
                                                    <option value="">Choose a division…</option>
                                                    {switchEligibleDivisions.map((d) => (
                                                        <option key={d.id} value={d.id}>
                                                            {d.name} — {fmtRWhole(resolveDivisionEntryFee(d, event))}
                                                        </option>
                                                    ))}
                                                </select>
                                                {tgt && (
                                                    <p className="text-xs text-slate-600 px-1 leading-snug">
                                                        {switchWholeTeam && delta > 0
                                                            ? `The team will move to ${tgt.name}. Paid entries will be marked payment pending where the higher fee is owed.`
                                                            : withdrawTarget.payment_status !== 'paid'
                                                                ? `Your entry will remain payment pending at the ${fmtRWhole(newFee)} entry fee.`
                                                            : delta > 0
                                                            ? `You'll pay an extra ${fmtRWhole(delta)} to switch to ${tgt.name}.`
                                                            : delta < 0
                                                                ? `${fmtRWhole(Math.abs(delta))} difference will be refunded to your original payment method.`
                                                                : 'Same entry fee — no extra charge, your payment moves with you.'}
                                                    </p>
                                                )}
                                            </div>
                                        );
                                    })()}
                                </div>
                            )}

                            <div className="px-6 py-5 flex gap-3">
                                <button
                                    type="button"
                                    onClick={() => { setWithdrawTarget(null); setSwitchMode(false); setSwitchWholeTeam(false); setSwitchTargetDivId(''); }}
                                    disabled={withdrawing || switching}
                                    className="flex-1 py-3 rounded-xl border border-gray-200 text-sm font-semibold text-slate-700 hover:bg-gray-50 disabled:opacity-50"
                                >
                                    Cancel
                                </button>
                                {switchMode ? (
                                    <button
                                        type="button"
                                        onClick={confirmSwitch}
                                        disabled={switching || !switchTargetDivId}
                                        className="flex-1 py-3 rounded-xl text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 flex items-center justify-center gap-2"
                                    >
                                        {switching ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                                        {switching ? 'Switching…' : 'Switch division'}
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={confirmWithdraw}
                                        disabled={withdrawing}
                                        className="flex-1 py-3 rounded-xl text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 flex items-center justify-center gap-2"
                                    >
                                        {withdrawing ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                                        {withdrawing ? 'Withdrawing…' : (withdrawAll ? 'Withdraw all' : 'Withdraw')}
                                    </button>
                                )}
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Partner pays acknowledgement */}
            <AnimatePresence>
                {showPartnerPayAck && (
                    <div className="fixed inset-0 z-[1200] flex items-center justify-center p-4">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                            onClick={() => setShowPartnerPayAck(false)}
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 12 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 12 }}
                            className="relative w-full max-w-md bg-white rounded-2xl border border-gray-100 shadow-xl overflow-hidden"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="px-6 py-5 border-b border-gray-50 flex items-start gap-3">
                                <div className="w-10 h-10 rounded-xl bg-amber-50 flex items-center justify-center shrink-0">
                                    <AlertCircle className="w-5 h-5 text-amber-600" />
                                </div>
                                <div className="min-w-0 flex-1">
                                    <h3 className="text-base font-semibold text-slate-900">
                                        Partner Payment Required
                                    </h3>
                                    <p className="text-xs text-slate-600 mt-2 font-normal leading-relaxed">
                                        It is your responsibility to ensure that your partner completes payment before registration closes. Your team entry will only be confirmed once both players have paid in full.
                                    </p>
                                    <p className="text-xs text-slate-600 mt-2 font-normal leading-relaxed">
                                        If either player has not paid by the registration deadline, neither player will be included in the draw.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setShowPartnerPayAck(false)}
                                    className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-gray-100 shrink-0"
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            <div className="px-6 py-4">
                                <label className="flex items-start gap-3 cursor-pointer select-none">
                                    <input
                                        type="checkbox"
                                        checked={partnerPayAckChecked}
                                        onChange={(e) => setPartnerPayAckChecked(e.target.checked)}
                                        className="mt-0.5 w-4 h-4 shrink-0 rounded border-gray-300"
                                        style={{ accentColor: accent }}
                                    />
                                    <span className="text-sm text-slate-800 font-medium leading-snug">
                                        I understand and accept responsibility for ensuring that my partner pays.
                                    </span>
                                </label>
                            </div>

                            <div className="px-6 py-5 flex gap-3 border-t border-gray-50">
                                <button
                                    type="button"
                                    onClick={() => setShowPartnerPayAck(false)}
                                    className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold text-slate-700 bg-gray-100 hover:bg-gray-200 transition-colors"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={confirmPartnerPayAck}
                                    disabled={!partnerPayAckChecked}
                                    className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
                                    style={accentGradientStyle}
                                >
                                    Continue
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Remove partner confirmation */}
            <AnimatePresence>
                {removePartnerTarget && (
                    <div className="fixed inset-0 z-[1200] flex items-center justify-center p-4">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                            onClick={() => !removingPartner && setRemovePartnerTarget(null)}
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 12 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 12 }}
                            role="dialog" aria-modal="true" aria-label="Remove partner"
                            className="relative w-full max-w-md bg-white rounded-2xl border border-gray-100 shadow-xl overflow-hidden"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="px-6 py-5 border-b border-gray-50 flex items-start gap-3">
                                <div className="w-10 h-10 rounded-xl bg-red-50 flex items-center justify-center shrink-0">
                                    <AlertCircle className="w-5 h-5 text-red-600" />
                                </div>
                                <div className="min-w-0">
                                    <h3 className="text-base font-semibold text-slate-900">
                                        {removePartnerTarget.partner_payment_status === 'paid' ? `Remove ${removePartnerTarget.partner_name || 'your partner'}?` : 'Cancel pending partner entry?'}
                                    </h3>
                                    <p className="text-xs text-slate-600 mt-1 font-normal leading-snug">
                                        {removePartnerTarget.partner_payment_status === 'paid'
                                            ? `${removePartnerTarget.partner_name || 'Your partner'}'s entry will be withdrawn and, if it was paid, refunded automatically to whoever paid for it. Your entry and payment stay active.`
                                            : `${removePartnerTarget.partner_name || 'Your partner'}'s pending entry will be removed. Your entry and payment stay active.`}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => !removingPartner && setRemovePartnerTarget(null)}
                                    className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-gray-100 shrink-0"
                                    disabled={removingPartner}
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            <div className="px-6 py-5 flex gap-3">
                                <button
                                    type="button"
                                    onClick={() => setRemovePartnerTarget(null)}
                                    disabled={removingPartner}
                                    className="flex-1 py-3 rounded-xl border border-gray-200 text-sm font-semibold text-slate-700 hover:bg-gray-50 disabled:opacity-50"
                                >
                                    Keep partner
                                </button>
                                <button
                                    type="button"
                                    onClick={removePartner}
                                    disabled={removingPartner}
                                    className="flex-1 py-3 rounded-xl text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 flex items-center justify-center gap-2"
                                >
                                    {removingPartner ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                                    {removingPartner ? 'Removing…' : removePartnerTarget.partner_payment_status === 'paid' ? 'Remove partner' : 'Cancel pending entry'}
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Rules and Regulations Modal */}
            <AnimatePresence>
                {showRulesModal && (
                    <div className="fixed inset-0 z-[1200] flex items-center justify-center p-4">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                            onClick={() => setShowRulesModal(false)}
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 12 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 12 }}
                            className="relative w-full max-w-xl bg-white rounded-2xl border border-gray-100 shadow-xl overflow-hidden flex flex-col max-h-[80vh]"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Header */}
                            <div className="px-6 py-5 border-b border-gray-50 flex items-center justify-between shrink-0">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-xl bg-slate-50 flex items-center justify-center shrink-0">
                                        <Trophy className="w-5 h-5 text-slate-600" />
                                    </div>
                                    <div>
                                        <h3 className="text-base font-semibold text-slate-900">
                                            Rules & Regulations
                                        </h3>
                                        <p className="text-xs text-slate-600 font-normal leading-snug">
                                            {event?.event_name}
                                        </p>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setShowRulesModal(false)}
                                    className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-gray-100 shrink-0"
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            {/* Content */}
                            <div className="px-6 py-5 overflow-y-auto text-sm text-slate-700 font-normal space-y-4 prose prose-slate max-w-none">
                                {event?.rules_regs ? (
                                    <div dangerouslySetInnerHTML={{ __html: sanitizeHtml(event.rules_regs) }} />
                                ) : (
                                    <p className="text-slate-600 italic">No rules and regulations specified for this event.</p>
                                )}
                            </div>

                            {/* Footer */}
                            <div className="px-6 py-4 bg-slate-50 border-t border-gray-100 flex justify-end shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setShowRulesModal(false)}
                                    className="px-5 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors"
                                >
                                    Close
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>
        </>
    );
};

export default ManualEventRegistration;
