import { useTableSort } from './admin-preview/useTableSort.jsx';
import { reviewQueue } from './admin-preview/adminReviewData.js';
import { calendarCreationHost } from './admin-preview/calendarEditing.js';
import { usePlayerWorkspace } from './admin-preview/playerWorkspaces';
import { PlayerWorkspaceBanner } from './admin-preview/PlayerAdminControls';
import SearchableDropdown from "../components/SearchableDropdown";
import EventDetailsDialog from "./admin-preview/EventEditingDialog.jsx";
import EventCancellationDialog from "./admin-preview/EventCancellationDialog.jsx";
import { verifyEventCancellationAccess } from "./admin-preview/eventCancellation.js";
import EventPairDialog from "./admin-preview/EventPairDialog.jsx";
import HostDirectoryInviteDialog from './admin-preview/HostDirectoryInviteDialog.jsx';
import { hostDirectoryInviteDivision, readHostDirectoryInvite } from './admin-preview/hostDirectoryInvite.js';
import EventTeamManagementDialog from "./admin-preview/EventTeamManagementDialog.jsx";
import EventCompletionControl from "./admin-preview/EventCompletionControl.jsx";
import { eligibleRegistrationTeamPartners, findRegistrationTeammate, isExactMovePair } from "./admin-preview/registrationTeamManagement.js";
import { useSapaStatus } from './admin-preview/SapaReview.jsx';
import { loadManagedEventCompletions, managedEventStage } from "./admin-preview/eventManagementCompletion.js";
import { verifyEventOperationAccess } from "./admin-preview/eventOperationAccess.js";
import { canOpenHostTournamentEditor } from './admin-preview/organisationHostEvents.js';
import EventRankedinDialog from "./admin-preview/EventRankedinDialog.jsx";
import NativeDrawOperationsDialog from './admin-preview/NativeDrawOperationsDialog.jsx';
import { canReadAssignedNativeDraw, canReadPublishedNativeDraw, canScoreNativeDraw, readAssignedDrawScoringAccess } from './admin-preview/nativeDrawOperations.js';
import EventDrawWorkspace, { currentDrawForDivision } from './admin-preview/EventDrawWorkspace.jsx';
import { canRequestDrawPublication, createPublicationRequest } from './admin-preview/drawPublication.js';
import NativeTeamLeagueWorkspace from './admin-preview/NativeTeamLeagueWorkspace.jsx';
import NativeClubLeagueWorkspace from './admin-preview/NativeClubLeagueWorkspace.jsx';
import NativeClubLeagueFees from './admin-preview/NativeClubLeagueFees.jsx';
import { canOfferClubLeague, discoverAdminLeague } from './admin-preview/nativeClubLeague.js';
import NativeLeagueCancellationDialog from './admin-preview/NativeLeagueCancellationDialog.jsx';
import { isNativeLeagueCancellationEvent, reviewNativeLeagueCancellation } from './admin-preview/nativeLeagueCancellation.js';
import { isAvailableSolo } from "../utils/pairEventEntries.js";
import EventRemovalDialog, { HostEntryWithdrawalDialog } from "./admin-preview/EventRemovalDialog.jsx";
import EventMoveDialog, { HostDivisionMoveDialog } from "./admin-preview/EventMoveDialog.jsx";
import { hostDivisionMoveOptions, isHostDivisionMoveEvent } from './admin-preview/hostDivisionMove.js';
import { addTournamentEntryAction, isTournamentEntryOpen, manageTournamentEntryAction } from './admin-preview/hostTournamentEntries.js';
import EventTeamDivisions, { EventTeamGroupStatus } from './admin-preview/EventTeamDivisions.jsx';
import { useTeamGroupChecklist } from './admin-preview/useTeamGroupChecklist.js';
import { groupTeamDivisions, registrationRanking, currentDivisionLabel, nativeTeamSeedDivisions,
  nativeTeamSeeding, nativeTeamSeedSummary, readNativeTeamSeeds } from './admin-preview/teamDivisions.js';
import { resolveRegistrationDivision, registrationsShareDivision, registrationMatchesDivision } from '../utils/registrationDivision.js';
import { saveEventEntry } from './admin-preview/saveEventEntry';
import EventEntryForm, { EventEntryPaymentLinks } from './admin-preview/EventEntryForm.jsx';
import EventReplacementDialog from './admin-preview/EventReplacementDialog.jsx';
import RegistrationProfileNameDialog from './admin-preview/RegistrationProfileNameDialog.jsx';
import { canAlignRegistrationProfile } from './admin-preview/registrationProfileName.js';
import EventRehearsal, { EventRehearsalWorkspace } from './admin-preview/EventRehearsal.jsx';
import EventGroupDrawDialog from './admin-preview/EventGroupDrawDialog.jsx';
import { registrationPaymentLink } from '../utils/provisionalEntry.js';
import { isDummyEventPlayerEmail } from '../utils/dummyEventPlayer.js';
import { calculateEventSettlement } from '../utils/eventSettlement.admin.js';
import { findFinancePayment } from '../utils/eventFinanceReconciliation.admin.js';
import { safeCsvCell } from './admin-preview/registrationExports.js';
import EventPaymentDialog from './admin-preview/EventPaymentDialog.jsx';
import HostEntryPaymentDialog from './admin-preview/HostEntryPaymentDialog.jsx';
import { canRecordHostEntryPayment, hostEntryDivision, hostPaymentChangeFor, hostWithdrawalDivision } from './admin-preview/hostEntryPayments.js';
import RecordLoading from './admin-preview/RecordLoading.jsx';
import { useAdminFeedNotifications } from '../hooks/useAdminFeedNotifications.admin.js';
import AdminTour, { RecordTour } from './admin-preview/AdminTour.jsx';
import { CreateEventMenu, ReviewNotifications } from './admin-preview/ReviewNavigationDialogs.jsx';
import EventActivityLog from './admin-preview/EventActivityLog.jsx';
import { loadEventActivity } from './admin-preview/reviewAuditData.js';
import React, { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion as Motion, useIsPresent, useReducedMotion } from 'framer-motion';
import {
  AlertCircle, ArrowLeft, ArrowRight, Banknote, Bell, Building2, CalendarDays,
  Check, CheckCircle2, ChevronDown, ChevronRight, CircleDollarSign, Clock3,
  Command, CreditCard, Download, ExternalLink, FileText, GalleryVerticalEnd,
  LayoutDashboard, LoaderCircle, LockKeyhole, LogOut, Mail, MapPin, Menu, MessageSquare, PanelLeftClose, PanelLeftOpen,
  MoreHorizontal, Network, Plus, Radio, RefreshCw, Search, Settings2, ShieldCheck,
  Trophy, UserPlus, FileSpreadsheet, Shuffle, Trash2, Link2,
  Users, WalletCards, X, Zap, Info, RotateCcw, KeyRound,
} from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { supabase, isSupabaseConfigured } from '../supabaseClient';
import { useAdminPermissions } from '../hooks/useAdminPermissions';
import { readDashboardNetwork } from './admin-preview/operationsDashboard.js';
import useDashboardRead from './admin-preview/useDashboardRead.js';
import useVisibleRefresh from '../hooks/useVisibleRefresh';
import { adminPublicEventUrl } from '../utils/adminPublicLinks.js';
import { LEGACY_ADMIN_PATH } from '../utils/adminRoutes.js';
import { helpTicketFromSearch } from '../utils/helpLinks.js';
import { EventInbox, EventMessagingTabCount, EventTabCount } from './admin-preview/EventInbox.jsx';
import { eventContext } from './admin-preview/communicationEvent.js';
import { canOpenPlayerPage, canOpenPreviewEventRecord, canOpenReviewPage, canReadHelpEvents, canReadPreviewEvents, canRequestAssignedDrawScoring, restrictPreviewEvents, previewScopes } from './admin-preview/access';
import {
  getRegistrationEntryFeePaid,
  isExplicitAdminMarkedPayment, isLicensePaymentRow, hasBlockingProcessedRefund, normalizePaymentMetadata,
  isPaystackPaymentMethod, registrationCountsAsPaid,
  registrationIsCompedEntry, resolveRegistrationPaymentMethod, resolveRegistrationPayer,
} from '../utils/paymentRegistrationMatch.admin.js';
import { canCorrectManualPayment } from '../utils/manualPaymentCorrection.admin.js';
import { resolveRegistrationLicenseCategory } from '../utils/registrationLicense';
import { buildPlayersByEmailMap } from '../utils/playerLookup';
import { readEventProfiles } from './admin-preview/eventSnapshots';
import { hydrateEventLicenses } from './admin-preview/eventLicenseData.js';
import EventPlayerAvatar from './admin-preview/EventPlayerAvatar';
import QuickEventAwards from './admin-preview/QuickEventAwards.jsx';
import EventIncomeStatement from './admin-preview/EventIncomeStatement.jsx';
import { ledgerRegistrations, sessionIdentity } from './admin-preview/eventLedger';
import './AdminPreview.css';
import './admin-preview/TeamDetails.css';
import './admin-preview/AdminMobile.css';
import { useAdminMobile } from './admin-preview/useAdminMobile.js';
import { tierTone } from './admin-preview/calendarData';
import SapaLifecycle from './admin-preview/SapaLifecycle.jsx';
import EventManagerDashboard from './admin-preview/EventManagerDashboard';
import { normaliseDashboardPayment as normalizePayment, readDashboardEvents } from './admin-preview/operationsDashboard.js';
import { clearEventManagerCache, createEventManagerCache, readRecent, remember } from './admin-preview/eventManagerCache.js';
import { readAll } from './admin-preview/playersData';
import { findDirectoryPlayers } from './admin-preview/commandSearch.js';
import { activeEventEntries, loadRegistrationShortcuts } from './admin-preview/eventManagerData';
import AdminLogin from '../components/admin/AdminLogin';
import { payoutScope } from './admin-preview/payoutOperations.js';
import { eventTournamentWorkspaces } from './admin-preview/tournament/utils/tournament/permissions.js';
import { eventRankedinId } from './admin-preview/rankedinSync.js';
import EventRecordState from './admin-preview/EventRecordState.jsx';
import EventAttentionList from './admin-preview/EventAttentionList.jsx';
import { isSoloTeam } from './admin-preview/soloEntries.js';
import { canReadCoaches } from './admin-preview/coachesData.js';

const OperationsDashboard = lazy(() => import('./admin-preview/OperationsDashboard.jsx'));
const AccountSecurityWorkspace = lazy(() => import('./admin-preview/AccountSecurityWorkspace.jsx'));
const CalendarWorkspace = lazy(() => import('./admin-preview/CalendarWorkspace'));
const EmailBroadcastWorkspace = lazy(() => import('./admin-preview/EmailBroadcastWorkspace.jsx'));
const EventParticipantsWorkspace = lazy(() => import('./admin-preview/EventParticipantsWorkspace.jsx'));
const HelpRequestsWorkspace = lazy(() => import('./admin-preview/HelpRequestsWorkspace.jsx'));
const LicensesWorkspace = lazy(() => import('./admin-preview/LicensesWorkspace.jsx'));
const MessagingWorkspace = lazy(() => import('./admin-preview/MessagingWorkspace.jsx'));
const OrganisationsWorkspace = lazy(() => import('./admin-preview/OrganisationsWorkspace.jsx'));
const OrganisationHostEventEditor = lazy(() => import('./admin-preview/OrganisationHostEventEditor.jsx'));
const PlayersWorkspace = lazy(() => import('./admin-preview/PlayersWorkspace'));
const PushBroadcastWorkspace = lazy(() => import('./admin-preview/PushBroadcastWorkspace.jsx'));
const RegistrationsWorkspace = lazy(() => import('./admin-preview/RegistrationsWorkspace.jsx'));
const ReviewAuditWorkspace = lazy(() => import('./admin-preview/ReviewAuditWorkspace.jsx'));
const ReviewIntegrationsWorkspace = lazy(() => import('./admin-preview/ReviewIntegrationsWorkspace.jsx'));
const ReviewSettingsWorkspace = lazy(() => import('./admin-preview/ReviewSettingsWorkspace.jsx'));
const ReviewBlogWorkspace = lazy(() => import('./admin-preview/ReviewBlogWorkspace.jsx'));
const GalleryWorkspace = lazy(() => import('./admin-preview/GalleryWorkspace.jsx'));
const ClubsWorkspace = lazy(() => import('./admin-preview/ClubsWorkspace.jsx'));
const CoachesWorkspace = lazy(() => import('./admin-preview/CoachesWorkspace.jsx'));
const FederationsWorkspace = lazy(() => import('./admin-preview/FederationsWorkspace.jsx'));
const FinanceOverview = lazy(() => import('./admin-preview/FinanceOverview.jsx'));
const PaymentsWorkspace = lazy(() => import('./admin-preview/PaymentsWorkspace.jsx'));
const PayoutsWorkspace = lazy(() => import('./admin-preview/PayoutsWorkspace.jsx'));
const AccessWorkspace = lazy(() => import('./admin-preview/AccessWorkspace'));
const TournamentAdminWorkspace = lazy(() => import('./admin-preview/TournamentAdminWorkspace.jsx'));

const PREVIEW_EVENT = {
  id: 'preview-cape-town-open', event_name: 'Cape Town Open', city: 'Cape Town',
  venue: 'Atlantic Padel Club', start_date: '2026-09-18', end_date: '2026-09-20',
  is_visible: true, organisation_id: 'preview-org', registration_closes_at: '2026-09-14',
  entry_fee: 750, capacity: 96,
};

const PREVIEW_EVENTS = [
  PREVIEW_EVENT,
  { id: 'preview-joburg-cup', event_name: 'Johannesburg Padel Cup', city: 'Johannesburg', venue: 'Morningside Arena', start_date: '2026-09-26', end_date: '2026-09-28', is_visible: true, entry_fee: 650, capacity: 128 },
  { id: 'preview-garden-route', event_name: 'Garden Route Masters', city: 'George', venue: 'Outeniqua Padel', start_date: '2026-10-04', end_date: '2026-10-05', is_visible: false, entry_fee: 700, capacity: 64 },
  { id: 'preview-winelands', event_name: 'Winelands Social', city: 'Stellenbosch', venue: 'Winelands Padel', start_date: '2026-10-11', end_date: '2026-10-11', is_visible: true, entry_fee: 420, capacity: 48 },
];

const PREVIEW_REGISTRATIONS = [
  { id: 'REG-1298', event_id: PREVIEW_EVENT.id, name: 'Aisha Daniels', email: 'aisha@example.com', partner_name: 'Sarah Adams', division: 'Women’s open', payment_status: 'failed', status: 'reserved', created_at: '2026-09-03T06:14:00Z', amount: 1500, player_id: 'player-aisha' },
  { id: 'REG-1297', event_id: PREVIEW_EVENT.id, name: 'Liam Jacobs', email: 'liam@example.com', partner_name: 'Ethan Ross', division: 'Men’s open', payment_status: 'paid', status: 'approved', created_at: '2026-09-03T05:42:00Z', amount: 1500, player_id: 'player-liam' },
  { id: 'REG-1296', event_id: PREVIEW_EVENT.id, name: 'Zoe Naidoo', email: 'zoe@example.com', partner_name: 'Mia Botha', division: 'Women’s 40+', payment_status: 'paid', status: 'needs_review', created_at: '2026-09-02T14:20:00Z', amount: 1500, player_id: 'player-zoe' },
  { id: 'REG-1295', event_id: PREVIEW_EVENT.id, name: 'Noah Williams', email: 'noah@example.com', partner_name: '', division: 'Men’s open', payment_status: 'pending', status: 'incomplete', created_at: '2026-09-02T10:05:00Z', amount: 750, player_id: 'player-noah' },
  { id: 'REG-1294', event_id: PREVIEW_EVENT.id, name: 'Kian Petersen', email: 'kian@example.com', partner_name: 'Musa Nkosi', division: 'Men’s 40+', payment_status: 'paid', status: 'approved', created_at: '2026-09-01T15:12:00Z', amount: 1500, player_id: 'player-kian' },
  { id: 'REG-1293', event_id: PREVIEW_EVENT.id, name: 'Amara Molefe', email: 'amara@example.com', partner_name: 'Leila Khan', division: 'Women’s open', payment_status: 'pending', status: 'needs_review', created_at: '2026-09-01T09:34:00Z', amount: 1500, player_id: 'player-amara' },
];
const EMPTY_RELATED = { payments: [], divisions: [], activity: [], draws: [], refunds: [] };
const RECORD_WORKSPACE_PAGES = ['messaging', 'help', 'security', 'settings', 'blog', 'audit-log', 'integrations', 'players', 'calendar', 'coaches', 'clubs', 'organisations', 'federations', 'reports', 'payments', 'payouts', 'team-access', 'gallery', 'email', 'push', 'licenses', 'tournaments'];
const REFRESH_WORKSPACE_PAGES = RECORD_WORKSPACE_PAGES;
const workspacePreferenceKey = userId => '4m-admin-preview-workspace:' + userId;

function readWorkspacePreference(userId) {
  if (!userId) return null;
  try {
    return sessionStorage.getItem(workspacePreferenceKey(userId));
  } catch {
    return null;
  }
}

const WORKSPACES = [
  { id: 'network', label: 'Network', icon: Network, caption: 'People and places', items: [
    { label: 'Players', icon: Users, page: 'players' },
    { label: 'Federations', icon: Network, page: 'federations' },
    { label: 'Organisations', icon: Building2, page: 'organisations' },
    { label: 'Clubs', icon: MapPin, page: 'clubs' },
    { label: 'Coaches', icon: UserPlus, page: 'coaches' },
  ] },
  { id: 'operate', label: 'Operate', icon: Zap, caption: 'Run events', items: [
    { label: 'Dashboard', icon: LayoutDashboard, page: 'home' },
    { label: 'Calendar', icon: CalendarDays, page: 'calendar' },
    { label: 'Event manager', icon: Trophy, page: 'events', activePages: ['events', 'event'] },
    { label: 'Tournament Manager', icon: Trophy, page: 'tournaments' },
    { label: 'Registrations', icon: FileText, page: 'registrations', activePages: ['registrations', 'payment', 'player'] },
    { label: 'Messaging', icon: MessageSquare, page: 'messaging' },
    { label: 'Help requests', icon: Bell, page: 'help' },
  ] },
  { id: 'money', label: 'Money', icon: WalletCards, caption: 'Payments and reporting', items: [
    { label: 'Payments', icon: CreditCard, page: 'payments' },
    { label: 'Licences', icon: ShieldCheck, page: 'licenses' },
    { label: 'Payouts', icon: Banknote, page: 'payouts' },
    { label: 'Finance reports', icon: FileSpreadsheet, page: 'reports' },
  ] },
  { id: 'publish', label: 'Publish', icon: GalleryVerticalEnd, caption: 'Audience and content', items: [
    { label: 'Gallery', icon: GalleryVerticalEnd, page: 'gallery' },
    { label: 'Email broadcast', icon: Mail, page: 'email' },
    { label: 'Push broadcasts', icon: Bell, page: 'push' },
    { label: 'Blog', icon: FileText, page: 'blog' },
  ] },
  { id: 'system', label: 'System', icon: Settings2, caption: 'Access and configuration', items: [
    { label: 'Access & permissions', icon: ShieldCheck, page: 'team-access' },
    { label: 'Integrations', icon: Link2, page: 'integrations' },
    { label: 'Settings', icon: Settings2, page: 'settings' },
    { label: 'Audit log', icon: Clock3, page: 'audit-log' },
    { label: 'Account security', icon: KeyRound, page: 'security' },
  ] },
];

const formatMoney = (value) => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 }).format(Number(value || 0));
const formatDate = (value, options = {}) => value ? new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', ...options }).format(new Date(`${value}`.slice(0, 10) + 'T12:00:00')) : 'Date to confirm';
const eventName = (event) => String(event?.event_name || event?.title || 'Untitled event').trim();
const personName = (row) => row?.full_name || row?.name || row?.player_name || row?.email?.split('@')[0] || 'Unnamed player';
const entryContactLabel = (email, fallback = '') => isDummyEventPlayerEmail(email) ? 'Dummy player' : email || fallback;
const registrationDivision = (row) => row?.division || row?.division_name || row?.category || 'Open division';
const displayValue = (value, fallback = '') => {
  if (value == null || value === '') return fallback;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => displayValue(item)).filter(Boolean).join(', ') || fallback;
  if (typeof value === 'object') {
    const preferred = [
      value.player_name && `Player: ${displayValue(value.player_name)}`,
      value.division && `Division: ${displayValue(value.division)}`,
      value.player_email && `Email: ${displayValue(value.player_email)}`,
      value.message && displayValue(value.message),
      value.description && displayValue(value.description),
    ].filter(Boolean);
    if (preferred.length) return preferred.join(' · ');
    return Object.entries(value).map(([key, item]) => `${key.replaceAll('_', ' ')}: ${displayValue(item)}`).join(' · ') || fallback;
  }
  return fallback;
};
const registrationEligibility = (row) => {
  const license = String(row?._licenseCategory || '').toLowerCase();
  if (license === 'full') return { label: 'Full licence', tone: 'positive' };
  if (license === 'temp') return { label: 'Temporary licence', tone: 'info' };
  if (license === 'none') return { label: 'No licence', tone: 'danger' };
  return { label: 'Not available', tone: 'neutral' };
};

const eventPhase = (event) => {
  const today = new Date();
  const start = event?.start_date ? new Date(`${String(event.start_date).slice(0, 10)}T00:00:00`) : null;
  const end = event?.end_date ? new Date(`${String(event.end_date).slice(0, 10)}T23:59:59`) : start;
  if (end && end < today) return { label: 'Completed', tone: 'neutral', stage: 'close' };
  if (start && start <= today && (!end || end >= today)) return { label: 'Live', tone: 'positive', stage: 'run' };
  return { label: event?.is_visible ? 'Scheduled' : 'Draft', tone: event?.is_visible ? 'positive' : 'neutral', stage: 'plan' };
};
const readinessFor = (event, regs = []) => {
  const eventRegs = regs.filter((row) => String(row.event_id) === String(event.id));
  if (!event.is_visible) return { label: 'Draft', tone: 'neutral' };
  if (eventPhase(event).stage === 'close') {
    if (eventRegs.some((row) => normalizePayment(row) === 'failed')) return { label: 'Closed with issues', tone: 'danger' };
    return { label: 'Completed', tone: 'neutral' };
  }
  if (eventRegs.some((row) => normalizePayment(row) === 'failed')) return { label: 'Needs attention', tone: 'danger' };
  if (eventRegs.length === 0) return { label: 'Ready to open', tone: 'warning' };
  return { label: 'On track', tone: 'positive' };
};

const EVENT_RELATIONS = 'organisations:organisation_id(id,name,slug), clubs:club_id(id,name,short_name,slug)';
const EVENT_INDEX_FIELDS = [
  'id,event_name,slug,venue,city,organiser_name,organisation_id,club_id,start_date,end_date,registration_closes_at',
  'sapa_status,sanction_status,rejection_notes,sapa_review_key,sapa_rules_status,sapa_entries_reviewed_at,cancellation_refund_status,is_manual,is_quick_event,finance_managed,is_weekly,series_id,rankedin_id,rankedin_url,event_status,cancelled_at',
  EVENT_RELATIONS,
].join(',');

const unavailableEvent = 'This event is not available in your admin scope.';
const EMPTY_PREVIEW_DATA = { events: [], registrations: [], players: [], ...EMPTY_RELATED, loading: true, error: null };

function usePreviewData(session, permissions, forceFixture, focusEventId, scope, mode, eventManagerCache) {
  const identity = sessionIdentity(session);
  const request = useRef(null);
  const accessKey = `${identity}|${JSON.stringify(permissions)}|${scope?.id}|${focusEventId}|${forceFixture}|${mode}`;
  const eventListCache = mode === 'events' && !focusEventId && !forceFixture && identity && canReadPreviewEvents(permissions, scope)
    ? eventManagerCache : null;
  const [state, setState] = useState(null);
  const cachedEvents = readRecent(eventListCache?.index);
  const pendingState = cachedEvents
    ? { ...EMPTY_PREVIEW_DATA, events: cachedEvents, loading: false, refreshingEvents: true }
    : EMPTY_PREVIEW_DATA;
  const load = useCallback(async () => {
    request.current?.abort();
    if (!identity || !permissions) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const publish = next => { if (!signal.aborted) setState({ ...next, accessKey, eventListCache }); };
    if (forceFixture) {
      publish({ events: PREVIEW_EVENTS, registrations: PREVIEW_REGISTRATIONS, players: [], ...EMPTY_RELATED, loading: false, error: null, source: 'preview' });
      return;
    }
    const cached = readRecent(eventListCache?.index);
    publish(cached ? { ...EMPTY_PREVIEW_DATA, events: cached, loading: false, refreshingEvents: true } : EMPTY_PREVIEW_DATA);
    try {
      if (!canReadPreviewEvents(permissions, scope)) throw new Error('Event Manager access is required.');
      if (!isSupabaseConfigured()) throw new Error('Supabase is not configured for this local preview.');
      if (mode === 'home') {
        const events = await readDashboardEvents(supabase, permissions, scope, signal);
        publish({ ...EMPTY_PREVIEW_DATA, events, loading: false, source: 'live' });
        return;
      }
      const eventFields = mode === 'events' ? EVENT_INDEX_FIELDS : `*, ${EVENT_RELATIONS}`;
      const events = await readAll(() => {
        let query = supabase.from('calendar').select(eventFields).order('id');
        if (focusEventId) query = query.eq('id', focusEventId);
        return restrictPreviewEvents(query, permissions, scope);
      }, signal);
      signal.throwIfAborted();
      if (eventListCache) {
        const currentIds = new Set(events.map(event => Number(event.id)));
        for (const id of eventListCache.summaries.keys()) {
          if (!currentIds.has(id)) eventListCache.summaries.delete(id);
        }
        eventListCache.index = remember(events);
        publish({ ...EMPTY_PREVIEW_DATA, events, loading: false, source: 'live' });
        return;
      }
      if (focusEventId && !events?.length) throw new Error(unavailableEvent);
      const eventIds = (events || []).map((event) => event.id);
      // Imported and host-draw workspaces load their own exact-event records.
      const readCommandCentre = mode === 'event' && Boolean(focusEventId) && Boolean(events[0]?.is_manual);
      const readDetails = Boolean(focusEventId) && (readCommandCentre || mode === 'payment');
      const readEntries = readCommandCentre || mode === 'payment';
      const canReadFinance = readDetails && permissions.role === 'super_admin';
      const readRegistrations = async () => {
        const rows = [];
        for (let offset = 0; offset < eventIds.length; offset += 50) {
          const ids = eventIds.slice(offset, offset + 50);
          rows.push(...await readAll(() => supabase.from('event_registrations').select('*').in('event_id', ids).order('id'), signal));
        }
        return rows;
      };
      const readRefunds = async payments => {
        const rows = [];
        for (let offset = 0; offset < payments.length; offset += 50) {
          const ids = payments.slice(offset, offset + 50).map(payment => payment.id);
          rows.push(...await readAll(() => supabase.from('payment_refunds').select('*').in('payment_id', ids).order('id'), signal));
        }
        return rows;
      };
      const paymentsRequest = canReadFinance ? readAll(() => supabase.from('payments').select('*').eq('event_id', focusEventId).order('id'), signal) : Promise.resolve([]);
      const registrationsRequest = readEntries ? readRegistrations() : Promise.resolve([]);
      const playersRequest = registrationsRequest.then(registrations => {
        if (!focusEventId) return [];
        const emails = [...new Set(registrations.flatMap(row => [row.email, row.partner_email]).filter(email => email && !isDummyEventPlayerEmail(email)))];
        return emails.length ? readEventProfiles(supabase, emails, signal).then(players => hydrateEventLicenses(supabase, players, focusEventId, signal)) : [];
      });
      const [registrations, payments, divisions, activity, draws, refunds, players] = await Promise.all([
        registrationsRequest,
        paymentsRequest,
        readDetails ? readAll(() => supabase.from('tournament_divisions').select('*').eq('event_id', focusEventId).order('id'), signal) : [],
        readDetails ? loadEventActivity(supabase, focusEventId, canReadFinance && scope?.id === 'all') : [],
        readDetails ? readAll(() => supabase.from('draws').select('id, event_id, division_id, draw_kind, format, status, generated_at, public_announcement, native_seed_edition:scoring_rules->native_seed_edition, tournament_divisions(name)').eq('event_id', focusEventId).order('id'), signal) : [],
        paymentsRequest.then(readRefunds),
        playersRequest,
      ]);
      const playerByEmail = buildPlayersByEmailMap(players);
      const enrichedRegistrations = registrations.map((registration) => {
        const player = playerByEmail.get(String(registration.email || '').toLowerCase().trim()) || null;
        return {
          ...registration,
          _player: player,
          _partnerPlayer: playerByEmail.get(String(registration.partner_email || '').toLowerCase().trim()) || null,
          _licenseCategory: registration.email
            ? resolveRegistrationLicenseCategory(registration.email, registration.event_id, player, payments)
            : null,
        };
      });
      publish({ events: events || [], registrations: enrichedRegistrations, players, payments, divisions, activity, draws, refunds, loading: false, error: null, source: 'live' });
    } catch (error) {
      if (signal.aborted) return;
      controller.abort();
      if (eventListCache) clearEventManagerCache(eventListCache);
      console.warn('Admin data load failed:', error);
      setState({ ...EMPTY_PREVIEW_DATA, loading: false, error: error.message, source: 'error', accessKey, eventListCache });
    }
  }, [identity, permissions, forceFixture, focusEventId, scope, accessKey, mode, eventListCache]);
  useEffect(() => { load(); return () => request.current?.abort(); }, [load]);
  const reload = useCallback(() => {
    clearEventManagerCache(eventManagerCache);
    return load();
  }, [eventManagerCache, load]);
  const current = state?.accessKey === accessKey && state.eventListCache === eventListCache ? state : pendingState;
  return { ...current, reload };
}

const ScreenReaderStatus = ({ children }) => <div className="ap-sr-status" role="status" aria-live="polite">{children}</div>;

function Status({ tone = 'neutral', children }) {
  return <span className={`ap-status ap-status--${tone}`}>{children}</span>;
}

function PreviewTag() {
  return <span className="ap-preview-tag" title="Connected actions can save live records. Each module identifies actions that remain previews."><LockKeyhole size={12} aria-hidden="true" /> Live Admin</span>;
}

function LoginGate({ onSession }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!isSupabaseConfigured()) {
      setError('Local Supabase configuration is missing. Restart the preview server after adding .env.local.');
      return;
    }
    setBusy(true); setError('');
    try {
      const { data, error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (authError) setError(authError.message); else onSession(data.session);
    } catch {
      setError('The sign-in service could not be reached. Check your connection and try again.');
    } finally { setBusy(false); }
  };
  return <AdminLogin preview email={email} password={password} onEmail={event => setEmail(event.target.value)} onPassword={event => setPassword(event.target.value)} onSubmit={submit} busy={busy} error={error} />;
}

// Use the review screens' filters. Counts never need applicant records.
const pendingCount = table => supabase.from(table).select('id', { count: 'exact', head: true });
const reviewQueues = {
  organisations: () => [pendingCount('organisations').eq('status', 'pending')],
  clubs: () => [pendingCount('clubs').in('status', ['in_review', 'pending']),
    pendingCount('club_claim_requests').eq('status', 'pending')],
  calendar: () => [pendingCount('calendar').eq('sanction_status', 'pending').not('organisation_id', 'is', null)
    .or('event_status.is.null,event_status.neq.cancelled').is('cancelled_at', null)],
  coaches: () => [pendingCount('coach_applications').eq('status', 'pending')],
};

function PendingReviewBadge({ queue, descriptionId, refreshRevision, visibleRefresh, total }) {
  const [count, setCount] = useState(null);
  const [reviewed, setReviewed] = useState(0);
  useEffect(() => {
    if (total != null || queue !== 'calendar') return;
    const refresh = () => setReviewed(current => current + 1);
    window.addEventListener('organisation-event-reviewed', refresh);
    return () => window.removeEventListener('organisation-event-reviewed', refresh);
  }, [queue, total]);
  useEffect(() => {
    if (total != null || document.hidden || !Object.hasOwn(reviewQueues, queue)) return;
    const controller = new AbortController();
    // Coalesce focus and visibility changes and let the active page load first.
    const timer = setTimeout(async () => {
      if (document.hidden) return;
      try {
        const results = await Promise.all(reviewQueues[queue]().map(query => query.abortSignal(controller.signal)));
        if (controller.signal.aborted) return;
        // A partial total would understate the club queue.
        const valid = results.every(row => !row.error && Number.isSafeInteger(row.count) && row.count >= 0);
        const total = valid ? results.reduce((sum, row) => sum + row.count, 0) : 0;
        setCount(total || null);
      } catch {
        if (!controller.signal.aborted) setCount(null);
      }
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [queue, refreshRevision, visibleRefresh, reviewed, total]);
  return <ReviewCount queue={queue} descriptionId={descriptionId} count={total ?? count} />;
}

function ReviewCount({ queue, count, descriptionId }) {
  const noun = ({ approval: 'approval', calendar: 'event approval', federations: 'sanction request', help: 'help request',
    organisations: 'organisation review', payouts: 'payout request' })[queue] || 'application';
  const detail = queue === 'clubs' ? (count === 1 ? 'club application or claim' : 'club applications and claims')
    : count === 1 ? noun : noun + 's';
  const label = count ? count.toLocaleString('en-ZA') + ' pending ' + detail : '';
  return <>
    <span id={descriptionId} className="ap-visually-hidden">{label}</span>
    {count > 0 && <span className="ap-nav-badge ap-status ap-status--warning" aria-hidden="true" title={label}>{count.toLocaleString('en-ZA')}</span>}
  </>;
}

function SidebarGroup({ group, active, children }) {
  const { label, icon: Icon, caption } = group;
  const [expanded, setExpanded] = useState(true);
  const destinationsId = useId();
  return <section className={`ap-nav-group ${active ? 'is-active' : ''}`}>
    <button type="button" className="ap-workspace-heading" title={label} aria-label={label}
      aria-expanded={expanded} aria-controls={destinationsId} onClick={() => setExpanded(value => !value)}>
      <Icon size={16} aria-hidden="true" />
      <span><b>{label}</b><small>{caption}</small></span>
      <ChevronDown className="ap-workspace-chevron" size={16} aria-hidden="true" />
    </button>
    <div className="ap-nav-destinations" id={destinationsId}>{children}</div>
  </section>;
}

function Sidebar({ navToggle, activeWorkspace, workspaces, page, go, open, setOpen, session, actingPlayer, currentAdminUrl,
  canCountCoachApplications, canCountPlatformReviews, coachCountRevision, reviewRevision, counts, network }) {
  const navigate = useNavigate();
  const badgeId = useId();
  const desktop = !useAdminMobile();
  const closeButton = useRef(null);
  useEffect(() => {
    if (!open) return;
    if (desktop) {
      setOpen(false);
      return;
    }
    const trigger = document.querySelector('.ap-mobile-menu');
    closeButton.current?.focus();
    return () => trigger?.focus({ preventScroll: true });
  }, [desktop, open, setOpen]);
  const visible = desktop || open;
  const [reviewRefresh] = useVisibleRefresh(visible && canCountPlatformReviews && !counts);
  const [coachRefresh] = useVisibleRefresh(visible && canCountCoachApplications && !counts, 30_000);
  const accountId = actingPlayer ? null : session?.user?.id;
  const accountEmail = session?.user?.email || '';
  const [accountProfile, setAccountProfile] = useState(null);
  const [failedPhoto, setFailedPhoto] = useState(null);
  useEffect(() => {
    if (!accountId || !accountEmail) return;
    const controller = new AbortController();
    const emailFilter = accountEmail.trim().replace(/[\\%_]/g, '\\$&');
    supabase.from('players').select('name,image_url').ilike('email', emailFilter).maybeSingle().abortSignal(controller.signal)
      .then(({ data, error }) => {
        if (!controller.signal.aborted) setAccountProfile({ accountId, email: accountEmail, profile: error ? null : data });
      }).catch(() => { /* The account remains usable with its initials fallback. */ });
    return () => controller.abort();
  }, [accountId, accountEmail]);
  const profile = actingPlayer || (accountProfile?.accountId === accountId && accountProfile?.email === accountEmail ? accountProfile.profile : null);
  const accountName = profile?.name || (actingPlayer ? 'Player #' + actingPlayer.id : accountEmail.split('@')[0] || 'Admin');
  const photo = profile?.image_url;
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const logout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError('');
    try {
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) throw error;
      setOpen(false);
      navigate('/admin', { replace: true });
    } catch {
      setLogoutError('Could not log out. Please try again.');
    } finally {
      setLoggingOut(false);
    }
  };
  const openDestination = (item) => {
    go(item.page);
    setOpen(false);
  };
  return (
    <>
      <AnimatePresence>{open && <Motion.button className="ap-sidebar-scrim" aria-label="Close navigation" onClick={() => setOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />}</AnimatePresence>
      <aside id="ap-navigation" className={`ap-sidebar ${open ? 'is-open' : ''}`} aria-label="Admin workspaces"
        onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
        <div className="ap-sidebar-header">
          <div className="ap-brand" role="img" aria-label="4M Padel Admin">
            <strong>4M</strong>
            <span>Padel<small>Admin</small></span>
          </div>
          {navToggle}
          {!desktop && <button type="button" className="ap-icon-button" ref={closeButton}
            aria-label="Close menu" onClick={() => setOpen(false)}><X size={20} /></button>}
        </div>
        <nav className="ap-sidebar-nav">
          <p className="ap-nav-label">Workspaces</p>
          <LayoutGroup id="workspaces">{workspaces.map(group => (
            <SidebarGroup key={group.id} group={group} active={activeWorkspace === group.id}>
              {group.items.map((item) => {
                const ItemIcon = item.icon;
                const activePages = item.activePages || [item.page];
                const isActive = activeWorkspace === group.id && activePages.includes(page);
                const total = network?.[item.page];
                const approvals = network?.pending?.[item.page];
                const isCoaches = item.page === 'coaches';
                const hasQueue = isCoaches ? canCountCoachApplications : canCountPlatformReviews && (Object.hasOwn(reviewQueues, item.page) || counts?.[item.page] > 0);
                const descriptionId = visible && hasQueue ? badgeId + '-' + item.page : undefined;
                return <button key={item.label} data-tour-page={item.page} className={`ap-nav-destination ${isActive ? 'is-active' : ''}`}
                  aria-current={isActive ? 'page' : undefined} aria-label={total == null ? item.label : item.label + ', ' + total + ' total'} title={item.label}
                  aria-describedby={descriptionId} onClick={() => openDestination(item)}>
                  {isActive && <Motion.span className="ap-workspace-active" layoutId="workspace-active" transition={{ type: 'spring', duration: .28, bounce: 0 }} />}
                  <ItemIcon size={17} aria-hidden="true" /><span>{item.label}{total != null && <small className="ap-nav-total"> {total.toLocaleString('en-ZA')}</small>}</span>
                  {descriptionId && approvals != null && <ReviewCount queue="approval" descriptionId={descriptionId} count={approvals} />}
                  {descriptionId && approvals == null && <PendingReviewBadge key={accountId + ':' + accountEmail} queue={item.page} descriptionId={descriptionId} total={counts ? counts[item.page] || 0 : null}
                    visibleRefresh={isCoaches ? coachRefresh : reviewRefresh} refreshRevision={isCoaches ? coachCountRevision : reviewRevision} />}
                </button>;
              })}
            </SidebarGroup>
          ))}</LayoutGroup>
        </nav>
        <div className="ap-sidebar-account">
          <div className="ap-avatar">{photo && failedPhoto !== photo ? <img src={photo} alt="" width={32} height={32} onError={() => setFailedPhoto(photo)} /> : accountName.slice(0, 1).toUpperCase()}</div>
          <span><b title={accountName}>{accountName}</b><small>{actingPlayer ? 'Impersonating' : 'Operations team'}</small></span>
          {currentAdminUrl && <a href={currentAdminUrl} aria-label="Open legacy Admin"><ExternalLink size={16} /></a>}
        </div>
        <button className="ap-logout" onClick={logout} disabled={loggingOut} aria-label={loggingOut ? 'Logging out' : 'Log out'} title="Log out of this browser">
          {loggingOut ? <LoaderCircle size={16} className="ap-spin" aria-hidden="true" /> : <LogOut size={16} aria-hidden="true" />}<span>{loggingOut ? 'Logging out…' : 'Log out'}</span>
        </button>
        {logoutError && <p className="ap-logout-error" role="alert">{logoutError}</p>}
      </aside>
    </>
  );
}

function NavigationToggle({ collapsed, onToggle, buttonRef }) {
  return <button ref={buttonRef} type="button" className="ap-icon-button ap-nav-toggle" aria-controls="ap-navigation"
    aria-expanded={!collapsed} aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} onClick={onToggle}>
    {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
  </button>;
}

function ScopeSwitcher({ scopes, scope, setScope }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', close); return () => document.removeEventListener('pointerdown', close);
  }, []);
  return <div className="ap-scope" ref={ref}>
    <button className="ap-scope-trigger" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="listbox"><Building2 size={17} /><span><small>Working in</small><b>{scope.label}</b></span><ChevronDown size={16} /></button>
    <AnimatePresence>{open && <Motion.div className="ap-scope-menu" role="listbox" aria-label="Organisation or club scope" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: .14 }}>
      {scopes.map((item) => <button role="option" aria-selected={item.id === scope.id} key={item.id} onClick={() => { setScope(item); setOpen(false); }}><span><b>{item.label}</b><small>{item.type}</small></span>{item.id === scope.id && <Check size={16} />}</button>)}
    </Motion.div>}</AnimatePresence>
  </div>;
}

function CommandPalette({ searchPlayers, open, onClose, events, registrations, workspaces, go, loadEventShortcuts = false }) {
  const [query, setQuery] = useState('');
  const [shortcuts, setShortcuts] = useState(null);
  const inputRef = useRef(null);
  useEffect(() => { if (open) requestAnimationFrame(() => inputRef.current?.focus()); }, [open]);
  useEffect(() => {
    const key = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  useEffect(() => {
    if (!open || !loadEventShortcuts || !events.length) return;
    const controller = new AbortController();
    loadRegistrationShortcuts(supabase, events, controller.signal).then(rows => {
      if (!controller.signal.aborted) setShortcuts({ events, rows });
    }).catch(() => {
      if (!controller.signal.aborted) setShortcuts(null);
    });
    return () => controller.abort();
  }, [open, loadEventShortcuts, events]);
  const term = query.trim().replace(/\s+/g, ' ').toLowerCase();
  const [matches, setMatches] = useState(null);
  const searchDirectory = open && searchPlayers && term.length >= 2;
  const current = searchDirectory && matches?.term === term ? matches : null;
  const searching = searchDirectory && !current;
  useEffect(() => {
    if (!searchDirectory) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const rows = await findDirectoryPlayers(supabase, term, controller.signal);
        if (!controller.signal.aborted) setMatches({ term, rows });
      } catch {
        if (!controller.signal.aborted) setMatches({ term, error: true, rows: [] });
      }
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term, searchDirectory]);
  const registrationRows = loadEventShortcuts && shortcuts?.events === events ? shortcuts.rows : registrations;
  const commands = useMemo(() => [
    ...workspaces.flatMap(workspace => workspace.items.map(item => ({
      id: item.page, label: item.label, type: workspace.label, icon: item.icon, run: () => go(item.page),
    }))),
    ...events.map((item) => ({ id: `event-${item.id}`, label: item.event_name || item.title || 'Untitled event', type: 'Event', icon: CalendarDays, run: () => go('event', { event: item }) })),
    ...registrationRows.map((item) => ({ id: `reg-${item.id}`, label: `${personName(item)}, ${item.id}`, type: 'Registration', icon: Users, run: () => go('registrations', { registration: item, event: { id: item.event_id } }) })),
  ], [events, registrationRows, workspaces, go]);
  const results = [
    ...(current?.rows || []).map(player => ({
      id: 'player-' + player.id, label: player.name || 'Player #' + player.id,
      type: 'Player · #' + player.id + (player.email ? ' · ' + player.email : ''), icon: Users,
      run: () => go('player', { registration: { player_id: player.id } }),
    })),
    ...commands.filter(item => (item.label + ' ' + item.type).replace(/\s+/g, ' ').toLowerCase().includes(term)),
  ].slice(0, 12);
  return <AnimatePresence>{open && <Motion.div className="ap-command-layer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
    <button className="ap-command-dismiss" aria-label="Close command palette" onClick={onClose} />
    <Motion.div className="ap-command" role="dialog" aria-modal="true" aria-label="Search and commands" initial={{ opacity: 0, y: -12, scale: .985 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8, scale: .99 }} transition={{ type: 'spring', duration: .28, bounce: 0 }}>
      <div className="ap-command-input"><Search size={20} /><label className="ap-visually-hidden" htmlFor="admin-command-search">Search records and actions</label><input ref={inputRef} id="admin-command-search" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !searching && results[0]) { event.preventDefault(); results[0].run(); onClose(); }
      }} placeholder={searchPlayers ? "Search players, events and workspaces…" : "Search events and workspaces…"} maxLength={100} /><kbd>ESC</kbd></div>
      <div className="ap-command-results">
        {searching && <p role="status" className="ap-empty-inline">Searching players…</p>}
        {current?.error && <p role="alert" className="ap-empty-inline">Player search is unavailable. Try again.</p>}
        {results.length ? results.map(({ id, label, type, icon: Icon, run }) => <button key={id} onClick={() => { run(); onClose(); }}>{React.createElement(Icon, { size: 17 })}<span><b>{label}</b><small>{type}</small></span><ArrowRight size={15} /></button>) : searching || current?.error ? null : <div className="ap-empty-compact"><Search size={22} /><b>No matching records</b><span>{searchPlayers ? 'Try a player name, email or ID.' : 'Try an event or workspace name.'}</span></div>}
      </div>
      <div className="ap-command-foot"><span><kbd>↵</kbd> Open</span><span><kbd>Tab</kbd> Navigate</span><span>{searchPlayers ? 'Player directory and loaded records' : 'Workspaces and loaded records'}</span></div>
    </Motion.div>
  </Motion.div>}</AnimatePresence>;
}

function Topbar({ tour, navToggle, onMenu, scopes, scope, setScope, onCommand, onReload, onNotifications, inbox, onCreate }) {
  return <header className="ap-topbar">
    <button className="ap-icon-button ap-mobile-menu" onClick={onMenu} aria-label="Open navigation"><Menu size={20} /></button>
    {navToggle}
    <ScopeSwitcher scopes={scopes} scope={scope} setScope={setScope} />
    <button className="ap-search-button" aria-label="Find a workspace" onClick={onCommand}><Search size={18} /><span>Find a workspace</span><kbd><Command size={11} />K</kbd></button>
    <div className="ap-top-actions">
      <PreviewTag />
      {tour}
      <button data-tour="refresh" className="ap-icon-button" onClick={onReload} aria-label="Reload live data"><RefreshCw size={17} /></button>
      {onNotifications && <button data-tour="bell" className="ap-icon-button" aria-label={inbox.unread ? 'Open notifications, ' + inbox.unread + ' unread' : 'Open notifications'} onClick={onNotifications}>
        <Bell key={inbox.ring} size={19} className={inbox.ring ? 'ap-bell-new' : undefined} />
        {inbox.unread > 0 && <span className="ap-notification-count" aria-hidden="true">{inbox.unread}</span>}
      </button>}
      {onCreate && <button className="ap-primary ap-create" onClick={onCreate}><Plus size={18} /> Create</button>}
    </div>
  </header>;
}

const PageHeading = ({ eyebrow, title, description, children }) => <div className="ap-page-heading"><div><p className="ap-eyebrow">{eyebrow}</p><h1>{title}</h1>{description && <p className="ap-lede">{description}</p>}</div>{children && <div className="ap-heading-actions">{children}</div>}</div>;

function EventHeader({ event, registrations, activeTab, setActiveTab, go, showFinancials = true, financialTotal = null, financialLabel = 'captured' }) {
  const eventRegs = registrations.filter((row) => String(row.event_id) === String(event.id)); const readiness = readinessFor(event, registrations);
  const phase = eventPhase(event);
  const hasFailedPayment = eventRegs.some((row) => normalizePayment(row) === 'failed');
  const primaryTarget = phase.stage === 'close' ? 'registrations' : hasFailedPayment ? 'payment' : 'registrations';
  const primaryLabel = phase.stage === 'close' ? 'Open registrations' : hasFailedPayment ? 'Resolve payment' : 'Review registrations';
  const tabs = ['Overview', 'Registrations', 'Finance', 'Schedule', 'Activity'];
  return <><div className="ap-event-context"><button className="ap-back-button" onClick={() => go('events')}><ArrowLeft size={17} /> Events</button><div><span>Operate / Events</span><h1>{eventName(event)}</h1><p><CalendarDays size={14} /> {formatDate(event.start_date)}{event.end_date && event.end_date !== event.start_date ? ` - ${formatDate(event.end_date, { year: undefined })}` : ''}<i /> <MapPin size={14} /> {event.venue || event.city || 'Venue to confirm'}</p></div><div className="ap-event-health"><Status tone={readiness.tone}>{readiness.label}</Status><strong>{eventRegs.length}<small> registrations</small></strong><strong>{showFinancials ? formatMoney(financialTotal ?? eventRegs.filter((row) => normalizePayment(row) === 'paid').reduce((sum, row) => sum + Number(row.amount || event.entry_fee || 0), 0)) : 'Private'}<small>{showFinancials ? financialLabel : 'finance'}</small></strong><button className="ap-primary" onClick={() => go(primaryTarget, { event })}>{primaryLabel} <ArrowRight size={16} /></button></div></div><div className="ap-record-tabs" role="tablist" aria-label="Event record sections">{tabs.map((tab) => <button key={tab} role="tab" aria-selected={activeTab === tab} onClick={() => { if (tab === 'Registrations') go('registrations', { event }); else setActiveTab(tab); }}>{tab}{tab === 'Registrations' && <span>{eventRegs.length}</span>}</button>)}</div></>;
}

function EventCommandCentre({ event, registrations, go }) {
  const [tab, setTab] = useState('Overview'); const eventRegs = registrations.filter((row) => String(row.event_id) === String(event.id)); const failures = eventRegs.filter((row) => normalizePayment(row) === 'failed');
  const sections = {
    Overview: <div className="ap-command-centre-grid"><section className="ap-lifecycle"><div className="ap-section-heading"><div><p className="ap-kicker">Lifecycle</p><h2>Live operations</h2></div><Status tone="positive">Registration open</Status></div><div className="ap-life-track"><span className="is-done"><Check size={13} /></span><i className="is-done" /><span className="is-active">2</span><i /><span>3</span></div><div className="ap-life-labels"><span><b>Plan</b><small>Event setup complete</small></span><span><b>Run</b><small>Registrations & payments</small></span><span><b>Close</b><small>Results & settlement</small></span></div></section><section className="ap-readiness-list"><div className="ap-section-heading"><div><p className="ap-kicker">Readiness</p><h2>What remains</h2></div><strong>3 of 4</strong></div>{[['Event setup', true, 'Venue, divisions and pricing'], ['Registration health', !failures.length, failures.length ? `${failures.length} payment exception` : 'All entries healthy'], ['Schedule', false, 'Court allocation outstanding'], ['Finance', true, 'Payout details configured']].map(([label, done, detail]) => <button key={label}><span className={done ? 'is-done' : ''}>{done ? <Check size={14} /> : <Clock3 size={14} />}</span><span><b>{label}</b><small>{detail}</small></span><ChevronRight size={16} /></button>)}</section><section className="ap-section ap-operational-feed"><div className="ap-section-heading"><div><p className="ap-kicker">Live operations</p><h2>Registration health</h2></div><button className="ap-text-button" onClick={() => go('registrations', { event })}>Open workspace <ArrowRight size={15} /></button></div><div className="ap-health-grid"><div><strong>{eventRegs.length}</strong><span>Entries</span><small>{event.capacity ? `${event.capacity - eventRegs.length} places remain` : 'Capacity open'}</small></div><div><strong>{eventRegs.filter((row) => normalizePayment(row) === 'paid').length}</strong><span>Paid</span><small>Funds captured</small></div><div className={failures.length ? 'is-risk' : ''}><strong>{failures.length}</strong><span>Exceptions</span><small>{failures.length ? 'Action required' : 'All clear'}</small></div></div>{failures[0] && <button className="ap-inline-alert" onClick={() => go('payment', { registration: failures[0], event })}><AlertCircle size={19} /><span><b>Payment declined for {personName(failures[0])}</b><small>Registration remains reserved. Recover before the hold expires.</small></span><ArrowRight size={17} /></button>}</section><section className="ap-section ap-activity"><div className="ap-section-heading"><div><p className="ap-kicker">Latest changes</p><h2>Activity</h2></div><button className="ap-icon-button" aria-label="More activity options"><MoreHorizontal size={18} /></button></div><ol><li><span /><div><b>Registration submitted</b><small>{personName(eventRegs[0])}, Recently</small></div></li><li><span /><div><b>Payment received</b><small>{personName(eventRegs.find((row) => normalizePayment(row) === 'paid'))}, Recently</small></div></li><li><span /><div><b>Event details updated</b><small>Event record, Current configuration</small></div></li></ol></section></div>,
    Finance: <WorkspacePlaceholder icon={CircleDollarSign} title="Finance workspace" detail={`${formatMoney(eventRegs.filter((row) => normalizePayment(row) === 'paid').reduce((sum, row) => sum + Number(row.amount || event.entry_fee || 0), 0))} captured across ${eventRegs.length} registrations.`} />,
    Schedule: <WorkspacePlaceholder icon={CalendarDays} title="Schedule workspace" detail="Court allocation, match blocks and operational check-in will live in this event context." />,
    Activity: <WorkspacePlaceholder icon={Clock3} title="Complete activity trail" detail="Every registration, payment and event change is grouped into one chronological record." />,
  };
  return <><EventHeader event={event} registrations={registrations} activeTab={tab} setActiveTab={setTab} go={go} /><AnimatePresence mode="wait" initial={false}><Motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: .16 }}>{sections[tab]}</Motion.div></AnimatePresence></>;
}

export function EventDemoModal({ action, event, divisions, onClose, onExport, onPaymentAction, onSaveEntry, entryAccess, onMove, onMovePlayer, onRemove, removeLabel = 'Remove whole team', canRecordHostPayment, hostPaymentChange, onRecordHostPayment, onPair, onViewPartnerInvitation, onMerge, onSplit, onReplace, onMatchProfileName, profileNameReviewOpen = false, onRehearsal, onMessages, onHelp, onEditDetails, onCancelScope, leagueCancellation, onOpenDraw, onReturnToTournamentPlayers, canExportFinance = true, teamSeeding }) {
  const closeRef = useRef(null);
  const isPresent = useIsPresent();
  const reduceMotion = useReducedMotion();
  const [complete, setComplete] = useState(false);
  const [entryDraft, setEntryDraft] = useState(null);
  const [entryBusy, setEntryBusy] = useState(false);
  const entrySaveAttempted = useRef(false);
  const closeEntry = () => { if (!entryBusy) onClose({ refresh: entrySaveAttempted.current }); };
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    if (!isPresent || profileNameReviewOpen) return;
    const onKey = (e) => e.key === 'Escape' && !entryBusy && onClose({ refresh: entrySaveAttempted.current });
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, entryBusy, isPresent, profileNameReviewOpen]);
  const registration = action?.registration;
  const publishedSeeding = action?.type === 'team'
    ? teamSeeding ?? nativeTeamSeeding(action.team, resolveRegistrationDivision(registration, divisions)) : null;
  const entryDivisions = action?.divisionId ? divisions.filter(division => String(division.id) === action.divisionId) : divisions;
  const publicEventPage = adminPublicEventUrl(event?.slug || event?.id);
  const titleByType = {
    note: 'Payment note',
    add: 'Add player or team', sync: 'Sync to RankedIn', export: 'Export event',
    move: 'Move registration', remove: 'Remove registration', draw: 'Draw details', team: 'Team details', settings: 'Event options',
  };
  return <Motion.div className="ap-modal-layer" role="presentation" inert={!isPresent} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reduceMotion ? 0 : .16 }}>
    <button className="ap-modal-scrim" aria-label="Close dialog" disabled={entryBusy} onClick={closeEntry} />
    <Motion.section className={`ap-modal${action?.type === 'note' ? ' ap-note-modal' : action?.type === 'team' ? ' ap-team-details-dialog' : ''}`} role="dialog" aria-modal="true" aria-labelledby="event-modal-title" initial={{ opacity: 0, y: reduceMotion ? 0 : 12, scale: reduceMotion ? 1 : .99 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: reduceMotion ? 0 : 8 }} transition={{ duration: reduceMotion ? 0 : .16 }}>
      <header><div><p className="ap-kicker">{eventName(event)}</p><h2 id="event-modal-title">{titleByType[action?.type] || 'Event action'}</h2></div>{!complete && (['add', 'team', 'settings', 'export'].includes(action?.type) || (action?.type === 'draw' && onOpenDraw)) && <RecordTour name="Event actions" />}<button ref={closeRef} className="ap-icon-button" disabled={entryBusy} onClick={closeEntry} aria-label="Close dialog"><X size={18} /></button></header>
      {complete ? <div className="ap-modal-success"><CheckCircle2 size={30} /><h3>{entryDraft?.saved ? 'Registration added — payment pending' : entryDraft ? 'Pending entry review' : 'Prototype action complete'}</h3>{entryDraft && <p>{entryDraft.players.map(player => player.name || player.email).join(' / ')} · {entryDraft.division.name || entryDraft.division.division_name} · {formatMoney(entryDraft.amountDue)} due{entryDraft.note && <small> · Note: {entryDraft.note}</small>}</p>}<p>{entryDraft?.saved ? 'Registration saved. Payment can be marked separately.' : 'No live event data was changed. This is a local preview only.'}</p>{entryDraft?.warnings?.map((warning,index)=><p role="status" key={index}>{warning}</p>)}<EventEntryPaymentLinks links={entryDraft?.links}/><button className="ap-primary" onClick={closeEntry}>Done</button>{entryDraft?.saved && onReturnToTournamentPlayers && <button type="button" className="ap-secondary" onClick={onReturnToTournamentPlayers}>Back to tournament players</button>}</div> : <div className="ap-modal-body">
        {action?.type === 'note' && <div className="ap-payment-note-content"><div className="ap-note-person"><EventPlayerAvatar player={registration?._player} name={personName(registration)} /><div><h3>{personName(registration)}</h3><small>{registrationDivision(registration)}</small></div>{registration?._paymentDisplay && <Status tone={registration._paymentDisplay.tone}>{registration._paymentDisplay.label}</Status>}</div><div className="ap-note-message"><Info size={16} aria-hidden="true" /><p>{displayValue(action.note, 'No payment note recorded.')}</p></div></div>}
        {action?.type === 'add' && <EventEntryForm event={event} divisions={entryDivisions} entryAccess={entryAccess} save={onSaveEntry ? draft => { entrySaveAttempted.current = true; return onSaveEntry(draft); } : undefined} onBusy={setEntryBusy} onReview={draft => { setEntryDraft(draft); setComplete(true); }}/>}
        {action?.type === 'export' && <div className="ap-export-options"><button data-tour="event-entry-list" onClick={() => { onExport('registrations'); closeEntry(); }}><FileSpreadsheet size={21} /><span><b>Registration list</b><small>Players, partners, divisions, payment and licence status</small></span><Download size={16} /></button>{canExportFinance && <button data-tour="event-income" onClick={() => onExport('finance')}><CircleDollarSign size={21} /><span><b>Income statement</b><small>Full and organiser Excel reports</small></span><Download size={16} /></button>}</div>}
        {action?.type === 'draw' && <div className="ap-action-review"><Status tone={action.draw?.status === 'completed' ? 'positive' : 'neutral'}>{action.draw?.status || 'Not generated'}</Status><dl className="ap-details-list"><div><dt>Division</dt><dd>{action.division?.name || action.division?.division_name}</dd></div><div><dt>Format</dt><dd>{action.draw?.format || action.division?.format || 'Knockout'}</dd></div><div><dt>Draw type</dt><dd>{action.draw?.draw_kind || 'Main draw'}</dd></div><div><dt>Generated</dt><dd>{action.draw?.generated_at ? formatDate(action.draw.generated_at) : 'Not recorded'}</dd></div></dl>{onOpenDraw && (action.draw || action.division?.is_active !== false)
          ? <button className="ap-primary" type="button" onClick={() => onOpenDraw(action.division)}>{action.draw ? 'Manage draw' : 'Draw generator'}</button>
          : <p>Draw changes require Tournament Manager access for this division.</p>}</div>}
        {action?.type === 'team' && <div className="ap-action-review ap-team-modal">
          <div className="ap-team-modal-head"><div><p className="ap-kicker">{currentDivisionLabel(registration, divisions, registrationDivision)}</p><h3>{action.team.length > 1 ? `${personName(action.team[0])} / ${personName(action.team[1])}` : personName(registration)}</h3>{publishedSeeding && <small>{nativeTeamSeedSummary(publishedSeeding)}</small>}</div><Status tone={action.team.every((member) => ['Paid', 'Comped'].includes(member._paymentDisplay?.label)) ? 'positive' : 'warning'}>{action.team.every((member) => ['Paid', 'Comped'].includes(member._paymentDisplay?.label)) ? 'Team settled' : 'Needs attention'}</Status></div>
          <div className="ap-team-members">{action.team.map((member, index) => {
            const eligibility = registrationEligibility(member);
            const payment = member._paymentDisplay || { label: normalizePayment(member), tone: 'warning', detail: '' };
            const change = hostPaymentChange?.(member);
            return <article className="ap-team-member" key={member.id || `${personName(member)}-${index}`}><div className="ap-player-modal-title"><EventPlayerAvatar player={member._player} name={personName(member)} /><div><small>{index === 0 ? 'Player' : 'Partner'}</small><h3>{personName(member)}</h3><p>{entryContactLabel(member.email, 'Contact details protected')}</p></div></div><dl>{!publishedSeeding && <div><dt>Ranking points</dt><dd title={registrationRanking(member, divisions).label}>{registrationRanking(member, divisions).points.toLocaleString('en-ZA')}</dd></div>}<div><dt>Licence</dt><dd><Status tone={eligibility.tone}>{eligibility.label}</Status></dd></div><div><dt>Payment</dt><dd><Status tone={payment.tone}>{payment.label}</Status>{payment.detail && <small className={`ap-payment-source ap-payment-source--${payment.detailTone || 'neutral'}`}>{payment.detail}</small>}</dd></div><div><dt>Amount paid</dt><dd>{member._entryAmount == null ? 'Not available' : formatMoney(member._entryAmount)}</dd></div></dl>{onPaymentAction && <div className="ap-player-payment-actions">{!['Paid', 'Comped'].includes(payment.label) ? <><button className="ap-secondary" onClick={() => onPaymentAction(member, 'paid')}>Mark as paid</button><button className="ap-secondary" onClick={() => onPaymentAction(member, 'comp')}>Complimentary entry</button></> : <>{member._editablePayment && <button className="ap-secondary" onClick={() => onPaymentAction(member, 'correct')}>Edit payment</button>}{member._canUnmark && <button className="ap-secondary" onClick={() => onPaymentAction(member, 'unmark')}>{payment.label === 'Comped' ? 'Remove comp' : 'Unmark manual payment'}</button>}</>}</div>}
              {canRecordHostPayment?.(member) && <div className="ap-player-payment-actions">
                <button type="button" className="ap-secondary" data-tour="event-paid" onClick={() => onRecordHostPayment(member, 'paid')}>Record payment</button>
                <button type="button" className="ap-secondary" data-tour="event-comp" onClick={() => onRecordHostPayment(member, 'comp')}>Complimentary entry</button>
              </div>}
              {change && <div className="ap-player-payment-actions"><button type="button" className="ap-secondary"
                data-tour="event-change" onClick={() => onRecordHostPayment(member, change.type)}>{change.type === 'remove-comp' ? 'Remove complimentary entry' : 'Edit payment method'}</button></div>}
              {onMovePlayer && <div className="ap-player-payment-actions">
                <button type="button" className="ap-secondary" aria-label={`Move ${personName(member)}`}
                  data-tour="event-move-player" onClick={() => onMovePlayer(member, action.team[1 - index])}><Shuffle size={15} aria-hidden="true" /> Move this player</button>
              </div>}
              {onMatchProfileName && canAlignRegistrationProfile(member) && <div className="ap-player-payment-actions">
                <button type="button" className="ap-secondary" aria-label={`Match profile name for ${member.full_name || member.email}`}
                  data-tour="event-match" onClick={() => onMatchProfileName(member)}>Match profile name</button>
              </div>}
            </article>;
          })}</div>
          <div className="ap-team-totals"><span><small>{publishedSeeding ? 'Published team points' : 'Team points'}</small><b>{publishedSeeding
            ? publishedSeeding.totalPoints?.toLocaleString('en-ZA') ?? '—'
            : action.team.reduce((sum, member) => sum + registrationRanking(member, divisions).points, 0).toLocaleString('en-ZA')}</b></span>
            {publishedSeeding && <span><small>Published seed</small><b>{publishedSeeding.seed ?? '—'}</b></span>}<span><small>Entry fees paid</small><b>{action.team.some(member => member._entryAmount == null) ? 'Not available' : formatMoney(action.team.reduce((sum, member) => sum + Number(member._entryAmount), 0))}</b></span><span><small>Registration</small><b>{registration?.status || 'Registered'}</b></span></div>
          <div className="ap-modal-actions">{onMerge && <button className="ap-primary" data-tour="event-merge" onClick={() => onMerge(registration)}>Merge existing entries</button>}{onSplit && <button className="ap-secondary" data-tour="event-split" onClick={() => onSplit(registration)}>Split team</button>}{onReplace && <button className="ap-secondary" data-tour="event-replace" onClick={() => onReplace(action.team, registration)}>Replace player</button>}{onPair && <button className="ap-primary" data-tour="event-pair" onClick={() => onPair(registration)}><UserPlus size={15} aria-hidden="true" /> Invite from directory</button>}
            {onViewPartnerInvitation && <button type="button" className="ap-secondary" data-tour="event-invite" onClick={onViewPartnerInvitation}>View partner invitation</button>}{onMove && <button className="ap-secondary" data-tour="event-move" onClick={() => onMove(action.team)}><Shuffle size={15} /> {action.team.length > 1 ? 'Move whole team' : 'Move player'}</button>}{onRemove && <button className="ap-danger-button" data-tour="event-remove" onClick={() => onRemove(action.team)}><Trash2 size={15} aria-hidden="true" /> {removeLabel}</button>}</div>
        </div>}
        {action?.type === 'settings' && <div className="ap-export-options">{onEditDetails && <button data-tour="event-edit" onClick={onEditDetails}><Settings2 size={21} /><span><b>Edit event details</b><small>Event setup, schedule, registration and division settings</small></span><ChevronRight size={16} /></button>}{publicEventPage && <a className="ap-secondary" data-tour="event-public" href={publicEventPage} target="_blank" rel="noreferrer"><Link2 size={21} /> Open public event page <ExternalLink size={16} /></a>}{leagueCancellation && <button className={leagueCancellation.saved ? undefined : "ap-event-cancel-option"} data-tour="event-cancel-league" onClick={leagueCancellation.open}><Trash2 size={21} /><span><b>{leagueCancellation.saved ? "View league cancellation" : "Review league cancellation"}</b><small>{leagueCancellation.saved ? "See the saved cancellation and refund follow-up" : "Review entries and payments before cancelling the league"}</small></span><ChevronRight size={16} /></button>}{onCancelScope && event.event_status !== "cancelled" && <><button className="ap-event-cancel-option" data-tour="event-cancel-division" onClick={() => onCancelScope("division")}><Trash2 size={21}/><span><b>Cancel division</b><small>Close a division and refund eligible entries</small></span><ChevronRight size={16}/></button><button className="ap-event-cancel-option" data-tour="event-cancel-event" onClick={() => onCancelScope("event")}><Trash2 size={21}/><span><b>Cancel event</b><small>Withdraw all entries and request eligible refunds</small></span><ChevronRight size={16}/></button></>}{onMessages && <button data-tour="event-messages" onClick={onMessages}><MessageSquare size={21} /><span><b>Event messages</b><small>Open messages for this event</small></span><ChevronRight size={16} /></button>}{onHelp && <button data-tour="event-help" onClick={onHelp}><Info size={21} /><span><b>Help requests</b><small>Review support requests for this event</small></span><ChevronRight size={16} /></button>}{onRehearsal && <button data-tour="event-practice" onClick={onRehearsal}><Trophy size={21} /><span><b>Start private rehearsal</b><small>Practise draws, scheduling and scores on a private copy</small></span><ChevronRight size={16} /></button>}</div>}
      </div>}
    </Motion.section>
  </Motion.div>;
}

export function LiveEventCommandCentre({ event, canOpenRegistrations = true, registrations, payments, divisions, activity, draws = [], refunds = [], go, financeRestricted = false, canReadEventStatement = false, canAwardQuickPoints = false, canManagePayments = false, canEditHostEvent = false, canCancelHostEvent = false, canOperateHostDraw = false, assignedDrawScoring = false, canManageTeamLeague = false, session, scopeId = 'all', client = supabase, canRehearse = false, eventMessages, eventHelp, onOpenTournament, tournamentWorkspaces = [], onOpenPayouts, onOpenFinance, initialTab, initialAction, initialRegistrationId, initialDivisionId, onOpenRegistrationSettings, onRefresh }) {
  const canManageLeague = Boolean(canManageTeamLeague && session?.user?.id && event.is_manual && event.is_league
    && !event.is_weekly && !event.is_quick_event && event.event_status !== 'cancelled');
  const [requestedTab, setTab] = useState(() => {
    const linkedViews = {
      statement: 'Income statement', teams: 'Teams', draws: 'Draws', messaging: 'Messaging', help: 'Help requests',
      registrations: 'Registrations', league: 'League', 'team-league': 'Team league', 'club-league': 'Club league',
    };
    return Object.hasOwn(linkedViews, initialTab) ? linkedViews[initialTab] : 'Overview';
  });
  const [leagueView, setLeagueView] = useState(null);
  const [leagueReload, setLeagueReload] = useState(0);
  const leagueContext = useMemo(() => ({ client, event, scopeId, actorId: session?.user?.id }), [client, event, scopeId, session?.user?.id]);
  useEffect(() => {
    if (!canManageLeague) return;
    const controller = new AbortController();
    const show = value => { if (!controller.signal.aborted) setLeagueView({ ...value, context: leagueContext, revision: leagueReload }); };
    discoverAdminLeague({ ...leagueContext, signal: controller.signal })
      .then(show).catch(error => show({ error: error.message }));
    return () => controller.abort();
  }, [canManageLeague, leagueContext, leagueReload]);
  const league = leagueView?.context === leagueContext && leagueView.revision === leagueReload ? leagueView : null;
  const showTeamLeague = canManageLeague && ['team', 'choice'].includes(league?.mode);
  const showClubLeague = canManageLeague && ['club', 'choice'].includes(league?.mode);
  const clubRound = canManageLeague && league?.mode === 'club' ? league.club.rounds.at(-1) : null;
  const canReadClubFees = Boolean(session?.user?.id && event.is_manual && event.is_league && canOfferClubLeague(event));
  const clubEntries = clubRound?.pools.flatMap(pool => pool.entries) ?? [];
  const clubPlayerCount = clubEntries.reduce((count, entry) => count + entry.players.length, 0);
  const clubEntryLabels = clubEntries[0]?.players.length === 2 ? ['pair', 'pairs'] : ['entry', 'entries'];
  const clubEntryLabel = clubEntries.length === 1 ? clubEntryLabels[0] : clubEntryLabels[1];
  const clubRosterLabel = clubRound ? `Round ${clubRound.number} roster` : null;
  const leagueTab = league?.mode === 'team' ? 'Team league' : league?.mode === 'club' ? 'Club league' : 'League';
  const leagueTabRequested = ['League', 'Team league', 'Club league'].includes(requestedTab);
  const tab = (requestedTab === 'Messaging' && !eventMessages) || (requestedTab === 'Help requests' && !eventHelp) ? 'Overview'
    : !leagueTabRequested ? requestedTab : !canManageLeague ? 'Overview'
    : (requestedTab === 'Team league' && showTeamLeague) || (requestedTab === 'Club league' && showClubLeague) ? requestedTab : leagueTab;
  const reloadLeague = () => setLeagueReload(value => value + 1);
  const [action, setAction] = useState(null);
  const nativeSeedTargets = useMemo(() => nativeTeamSeedDivisions(event.id, divisions, draws), [event.id, divisions, draws]);
  const seedUserId = session?.user?.id;
  const seedContext = useMemo(() => ({ client, eventId: event.id, userId: seedUserId, scopeId, targets: nativeSeedTargets }),
    [client, event.id, seedUserId, scopeId, nativeSeedTargets]);
  const readTeamSeeds = tab === 'Teams' || action?.type === 'team';
  const [seedState, setSeedState] = useState(null);
  const seedData = seedState?.context === seedContext ? seedState : null;
  useEffect(() => {
    if (!readTeamSeeds) { setSeedState(null); return; }
    if (![...seedContext.targets.values()].some(target => target.drawId)) return;
    const controller = new AbortController();
    const show = receipts => { if (!controller.signal.aborted) setSeedState({ context: seedContext, receipts }); };
    readNativeTeamSeeds({ ...seedContext, signal: controller.signal })
      .then(show).catch(() => show(new Map()));
    return () => controller.abort();
  }, [readTeamSeeds, seedContext]);
  const [paymentAction, setPaymentAction] = useState(null);
  const [moveAction, setMoveAction] = useState(null);
  const [removeAction, setRemoveAction] = useState(null);
  const [hostWithdrawalAction, setHostWithdrawalAction] = useState(null);
  const [hostPaymentAction, setHostPaymentAction] = useState(null);
  const [pairTarget, setPairTarget] = useState(null);
  const [hostInviteTarget, setHostInviteTarget] = useState(null);
  const [savedHostInvitation, setSavedHostInvitation] = useState(null);
  const [teamOperation, setTeamOperation] = useState(null);
  const [replacement, setReplacement] = useState(null);
  const [profileNameReview, setProfileNameReview] = useState(null);
  const [rehearsing, setRehearsing] = useState(false);
  const [groupDraw, setGroupDraw] = useState(null);
  const [drawOperations, setDrawOperations] = useState(false);
  const handledRegistrationLink = useRef(null);
  const [operationAccess, setOperationAccess] = useState(false);
  const [completion, setCompletion] = useState({ loading: true });
  useEffect(() => {
    let alive = true; setOperationAccess(false); setCompletion({ loading: true });
    if (!session?.user?.id) { setCompletion({ loading: false }); return; }
    verifyEventOperationAccess({ client, eventId: event.id, expectedUserId: session.user.id, scopeId })
      .then(async () => { if (!alive) return; setOperationAccess(true); const map = await loadManagedEventCompletions(client, [event.id]); if (alive) setCompletion({ loading: false, value: map.get(Number(event.id)) || null }); })
      .catch(error => { if (alive) setCompletion({ loading: false, error: error.message }); });
    return () => { alive = false; };
  }, [client, event.id, session?.user?.id, scopeId]);
  const managedEvent = { ...event, management_completed_at: completion.value || null };
  const canAddEntry = operationAccess && event.event_status !== 'cancelled';
  const canMatchProfileName = canAddEntry && event.is_manual === true && !event.cancelled_at;
  const fromTournamentPlayers = initialAction === addTournamentEntryAction;
  const managingTournamentEntry = initialAction === manageTournamentEntryAction;
  const tournamentEntryDivision = (fromTournamentPlayers || managingTournamentEntry) && canEditHostEvent && canOperateHostDraw && initialDivisionId
    ? divisions.find(division => String(division.id) === initialDivisionId && String(division.event_id) === String(event.id)) : undefined;
  const tournamentEntryOpen = !event.cancelled_at && isTournamentEntryOpen(tournamentEntryDivision, event.registration_closes_at)
    && !draws.some(draw => String(draw.division_id) === initialDivisionId && canReadPublishedNativeDraw(draw));
  const returnToTournamentPlayers = tournamentEntryDivision && tournamentEntryDivision.is_active !== false && !tournamentEntryDivision.cancelled_at && onOpenTournament
    ? () => onOpenTournament(tournamentEntryDivision, 'players') : undefined;
  const canUpdateTeamGroup = canAddEntry && event.is_manual === true;
  const teamGroupChecklist = useTeamGroupChecklist({ client, eventId: event.id, expectedUserId: session?.user?.id,
    scopeId, canEdit: canUpdateTeamGroup });
  const canSyncRankedin = canManagePayments && Boolean(eventRankedinId(event));
  const hasPublishedNativeDraw = draws.some(canReadPublishedNativeDraw);
  const checkAssignedScore = assignedDrawScoring && canAddEntry && draws.some(canReadAssignedNativeDraw);
  const assignedScoreContext = useMemo(() => checkAssignedScore ? {
    client, eventId: event.id, userId: session?.user?.id,
  } : null, [checkAssignedScore, client, event.id, session?.user?.id]);
  const [assignedScoreReceipt, setAssignedScoreReceipt] = useState(null);
  useEffect(() => {
    if (!assignedScoreContext) return;
    const controller = new AbortController();
    readAssignedDrawScoringAccess({ ...assignedScoreContext, signal: controller.signal }).then(allowed => {
      if (!controller.signal.aborted && allowed) setAssignedScoreReceipt(assignedScoreContext);
    }).catch(() => {});
    return () => controller.abort();
  }, [assignedScoreContext]);
  const canScoreAssignedDraw = Boolean(assignedScoreContext && assignedScoreReceipt === assignedScoreContext);
  const canOperateNativeDraw = (canManagePayments || canOperateHostDraw && hasPublishedNativeDraw || canScoreAssignedDraw)
    && canAddEntry && event.is_manual;
  const openRehearsal = canRehearse && event.is_manual ? () => { setAction(null); setRehearsing(true); } : undefined;
  const [detailsSection, setDetailsSection] = useState(null);
  const [cancelScope, setCancelScope] = useState(null);
  const eventOptionsTrigger = useRef(null);
  const registrationSettingsTrigger = useRef(null);
  const canEditOrganisationEvent = Boolean(canEditHostEvent && session?.user?.id && canOpenHostTournamentEditor(event, scopeId));
  const canEditRegistrationSettings = canEditOrganisationEvent
    || (canManagePayments && event.is_manual === true && !event.is_quick_event && event.event_status !== 'cancelled');
  const openEventDetails = section => {
    setAction(null);
    setDetailsSection(section);
    if (section === 'Registration') onOpenRegistrationSettings?.();
  };
  const closeEventDetails = result => {
    setDetailsSection(null);
    if (result?.refresh) onRefresh?.();
    else requestAnimationFrame(() => {
      const trigger = detailsSection === 'Registration' ? registrationSettingsTrigger.current : eventOptionsTrigger.current;
      trigger?.focus();
    });
  };
  const cancellationActorId = session?.user?.id;
  const hostCancellationContext = useMemo(() => canCancelHostEvent && cancellationActorId && event.is_manual === true
    && event.event_status !== 'cancelled' && event.organisation_id && scopeId === `org:${event.organisation_id}`
    ? { client, event, session: { user: { id: cancellationActorId } }, scopeId } : null,
  [canCancelHostEvent, cancellationActorId, client, event, scopeId]);
  const [verifiedHostCancellation, setVerifiedHostCancellation] = useState(null);
  useEffect(() => {
    if (!hostCancellationContext) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    verifyEventCancellationAccess({ ...hostCancellationContext, signal: controller.signal, isCurrent })
      .then(() => { if (isCurrent()) setVerifiedHostCancellation(hostCancellationContext); })
      .catch(() => { if (isCurrent()) setVerifiedHostCancellation(null); });
    return () => controller.abort();
  }, [hostCancellationContext]);
  const nativeLeagueEntries = league?.mode === 'club' || (league?.mode === 'team' && Boolean(league.team) && league.teamClaimed !== false);
  const canReviewLeagueCancellation = Boolean(cancellationActorId && isNativeLeagueCancellationEvent(event)
    && (canManagePayments && scopeId === 'all' || canCancelHostEvent && event.organisation_id && scopeId === `org:${event.organisation_id}`));
  const cancelledLeagueContext = useMemo(() => canReviewLeagueCancellation && event.event_status === 'cancelled'
    ? { client, event, session: { user: { id: cancellationActorId } }, scopeId } : null,
  [canReviewLeagueCancellation, cancellationActorId, client, event, scopeId]);
  const [savedLeagueCancellation, setSavedLeagueCancellation] = useState(null);
  const [leagueCancellationReview, setLeagueCancellationReview] = useState(null);
  useEffect(() => {
    if (!cancelledLeagueContext) return;
    const controller = new AbortController(), isCurrent = () => !controller.signal.aborted;
    reviewNativeLeagueCancellation({ ...cancelledLeagueContext, signal: controller.signal, isCurrent })
      .then(receipt => { if (isCurrent() && receipt.state === 'cancelled') setSavedLeagueCancellation({ context: cancelledLeagueContext, receipt }); })
      .catch(() => { if (isCurrent()) setSavedLeagueCancellation(null); });
    return () => controller.abort();
  }, [cancelledLeagueContext]);
  const leagueCancellationReceipt = savedLeagueCancellation?.context === cancelledLeagueContext ? savedLeagueCancellation.receipt : null;
  const cancellationTarget = leagueCancellationReceipt || (nativeLeagueEntries && event.event_status !== 'cancelled'
    ? { kind: league.mode, round: clubRound?.number ?? null } : null);
  const leagueCancellation = canReviewLeagueCancellation && cancellationTarget ? {
    saved: Boolean(leagueCancellationReceipt),
    open: () => {
      setAction(null);
      setLeagueCancellationReview({ event, actorId: cancellationActorId, scopeId, receipt: leagueCancellationReceipt,
        expected: { kind: cancellationTarget.kind, round: cancellationTarget.round } });
    },
  } : undefined;
  const showLeagueCancellationReview = canReviewLeagueCancellation && leagueCancellationReview?.event === event
    && leagueCancellationReview.actorId === cancellationActorId && leagueCancellationReview.scopeId === scopeId;
  const tournamentCancellationAvailable = !nativeLeagueEntries && (!canManageLeague || Boolean(league?.mode));
  const cancellationGrant = !tournamentCancellationAvailable ? null : canManagePayments ? 'platform'
    : verifiedHostCancellation === hostCancellationContext ? verifiedHostCancellation : null;
  const openCancellation = cancellationGrant ? scope => {
    setAction(null);
    setCancelScope({ scope, grant: cancellationGrant });
  } : undefined;
  const closeCancellation = result => {
    setCancelScope(null);
    setLeagueCancellationReview(null);
    if (result?.refresh) onRefresh?.();
    else requestAnimationFrame(() => eventOptionsTrigger.current?.focus());
  };
  const moveActorId = session?.user?.id;
  const platformMoveScope = Boolean(moveActorId && canManagePayments && scopeId === 'all');
  const hostMoveScope = Boolean(moveActorId && !canManagePayments && canCancelHostEvent && event.organisation_id
    && scopeId === `org:${event.organisation_id}` && isHostDivisionMoveEvent(event));
  const moveContext = useMemo(() => {
    if (platformMoveScope) return { kind: 'platform', rpc: 'admin_reviewed_division_moves_available', args: { p_event_id: event.id } };
    if (hostMoveScope) return { kind: 'host', rpc: 'host_division_moves_available', args: {
      p_event: String(event.id), p_organisation: event.organisation_id,
    } };
    return null;
  }, [client, platformMoveScope, hostMoveScope, moveActorId, event.id, event.organisation_id, event.event_status]);
  const [verifiedMove, setVerifiedMove] = useState(null);
  useEffect(() => {
    if (!moveContext) return;
    const controller = new AbortController();
    async function checkMoveAvailability() {
      try {
        const { data, error } = await client.rpc(moveContext.rpc, moveContext.args).abortSignal(controller.signal);
        if (!controller.signal.aborted) setVerifiedMove(!error && data === true ? moveContext : null);
      } catch {
        if (!controller.signal.aborted) setVerifiedMove(null);
      }
    }
    checkMoveAvailability();
    return () => controller.abort();
  }, [client, moveContext]);
  const canMovePlatformEntries = moveContext?.kind === 'platform' && verifiedMove === moveContext;
  const canMoveHostEntries = moveContext?.kind === 'host' && verifiedMove === moveContext;
  const hostMoveOptions = team => canMoveHostEntries ? hostDivisionMoveOptions(event, team, divisions, draws) : null;
  const openDivisionMove = (team, stayingPlayer = null) => {
    if (stayingPlayer && !canMovePlatformEntries) return;
    const options = canManagePayments ? null : hostMoveOptions(team);
    if (!canMovePlatformEntries && !options) return;
    setAction(null);
    setMoveAction({ team, stayingPlayer, options, context: moveContext });
  };
  const closeDivisionMove = result => {
    setMoveAction(null);
    if (result?.refresh) onRefresh?.();
    else requestAnimationFrame(() => { if (document.activeElement === document.body) eventOptionsTrigger.current?.focus(); });
  };
  const hostEntryContext = useMemo(() => hostMoveScope ? {
    p_event: String(event.id), p_organisation: event.organisation_id,
  } : null, [hostMoveScope, client, event.id, event.organisation_id, event.event_status, moveActorId]);
  const [hostEntryAccess, setHostEntryAccess] = useState(null);
  useEffect(() => {
    if (!hostEntryContext) return;
    const controller = new AbortController();
    async function loadCapability(key, rpc) {
      let permitted = false;
      try {
        const { data, error } = await client.rpc(rpc, hostEntryContext).abortSignal(controller.signal);
        permitted = !error && data === true;
      } catch {
        // Backends without this operation keep its controls hidden.
      }
      if (!controller.signal.aborted) setHostEntryAccess(current => ({
        ...(current?.context === hostEntryContext ? current : { context: hostEntryContext }),
        [key]: permitted,
      }));
    }
    loadCapability('payment', 'host_manual_payments_available');
    loadCapability('paymentChange', 'host_manual_payment_changes_available');
    loadCapability('withdrawal', 'host_registration_withdrawal_available');
    loadCapability('invite', 'host_directory_invites_available');
    return () => controller.abort();
  }, [client, hostEntryContext]);
  const canHostRecordPayment = Boolean(hostEntryContext && hostEntryAccess?.context === hostEntryContext && hostEntryAccess.payment);
  const canHostWithdrawEntry = Boolean(hostEntryContext && hostEntryAccess?.context === hostEntryContext && hostEntryAccess.withdrawal);
  const canHostInvitePartner = Boolean(hostEntryContext && hostEntryAccess?.context === hostEntryContext && hostEntryAccess.invite);
  const pairedInviteEntry = action?.type === 'team' && action.team?.length === 2 ? action.registration : null;
  const inviteActorId = session?.user?.id;
  const inviteEventId = event.id;
  const inviteOrganisation = event.organisation_id;
  useEffect(() => {
    if (!hostEntryContext || !pairedInviteEntry || !inviteActorId) return;
    const controller = new AbortController();
    const signal = controller.signal;
    readHostDirectoryInvite({ client, event: { id: inviteEventId, organisation_id: inviteOrganisation },
      session: { user: { id: inviteActorId } }, scopeId, registration: pairedInviteEntry, signal })
      .then(receipt => {
        if (!signal.aborted) setSavedHostInvitation({ registration: pairedInviteEntry, context: hostEntryContext, receipt });
      }).catch(() => {
        if (!signal.aborted) setSavedHostInvitation(null);
      });
    return () => controller.abort();
  }, [client, hostEntryContext, inviteActorId, inviteEventId, inviteOrganisation, pairedInviteEntry, scopeId]);
  const currentSavedInvitation = savedHostInvitation?.context === hostEntryContext
    && savedHostInvitation?.registration === pairedInviteEntry ? savedHostInvitation.receipt : null;
  const [hostPaymentReadback, setHostPaymentReadback] = useState(null);
  useEffect(() => {
    if (!canHostRecordPayment) return;
    const controller = new AbortController();
    async function loadStatuses() {
      try {
        const { data, error } = await client.rpc('host_recorded_manual_entry_payment_statuses', hostEntryContext).abortSignal(controller.signal);
        if (controller.signal.aborted || error || !Array.isArray(data)) return;
        const knownEntries = new Set(registrations.map(row => row.id));
        const methods = new Map(data.filter(row => knownEntries.has(row?.registrationId) && ['eft', 'cash', 'comp'].includes(row.method))
          .map(row => [row.registrationId, row.method]));
        setHostPaymentReadback({ context: hostEntryContext, registrations, methods });
      } catch {
        // The registration payment badge remains available when this lookup fails.
      }
    }
    loadStatuses();
    return () => controller.abort();
  }, [canHostRecordPayment, client, hostEntryContext, registrations]);
  const recordedHostMethods = canHostRecordPayment && hostPaymentReadback?.context === hostEntryContext
    && hostPaymentReadback.registrations === registrations ? hostPaymentReadback.methods : null;
  const paymentDivisionFor = member => canHostRecordPayment && canRecordHostEntryPayment(member)
    && !['Paid', 'Comped', 'Refunded'].includes(member._paymentDisplay?.label) ? hostEntryDivision(event, member, divisions) : null;
  const canChangeHostPayment = canHostRecordPayment && hostEntryAccess?.paymentChange === true;
  const hostPaymentChange = member => canChangeHostPayment
    ? hostPaymentChangeFor(event, member, divisions, draws, recordedHostMethods?.get(member.id)) : null;
  const withdrawalDivisionFor = team => canHostWithdrawEntry ? hostWithdrawalDivision(event, team, divisions, draws) : null;
  function openHostPayment(registration, type) {
    const changing = type === 'correct' || type === 'remove-comp';
    const change = changing ? hostPaymentChange(registration) : null;
    if (changing && change?.type !== type) return;
    const division = changing ? change.division : paymentDivisionFor(registration);
    if (!division) return;
    setAction(null);
    setHostPaymentAction({ registration, type, division, previousMethod: change?.method, context: hostEntryContext });
  }
  function openHostWithdrawal(team) {
    if (!withdrawalDivisionFor(team)) return;
    setAction(null);
    setHostWithdrawalAction({ team, context: hostEntryContext });
  }
  const [query, setQuery] = useState('');
  const [licenseFilter, setLicenseFilter] = useState('All licences');
  const [divisionFilter, setDivisionFilter] = useState('All divisions');
  const rawActiveRegistrations = activeEventEntries(registrations);
  // Aggregate screenshot totals cannot establish an individual player's licence.
  const activeRegistrations = rawActiveRegistrations;
  const inviteDivisionFor = registration => canHostInvitePartner
    ? hostDirectoryInviteDivision(event, registration, activeRegistrations, divisions, draws) : null;
  function openHostInvite(registration) {
    const division = inviteDivisionFor(registration);
    if (!division) return;
    setAction(null);
    setHostInviteTarget({ registration, division, context: hostEntryContext });
  }
  function openSavedHostInvite() {
    if (!currentSavedInvitation) return;
    setAction(null);
    setHostInviteTarget({ savedInvitation: currentSavedInvitation, context: hostEntryContext });
  }
  const divisionLabelFor = row => currentDivisionLabel(row, divisions, registrationDivision);
  const divisionFeeFor = (row) => {
    const division = resolveRegistrationDivision(row, divisions);
    return Number(division?.entry_fee ?? event.category_fees?.[registrationDivision(row)] ?? event.entry_fee ?? 0);
  };
  const successPayments = payments.filter((payment) => String(payment.status || '').toLowerCase() === 'success');
  const refundByReg = new Map();
  refunds.forEach(refund => {
    const id = refund.event_registration_id;
    if (!id) return;
    const current = refundByReg.get(id) || { amount: 0, statuses: [], rows: [] };
    current.amount += Number(refund.amount || 0);
    current.statuses.push(refund.status);
    current.rows.push(refund);
    refundByReg.set(id, current);
  });
  const billableRegistrations = activeRegistrations.filter((row) => !registrationIsCompedEntry(row, successPayments));
  const paidRegistrations = activeRegistrations.filter((row) => registrationCountsAsPaid(row, refundByReg, successPayments));
  const paymentIssues = billableRegistrations.filter((row) => !registrationCountsAsPaid(row, refundByReg, successPayments)
    && String(row.payment_status).toLowerCase() !== 'refunded' && !hasBlockingProcessedRefund(row, refundByReg, payments));
  const paymentFor = (row) => findFinancePayment(successPayments, row, refunds, activeRegistrations);
  const entryAmountFor = (row) => {
    if (!registrationCountsAsPaid(row, null, successPayments)) return 0;
    return getRegistrationEntryFeePaid(paymentFor(row), row, divisionFeeFor(row));
  };
  const settlement = calculateEventSettlement({
    event, registrations: activeRegistrations, divisions, payments, refunds, entryFeeForRegistration: divisionFeeFor,
  });
  const finance = {
    totalEntries: settlement.activeEntries,
    grossCollected: settlement.cashHistory.grossEntryFees,
    entryRefunds: settlement.entryFeesRefunded,
    netEntryIncome: settlement.cashHistory.grossEntryFees - settlement.entryFeesRefunded,
    outstanding: settlement.pendingAmount,
    paid4M: settlement.paid4M,
    paidManual: settlement.paidClub,
    pending: settlement.pendingCount,
    comped: settlement.compedEntries,
  };
  const collected = finance.grossCollected;
  const outstanding = finance.outstanding;
  const uniqueRegistrations = [...new Map(activeRegistrations.map((row) => [String(row.email || personName(row)).toLowerCase().trim(), row])).values()];
  const licenseCounts = uniqueRegistrations.reduce((counts, row) => {
    const license = resolveRegistrationLicenseCategory(row.email, event.id, row._player, payments);
    counts[license] += 1;
    return counts;
  }, { full: 0, temp: 0, none: 0 });
  const hasLicenseBreakdown = uniqueRegistrations.length > 0 && !financeRestricted;
  const baseStage = managedEventStage(managedEvent);
  const reviewAccess = session?.user && event.is_manual && event.sapa_status && ['Complete', 'Live'].includes(baseStage)
    && ((canManagePayments && scopeId === 'all') || (event.organisation_id && scopeId === 'org:' + event.organisation_id));
  const lifecycle = useSapaStatus(event, reviewAccess ? { client, session, scopeId } : null, tab);
  const stage = lifecycle.stage || baseStage;
  const phase = event.event_status === 'cancelled' ? { label: stage, tone: stage === 'Archive' ? 'neutral' : 'danger' }
    : completion.loading || completion.error ? { label: completion.loading ? 'Loading status…' : 'Status unavailable', tone: 'neutral' }
    : { label: stage, tone: { Complete: 'positive', Live: 'positive', Upcoming: 'info', 'Check dates': 'amber' }[stage] || 'neutral' };
  const eventSections = [
    { name: 'Overview', label: 'Event overview sections', views: ['Overview', 'Activity log'] },
    { name: 'Players', label: 'Event player sections', views: ['Teams', 'Solo entries', 'Registrations', 'Needs attention'] },
    { name: 'Draws', label: 'Event draw sections', views: ['Draws',
      ...(canManageLeague && tab === 'League' ? ['League'] : []),
      ...(showTeamLeague ? ['Team league'] : []), ...(showClubLeague ? ['Club league'] : [])] },
    ...(eventMessages || eventHelp ? [{ name: 'Messaging', label: 'Event messaging sections',
      views: [...(eventMessages ? ['Messaging'] : []), ...(eventHelp ? ['Help requests'] : [])] }] : []),
    { name: 'Finances', views: ['Income statement'] },
  ];
  const activeSection = eventSections.find(section => section.views.includes(tab));
  const paymentDisplayFor = (row) => {
    const recordedMethod = recordedHostMethods?.get(row.id);
    if (recordedMethod === 'comp' || registrationIsCompedEntry(row, successPayments)) {
      return { label: 'Comped', tone: 'violet', detail: 'Complimentary entry', detailTone: 'violet' };
    }
    if (recordedMethod === 'eft' || recordedMethod === 'cash') {
      return { label: 'Paid', tone: 'positive', detail: recordedMethod === 'eft' ? 'EFT to organiser' : 'Cash to organiser', detailTone: 'amber' };
    }
    if (!registrationCountsAsPaid(row, null, successPayments)) return { label: 'Pending', tone: 'warning', detail: 'Payment outstanding', detailTone: 'amber' };
    const payment = paymentFor(row);
    if (!payment && financeRestricted) return { label: 'Paid', tone: 'positive', detail: 'Payment source unavailable', detailTone: 'neutral' };
    const payer = resolveRegistrationPayer(payment, row);
    const payerRow = payer.payerEmail ? activeRegistrations.find((item) => String(item.email || '').toLowerCase() === payer.payerEmail) : null;
    const method = resolveRegistrationPaymentMethod(row, payment);
    if (payer.isPartnerPaid) return { label: 'Paid', tone: 'positive', detail: `Paid by ${payerRow ? personName(payerRow) : 'partner'}`, detailTone: 'info' };
    if (isExplicitAdminMarkedPayment(payment) || (!isPaystackPaymentMethod(method) && method)) return { label: 'Paid', tone: 'positive', detail: 'Manual / EFT', detailTone: 'amber' };
    return { label: 'Paid', tone: 'positive', detail: 'Via Paystack', detailTone: 'neutral' };
  };
  const teamFor = (row) => {
    const rowEmail = String(row.email || '').toLowerCase();
    const partnerEmail = String(row.partner_email || '').toLowerCase();
    const partnerName = String(row.partner_name || '').toLowerCase().trim();
    const nativeSeeded = nativeSeedTargets.has(String(resolveRegistrationDivision(row, divisions)?.id));
    const partner = activeRegistrations.find((candidate) => {
      if (String(candidate.id) === String(row.id) || !registrationsShareDivision(candidate, row, divisions)) return false;
      const candidateEmail = String(candidate.email || '').toLowerCase();
      if (nativeSeeded && partnerEmail) return candidateEmail.trim() === partnerEmail.trim();
      return (partnerEmail && candidateEmail === partnerEmail)
        || (!nativeSeeded && partnerName && personName(candidate).toLowerCase().trim() === partnerName)
        || (rowEmail && String(candidate.partner_email || '').toLowerCase() === rowEmail);
    });
    const members = partner ? [row, partner] : [row];
    return members.map((member) => {
      const payment = paymentFor(member);
      const metadata = normalizePaymentMetadata(payment?.metadata);
      return { ...member, _editablePayment: canManagePayments && canCorrectManualPayment(payment, member) ? payment : null,
        _canUnmark: isExplicitAdminMarkedPayment(payment) && !resolveRegistrationPayer(payment, member).isPartnerPaid, _paymentDisplay: paymentDisplayFor(member), _paymentNote: metadata.note || metadata.payment_note || null, _entryAmount: financeRestricted ? null : entryAmountFor(member) };
    });
  };
  useEffect(() => {
    if (!initialAction && !initialRegistrationId) {
      handledRegistrationLink.current = null;
      return;
    }
    const key = `${event.id}:${initialAction || ''}:${initialRegistrationId || ''}:${initialDivisionId || ''}`;
    if (handledRegistrationLink.current === key) return;
    if (initialAction === 'registration-settings') {
      if (!canEditRegistrationSettings) return;
      setTab('Registrations');
      setDetailsSection('Registration');
      onOpenRegistrationSettings?.();
    } else if (fromTournamentPlayers) {
      if (!canAddEntry || !tournamentEntryOpen) return;
      setTab('Registrations');
      setAction({ type: 'add', divisionId: initialDivisionId });
    } else if (initialAction === 'add') {
      if (!canAddEntry) return;
      setTab(current => current === 'Overview' ? 'Teams' : current);
      setAction({ type: 'add' });
    } else {
      const linked = registrations.find(row => String(row.id) === initialRegistrationId && String(row.event_id) === String(event.id)
        && (!managingTournamentEntry || tournamentEntryDivision && registrationMatchesDivision(row, tournamentEntryDivision, divisions)));
      if (!linked) return;
      setTab('Registrations');
      setAction({ type: 'team', registration: linked, team: teamFor(linked) });
    }
    handledRegistrationLink.current = key;
  }, [event.id, initialAction, initialRegistrationId, initialDivisionId, fromTournamentPlayers, managingTournamentEntry, tournamentEntryDivision, divisions, canAddEntry, tournamentEntryOpen, canEditRegistrationSettings, registrations, teamFor, onOpenRegistrationSettings]);
  const teams = [];
  const assignedTeamIds = new Set();
  activeRegistrations.forEach((row) => {
    if (assignedTeamIds.has(String(row.id))) return;
    const team = teamFor(row);
    team.forEach((member) => assignedTeamIds.add(String(member.id)));
    teams.push(team);
  });
  const soloEntries = teams.filter(isSoloTeam).map(team => team[0]);
  const filteredRegistrations = activeRegistrations.filter((row) => {
    const eligibility = registrationEligibility(row).label;
    const haystack = `${personName(row)} ${row.partner_name || ''} ${row.email || ''} ${divisionLabelFor(row)} ${registrationDivision(row)}`.toLowerCase();
    return haystack.includes(query.toLowerCase())
      && (licenseFilter === 'All licences' || eligibility === licenseFilter)
      && (divisionFilter === 'All divisions' || divisionLabelFor(row) === divisionFilter);
  });
  const filteredIds = new Set(filteredRegistrations.map((row) => String(row.id)));
  const teamGroups = groupTeamDivisions(teams, divisions, registrationDivision, filteredIds, divisionFilter,
    Boolean(query.trim()) || licenseFilter !== 'All licences', nativeSeedTargets, seedData);
  const canMovePlayerFromPair = canMovePlatformEntries && action?.type === 'team'
    && isExactMovePair(action.team, activeRegistrations, divisions);
  const currentTeamRegistration = action?.type === 'team'
    ? activeRegistrations.find(row => String(row.id) === String(action.registration.id)) : null;
  const teamSeeding = action?.type === 'team' ? nativeTeamSeeding(currentTeamRegistration ? teamFor(currentTeamRegistration) : null,
    resolveRegistrationDivision(currentTeamRegistration ?? action.registration, divisions), nativeSeedTargets, seedData) : null;
  const modalAction = action?.type === 'team'
    ? { ...action, team: action.team.map(member => ({ ...member, _paymentDisplay: paymentDisplayFor(member) })) } : action;
  const activityItems = activity.filter(row => String(row.event_id) === String(event.id));
  const canReadPrivateActivity = canManagePayments && scopeId === 'all';
  const drawForDivision = division => currentDrawForDivision(draws, division);
  const openDivisionDraw = onOpenTournament && tournamentWorkspaces.includes('draws') ? division => {
    setAction(null);
    onOpenTournament(division, 'draws');
  } : undefined;
  const exportEvent = (kind) => {
    if (kind === 'finance') { setAction(null); setTab('Income statement'); return; }
    const rows = [['Player', 'Partner', 'Division', 'Payment', 'Licence', 'Status'], ...activeRegistrations.map((row) => [personName(row), row.partner_name || '', divisionLabelFor(row), normalizePayment(row), registrationEligibility(row).label, row.status || 'registered'])];
    const csv = rows.map(row => row.map(safeCsvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${eventName(event).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${kind}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const toolbar = <div className="ap-event-toolbar"><label className="ap-filter-search"><Search size={16} /><span className="ap-visually-hidden">Search event players</span><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search player, partner, email or division" /></label><SearchableDropdown value={licenseFilter} onChange={(e) => setLicenseFilter(e.target.value)} aria-label="Filter by licence"><option>All licences</option><option>Full licence</option><option>Temporary</option><option>No licence</option><option>Not available</option></SearchableDropdown><SearchableDropdown value={divisionFilter} onChange={(e) => setDivisionFilter(e.target.value)} aria-label="Filter by division"><option>All divisions</option>{divisions.map((division) => <option key={division.id}>{division.name || division.division_name}</option>)}</SearchableDropdown></div>;

  const overview = <div className="ap-command-centre-grid ap-live-event-grid">
    <section className="ap-section ap-live-summary"><div className="ap-section-heading"><div><p className="ap-kicker">Event outcome</p><h2>{phase.label} operations</h2></div><Status tone={event.sapa_status ? tierTone(event.sapa_status) : phase.tone}>{event.sapa_status || phase.label}</Status></div><div className="ap-health-grid">{clubRound
      ? <div><strong>{clubPlayerCount}</strong><span>Round {clubRound.number} players</span><small>{clubEntries.length} saved {clubEntryLabel}</small></div>
      : <div><strong>{finance.totalEntries}</strong><span>Player entries</span><small>{finance.uniquePlayers} unique players</small></div>}
      <div><strong>{formatMoney(finance.netEntryIncome)}</strong><span>{clubRound ? 'Net booking income' : 'Net entry income'}</span><small>{formatMoney(collected)} gross collected</small></div>
      <div className={outstanding > 0 ? 'is-risk' : ''}><strong>{formatMoney(outstanding)}</strong><span>{clubRound ? 'Outstanding booking balance' : 'Outstanding'}</span><small>{finance.pending} unpaid {clubRound ? (finance.pending === 1 ? 'booking' : 'bookings') : (finance.pending === 1 ? 'entry' : 'entries')}</small></div></div><div className="ap-license-strip" aria-label="SAPA licence breakdown"><span className="is-full"><b>{hasLicenseBreakdown ? licenseCounts.full : '-'}</b><small>Full licence</small></span><span className="is-temp"><b>{hasLicenseBreakdown ? licenseCounts.temp : '-'}</b><small>Temporary</small></span><span className="is-none"><b>{hasLicenseBreakdown ? licenseCounts.none : '-'}</b><small>No licence</small></span></div><dl className="ap-details-list ap-event-facts"><div><dt>Dates</dt><dd>{formatDate(event.start_date)} - {formatDate(event.end_date || event.start_date)}</dd></div><div><dt>Organisation</dt><dd>{event.organisations?.name || event.organiser_name || 'Not recorded'}</dd></div><div><dt>Host club</dt><dd>{event.clubs?.short_name || event.clubs?.name || event.venue || 'Not recorded'}</dd></div><div><dt>Venue</dt><dd>{event.venue || event.city || 'Not recorded'}</dd></div><div><dt>Registration closed</dt><dd>{formatDate(event.registration_closes_at)}</dd></div><div><dt>RankedIn</dt><dd>{event.rankedin_id ? `Tournament ${event.rankedin_id}` : 'Not linked'}</dd></div></dl></section>
    {clubRound ? <section className="ap-section ap-live-divisions">
      <div className="ap-section-heading"><div><p className="ap-kicker">Competition</p><h2>Round {clubRound.number} pools</h2></div>
        <button className="ap-text-button" onClick={() => setTab('Club league')}>Open Club League <ArrowRight size={15} /></button></div>
      <div className="ap-division-list">{clubRound.pools.length ? clubRound.pools.map(pool => <div key={pool.id}>
        <span><b>{pool.name}</b></span><strong>{pool.entries.length}<small>{pool.entries.length === 1 ? clubEntryLabels[0] : clubEntryLabels[1]}</small></strong>
      </div>) : <p className="ap-empty-inline">No pools saved for this round.</p>}</div>
    </section> : <section className="ap-section ap-live-divisions"><div className="ap-section-heading"><div><p className="ap-kicker">Competition</p><h2>Divisions</h2></div><button className="ap-text-button" onClick={() => setTab('Draws')}>View draws <ArrowRight size={15} /></button></div><div className="ap-division-list">{divisions.length ? divisions.map((division) => { const name = division.name || division.division_name || 'Unnamed division'; const count = activeRegistrations.filter((row) => registrationMatchesDivision(row, division, divisions)).length; return <button className="ap-division-button" key={division.id || name} onClick={() => setAction({ type: 'draw', division, draw: drawForDivision(division) })}><span><b>{name}</b><small>{division.format || division.type || 'Tournament division'}</small></span><strong>{count}<small> entries</small></strong><ChevronRight size={16} /></button>; }) : <div className="ap-empty-inline">No division records were returned.</div>}</div></section>}
    {canAwardQuickPoints && event.is_manual && event.is_quick_event && !event.cancelled_at && event.event_status !== 'cancelled'
      && event.sapa_status && event.sapa_status !== 'None' && <QuickEventAwards
        key={JSON.stringify([session?.user?.id, event.id, event.sapa_status, event.points, event.end_date])}
        client={client} event={event} />}
    <section className="ap-section ap-operational-feed"><div className="ap-section-heading"><div><p className="ap-kicker">{clubRound ? 'Booking ledger' : 'Registration ledger'}</p><h2>{clubRound ? 'Booking health' : 'Entry health'}</h2><button className="ap-text-button" onClick={() => setTab('Solo entries')}>{soloEntries.length} solo entries · View players <ArrowRight size={15} /></button></div><button className="ap-text-button" onClick={() => setTab('Registrations')}>{clubRound ? 'Open bookings' : 'Open registrations'} <ArrowRight size={15} /></button></div><div className="ap-ledger-summary"><span><b>{finance.paid4M + finance.paidManual}</b> paid</span><span><b>{paymentIssues.length}</b> outstanding</span><span><b>{registrations.length - rawActiveRegistrations.length}</b> withdrawn</span></div>{paymentIssues.length > 0 ? <button className="ap-inline-alert" onClick={() => setTab('Needs attention')}><AlertCircle size={19} /><span><b>{paymentIssues.length} registration{paymentIssues.length === 1 ? '' : 's'} need attention</b><small>Inspect payment and eligibility state.</small></span><ArrowRight size={17} /></button> : <div className="ap-clear-state"><CheckCircle2 size={17} /><span><b>No open payment exceptions</b><small>The loaded registration ledger is settled.</small></span></div>}</section>
    <section className="ap-section ap-activity"><div className="ap-section-heading"><div><p className="ap-kicker">Audit trail</p><h2>Latest activity</h2></div><button className="ap-text-button" onClick={() => setTab('Activity log')}>View all</button></div><ol>{activityItems.slice(0, 4).map((item) => <li key={item.id}><span /><div><b>{displayValue(item.summary || item.action, 'Event update')}</b><small>{formatDate(item.created_at)}, {displayValue((canReadPrivateActivity && item.actor_email) || item.actor_role, 'System')}</small></div></li>)}</ol></section>
  </div>;

  const mobile = useAdminMobile();
  const memberPayment = member => <span key={member.id}>
    <Status tone={member._paymentDisplay.tone}>{member._paymentDisplay.label}</Status>
    <small className={`ap-payment-source ap-payment-source--${member._paymentDisplay.detailTone || 'neutral'}`}>{member._paymentDisplay.detail}</small>
    {member._paymentNote && <button className="ap-note-trigger" title="View payment note" aria-label={`Payment note for ${personName(member)}`}
      onClick={() => setAction({ type: 'note', registration: member, note: member._paymentNote })}><Info size={16} aria-hidden="true" /></button>}
    {canManagePayments && member._canUnmark && member._paymentDisplay.label === 'Comped' &&
      <button className="ap-comp-remove" onClick={() => setPaymentAction({ type: 'unmark', registration: member })}>
        <RotateCcw size={12} aria-hidden="true" />Remove comp</button>}
  </span>;
  const memberAmount = member => member._entryAmount == null ? 'Not available' : formatMoney(member._entryAmount);
  const memberLicence = member => {
    const eligibility = registrationEligibility(member);
    return <Status key={member.id} tone={eligibility.tone}>{eligibility.label}</Status>;
  };
  const players = <><div className="ap-tab-heading"><h2>Teams</h2></div>{toolbar}<EventTeamDivisions groups={teamGroups} personName={personName} registrationEligibility={registrationEligibility} formatMoney={formatMoney} renderTeam={({ players: team, seed, totalPoints }) => {
    const lead = team[0];
    return <div className="ap-team-row" key={team.map((member) => member.id).join('-')}><button className="ap-team-ident" onClick={() => setAction({ type: 'team', registration: lead, team })}><span>{seed ?? '—'}</span><i>{totalPoints?.toLocaleString('en-ZA') ?? '—'}</i></button>
      <div className="ap-team-names">{team.map(member => <div className="ap-team-member-entry" key={member.id}>
        <button type="button" className="ap-event-person" onClick={() => setAction({ type: 'team', registration: lead, team })}>
          <EventPlayerAvatar player={member._player} name={personName(member)} />
          <span><b>{personName(member)}</b><small>{entryContactLabel(member.email, 'Contact protected')}</small></span>
        </button>
        <EventTeamGroupStatus name={personName(member)} registration={member} checklist={teamGroupChecklist}
          canEdit={canUpdateTeamGroup} onRefresh={onRefresh} />
        {mobile && <dl className="ap-member-facts">
          <div><dt>Payment</dt><dd className="ap-team-payment-status">{memberPayment(member)}</dd></div>
          <div><dt>Amount paid</dt><dd>{memberAmount(member)}</dd></div>
          <div><dt>Licence</dt><dd>{memberLicence(member)}</dd></div>
        </dl>}
      </div>)}</div>
      {!mobile && <>
        <span className="ap-stacked-status ap-team-payment-status">{team.map(memberPayment)}</span>
        <span className="ap-team-amounts">{team.map(member => <b key={member.id}>{memberAmount(member)}</b>)}</span>
        <span className="ap-stacked-status">{team.map(memberLicence)}</span>
      </>}
      <span className="ap-row-actions">{(canMovePlatformEntries || !canManagePayments && hostMoveOptions(team)) && <button onClick={() => openDivisionMove(team)}><Shuffle size={14} /> Move</button>}{canManagePayments && <button className="is-danger" onClick={() => setRemoveAction(team)}><Trash2 size={14} /> Remove</button>}{withdrawalDivisionFor(team) && <button type="button" className="is-danger" onClick={() => openHostWithdrawal(team)}><Trash2 size={14} aria-hidden="true" /> Withdraw</button>}</span></div>;
  }} /><p className="ap-table-foot">{nativeSeedTargets.size
    ? '4M-seeded divisions use the seed and team points from the published draw.'
    : 'Teams use the division’s selected ranking source. Missing category rankings count as zero.'} Click a team to inspect both players.</p></>;

  const registrationTable = useTableSort([
    ['Player', personName], ['Partner', row => row.partner_name || 'Partner needed'],
    ['Division', registrationDivision], ['Licence', row => registrationEligibility(row).label],
    ['Payment', row => { const { label, detail } = paymentDisplayFor(row); return [label, detail]; }],
    ['Submitted', row => Date.parse(row.created_at)], [''],
  ], { grid: true });
  const registrationList = <><div className="ap-tab-heading"><div><h2>Registrations list</h2><p>Review the player record, partner, licence and payment source together.</p></div><div className="ap-heading-actions">{returnToTournamentPlayers && <button type="button" className="ap-secondary" onClick={returnToTournamentPlayers}><ArrowLeft size={16} /> Back to tournament players</button>}{canEditRegistrationSettings && <button ref={registrationSettingsTrigger} className="ap-secondary" onClick={() => openEventDetails('Registration')}>Registration settings</button>}{canOpenRegistrations && <button className="ap-secondary" onClick={() => go('registrations', { event })}>Open full workspace <ExternalLink size={15} /></button>}</div></div>{fromTournamentPlayers && !tournamentEntryOpen && <p role="status">This tournament division is unavailable for new entries.</p>}{toolbar}<section className="ap-section ap-event-demo-table">
    {registrationTable.mobileSort}
    <div className="ap-registration-demo-row ap-event-demo-head">{registrationTable.headers}</div>
    {registrationTable.order(filteredRegistrations).slice(0, 50).map(row => {
      const payment = paymentDisplayFor(row);
      const eligibility = registrationEligibility(row);
      return <button className="ap-registration-demo-row" key={row.id} onClick={() => setAction({ type: 'team', registration: row, team: teamFor(row) })}>
        <span className="ap-registration-person">
          <EventPlayerAvatar player={row._player} name={personName(row)} />
          <span><b>{personName(row)}</b><small>{entryContactLabel(row.email, 'Contact protected')}</small></span>
        </span>
        <span className="ap-registration-person">
          <EventPlayerAvatar player={teamFor(row).find(member => member.id !== row.id)?._player || row._partnerPlayer} name={row.partner_name || 'Partner needed'} />
          <span><b>{row.partner_name || 'Partner needed'}</b><small>{entryContactLabel(row.partner_email)}</small></span>
        </span>
        <span data-field="Division"><b>{registrationDivision(row)}</b></span>
        <span data-field="Licence"><Status tone={eligibility.tone}>{eligibility.label}</Status></span>
        <span data-field="Payment" className="ap-payment-cell"><Status tone={payment.tone}>{payment.label}</Status>
          <small className={`ap-payment-source ap-payment-source--${payment.detailTone || 'neutral'}`}>{payment.detail}</small>
        </span>
        <span data-field="Submitted"><b>{formatDate(row.created_at, { year: undefined })}</b><small>{isDummyEventPlayerEmail(row.email) ? 'Staff entry' : 'Online entry'}</small></span>
        <ChevronRight size={16} />
      </button>;
    })}
  </section><p className="ap-table-foot">Showing {Math.min(50, filteredRegistrations.length)} of {filteredRegistrations.length} matching registrations.</p></>;

  const canPublishDraw = canRequestDrawPublication(event, { canOperateHostDraw, assignedDrawScoring, tournamentWorkspaces });
  const publicationRequest = useMemo(() => canPublishDraw ? createPublicationRequest(client, {
    userId: session?.user?.id, scopeId,
    hostEvent: canOperateHostDraw ? { id: event.id, organisationId: event.organisation_id } : undefined,
  }) : undefined, [canPublishDraw, canOperateHostDraw, client, scopeId, event.id, event.organisation_id, session?.user?.id]);
  const drawWorkspace = <EventDrawWorkspace event={event} divisions={divisions} draws={draws} tournamentWorkspaces={tournamentWorkspaces}
    publicationRequest={publicationRequest} onRefresh={onRefresh}
    registrationCount={division => activeRegistrations.filter(row => registrationMatchesDivision(row, division, divisions)).length}
    onOpenTournament={onOpenTournament} onDrawDetails={(division, draw) => setAction({ type: 'draw', division, draw })}
    onGroupDraw={canAddEntry ? (division, draw) => setGroupDraw({ division, draw }) : undefined}
    onNativeOperations={canOperateNativeDraw ? () => setDrawOperations(true) : undefined}
    nativeOperationsLabel={canScoreAssignedDraw ? 'Manage matches' : undefined}
    onRehearsal={openRehearsal} onRankedinSync={canSyncRankedin ? () => setAction({ type: 'sync' }) : undefined} />;

  const incomeStatement = canReadEventStatement ? <>
    {canReadClubFees && <NativeClubLeagueFees client={client} session={session} scopeId={scopeId} event={event} readOnly />}
    <EventIncomeStatement key={`${scopeId}:${event.id}:${session?.user?.id}`}
      client={client} session={session} scopeId={scopeId} eventId={event.id} onRequestPayout={onOpenPayouts}
      includeClubFees={canReadClubFees} canManagePayments={canManagePayments}
      onSettlementRefresh={event.event_status === 'cancelled' ? onRefresh : lifecycle.reload}
      onRegistration={row => { const registration = registrations.find(candidate => candidate.id === row.id) || row; setAction({ type: 'team', registration, team: teamFor(registration) }); }}/>
  </>
    : <section className="ap-section ap-live-loading"><h2>Income statement access is required</h2>
      {onOpenFinance && <button className="ap-secondary" onClick={onOpenFinance}>Open finance reports</button>}</section>;

  const history = <EventActivityLog event={event} activity={activityItems} includePrivate={canReadPrivateActivity} />;
  const attentionList = <EventAttentionList rows={paymentIssues.map(row => ({ id: row.id, name: personName(row), partner: row.partner_name, division: divisionLabelFor(row), issue: paymentDisplayFor(row).detail || 'Payment needs review', eligibility: registrationEligibility(row).label }))} onBack={() => setTab('Overview')} onOpen={id => { const registration = paymentIssues.find(row => row.id === id); if (registration) setAction({ type: 'team', registration, team: teamFor(registration) }); }}/>;
  const soloList = <EventAttentionList solo rows={soloEntries.map(row => ({ id: row.id, name: personName(row), division: divisionLabelFor(row), issue: 'Solo · No partner recorded', eligibility: registrationEligibility(row).label, canMove: canMovePlatformEntries || !canManagePayments && Boolean(hostMoveOptions([row])) }))} onBack={() => setTab('Overview')}
    onMove={id => { const registration = soloEntries.find(row => row.id === id); if (registration) openDivisionMove([registration]); }}
    onOpen={id => { const registration = soloEntries.find(row => row.id === id); if (registration) setAction({ type: 'team', registration, team: teamFor(registration) }); }}/>;
  const sections = { 'Solo entries': soloList, Overview: overview, Teams: players, Registrations: registrationList, 'Needs attention': attentionList, Draws: drawWorkspace, Messaging: eventMessages, 'Help requests': eventHelp, 'Income statement': incomeStatement, 'Activity log': history,
    League: <section className="ap-section ap-league-panel"><header><div><h2>League workspace</h2>
      {league?.mode === 'choice' && <p>Choose how this event will run. The first saved setup sets the format.</p>}</div></header>
      {!league ? <RecordLoading label="Checking this event’s league format…"/>
        : league.error ? <><p role="alert">{league.error}</p><button className="ap-secondary" type="button" onClick={reloadLeague}>Check again</button></>
        : <div className="ap-league-nav">
          <button className="ap-primary" type="button" onClick={() => setTab('Club league')}>Set up Club League</button>
          <button className="ap-secondary" type="button" onClick={() => setTab('Team league')}>Set up team league</button>
        </div>}
    </section>,
    'Team league': showTeamLeague && <NativeTeamLeagueWorkspace key={`${scopeId}:${event.id}:${session.user.id}`}
      client={client} event={event} session={session} scopeId={scopeId} initialSeason={league.team}
      onSaved={team => setLeagueView(value => value?.mode === 'choice' ? { ...value, mode: 'team', team } : value)} />,
    'Club league': showClubLeague && <NativeClubLeagueWorkspace key={`${scopeId}:${event.id}:${session.user.id}:${leagueReload}`}
      client={client} event={event} session={session} scopeId={scopeId} initialSeason={league.club} onReload={reloadLeague}
      onSaved={club => setLeagueView(value => ({ ...value, mode: 'club', club }))} /> };

  const summaryMetrics = <>
    <span><b data-tone="entries">{finance.totalEntries}</b> {clubRound ? 'total' : 'entries'}</span>
    <span><b data-tone="paid">{finance.paid4M + finance.paidManual}</b> paid</span>
    <span><b data-tone={finance.netEntryIncome < 0 ? 'attention' : 'income'}>{formatMoney(finance.netEntryIncome)}</b> {clubRound ? 'net income' : 'net entry income'}</span>
    <span><b data-tone={outstanding > 0 ? 'attention' : 'neutral'}>{formatMoney(outstanding)}</b> outstanding</span>
  </>;
  const tabCounts = {
    Teams: { count: teams.length, tone: 'entries' },
    'Solo entries': { count: soloEntries.length, tone: 'solo' },
    'Needs attention': { count: paymentIssues.length, tone: 'attention' },
  };
  return <><section className="ap-event-demo-header">
    <div className="ap-event-demo-top">
      <button className="ap-back-button" onClick={() => go('events')}><ArrowLeft size={16} /> Events</button>
      <div className="ap-event-title">
        <span>Operate / Events</span><h1>{eventName(event)}</h1>
        <p><CalendarDays size={14} /> {formatDate(event.start_date)} - {formatDate(event.end_date || event.start_date)}<i />
          <MapPin size={14} /> {event.venue || event.city || 'Venue to confirm'}</p>
      </div>
      <div className="ap-event-demo-actions">
        {!canManageLeague && operationAccess && !completion.loading && !completion.error &&
          <EventCompletionControl client={client} session={session} scopeId={scopeId} event={managedEvent}
            onSaved={receipt => setCompletion({ loading: false, value: receipt.completed_at })}
            onClose={result => { if (result?.refresh) onRefresh?.(); }} />}
        {canManageLeague && tab !== leagueTab && <button className="ap-primary" onClick={() => setTab(leagueTab)}>
          <Users size={16} />{leagueTab === 'Team league' ? 'Manage team league' : leagueTab === 'Club league' ? 'Manage Club League' : 'Manage league'}
        </button>}
        {canSyncRankedin && <button className="ap-secondary" data-tour="event-sync" onClick={() => setAction({ type: 'sync' })}><RefreshCw size={16} /> Sync</button>}
        <button className="ap-secondary" data-tour="event-export" onClick={() => setAction({ type: 'export' })}><Download size={16} /> Export</button>
        <button ref={eventOptionsTrigger} className="ap-icon-button" onClick={() => setAction({ type: 'settings' })} aria-label="Event options"><MoreHorizontal size={18} /></button>
      </div>
    </div>
    <div className={clubRound ? "ap-event-demo-meta ap-club-event-meta" : "ap-event-demo-meta"}>
      <Status tone={phase.tone}>{phase.label}</Status>
      {stage === 'Cancelled' && <small>{event.cancellation_refund_status === 'needs_attention' ? 'Refunds need attention' : 'Refunds pending'}</small>}
      {lifecycle.error && <button className="ap-text-button" onClick={lifecycle.reload}>Retry SAPA status</button>}
      {clubRound ? <>
        <div className="ap-event-meta-group" role="group" aria-label={clubRosterLabel}>
          <span>{clubRosterLabel}</span><span><b data-tone="entries">{clubEntries.length}</b> {clubEntryLabel}</span><span><b data-tone="entries">{clubPlayerCount}</b> {clubPlayerCount === 1 ? 'player' : 'players'}</span>
        </div>
        <div className="ap-event-meta-group" role="group" aria-label="Booking finances">
          <span>Bookings</span>{summaryMetrics}
        </div>
      </> : summaryMetrics}
    </div>
    <div className="ap-record-tabs" role="tablist" aria-label="Event record sections">
      {eventSections.map(section => <button type="button" key={section.name} role="tab" data-tour-tab={section.name}
        aria-selected={activeSection === section} onClick={() => setTab(section.views[0])}>
        {section.name}
        {section.name === 'Messaging' && <EventMessagingTabCount
          showEventMessages={Boolean(eventMessages)} showHelpRequests={Boolean(eventHelp)} />}
      </button>)}
    </div>
    {activeSection.views.length > 1 && <div className="ap-event-subnav">
      <div className="ap-record-tabs" role="tablist" aria-label={activeSection.label}>
        {activeSection.views.map(view => <button type="button" key={view} role="tab" data-tour-tab={view}
          aria-selected={tab === view} onClick={() => setTab(view)}>
          {({ Overview: 'Summary', Draws: 'Tournament draws', Messaging: 'Event messages' })[view] || view}
          {tabCounts[view] && <span className="ap-tab-count" data-tone={tabCounts[view].count ? tabCounts[view].tone : 'neutral'}>{tabCounts[view].count}</span>}
          {view === 'Messaging' && <EventTabCount kind="messaging" />}
          {view === 'Help requests' && <EventTabCount kind="help" />}
        </button>)}
      </div>
      {activeSection.name === 'Players' && canAddEntry && <button type="button" className="ap-primary" data-tour="add-entry"
        onClick={() => setAction({ type: 'add' })}><UserPlus size={16} /> Add player / team</button>}
    </div>}
  </section>
  <SapaLifecycle key={[event.id,event.sapa_review_key,session?.user?.id,scopeId].join('/')} {...{event, client, session, scopeId}}
    platform={canManagePayments} refresh={onRefresh} cancel={openCancellation}
    entries={activeRegistrations.filter(row => row.status === 'registered').length}
    openDraws={openDivisionDraw && divisions.length ? () => openDivisionDraw(divisions[0]) : null} />
  <AnimatePresence mode="wait" initial={false}><Motion.div key={tab} initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: .14 }}>{sections[tab]}</Motion.div></AnimatePresence><AnimatePresence>{action && action.type !== 'sync' && (!action.divisionId || canAddEntry && tournamentEntryOpen) && <EventDemoModal canExportFinance={canReadEventStatement} entryAccess={{ client, expectedUserId: session?.user?.id, scopeId }} action={modalAction} event={event} divisions={divisions} teamSeeding={teamSeeding} onClose={result => { setAction(null); if (result?.refresh) onRefresh?.(); }} onMove={canMovePlatformEntries || !canManagePayments && hostMoveOptions(action.team) ? openDivisionMove : undefined}
    onMovePlayer={canMovePlayerFromPair ? (player, stayingPlayer) => openDivisionMove([player], stayingPlayer) : undefined} onRemove={canManagePayments ? team => { setAction(null); setRemoveAction(team); } : withdrawalDivisionFor(action.team) ? openHostWithdrawal : undefined}
    removeLabel={canManagePayments ? undefined : action.team?.length === 2 ? 'Withdraw team' : 'Withdraw player'}
    canRecordHostPayment={canHostRecordPayment ? paymentDivisionFor : undefined} hostPaymentChange={hostPaymentChange} onRecordHostPayment={openHostPayment} onMerge={operationAccess && action?.registration && eligibleRegistrationTeamPartners(action.registration, activeRegistrations, divisions).length ? row => { setAction(null); setTeamOperation({ action: 'merge', registration: row }); } : undefined} onSplit={operationAccess && action?.registration && findRegistrationTeammate(action.registration, activeRegistrations, divisions) ? row => { setAction(null); setTeamOperation({ action: 'split', registration: row }); } : undefined} onPair={canManagePayments && action?.registration && isAvailableSolo(action.registration, activeRegistrations)
      ? row => { setAction(null); setPairTarget(row); } : inviteDivisionFor(action.registration) ? openHostInvite : undefined}
    onMatchProfileName={canMatchProfileName ? setProfileNameReview : undefined} profileNameReviewOpen={Boolean(profileNameReview)}
    onViewPartnerInvitation={currentSavedInvitation ? openSavedHostInvite : undefined} onEditDetails={canManagePayments || canEditOrganisationEvent ? () => openEventDetails('Details') : undefined} onCancelScope={openCancellation} leagueCancellation={leagueCancellation} onReturnToTournamentPlayers={action.divisionId ? returnToTournamentPlayers : undefined} onSaveEntry={canAddEntry ? draft => saveEventEntry(event, draft, { client, session, scopeId }) : undefined} onReplace={canAddEntry ? (team, registration) => { setAction(null); setReplacement({ team, registration }); } : undefined} onMessages={eventMessages ? () => { setAction(null); setTab('Messaging'); } : undefined}
    onHelp={eventHelp ? () => { setAction(null); setTab('Help requests'); } : undefined} onRehearsal={openRehearsal} onOpenDraw={openDivisionDraw} onExport={exportEvent} onPaymentAction={canManagePayments ? (member, type) => { setAction(null); setPaymentAction({ registration: member, type }); } : null} />}</AnimatePresence>{canAddEntry && replacement && <EventReplacementDialog client={client} session={session} scopeId={scopeId} event={event} team={replacement.team} initialRegistrationId={replacement.registration.id} onClose={result => { setReplacement(null); if (result?.refresh) onRefresh?.(); }} />}
    {canMatchProfileName && profileNameReview && <RegistrationProfileNameDialog
      client={client} session={session} scopeId={scopeId} event={event} registration={profileNameReview}
      onClose={result => {
        setProfileNameReview(null);
        if (result?.refresh) {
          setAction(null);
          onRefresh?.();
        }
      }} />}
    {rehearsing && <EventRehearsal client={client} session={session} event={event} onClose={() => setRehearsing(false)} />}{canOperateNativeDraw && drawOperations && <NativeDrawOperationsDialog key={`${event.id}:${scopeId}:${session?.user?.id}:${canScoreAssignedDraw}`} client={client} session={session} scopeId={scopeId} event={event} divisions={divisions} assigned={canScoreAssignedDraw} onClose={result => { setDrawOperations(false); if (result?.refresh) onRefresh?.(); }} />}{canAddEntry && groupDraw && <EventGroupDrawDialog client={client} session={session} scopeId={scopeId} event={event} division={groupDraw.division} draw={groupDraw.draw} onClose={result => { setGroupDraw(null); if (result?.refresh) onRefresh?.(); }} />}{canManagePayments && paymentAction && <EventPaymentDialog key={String(paymentAction.registration.id) + paymentAction.type} action={paymentAction} client={client} session={session} scopeId={scopeId} event={event} divisions={divisions} onClose={result => { setPaymentAction(null); if (result?.refresh) onRefresh?.(); }}/>}
  {canHostRecordPayment && hostPaymentAction?.context === hostEntryContext
    && (!hostPaymentAction.previousMethod || canChangeHostPayment) && <HostEntryPaymentDialog
    key={hostPaymentAction.registration.id} action={hostPaymentAction} client={client} session={session} scopeId={scopeId}
    event={event} division={hostPaymentAction.division} onClose={result => { setHostPaymentAction(null); if (result?.refresh) onRefresh?.(); }} />}
  {(canHostInvitePartner || hostInviteTarget?.savedInvitation) && hostInviteTarget?.context === hostEntryContext && <HostDirectoryInviteDialog
    key={hostInviteTarget.savedInvitation?.reviewToken || hostInviteTarget.registration.id}
    client={client} session={session} scopeId={scopeId} event={event} {...hostInviteTarget}
    onClose={result => { setHostInviteTarget(null); if (result?.refresh) onRefresh?.(); }} />}
  {canHostWithdrawEntry && hostWithdrawalAction?.context === hostEntryContext && <HostEntryWithdrawalDialog
    client={client} session={session} scopeId={scopeId} event={event} team={hostWithdrawalAction.team}
    onClose={result => { setHostWithdrawalAction(null); if (result?.refresh) onRefresh?.(); }} />}
  {canMovePlatformEntries && moveAction?.context === moveContext && !moveAction.options && <EventMoveDialog client={client} session={session} scopeId={scopeId} event={event} team={moveAction.team} stayingPlayer={moveAction.stayingPlayer} divisions={divisions} onClose={closeDivisionMove} />}{moveAction?.options && canMoveHostEntries && moveAction.context === moveContext && <HostDivisionMoveDialog client={client} session={session} scopeId={scopeId} event={event} team={moveAction.team} {...moveAction.options} onClose={closeDivisionMove} />}{canManagePayments && removeAction && <EventRemovalDialog event={event} team={removeAction} onClose={result => { setRemoveAction(null); if (result?.refresh) onRefresh?.(); }} />}{canSyncRankedin && action?.type === "sync" && <EventRankedinDialog event={event} onClose={result => { setAction(null); if (result?.refresh) onRefresh?.(); }} />}{operationAccess && teamOperation && <EventTeamManagementDialog client={client} session={session} scopeId={scopeId} event={event} registration={teamOperation.registration} action={teamOperation.action} registrations={activeRegistrations} divisions={divisions} onClose={result => { setTeamOperation(null); if (result?.refresh) onRefresh?.(); }} />}{canManagePayments && pairTarget && <EventPairDialog directoryOnly event={event} solo={pairTarget} registrations={activeRegistrations} onClose={result => { setPairTarget(null); if (result?.refresh) onRefresh?.(); }} />}{cancellationGrant && cancelScope?.grant === cancellationGrant && <EventCancellationDialog client={client} session={session} scopeId={scopeId} event={event} divisions={divisions} scope={cancelScope.scope} canReadRefundLedger={canManagePayments} onClose={closeCancellation} />}{showLeagueCancellationReview && <NativeLeagueCancellationDialog client={client} event={event} session={session} scopeId={scopeId} expected={leagueCancellationReview.expected} saved={Boolean(leagueCancellationReview.receipt)} onClose={closeCancellation} />}
    {detailsSection && (canManagePayments
      ? <EventDetailsDialog client={client} session={session} scopeId={scopeId} event={event} initialSection={detailsSection} onClose={closeEventDetails} />
      : canEditOrganisationEvent && <Suspense fallback={<RecordLoading label="Opening event settings…"/>}>
        <OrganisationHostEventEditor client={client} session={session} scopeId={scopeId} organisationId={event.organisation_id}
          event={event} initialSection={detailsSection} fromEventManager onClose={closeEventDetails} />
      </Suspense>)}
  </>;
}

function WorkspacePlaceholder({ icon: Icon, title, detail }) { return <section className="ap-section ap-workspace-placeholder">{React.createElement(Icon, { size: 30 })}<h2>{title}</h2><p>{detail}</p><button className="ap-secondary" title="Actions are disabled in this read-only preview">Open workspace</button></section>; }

function PaymentException({ registration, event, payments, registrations, refunds, go }) {
  if (!registration || !event || String(registration.event_id) !== String(event.id)) {
    return <section className="ap-section ap-live-loading"><h2>Choose a registration to review its payment</h2><button className="ap-secondary" onClick={() => go('registrations')}>Open registrations</button></section>;
  }
  const row = registration;
  const state = normalizePayment(row);
  const payment = findFinancePayment(payments.filter(receipt => String(receipt.event_id) === String(event.id)), row, refunds, registrations);
  const href = ['pending', 'failed', 'unpaid'].includes(state) && String(row.status).toLowerCase() === 'registered' && event.event_status !== 'cancelled'
    ? registrationPaymentLink(event, row) : null;
  const tone = state === 'paid' ? 'positive' : state === 'failed' ? 'danger' : 'warning';
  const viewRegistration = () => go('registrations', { event, registration: row });
  return <>
    <button className="ap-back-button" onClick={viewRegistration}><ArrowLeft size={17} /> Registration {row.id}</button>
    <PageHeading eyebrow={`${eventName(event)} / ${row.id}`} title="Registration payment" description={`${personName(row)} · ${registrationDivision(row)}`}>
      <button className="ap-secondary" onClick={viewRegistration}>View registration</button>
      <Link className="ap-primary" to={`/admin/event?event=${encodeURIComponent(event.id)}&registration=${encodeURIComponent(row.id)}`}>Manage entry</Link>
    </PageHeading>
    <div className="ap-payment-grid">
      <section className="ap-section ap-payment-story"><div className="ap-section-heading"><h2>Payment options</h2><CreditCard size={23} /></div>
        {href ? <EventEntryPaymentLinks links={[{ name: personName(row), href }]} /> : <p>No online retry link is available for this registration.</p>}
      </section>
      <aside className="ap-section ap-payment-summary"><h2>Recorded payment</h2><Status tone={tone}>{state}</Status>
        <dl className="ap-details-list"><div><dt>Reference</dt><dd>{payment?.reference || row.payment_reference || 'Not recorded'}</dd></div><div><dt>Method</dt><dd>{payment?.payment_method || row.payment_method || 'Not recorded'}</dd></div><div><dt>Recorded</dt><dd>{payment?.created_at ? formatDate(payment.created_at) : 'Not recorded'}</dd></div><div><dt>Payment amount</dt><dd>{payment ? formatMoney(getRegistrationEntryFeePaid(payment, row)) : 'Not recorded'}</dd></div></dl>
      </aside>
    </div>
  </>;
}

// A shared tournament link can belong to an organiser who manages events through
// their organisation. Re-enter the scoped event loader without carrying any actions.
function organiserTournamentPath(query, permissions, selectedScopeId) {
  const scopes = previewScopes(permissions, 'events');
  const scope = scopes.find(item => item.id === selectedScopeId) || scopes[0];
  const event = query.get('event');
  const workspace = query.get('workspace') ?? 'overview';
  const division = query.get('division');
  if (scope?.kind !== 'org' || !canReadPreviewEvents(permissions, scope)
    || !/^[1-9]\d*$/.test(event) || !Number.isSafeInteger(Number(event))
    || !['overview', 'details', 'players', 'divisions', 'draws', 'schedule', 'results', 'messaging', 'help', 'access'].includes(workspace)
    || ['event', 'workspace', 'division'].some(key => query.getAll(key).length > 1)
    || (division && !/^[\w-]{1,64}$/.test(division))) return '/admin/events';
  const target = new URLSearchParams({ event, action: 'host-draw', tab: 'draws', workspace });
  if (division) target.set('division', division);
  const ticket = workspace === 'help' && helpTicketFromSearch(query);
  if (ticket) target.set('ticket', ticket);
  return '/admin/event?' + target;
}

const eventManagerDestination = { page: 'events', label: 'Event Manager' };

// Keep sign-in and recovery routes stable when the sidebar is rearranged.
function adminLandingDestination(workspaces) {
  const items = workspaces.flatMap(group => group.items);
  for (const page of ['events', 'home', 'tournaments', 'registrations', 'calendar', 'messaging', 'help',
    'federations', 'organisations', 'clubs', 'players', 'coaches']) {
    const item = items.find(item => item.page === page);
    if (item) return page === 'events' ? eventManagerDestination : item;
  }
  return items[0];
}

function WorkspaceRecovery({ title, destination = eventManagerDestination, children }) {
  const heading = useId();
  return <section className="ap-recovery" aria-labelledby={heading}>
    <div className="ap-recovery-mark"><LockKeyhole size={21} aria-hidden="true" /></div>
    <div className="ap-recovery-content">
      <h1 id={heading}>{title}</h1>
      <p>{children}</p>
      <Link replace className="ap-primary" to={'/admin/' + destination.page}>
        Open {destination.label} <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </div>
  </section>;
}

export default function AdminPreview({ ReviewNotice, currentAdminUrl = LEGACY_ADMIN_PATH, session: verifiedSession, permissions: verifiedPermissions, onRefreshPermissions }) {
  const location = useLocation(); const navigate = useNavigate(); const reduceMotion = useReducedMotion();
  const requestedPage = location.pathname.split('/').filter(Boolean)[1];
  const page = requestedPage || 'home';
  const [playerRefresh, setPlayerRefresh] = useState(0);
  const [coachCountRevision, setCoachCountRevision] = useState(0);
  const refreshCoachCount = () => setCoachCountRevision(current => current + 1);
  const [localSession, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [navCollapsed, setNavCollapsed] = useState(false);
  const navToggleRef = useRef(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [shellDialog, setShellDialog] = useState(null);
  const [bronzePreference, setBronzePreference] = useState(null);
  const session = verifiedSession || localSession;
  const [context, setContext] = useState({ event: null, registration: null });
  const queryParams = new URLSearchParams(location.search);
  const localFixture = import.meta.env.DEV && queryParams.get('preview-fixture') === '1';
  const focusEventId = localFixture ? null : queryParams.get('event');
  const localLivePreview = false;
  const previewBypass = localFixture;
  useEffect(() => {
    if (verifiedSession) return;
    let active = true;
    const update = next => { if (active) { setSession(next); setAuthLoading(false); } };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => update(next));
    supabase.auth.getSession().then(({ data }) => update(data.session)).catch(() => update(null));
    return () => { active = false; subscription.unsubscribe(); };
  }, [verifiedSession]);
  const effectiveSession = useMemo(() => session || (previewBypass ? { user: { email: 'preview@4mpadel.local' } } : null), [session, previewBypass]);
  const { permissions: localPermissions, loading: localPermissionsLoading } = useAdminPermissions(verifiedPermissions || previewBypass ? null : effectiveSession?.user?.email);
  const operator = verifiedPermissions || localPermissions;
  const playerWorkspace = usePlayerWorkspace(supabase, session?.user?.id, operator);
  const acting = playerWorkspace.current;
  // The selected directory can only narrow a verified super admin's navigation.
  // Requests and operation checks always run with the signed-in operator.
  const permissions = acting ? acting.menu.directory : operator;
  const permissionsLoading = !verifiedPermissions && localPermissionsLoading;
  const fixturePermissions = useMemo(() => previewBypass ? { role: 'super_admin', orgs: [], clubs: [] } : permissions, [previewBypass, permissions]);
  const canOpen = useCallback(target => acting
    ? !acting.expired && canOpenPlayerPage(acting.menu.directory, target) && canOpenReviewPage(operator, target)
    : canOpenReviewPage(fixturePermissions, target), [acting, fixturePermissions, operator]);
  const workspaces = useMemo(() => WORKSPACES.map(group => ({
    ...group, items: group.items.filter(item => canOpen(item.page)),
  })).filter(group => group.items.length), [canOpen]);
  const landing = useMemo(() => adminLandingDestination(workspaces), [workspaces]);
  const [playerScope, setPlayerScope] = useState(null);
  const resetWorkspace = () => {
    setPlayerScope(null);
    setContext({ event:null, registration:null });
    setCommandOpen(false);
    setShellDialog(null);
    setSidebarOpen(false);
  };
  const leavePlayerWorkspace = resume => { resetWorkspace(); playerWorkspace.leave(resume); };
  const scopes = useMemo(() => previewScopes(fixturePermissions, page), [fixturePermissions, page]);
  const userId = session?.user?.id;
  const tourRequest = useRef(null);
  const storedScopeId = useMemo(() => readWorkspacePreference(userId), [userId]);
  // Keep the linked membership when moving on to Event Manager, without changing the saved preference.
  const scopeKey = ['organisations', 'calendar'].includes(page) ? 'org' : page === 'clubs' ? 'club' : null;
  const hasScopeLink = !acting && scopeKey && queryParams.has(scopeKey);
  const linkedScope = hasScopeLink && scopes.find(item => item.id === scopeKey + ':' + queryParams.get(scopeKey));
  const [scopeSelection, setScopeSelection] = useState(() => linkedScope ? { id: linkedScope.id, identity: userId } : null);
  const selectedScopeId = acting ? (playerScope?.view === acting ? playerScope.id : null)
    : scopeSelection?.identity === userId ? scopeSelection?.id : storedScopeId;
  // An expired dashboard link must never silently open another club or organisation.
  const scope = hasScopeLink ? linkedScope : scopes.find(item => item.id === selectedScopeId) || scopes[0];
  const superAdmin = Boolean(userId) && !localFixture && !acting && operator?.role === 'super_admin';
  const platformAdmin = superAdmin && scope?.id === 'all';
  const inbox = useAdminFeedNotifications(superAdmin ? userId : null,
    [playerRefresh, coachCountRevision, page, shellDialog === 'notifications'].join(':'));
  const reviewCounts = platformAdmin && !inbox.loading && !inbox.error ? inbox.counts : null;
  const [networkRefresh] = useVisibleRefresh(platformAdmin);
  const loadNetwork = useMemo(() => platformAdmin
    ? signal => readDashboardNetwork(supabase, userId, 'all', signal) : null,
    [platformAdmin, userId, playerRefresh, coachCountRevision, networkRefresh, reviewCounts?.clubs, reviewCounts?.organisations, reviewCounts?.coaches]);
  const network = useDashboardRead(loadNetwork);
  const pageQueue = reviewQueue(reviewCounts, inbox.items, page);
  const tournamentAssignmentReceipt = useMemo(() => {
    if (!userId || scope?.id !== 'all' || !verifiedPermissions || verifiedPermissions.role === 'super_admin'
      || !Array.isArray(verifiedPermissions.tournamentAssignments)) return undefined;
    return { userId, scopeId: scope.id, events: verifiedPermissions.tournamentAssignments };
  }, [userId, scope?.id, verifiedPermissions]);
  const setScope = item => {
    setContext({ event: null, registration: null });
    setCommandOpen(false);
    if (acting) setPlayerScope({ id: item.id, view: acting });
    else {
      setScopeSelection({ id: item.id, identity: userId });
      try {
        if (userId) sessionStorage.setItem(workspacePreferenceKey(userId), item.id);
      } catch { /* Switching still works when the browser blocks storage. */ }
    }
    const query = new URLSearchParams(location.search);
    for (const key of ['event', 'calendarEvent', 'create', 'action', 'registration', 'detail', 'player', 'ticket', 'division', 'organisation', 'org', 'club']) query.delete(key);
    navigate({ pathname: location.pathname, search: query.toString() }, { replace: true });
  };
  const mayLoadEvents = ['home', 'events', 'event', 'registrations', 'payment'].includes(page)
    && canOpen(page) && canOpen('events') && canReadPreviewEvents(fixturePermissions, scope);
  const dataMode = page === 'event' && queryParams.get('action') === 'host-draw' ? 'host-draw' : page;
  const scopeId = scope?.id;
  const accessToken = session?.access_token;
  const eventManagerCache = useMemo(() => userId && accessToken && scopeId && fixturePermissions
    ? createEventManagerCache() : null, [userId, accessToken, fixturePermissions, scopeId]);
  const data = usePreviewData(!mayLoadEvents || permissionsLoading ? null : effectiveSession, fixturePermissions, localFixture,
    ['home', 'registrations'].includes(page) ? null : focusEventId, scope, dataMode, eventManagerCache);
  const activeWorkspace = workspaces.find(workspace => workspace.items.some(item => (item.activePages || [item.page]).includes(page)))?.id || 'operate';
  const go = useCallback((target, payload = {}) => {
    if (!canOpen(target)) return;
    setContext((current) => ({ event: payload.event || current.event, registration: payload.registration || (target === 'events' ? null : current.registration) }));
    const nextQuery = new URLSearchParams(location.search);
    if (target !== page) {
      nextQuery.delete('event');
      nextQuery.delete('tab');
      nextQuery.delete('org');
      nextQuery.delete('club');
    }
    nextQuery.delete('create');
    nextQuery.delete('ticket');
    nextQuery.delete('action');
    nextQuery.delete('registration');
    const keepPublicPreview = import.meta.env.DEV && (nextQuery.has('event') || nextQuery.get('preview-live') === '1');
    if (['events', 'home', ...RECORD_WORKSPACE_PAGES].includes(target)) {
      nextQuery.delete('event');
      if (keepPublicPreview) nextQuery.set('preview-live', '1');
    }
    for (const key of ['view', 'q', 'licence', 'visibility', 'region', 'category', 'sort', 'p', 'player', 'detail']) nextQuery.delete(key);
    for (const key of ['workspace', 'division', 'license_player']) nextQuery.delete(key);
    for (const key of [...nextQuery.keys()]) if (key.startsWith('cal_') || ['calView', 'calPage', 'calendarEvent', 'reviewEvent', 'month', 'day'].includes(key)) nextQuery.delete(key);
    if (target === 'player') {
      const registration = payload.registration;
      nextQuery.delete('event');
      if (keepPublicPreview) nextQuery.set('preview-live', '1');
      nextQuery.set('view', 'directory');
      if (registration?._player?.id || registration?.player_id) nextQuery.set('player', registration._player?.id || registration.player_id);
      else if (registration) nextQuery.set('q', registration.email || personName(registration));
    }
    if (['event', 'registrations', 'payment', 'tournaments', 'messaging', 'help'].includes(target) && payload.event?.id) nextQuery.set('event', payload.event.id);
    if (['event', 'registrations', 'payment'].includes(target) && payload.registration?.id) nextQuery.set('registration', payload.registration.id);
    nextQuery.delete('organisation');
    if (target === 'payouts') {
      const organisationId = payload.event?.organisation_id || payload.organisationId;
      if (organisationId) nextQuery.set('organisation', organisationId);
      if (payload.event?.id) nextQuery.set('event', payload.event.id);
      else nextQuery.delete('event');
    }
    if (target === 'players' && payload.view === 'directory') nextQuery.set('view', 'directory');
    if (target === 'events' && payload.view === 'financial') nextQuery.set('view', 'financial');
    if (target === 'event' && payload.tab === 'statement') nextQuery.set('tab', 'statement');
    if (target === 'event' && payload.hostDraw) {
      nextQuery.set('action', 'host-draw');
      nextQuery.set('tab', 'draws');
    }
    if ((target === 'tournaments' || payload.hostDraw) && payload.workspace) nextQuery.set('workspace', payload.workspace);
    if ((target === 'tournaments' || payload.hostDraw) && payload.division) nextQuery.set('division', payload.division);
    if (target === 'calendar' && payload.create) nextQuery.set('create', payload.create);
    if (target === 'calendar' && payload.event?.id) nextQuery.set('calendarEvent', payload.event.id);
    const search = nextQuery.toString();
    navigate(`/admin/${target === 'player' ? 'players' : target}${search ? `?${search}` : ''}`);
  }, [navigate, location.search, canOpen, page]);
  useEffect(() => { const key = (event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setCommandOpen(true); } }; document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key); }, []);

  if ((!verifiedSession && !previewBypass && authLoading) || (effectiveSession && permissionsLoading && !previewBypass)) return <main className="ap-loading"><LoaderCircle className="ap-spin" /><p>Preparing your operations brief…</p></main>;
  if (!effectiveSession) return <LoginGate onSession={setSession} />;
  if (acting?.expired) return <main className="ap-denied" role="alert"><h1>Workspace access changed</h1>
    <p>Reopen the player to check their current assignments.</p>
    <button className="ap-primary" onClick={() => leavePlayerWorkspace()}>Exit impersonation</button></main>;
  if (!landing) return <main className="ap-denied"><ShieldCheck size={36} /><h1>Admin access is required</h1><p>Your account has no assigned Admin workspaces.</p>{superAdmin && <a className="ap-primary" href={currentAdminUrl}>Open legacy Admin</a>}</main>;
  if (!requestedPage) return <Navigate replace to={`/admin/${landing.page}`} />;
  if (!acting && page === 'tournaments' && !canOpen('tournaments') && canOpen('events')
    && permissions?.orgs?.some(org => ['owner', 'admin'].includes(org.member_role))) {
    return <Navigate replace to={organiserTournamentPath(queryParams, permissions, selectedScopeId)} />;
  }
  const canSeeWorkspace = canOpen(page) && Boolean(scope);
  // Module tabs (including Player directory from Events) are normal visits.
  // Leave links to records, editors and other specific tasks uninterrupted.
  const moduleEntry = [...queryParams.keys()].every(key => key === 'view' || key === 'calView');
  const displayedScope = scope || { id: 'all', label: 'My authorised access' };
  const eventListKey = JSON.stringify([session?.user?.id, displayedScope.id]);
  const canCreateEvents = canOpen('calendar') && (platformAdmin || Boolean(calendarCreationHost(permissions, displayedScope.id)));
  const requestedRegistrationId = queryParams.get('registration') || context.registration?.id;
  const selectedRegistration = requestedRegistrationId == null ? null
    : data.registrations.find(item => String(item.id) === String(requestedRegistrationId));
  const selectedEventId = focusEventId || (page === 'payment' && selectedRegistration?.event_id)
    || context.event?.id || context.registration?.event_id;
  const activeEvent = data.events.find(item => String(item.id) === String(selectedEventId)) || data.events[0];
  const activeRegistration = selectedRegistration && String(selectedRegistration.event_id) === String(activeEvent?.id) ? selectedRegistration : null;
  const scopedHost = permissions?.orgs?.find(org => String(org.id) === String(activeEvent?.organisation_id)
    && ['owner', 'admin'].includes(org.member_role));
  const isScopedHostEvent = Boolean(session && !localFixture && focusEventId
    && String(activeEvent?.id) === String(focusEventId) && activeEvent.is_manual
    && activeEvent.organisation_id && scope?.id === `org:${activeEvent.organisation_id}` && scopedHost);
  const canPrepareHostDraw = isScopedHostEvent && !activeEvent.cancelled_at && activeEvent.event_status !== 'cancelled';
  const impersonatedTournament = canPrepareHostDraw && scopedHost.status === 'approved'
    && acting && !acting.expired && acting.userId === userId && operator?.role === 'super_admin';
  const canMessageEvents = !localFixture && session?.user?.id && canOpen('messaging');
  const renderEventMessages = canMessageEvents ? event => (
    <Suspense fallback={<RecordLoading label="Loading event messages…"/>}>
      <MessagingWorkspace session={session} fixedEventId={event.id} />
    </Suspense>
  ) : undefined;
  const helpProps = { permissions, scope, platformAdmin, session, checkPlayerAccess: acting ? playerWorkspace.checkPlayerAccess : undefined };
  const helpKey = JSON.stringify([userId, acting?.player.id, scope?.id, playerRefresh]);
  const canHelp = !localFixture && userId && canOpen('help') && canReadHelpEvents(permissions, scope, platformAdmin);
  const renderEventHelp = canHelp ? event => {
    // Host tournament snapshots may omit the organisation. Use the verified calendar record for that event.
    const record = page === 'event' && String(activeEvent?.id) === String(event.id) ? activeEvent : event;
    if (!canOpenPreviewEventRecord(permissions, scope, record)) return null;
    return <Suspense fallback={<RecordLoading label="Loading help requests…"/>}>
      <HelpRequestsWorkspace key={helpKey} {...helpProps} fixedEventId={event.id} />
    </Suspense>;
  } : undefined;
  const onOpenEventMessages = canMessageEvents
    ? event => go('messaging', { event }) : undefined;
  const onOpenEventHelp = !localFixture && canOpen('help')
    ? event => go('help', { event }) : undefined;
  const hostDrawReturn = focusEventId ? `/admin/event?event=${encodeURIComponent(focusEventId)}&tab=draws` : '/admin/events';
  const userName = acting?.player.name || effectiveSession.user.email?.split('@')[0]?.split(/[._-]/)[0]?.replace(/^./, (letter) => letter.toUpperCase()) || 'there';
  let content;
  if (!canSeeWorkspace) {
    const requested = WORKSPACES.flatMap(group => group.items).find(item => item.page === page);
    content = <WorkspaceRecovery title="Workspace unavailable" destination={landing}>
      {hasScopeLink && !linkedScope ? 'This link does not match a club or organisation you can access.'
        : requested ? 'Your account does not have access to ' + requested.label + '.' : 'This link does not match an available workspace.'}
      {' '}Ask your 4M administrator if you need access.
    </WorkspaceRecovery>;
  }
  else if (page === 'player') content = <Navigate replace to={{ pathname: '/admin/players', search: location.search }} />;
  else if (scope.id !== 'all' && page === 'players') content = <section className="ap-section"><ShieldCheck size={28} /><h2>This workspace is not yet available in {scope.label}</h2><p>Organisation and club access for this module is still being connected.</p><button className="ap-secondary" onClick={() => setScope(scopes[0])}>Return to my authorised access</button></section>;
  else if (permissions?.role === 'private_rehearsal' && page === 'events') content = <EventRehearsalWorkspace client={supabase} session={session} />;
  else if (!localFixture && ['events', 'event', 'registrations', 'payment'].includes(page) && !canReadPreviewEvents(permissions, scope)) content = <section className="ap-section"><ShieldCheck size={28} /><h2>Event Manager access is required</h2><p>Your account has no Event Manager permission. Choose one of your authorised modules.</p></section>;
  else if (dataMode === 'host-draw' && data.error === unavailableEvent) content =
    <WorkspaceRecovery title="Host tournament access is required">{unavailableEvent} Choose an event in Event Manager or switch organisations.</WorkspaceRecovery>;
  else if (['event', 'payment'].includes(page) && (data.loading || !activeEvent)) content = <EventRecordState loading={data.loading} error={data.error}/>;
  else if (page === 'messaging') content = <MessagingWorkspace session={session}
    canOpenPushBroadcasts={!localFixture && scope.id === 'all' && canOpen('push')}
    canOpenEmailBroadcast={!localFixture && scope.id === 'all' && canOpen('email')}
    canPreviewOrganiserAccess={!localFixture && permissions?.role === 'super_admin' && scope.id === 'all'} />;
  else if (page === 'help') content = <HelpRequestsWorkspace key={helpKey} {...helpProps} pendingCount={pageQueue?.total} />;
  else if (page === 'security') content = <AccountSecurityWorkspace session={session} permissions={permissions} client={supabase} targetEmail={session?.user?.email} />;
  else if (page === 'audit-log') content = <ReviewAuditWorkspace key={scope.id} client={supabase} permissions={permissions} scope={scope} refreshRevision={playerRefresh} />;
  else if (page === 'integrations') content = <ReviewIntegrationsWorkspace canOpen={canOpen} />;
  else if (page === 'settings') content = <ReviewSettingsWorkspace client={supabase} session={session} refreshRevision={playerRefresh} mayOpenLicences={canOpen('licenses')} />;
  else if (page === 'blog') content = <ReviewBlogWorkspace client={supabase} session={session} refreshRevision={playerRefresh} />;
  else if (page === 'gallery') content = <GalleryWorkspace key={`${session?.user?.id || 'signed-out'}-${scope.id}`} client={supabase} session={session} permissions={permissions} scopeId={scope.id} refreshRevision={playerRefresh} />;
  else if (page === 'team-access') content = scope.id !== 'all' ? <section className="ap-section ax-block"><ShieldCheck size={28} /><h2>Account access management</h2><p>Return to your account workspace to review permissions. Delegated organisation and club access management is still being connected.</p><button className="ap-secondary" onClick={() => setScope(scopes[0])}>Return to account workspace</button></section> : <AccessWorkspace key={`${session?.user?.id || 'signed-out'}-${playerRefresh}`} session={session} permissions={permissions} onRefreshPermissions={onRefreshPermissions} />;
  else if (page === 'players' && session && (permissionsLoading || !permissions)) content = <section className="ap-section ap-live-loading" role="status">Checking Players access…</section>;
  else if (page === 'players' && session && permissions?.role !== 'super_admin' && !permissions?.allowed_tabs?.includes('players')) content = <section className="ap-section ap-live-loading"><ShieldCheck size={28} /><h2>Players access is required</h2><p>This account does not have access to the existing Players admin module.</p></section>;
  else if (page === 'players') content = <PlayersWorkspace playerWorkspace={{ ...playerWorkspace, leave:leavePlayerWorkspace, open:(player, menu) => {
      resetWorkspace();
      playerWorkspace.open(player, menu);
    } }} key={`${session?.user?.id || 'signed-out'}-${scope.id}-${playerRefresh}`} session={session} scopeId={scope.id} permissions={permissions} canManageLicences={canOpen('licenses')} />;
  else if (page === 'reports') content = <FinanceOverview key={`${session?.user?.id || 'signed-out'}-${scope.id}-${permissions?.role || 'pending'}`} session={session} permissions={permissions} scopeId={scope.id} refreshRevision={playerRefresh} />;
  else if (page === 'payments') content = <PaymentsWorkspace key={`${session?.user?.id || 'signed-out'}-${scope.id}-${permissions?.role || 'pending'}`} session={session} permissions={permissions} scopeId={scope.id} refreshRevision={playerRefresh} />;
  else if (page === 'payouts') content = <PayoutsWorkspace
    pendingCount={reviewCounts ? reviewCounts.payouts ?? 0 : inbox.loading ? undefined : null}
    pendingRevision={reviewCounts ? inbox.items.filter(item => item.kind === 'payout' && item.pending).map(item => item.source).join(',') : ''}
    onPayoutChange={inbox.retry}
    key={`${session?.user?.id || 'signed-out'}-${scope.id}-${permissions?.role || 'pending'}`} session={session} permissions={permissions} scopeId={scope.id} refreshRevision={playerRefresh} initialEventId={queryParams.get('event')} initialOrganisationId={queryParams.get('organisation')} />;
  else if (page === 'federations') content = <FederationsWorkspace queue={pageQueue} onReviewed={inbox.retry} key={`${session?.user?.id || 'signed-out'}-${scope.id}`} client={supabase} session={session} scopeId={scope.id} refreshRevision={playerRefresh} />;
  else if (page === 'clubs') content = <ClubsWorkspace queue={pageQueue} onReviewed={inbox.retry} key={`${session?.user?.id || 'signed-out'}-${scope.id}-${permissions?.role || 'pending'}`} session={session} permissions={permissions} scopeId={scope.id} refreshRevision={playerRefresh} />;
  else if (page === 'coaches') content = <CoachesWorkspace pendingCount={pageQueue?.total} key={`${session?.user?.id || 'signed-out'}-${scope.id}-${permissions?.role || 'pending'}-${playerRefresh}`} session={session} permissions={permissions} scopeId={scope.id} onPendingCountChange={refreshCoachCount} />;
  else if (page === 'organisations') {
    const bankingScope = payoutScope(session, permissions, scope.id);
    content = <OrganisationsWorkspace queue={pageQueue} onReviewed={inbox.retry} key={`${session?.user?.id || 'signed-out'}-${scope.id}`} client={supabase} session={session} permissions={acting ? null : permissions} scopeId={scope.id} refreshRevision={playerRefresh}
      onOpenPayouts={bankingScope && canOpen('payouts') ? organisation => {
        if (bankingScope.organisationId && bankingScope.organisationId !== organisation.id) return;
        go('payouts', { organisationId: organisation.id });
      } : undefined} />;
  }
  else if (page === 'email') content = <EmailBroadcastWorkspace key={`${session?.user?.id || 'signed-out'}-${scope.id}`} client={supabase} session={session} permissions={permissions} scopeId={scope.id} refreshRevision={playerRefresh} />;
  else if (page === 'push') content = <PushBroadcastWorkspace key={`${session?.user?.id || 'signed-out'}-${scope.id}`} client={supabase} session={session} scopeId={scope.id} refreshRevision={playerRefresh} />;
  else if (page === 'licenses') content = <LicensesWorkspace canOpenPlayers={canOpen('players')} key={`${session?.user?.id || 'signed-out'}-${scope.id}`} client={supabase} session={session} permissions={permissions} scopeId={scope.id} refreshRevision={playerRefresh} />;
  else if (page === 'tournaments' && (!session || scope.id !== 'all' || !(permissions?.role === 'super_admin' || permissions?.tournamentAssignments?.length))) content = <section className="ap-section"><ShieldCheck size={28}/><h2>Tournament Manager access is required</h2><p>Use your account workspace with an assigned tournament capability. Sidebar permissions alone do not grant tournament access.</p></section>;
  else if (page === 'tournaments') content = <TournamentAdminWorkspace
      playerAccess={canOpen('players') && !localFixture ? { permissions, canManageLicences: canOpen('licenses') } : undefined} key={`${session.user.id}-${scope.id}`} client={supabase} session={session} scopeId={scope.id} refreshRevision={playerRefresh}
    verifiedEventList={tournamentAssignmentReceipt} canBuildEvents={!localFixture && permissions?.role === 'super_admin'}
    renderEventMessages={renderEventMessages} renderEventHelp={renderEventHelp} />;
  else if (page === 'events' && data.loading) content = <section className="ap-section"><RecordLoading label="Loading Event Manager records…" detail="Reading events in your current workspace."/></section>;
  else if (page === 'events' && data.error) content = <section className="ap-section ap-live-loading"><h2>Event Manager could not be loaded</h2><p>{data.error}</p><button className="ap-secondary" onClick={data.reload}>Try again</button></section>;
  else if (page === 'events') content = <EventManagerDashboard key={eventListKey} events={data.events} registrations={data.registrations} go={go} session={session} scopeId={scope.id} canOpenCalendar={canOpen('calendar')} canReadSnapshots={Boolean(session) && !localFixture}
    canOpenPlayers={canOpen('players')} canOpenLicences={canOpen('licenses')} cache={eventManagerCache} refreshingEvents={data.refreshingEvents}
    canViewFinance={platformAdmin} financialView={queryParams.get('view') === 'financial'}
    showBronzeEvents={bronzePreference?.key === eventListKey && bronzePreference.value} onShowBronzeEvents={value => setBronzePreference({ key: eventListKey, value })}
    canBulkSyncRankedin={platformAdmin} canRemoveEvents={platformAdmin} onRefresh={data.reload} />;
  else if (page === 'event' && focusEventId && data.loading) content = <section className="ap-section ap-live-loading"><LoaderCircle className="ap-spin" /><h2>Loading the live event</h2><p>Reading the event, registrations, payments, divisions and activity available to your admin account.</p></section>;
  else if (page === 'event' && focusEventId && data.error) content = <section className="ap-section ap-live-loading"><AlertCircle size={24} /><h2>The live event could not be loaded</h2><p>{data.error}</p><button className="ap-secondary" onClick={data.reload}>Try again</button></section>;
  else if (page === 'event' && queryParams.get('action') === 'host-draw') content = canPrepareHostDraw
    ? <TournamentAdminWorkspace
      playerAccess={canOpen('players') && !localFixture ? { permissions, canManageLicences: canOpen('licenses') } : undefined} client={supabase} session={session} scopeId={scope.id} refreshRevision={playerRefresh} returnHref={hostDrawReturn}
      hostEvent={impersonatedTournament ? undefined : { id: activeEvent.id, organisationId: activeEvent.organisation_id, registrationClosesAt: activeEvent.registration_closes_at }}
      impersonatedEvent={impersonatedTournament ? { id: activeEvent.id, organisationId: activeEvent.organisation_id, checkAccess: playerWorkspace.checkPlayerAccess } : undefined}
      renderEventMessages={renderEventMessages} renderEventHelp={renderEventHelp} />
    : <WorkspaceRecovery title="Host tournament access is required">
      Choose an active 4M event owned by your selected organisation, then open Draws.
    </WorkspaceRecovery>;
  else if (page === 'event' && focusEventId && !activeEvent.is_manual) content = <EventParticipantsWorkspace
    key={`${activeEvent.id}-${session?.user?.id}-${scope.id}`} event={activeEvent} go={go} session={session} scopeId={scope.id}
    initialView={queryParams.get('tab') === 'statement' ? 'dashboard' : 'table'} onRefresh={data.reload} canEditFee={platformAdmin} canManagePayments={platformAdmin}
    onOpenEventMessages={onOpenEventMessages} onOpenEventHelp={onOpenEventHelp} />;
  else if (page === 'event' && focusEventId) content = <LiveEventCommandCentre key={`${scope.id}:${focusEventId}`} initialTab={queryParams.get('tab')} initialAction={queryParams.get('action')} initialRegistrationId={queryParams.get('registration')} initialDivisionId={queryParams.get('division')} session={session} scopeId={scope.id} event={activeEvent} registrations={data.registrations} payments={data.payments} divisions={data.divisions} activity={data.activity} draws={data.draws} refunds={data.refunds} go={go} financeRestricted={permissions?.role !== 'super_admin' || (localLivePreview && !session)} canAwardQuickPoints={Boolean(session) && !localFixture && permissions?.role === 'super_admin' && scope.id === 'all'} canManagePayments={platformAdmin}
    canOpenRegistrations={canOpen('registrations')}
    canReadEventStatement={Boolean(session) && !localFixture && (!acting || canOpen('reports')) && (permissions?.role === 'super_admin'
      || (scope.id.startsWith('org:') && permissions?.orgs?.some(org => `org:${org.id}` === scope.id && ['owner', 'admin'].includes(org.member_role))))}
    canEditHostEvent={isScopedHostEvent && scopedHost.status === 'approved'}
    canCancelHostEvent={isScopedHostEvent && scopedHost.status === 'approved'}
    canOperateHostDraw={canPrepareHostDraw}
    assignedDrawScoring={Boolean(session) && !localFixture && canRequestAssignedDrawScoring(permissions, scope, activeEvent)}
    canManageTeamLeague={String(activeEvent.id) === String(focusEventId) && (canPrepareHostDraw || Boolean(session && !localFixture && scope.id === 'all' && canOpen('calendar')))}
    canRehearse={permissions?.role === 'super_admin' && scope.id === 'all'}
    eventMessages={renderEventMessages?.(activeEvent)}
    eventHelp={renderEventHelp?.(activeEvent)}
    onOpenPayouts={canOpen('payouts') && activeEvent.organisation_id ? () => go('payouts', { event: activeEvent }) : undefined}
    onOpenFinance={canOpen('reports') ? () => go('reports') : undefined}
    tournamentWorkspaces={canPrepareHostDraw ? ['draws', 'schedule', ...(data.draws.some(canScoreNativeDraw) ? ['results'] : [])] : session && !localFixture ? eventTournamentWorkspaces(permissions, scope.id, activeEvent) : []}
    onOpenTournament={canPrepareHostDraw ? (division, workspace) => go('event', { event: activeEvent, division: division?.id, workspace, hostDraw: true })
      : canOpen('tournaments') ? (division, workspace) => go('tournaments', { event: activeEvent, division: division?.id, workspace }) : undefined}
    onOpenRegistrationSettings={() => {
      const next = new URLSearchParams(location.search);
      if (next.get('action') === 'registration-settings') {
        next.delete('action');
        next.delete('registration');
      }
      next.set('tab', 'registrations');
      if (next.toString() !== location.search.slice(1)) {
        navigate({ pathname: location.pathname, search: next.toString() }, { replace: true });
      }
    }}
    onRefresh={data.reload} />;
  else if (page === 'event' && !localFixture) content = <Navigate replace to={`/admin/event?event=${encodeURIComponent(activeEvent.id)}`} />;
  else if (page === 'event') content = <EventCommandCentre event={activeEvent} registrations={data.registrations} go={go} />;
  else if (page === 'calendar' && session && (permissionsLoading || !permissions)) content = <section className="ap-section" role="status">Checking Calendar access…</section>;
  else if (page === 'calendar' && session && !canOpen('calendar')) content = <section className="ap-section"><h2>Calendar access is required</h2><p>Your account does not have Calendar admin permission.</p></section>;
  else if (page === 'calendar') content = <CalendarWorkspace checkPlayerAccess={acting ? playerWorkspace.checkPlayerAccess : undefined} pendingApprovals={reviewCounts ? reviewCounts.calendar ?? 0 : null} key={`${session?.user?.id || 'signed-out'}-${scope.id}-${playerRefresh}`} session={session} permissions={permissions} scope={scope} scopeId={scope.id} canManageEvents={platformAdmin} />;
  else if (page === 'registrations' && data.loading) content = <section className="ap-section"><RecordLoading label="Loading available events…" detail="Reading events for the selected workspace." /></section>;
  else if (page === 'registrations' && data.error) content = <section className="ap-section ap-live-loading" role="alert"><h2>Registrations could not be loaded</h2><p>{data.error}</p><button className="ap-secondary" onClick={data.reload}>Try again</button></section>;
  else if (page === 'registrations') content = <RegistrationsWorkspace client={supabase} session={session} scopeId={scope.id}
    events={data.events} eventId={focusEventId} initialRegistrationId={queryParams.get('registration')} fixtureRows={localFixture ? data.registrations : undefined}
    canReadLedger={permissions?.role === 'super_admin' && scope.id === 'all'} canOpenMessages={canOpen('messaging')} canOpenPlayer={canOpen('player')} go={go} />;
  else if (page === 'payment') content = <PaymentException registration={activeRegistration} event={activeEvent} payments={data.payments} registrations={data.registrations} refunds={data.refunds} go={go} />;
  else content = <OperationsDashboard network={network} reviewCounts={reviewCounts} client={supabase} data={data} go={go} userName={userName} scope={displayedScope}
    hostIds={(permissions?.orgs || []).filter(org => org.status === 'approved' && ['admin', 'owner'].includes(org.member_role)).map(org => org.id)}
    canReadEvents={mayLoadEvents} canOpen={canOpen} userId={userId}
    platform={!localFixture && Boolean(userId) && permissions?.role === 'super_admin' && scope.id === 'all'}
    revision={playerRefresh} fixture={localFixture} />;

  const inboxEventId = eventContext(location.search);
  const eventRecord = page === 'event' && activeEvent?.is_manual && String(activeEvent.id) === inboxEventId;
  if (inboxEventId && !acting && canSeeWorkspace && (canMessageEvents || canHelp) && (eventRecord || page === 'tournaments')) {
    content = <EventInbox key={JSON.stringify([userId, scope.id, inboxEventId])} actor={userId} eventId={inboxEventId}>{content}</EventInbox>;
  }
  const navToggle = <NavigationToggle collapsed={navCollapsed} buttonRef={navToggleRef} onToggle={() => {
    setNavCollapsed(value => !value);
    requestAnimationFrame(() => navToggleRef.current?.focus({ preventScroll: true }));
  }} />;
  return <div className="ap-root" data-collapsed={navCollapsed || undefined}>
    <a className="ap-skip" href="#admin-preview-content">Skip to content</a>
    <Sidebar navToggle={!navCollapsed && navToggle} activeWorkspace={activeWorkspace} page={page} go={go} open={sidebarOpen} setOpen={setSidebarOpen} session={effectiveSession} actingPlayer={acting?.player} workspaces={workspaces} currentAdminUrl={superAdmin ? currentAdminUrl : null}
      canCountPlatformReviews={platformAdmin} network={network.value} counts={reviewCounts} reviewRevision={playerRefresh}
      canCountCoachApplications={!localFixture && canOpen('coaches') && canReadCoaches(session, permissions, scope?.id)} coachCountRevision={coachCountRevision} />
    <div className="ap-app" inert={sidebarOpen}>{ReviewNotice && <ReviewNotice superAdmin={superAdmin} />}
      {acting && <PlayerWorkspaceBanner workspace={acting} onLeave={leavePlayerWorkspace} />}
      <Topbar tour={userId && canSeeWorkspace && !acting && !localFixture && <AdminTour
        key={JSON.stringify([userId, page, scope.id, permissions?.role, workspaces.map(group => group.items.map(item => item.page))])}
        userId={userId} page={page} go={go} requestRef={tourRequest} workspaces={workspaces} scopeCount={scopes.length} superAdmin={superAdmin}
        rehearsal={permissions?.role === 'private_rehearsal'}
        autoStart={moduleEntry && (!mayLoadEvents || !data.loading) && !commandOpen && !shellDialog && !sidebarOpen} />}
        navToggle={navCollapsed && navToggle} onMenu={() => setSidebarOpen(true)} scopes={scopes.length ? scopes : [displayedScope]} scope={displayedScope} setScope={setScope} onCommand={() => setCommandOpen(true)} onReload={() => {
      if (acting) playerWorkspace.recheck();
      onRefreshPermissions?.();
      refreshCoachCount();
      if (page === 'home' || REFRESH_WORKSPACE_PAGES.includes(page)) setPlayerRefresh(n => n + 1);
      if (!REFRESH_WORKSPACE_PAGES.includes(page)) data.reload();
    }} inbox={inbox} onNotifications={superAdmin ? () => setShellDialog('notifications') : canOpen('help') ? () => go('help') : null}
      onCreate={canCreateEvents ? () => setShellDialog('create') : null} />
      <main id="admin-preview-content" className="ap-main" tabIndex="-1">
        <ScreenReaderStatus>{page === 'home' || RECORD_WORKSPACE_PAGES.includes(page) ? `${page === 'home' ? 'Dashboard' : page === 'email' ? 'Email broadcast' : page} workspace` : data.loading ? 'Loading records' : `${data.events.length} events and ${data.registrations.length} registrations loaded`}</ScreenReaderStatus>
        {page !== 'home' && !RECORD_WORKSPACE_PAGES.includes(page) && data.error && !focusEventId && <div className="ap-data-notice"><AlertCircle size={16} /><span><b>Live data unavailable.</b> Live data could not be loaded: {data.error}</span></div>}
        <Motion.div key={`${activeWorkspace}-${page}-${focusEventId || 'all'}`} className="ap-screen"
          initial={reduceMotion ? false : { y: 8 }} animate={{ y: 0 }} transition={{ duration: .18 }}>
          <Suspense fallback={<section className="ap-section ap-live-loading" role="status"><LoaderCircle className="ap-spin" aria-hidden="true" /> Loading workspace…</section>}>
            {content}
          </Suspense>
        </Motion.div>
      </main>
    </div>
    {shellDialog === 'notifications' && superAdmin && <ReviewNotifications
      key={session.user.id} inbox={inbox} go={go} onClose={() => setShellDialog(null)} />}
    {shellDialog === 'create' && canCreateEvents && <CreateEventMenu onClose={() => setShellDialog(null)} onSelect={create => { setShellDialog(null); go('calendar', { create }); }} />}
    <CommandPalette key={[userId,scope?.id,acting?.player.id,commandOpen].join(':')}
      searchPlayers={Boolean(userId) && !localFixture && !acting && scope?.id === 'all' && canOpen('players')}
      open={commandOpen} onClose={() => setCommandOpen(false)} workspaces={workspaces} go={go}
      events={canOpen('event') ? data.events : []}
      registrations={canOpen('registrations') ? data.registrations : []}
      loadEventShortcuts={canOpen('registrations') && ['home', 'events'].includes(page) && !localFixture} />
  </div>;
}
