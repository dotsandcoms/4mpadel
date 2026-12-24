import { RecordTour } from './AdminTour.jsx';
import { playingLevel } from '../../utils/playingLevel.js';
import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import SearchableDropdown from "../../components/SearchableDropdown";
import RecordLoading from './RecordLoading.jsx';
import { createElement, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, useLocation, useNavigate, Link } from 'react-router-dom';
import { animate, motion as Motion, useReducedMotion } from 'framer-motion';
import { Activity, ArrowRight, BadgeCheck, BookOpen, ChevronLeft, ChevronRight, Download, ExternalLink, LockKeyhole, RefreshCw, Search, ShieldAlert, SquarePen, Timer, UserRound, UsersRound, IdCard, Plus, X } from 'lucide-react';
import { supabase } from '../../supabaseClient';
import { ADMIN_PLAYER_TEAMS } from '../../utils/adminPlayerProfile.admin.js';
import { FOURM_PUBLIC_ORIGIN } from '../../constants/site.js';
import { findPaymentForRegistration, getRegistrationEntryFeePaid, normalizePaymentMetadata, resolveRegistrationPaymentMethod, resolveRegistrationPayer } from '../../utils/paymentRegistrationMatch.admin.js';
import { resolveRegistrationLicenseDisplay } from '../../utils/registrationLicense';
import { PAGE_SIZE, dateLabel, directoryLicense, distribution, filterPlayers, getPlayerMobilePlatform, isPublicPlayer, loadDirectory, loadMembershipPaymentDates, loadPlayerConnections, moneyLabel, playerStats, playerAccess, textValue } from './playersData';
import { loadLatestPlayerSapaAwards } from './playerSapaAwards.js';
import PlayerLicenceCoverage from './PlayerLicenceCoverage';
import './PlayersWorkspace.css';
import PlayerProfileEditDialog from './PlayerProfileEditDialog';
import PlayerAccountDialog from './PlayerAccountDialog';
import PlayerTestingMode from './PlayerTestingMode';

const Badge = ({ tone = 'neutral', children }) => <span className={`ap-status ap-status--${tone}`}>{children}</span>;
const paymentTone = status => ({ paid: 'positive', success: 'positive', pending: 'warning', unpaid: 'warning', failed: 'danger', refunded: 'info', withdrawn: 'withdrawn', comped: 'violet' }[String(status).toLowerCase()] || 'neutral');
const fullTone = kind => ({ full: 'positive', temp: 'info', active: 'violet', none: 'danger' }[kind] || 'neutral');
const eventUrl = id => `/admin/event?event=${encodeURIComponent(id)}`;
const normalEmail = email => String(email || '').trim().toLowerCase();
const emptyPlayers = [];
const directoryPlayer = row => ({ ...row, category: playingLevel(row.category) });
const publishedPoints = points => points == null ? '—' : Number(points).toLocaleString('en-ZA');
const latestAwardLabel = ({ eventName, points }) => `${eventName} · ${points > 0 ? '+' : ''}${points.toLocaleString('en-ZA')} pts`;
const mobilePlatformLabels = { ios: 'iOS', android: 'Android' };

function MobilePlatformIcon({ platform, decorative = false }) {
  if (!platform) return null;
  const label = mobilePlatformLabels[platform];
  return <svg className="pp-mobile-icon" data-platform={platform} width="16" height="16" viewBox="0 0 24 24"
    role={decorative ? undefined : 'img'} aria-hidden={decorative || undefined} aria-label={decorative ? undefined : label}>
    {!decorative && <title>{label}</title>}
    {platform === 'ios'
      ? <path fill="currentColor" d="M17.05 12.54c-.03-3.2 2.61-4.76 2.73-4.83-1.5-2.19-3.82-2.48-4.64-2.51-1.95-.2-3.84 1.17-4.83 1.17-1.01 0-2.54-1.15-4.18-1.11-2.12.03-4.11 1.26-5.2 3.16-2.25 3.9-.57 9.63 1.6 12.78 1.08 1.54 2.34 3.26 3.99 3.2 1.61-.07 2.21-1.03 4.15-1.03 1.93 0 2.49 1.03 4.17.99 1.74-.03 2.84-1.55 3.89-3.11 1.25-1.78 1.75-3.52 1.77-3.61-.04-.02-3.42-1.31-3.45-5.1ZM13.86 3.13c.87-1.08 1.46-2.55 1.29-4.04-1.25.06-2.81.86-3.72 1.92-.8.94-1.52 2.46-1.33 3.89 1.41.11 2.86-.71 3.76-1.77Z" transform="translate(2.1 1.4) scale(.94)" />
      : <>
        <path fill="currentColor" d="M2 17a10 10 0 1 1 20 0v2H2z" />
        <path d="m5 5 2.4 4.2M19 5l-2.4 4.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="7.75" cy="13.5" r="1" fill="var(--ap-surface)" />
        <circle cx="16.25" cy="13.5" r="1" fill="var(--ap-surface)" />
      </>}
  </svg>;
}

export function Avatar({ player, large = false }) {
  const [failed, setFailed] = useState(false);
  const parts = String(player.name || '').trim().split(/\s+/);
  const initials = [parts[0], ...(parts.length > 1 ? [parts.at(-1)] : [])]
    .map(part => Array.from(part)[0]).join('').toUpperCase();
  const colour = Number(player.id) % 6 || 0;
  return <span aria-hidden="true" className={`pp-avatar ${large ? 'pp-avatar--large' : 'pp-avatar--' + colour}`}>
    {player.image_url && !failed ? <img src={player.image_url} alt="" width={large ? 72 : 40} height={large ? 72 : 40} loading="lazy" onError={() => setFailed(true)} /> : initials || <UserRound size={large ? 30 : 18} aria-hidden="true" />}
  </span>;
}

export function Dialog({ title, children, onClose, closeLabel, headerBrand, headerActions, tour, drawer = false, kicker = '4M Padel · Player records', busy = false, className = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    const active = document.activeElement;
    dialog.showModal();
    return () => { dialog.close(); active?.focus?.(); };
  }, []);
  return <dialog ref={ref} className={`pp-dialog ${drawer ? 'pp-dialog--drawer' : ''} ${className}`} aria-label={title} onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="pp-dialog-inner">
      <header className="pp-dialog-header">
        {headerBrand}
        <div><p className="ap-kicker">{kicker}</p><h2>{title}</h2></div>
        {headerActions}
        {tour && <RecordTour name={tour} />}
        <button type="button" className={closeLabel ? "ap-secondary" : "ap-icon-button"} autoFocus disabled={busy}
          aria-label={closeLabel || `Close ${title}`} onClick={onClose}><X size={20} aria-hidden="true" />{closeLabel}</button>
      </header>
      {children}
    </div>
  </dialog>;
}

export function Facts({ entries }) {
  return <dl className="pp-facts">{entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{textValue(value)}</dd></div>)}</dl>;
}

export function AnimatedCount({ value }) {
  const ref = useRef(null);
  const current = useRef(0);
  const reduceMotion = useReducedMotion();
  useEffect(() => {
    const render = number => {
      current.current = number;
      if (ref.current) ref.current.textContent = Math.round(number).toLocaleString();
    };
    if (reduceMotion) { render(value); return; }
    const controls = animate(current.current, value, { duration: .65, ease: 'easeOut', onUpdate: render });
    return () => controls.stop();
  }, [value, reduceMotion]);
  return <span className="pp-count" aria-label={value.toLocaleString()}><span ref={ref} aria-hidden="true">{value.toLocaleString()}</span></span>;
}

function MobilePlatformStats({ counts }) {
  return <section className="ap-section pp-mobile-stats" aria-labelledby="pp-mobile-usage-title">
    <h2 id="pp-mobile-usage-title">Mobile app usage</h2>
    <p>Latest recorded device per player</p>
    <dl>{Object.entries(mobilePlatformLabels).map(([platform, label]) => (
      <div key={platform}>
        <dt><MobilePlatformIcon platform={platform} decorative />{label}</dt>
        <dd><AnimatedCount value={counts[platform]} /></dd>
      </div>
    ))}</dl>
  </section>;
}

function Distribution({ title, values, total, onPick, tone = 'payment' }) {
  const reduceMotion = useReducedMotion();
  const storageKey = `4m:players:chart:${title}`;
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(storageKey) === 'expanded'; } catch { return false; }
  });
  const toggle = event => {
    const next = event.currentTarget.open;
    setOpen(next);
    try { localStorage.setItem(storageKey, next ? 'expanded' : 'collapsed'); } catch { /* Browser storage is optional. */ }
  };
  return <details className="ap-section pp-distribution pp-chart" open={open} onToggle={toggle}>
    <summary><h2>{title}</h2><span className="pp-chart-toggle">{open ? 'Collapse' : 'Expand'}<ChevronRight size={16} aria-hidden="true" /></span></summary>
    {open && <div className="pp-chart-body">{values.length ? values.slice(0, 8).map(([name, count], index) => <button key={name} disabled={!onPick} onClick={() => onPick?.(name)} className="pp-bar-row"><span>{name}<b>{count.toLocaleString()}</b></span><Motion.span className="pp-bar-track" initial={reduceMotion ? 'visible' : 'hidden'} whileInView="visible" viewport={{ once: true, amount: 1 }}><Motion.i className={`pp-bar pp-bar--${tone}`} style={{ width: `${total ? count / total * 100 : 0}%`, transformOrigin: 'left' }} variants={{ hidden: { scaleX: 0 }, visible: { scaleX: 1 } }} transition={{ duration: reduceMotion ? 0 : .95, delay: reduceMotion ? 0 : index * .07, ease: [0.22, 1, 0.36, 1] }} /></Motion.span></button>) : <p>No records available.</p>}{values.length > 8 && <small>Top 8 of {values.length} groups. Use the directory filters for all groups.</small>}</div>}
  </details>;
}

const usesPlayerConnections = tab => tab === 'Events & teams' || tab === 'Payments';

export function PlayerDrawer({ player, latestAward, userId, scopeId, season, quick, registerLocation, onClose, onAction, canEditProfile, canManageAccounts, canManageLicences, onPlayer, client, initialTab }) {
  const [tab, setTab] = useState(initialTab || 'Profile');
  const [loadConnections, setLoadConnections] = useState(() => usesPlayerConnections(initialTab));
  const [retry, setRetry] = useState(0);
  const [linked, setLinked] = useState(null);
  const current = linked?.player === player && linked.client === client && linked.retry === retry ? linked : null;
  const { connections, error } = current || {};
  useEffect(() => {
    if (!loadConnections) return;
    const controller = new AbortController();
    const publish = result => {
      if (!controller.signal.aborted) setLinked({ player, client, retry, ...result });
    };
    loadPlayerConnections(client, player, controller.signal).then(connections => publish({ connections }))
      .catch(err => publish({ error: err.message || 'Unable to read linked records' }));
    return () => controller.abort();
  }, [loadConnections, player, retry, client]);
  const accountActions = [...(canEditProfile ? ['Edit profile'] : []), ...(canManageAccounts ? ['Send login invite', 'Reset password', 'Impersonate', 'Preview player account', 'Delete player'] : [])];
  const licence = directoryLicense(player);
  const selectedPayments = connections ? [...new Map([...connections.ownPayments, ...connections.registrations.map(r => findPaymentForRegistration(connections.payments, r)).filter(Boolean)].map(p => [p.id, p])).values()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) : [];
  const ledgerPayments = selectedPayments.map(p => ({ ...p, metadata: normalizePaymentMetadata(p.metadata) }));
  const eventName = id => connections?.events.find(e => String(e.id) === String(id))?.event_name || `Event ${id}`;
  return <Dialog tour="Player profile" title="Player profile" kicker={`Network / Players / #${player.id}`} className="pp-player-drawer" drawer onClose={onClose}>
    <div className="pp-profile-heading"><Avatar player={player} large /><div><h3 className="pp-player-name"><span>{player.name || 'Unnamed player'}</span><MobilePlatformIcon platform={getPlayerMobilePlatform(player)} /></h3><p>{player.rank_label || 'Rank not recorded'} · {player.points == null ? 'Published points not recorded' : `${publishedPoints(player.points)} published points`}</p><Badge tone={licence.tone}>{licence.label}</Badge> <Badge tone={isPublicPlayer(player) ? 'positive' : 'neutral'}>{isPublicPlayer(player) ? 'Approved' : 'Unapproved'}</Badge></div></div>
    <nav className="pp-tabs" aria-label="Player record sections">{['Profile', 'Events & teams', ...(canManageLicences ? ['Licences'] : []), ...(quick ? [] : ['Payments', 'Manage'])].map(item => <button data-tour-tab={item} key={item} aria-current={tab === item ? 'page' : undefined} onClick={() => {
      setTab(item);
      if (usesPlayerConnections(item)) setLoadConnections(true);
    }}>{item}</button>)}</nav>
    <div className="pp-drawer-body">
      {tab === 'Profile' && <><section><h3><UserRound size={17} aria-hidden="true" />Contact & identity</h3><Facts entries={[["Player ID", player.id], ['Email', player.email], ['Phone', player.contact_number], ['Account type', player.account_type], ['Registered', dateLabel(player.created_at)], ['Last login', dateLabel(player.last_login)]]} /></section><section><h3><Activity size={17} aria-hidden="true" />On court</h3><Facts entries={[["Club", player.home_club], ['Club ID', player.club_id], ['Region', player.region], ['Playing level', player.category], ['Age', player.age], ['Gender', player.gender], ['Age group', player.age_group], ['Nationality', player.nationality], ['Level', player.level], ['Rank', player.rank_label], ['Published points', player.points == null ? null : publishedPoints(player.points)], ...(latestAward ? [['Latest SAPA award', latestAwardLabel(latestAward)]] : []), ['Win rate', player.win_rate], ['RankedIn ID', player.rankedin_id], ['Playing hand', ({ right: 'Right-handed', left: 'Left-handed' })[player.playing_hand]], ['Court side', ({ left: 'Left', right: 'Right', either: 'Either' })[player.court_side]], ['Racket brand', player.racket_brand], ...(Object.hasOwn(player, 'player_team') ? [['Player team', ADMIN_PLAYER_TEAMS[player.player_team] || 'No team']] : []), ['Sponsors', player.sponsors]]} /></section><section><h3><BookOpen size={17} aria-hidden="true" />About</h3><p className="pp-prose">{textValue(player.bio, 'No biography recorded.')}</p></section><div className="pp-notice">Approved players appear in the public directory regardless of licence status.</div></>}
      {usesPlayerConnections(tab) && !connections && !error && <p role="status">Reading linked registrations and payments…</p>}
      {usesPlayerConnections(tab) && error && <div role="alert" className="pp-notice">{error}<button className="ap-secondary" onClick={() => setRetry(r => r + 1)}>Retry</button></div>}
      {usesPlayerConnections(tab) && connections?.warnings.map(w => <div role="status" className="pp-notice" key={w}>{w}</div>)}
      {tab === 'Events & teams' && connections && <>{connections.registrations.length === 0 && <p>No matching registrations returned for this profile’s email.</p>}{connections.registrations.map(reg => {
        const partner = connections.partners.find(p => normalEmail(p.email) === normalEmail(reg.partner_email));
        const partnerReg = connections.teamRegistrations.find(r => normalEmail(r.email) === normalEmail(reg.partner_email) && String(r.event_id) === String(reg.event_id) && r.division === reg.division && r.status !== 'withdrawn');
        return <details className="pp-team" key={reg.id}><summary><span><strong>{eventName(reg.event_id)}</strong><span className="pp-team-meta">{textValue(reg.division)} · {dateLabel(reg.created_at)}</span><Badge tone={paymentTone(reg.status)}>{reg.status || 'Status not recorded'}</Badge></span><span className="pp-team-toggle"><span className="pp-team-expand">Show details</span><span className="pp-team-collapse">Hide details</span><ChevronRight size={16} aria-hidden="true" /></span></summary><div className="pp-team-event-link"><Link to={eventUrl(reg.event_id)}>Open event <ArrowRight size={16} /></Link></div>{[{ profile: player, entry: reg }, ...(reg.partner_name || reg.partner_email ? [{ profile: partner || { name: reg.partner_name || reg.partner_email, email: reg.partner_email }, entry: partnerReg }] : [])].map(({ profile, entry }, index) => {
          const payment = entry ? findPaymentForRegistration(connections.payments, entry) : null;
          const payer = entry ? resolveRegistrationPayer(payment, entry) : {};
          const method = entry ? resolveRegistrationPaymentMethod(entry, payment) : '';
          const amount = payment && entry ? getRegistrationEntryFeePaid(payment, entry, 0) : null;
          const licenceDisplay = profile.id ? resolveRegistrationLicenseDisplay(profile.email, reg.event_id, profile, connections.payments.map(p => ({ ...p, metadata: normalizePaymentMetadata(p.metadata) }))) : null;
          return <div className="pp-team-member" key={`${reg.id}-${index}`}><button className="pp-person" disabled={!profile.id || profile.id === player.id} onClick={() => onPlayer(profile.id)}><Avatar player={profile} /><span><b>{profile.name}</b><small>{profile.points != null ? `${Number(profile.points).toLocaleString()} points` : 'Points not recorded'}</small></span></button><Facts entries={[["Email", profile.email], ['Phone', profile.contact_number || entry?.phone], ['Registration', entry?.id], ['Amount paid', moneyLabel(amount)], ['Payment source', payer.isPartnerPaid ? `Paid by ${payer.payerEmail}` : method || 'Not available']]} /><div className="pp-tags"><Badge tone={paymentTone(entry?.payment_status)}>{entry?.payment_status || 'Payment not available'}</Badge><Badge tone={licenceDisplay ? fullTone(licenceDisplay.kind) : 'neutral'}>{licenceDisplay?.text || 'Licence not available'}</Badge></div></div>;
        })}{!reg.partner_name && !reg.partner_email && <p>Partner not recorded.</p>}</details>;
      })}</>}
      {canManageLicences && tab === 'Licences' && <PlayerLicenceCoverage playerId={player.id} client={client}
        userId={userId} scopeId={scopeId} season={season} registerLocation={registerLocation}/>}
      {tab === 'Payments' && connections && <><div className="pp-notice">Transactions linked by player ID or the existing registration-payment matcher. Shared payments show the whole transaction amount, not a per-player balance. Refunds and organiser payouts belong in the event income statement.</div>{!ledgerPayments.length && <p>No linked payment transactions returned.</p>}{ledgerPayments.map(p => <details className="pp-payment-record" key={p.id}><summary><span>{textValue(p.payment_type, 'Payment')}<small>{dateLabel(p.created_at)} · {p.reference || p.id}</small></span><strong>{moneyLabel(p.amount)}</strong><Badge tone={paymentTone(p.status)}>{p.status || 'Unknown'}</Badge></summary><Facts entries={[["Reference", p.reference], ['Payment ID', p.id], ['Method', p.payment_method], ['Amount (whole transaction)', moneyLabel(p.amount)], ['Recorded', dateLabel(p.created_at)]]} />{p.event_id && <Link to={eventUrl(p.event_id)}>Open {eventName(p.event_id)} <ArrowRight size={15} /></Link>}</details>)}</>}
      {tab === 'Manage' && <>
        {canManageLicences && <Link className="ap-secondary" to={`/admin/licenses?license_player=${encodeURIComponent(player.id)}`}>Open player licences</Link>}
        {accountActions.length ? <div className="pp-manage-grid">{accountActions.map(action =>
          <button key={action} data-tour-action={action} className={`ap-secondary ${action === 'Delete player' ? 'pp-danger' : ''}`} onClick={() => onAction(action, player)}>{action}{action === 'Impersonate' ? <ShieldAlert size={17} aria-hidden="true" /> : <ChevronRight size={16}/>}</button>
        )}</div> : <p>Platform admin access is required for account actions.</p>}
      </>}
    </div><footer className="pp-drawer-footer">{quick ? <button type="button" className="ap-secondary" onClick={onClose}>Close</button> : <a href={`${FOURM_PUBLIC_ORIGIN}/players?id=${encodeURIComponent(player.id)}`} className="ap-secondary" target="_blank" rel="noreferrer">Public profile <ExternalLink size={15} /></a>}{canEditProfile && <button className="ap-primary" onClick={() => onAction('Edit profile', player)}><SquarePen size={16} aria-hidden="true" />Edit profile</button>}</footer>
  </Dialog>;
}

export default function PlayersWorkspace({ session, client = supabase, scopeId, permissions, canManageLicences, playerWorkspace }) {
  const table = useTableSort([
    ['Player', 'name'], ['Licence', player => directoryLicense(player).label],
    ['Approval', player => isPublicPlayer(player) ? 'Approved' : 'Unapproved'],
    ['Registered / last login', player => [Date.parse(player.created_at), Date.parse(player.last_login)]],
    ['Playing level / region', player => [player.category, player.region]], ['Age group', player => [player.age_group, player.age]], ['Home club', 'home_club'],
    ['Published points', player => player.points == null ? null : Number(player.points)], [''],
  ], { onChange: () => update({ p: '' }) });
  const { canManageAccounts: accountAccess, canEditProfile } = playerAccess(permissions, scopeId);
  const canManageAccounts = accountAccess && !playerWorkspace?.current;
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [action, setAction] = useState(null);
  const [testing, setTesting] = useState(null);
  const location = useLocation();
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [membership, setMembership] = useState(null);
  const [latestAwards, setLatestAwards] = useState(null);
  const directoryRequest = useRef(null);
  const sessionId = session?.user?.id;
  useEffect(() => { setAction(null); }, [sessionId, scopeId, client]);
  useEffect(() => {
    setData(null); setNotice(''); setError(''); setExporting(false);
    if (!sessionId) return;
    const controller = new AbortController();
    directoryRequest.current = controller;
    setLoading(true);
    loadDirectory(client, controller.signal).then(result => { if (!controller.signal.aborted) { setData({ ...result, players: result.players.map(directoryPlayer) }); setError(''); setLoading(false); } }).catch(err => { if (!controller.signal.aborted) { setError(err.message || 'Unable to load players'); setLoading(false); } });
    return () => controller.abort();
  }, [sessionId, scopeId, refresh, client]);
  const update = (values, replace = false) => setParams(current => { const next = new URLSearchParams(current); Object.entries(values).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key)); return next; }, { replace });
  const view = ['dashboard', 'directory', 'licences'].includes(params.get('view')) ? params.get('view') : 'dashboard';
  const filters = useMemo(() => Object.fromEntries(['q', 'licence', 'visibility', 'region', 'category', 'sort'].map(key => [key, params.get(key) || ''])), [params]);
  const [recentOpen, setRecentOpen] = useState(true);
  const players = data?.players || emptyPlayers;
  const filtered = useMemo(() => filterPlayers(players, filters), [players, filters]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Math.floor(Number(params.get('p'))) || 1));
  const recentlyRegistered = useMemo(() => filterPlayers(players, {}).slice(0, 6), [players]);
  const currentRows = view === 'dashboard' ? table.order(recentlyRegistered)
    : view === 'directory' ? table.order(filtered).slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];
  const stats = useMemo(() => playerStats(players), [players]);
  const selected = players.find(p => String(p.id) === params.get('player'));
  // Back exits testing mode. Keep the selected record and authority in memory only.
  const resume = playerWorkspace?.resume;
  const returning = resume && selected && String(resume.id) === String(selected.id) && resume.email === selected.email;
  const testingActive = Boolean(location.state?.playerTesting && canManageAccounts && sessionId && selected
    && (returning || (testing?.player === selected && testing.userId === sessionId && testing.client === client)));
  useEffect(() => {
    if (!testingActive) setTesting(null);
  }, [testingActive]);
  const openAction = (name, player) => {
    if (name !== 'Impersonate') return setAction({ name, player });
    if (!canManageAccounts || !sessionId || player !== selected) return;
    setTesting({ player, userId: sessionId, client });
    navigate({ search: location.search }, { state: { ...location.state, playerTesting: true } });
  };
  const visiblePlayersKey = JSON.stringify(currentRows.map(player => String(player.id)).sort());
  const showPlayerList = view === 'directory' || (view === 'dashboard' && recentOpen);
  const awardPlayerIds = [];
  if (canEditProfile && !testingActive) {
    if (showPlayerList) awardPlayerIds.push(...JSON.parse(visiblePlayersKey));
    if (selected && !awardPlayerIds.includes(String(selected.id))) awardPlayerIds.push(String(selected.id));
  }
  const awardPlayersKey = JSON.stringify(awardPlayerIds);
  const latestAwardsResult = latestAwards?.key === awardPlayersKey && latestAwards.directory === data
    && latestAwards.userId === sessionId && latestAwards.scopeId === scopeId && latestAwards.client === client
    && latestAwards.request === directoryRequest.current && !latestAwards.request.signal.aborted ? latestAwards : null;
  useEffect(() => {
    const ids = JSON.parse(awardPlayersKey);
    const request = directoryRequest.current;
    if (!data || !sessionId || !request || request.signal.aborted || !ids.length) return;
    const controller = new AbortController();
    const publish = result => {
      if (!controller.signal.aborted && !request.signal.aborted) {
        setLatestAwards({ directory: data, key: awardPlayersKey, request, userId: sessionId, scopeId, client, ...result });
      }
    };
    loadLatestPlayerSapaAwards(client, ids, controller.signal).then(awards => publish({ awards }))
      .catch(() => publish({ unavailable: true }));
    return () => controller.abort();
  }, [data, awardPlayersKey, sessionId, scopeId, client]);
  const membershipResult = membership?.key === visiblePlayersKey && membership.directory === data
    && membership.request === directoryRequest.current && !membership.request.signal.aborted ? membership : null;
  useEffect(() => {
    const ids = JSON.parse(visiblePlayersKey);
    const request = directoryRequest.current;
    if (!data || !request || request.signal.aborted || !ids.length) return;
    const controller = new AbortController();
    const publish = result => {
      if (!controller.signal.aborted && !request.signal.aborted) setMembership({ directory: data, key: visiblePlayersKey, request, ...result });
    };
    loadMembershipPaymentDates(client, ids, controller.signal).then(dates => publish({ dates }))
      .catch(() => publish({ unavailable: true }));
    return () => controller.abort();
  }, [data, visiblePlayersKey, client]);
  const filter = values => update({ ...values, p: '', view: 'directory' });
  const reload = () => { directoryRequest.current?.abort(); setLoading(true); setRefresh(r => r + 1); };
  async function exportPlayers() {
    const { signal } = directoryRequest.current || {};
    if (!signal || signal.aborted) return;
    const exportRows = view === 'licences' ? players : view === 'directory' ? table.order(filtered) : filtered;
    setExporting(true); setNotice('');
    try {
      const [paymentDates, { default: ExcelJS }] = await Promise.all([
        loadMembershipPaymentDates(client, exportRows.length === players.length ? null : exportRows.map(player => player.id), signal),
        import('exceljs'),
      ]);
      if (signal.aborted) return;
      const book = new ExcelJS.Workbook();
      const sheet = book.addWorksheet('Players');
      const fields = ['id', 'name', 'email', 'contact_number', 'region', 'home_club', 'category', 'gender', 'age', 'age_group', 'nationality', 'rankedin_id', 'points', 'rank_label', 'win_rate', 'license_type', 'paid_registration', 'created_at', 'last_login', 'racket_brand'];
      sheet.addRow([...fields.map(f => f === 'category' ? 'Playing level' : f.replaceAll('_', ' ')), 'Approval', 'Full licence paid at']);
      exportRows.forEach(p => sheet.addRow([...fields.map(f => textValue(p[f], '')), isPublicPlayer(p) ? 'Approved' : 'Unapproved', dateLabel(paymentDates.get(String(p.id)))]));
      sheet.getRow(1).font = { bold: true };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
      sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: fields.length + 2 } };
      sheet.columns.forEach(col => { col.width = 24; });
      const licences = book.addWorksheet('Temporary licences');
      licences.addRow(['Player ID', 'Name', 'Event ID', 'Event', 'Event date', 'Recorded']);
      exportRows.forEach(p => (p.temporary_licenses || []).forEach(l => licences.addRow([String(p.id), p.name, l.event_id, l.event_name, l.event_date, l.created_at])));
      licences.columns.forEach(col => { col.width = 24; });
      const buffer = await book.xlsx.writeBuffer();
      if (signal.aborted) return;
      const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const a = document.createElement('a'); a.href = url; a.download = `4M-players-${new Date().toISOString().slice(0, 10)}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Exported ${exportRows.length.toLocaleString()} players and their temporary licences. No database changes.`);
    } catch { if (!signal.aborted) setNotice('Export failed. Please try again.'); }
    finally { if (!signal.aborted) setExporting(false); }
  }
  return <div className="pp-workspace"><header className="pp-heading ap-page-heading"><div><h1>Players</h1></div><div className="pp-actions"><button className="ap-secondary" disabled={!data || loading || exporting} onClick={exportPlayers}><Download size={16} />{exporting ? 'Exporting…' : 'Export Excel'}</button>{canManageAccounts && <button className="ap-primary" disabled={!sessionId} onClick={() => setAction({ name: 'Add player' })}><Plus size={16} aria-hidden="true" />Add player</button>}</div></header>

    <nav className="pp-tabs pp-workspace-tabs" aria-label="Players module sections">
      {[['dashboard', 'Dashboard'], ['directory', 'Player directory']].map(([id, label]) => (
        <button data-tour-tab={label} type="button" key={id} aria-current={view === id ? 'page' : undefined} onClick={() => update({ view: id, p: '' })}>{label}</button>
      ))}
      {canManageLicences && <Link to="/admin/licenses">Licences & membership</Link>}
    </nav>
    {!sessionId ? <section className="ap-section pp-gate"><LockKeyhole size={32} /><h2>Sign in to read the full Players module</h2><p>Private profiles, licences and payments use your existing admin permissions. This preview does not replace protected records with sample data.</p><a href="/admin" target="_blank" rel="noreferrer" className="ap-primary">Open local admin sign-in <ExternalLink size={16} /></a><p>After signing in, return here. The module loads automatically.</p></section> : loading ? <section className="ap-section"><RecordLoading label="Loading player records…" detail="Reading accessible profiles and linked licence records. The directory will appear when loading is complete."/></section> : error ? <section className="ap-section pp-gate" role="alert"><h2>Players could not be loaded</h2><p>{error}</p><button className="ap-primary" onClick={reload}>Try again</button></section> : <>
      <div className="pp-load-status"><span>{players.length.toLocaleString()} accessible {players.length === 1 ? 'profile' : 'profiles'} · {dateLabel(new Date())}</span><button className="ap-text-button" onClick={reload}><RefreshCw size={14} />Refresh players</button></div>
      {data?.warnings.map(w => <div className="pp-notice" key={w}>{w}</div>)}
      {membershipResult?.unavailable && <div className="pp-notice" role="status">Licence payment dates could not be read.</div>}
      {latestAwardsResult?.unavailable && <div className="pp-notice" role="status">Latest SAPA awards could not be read.</div>}
      {notice && <div className="pp-notice" role="status">{notice}</div>}
      <div className="pp-stat-grid pp-player-stats" aria-label="Players by licence">
        {[
          ['All players', stats.total, '', UsersRound],
          ['Full licences', stats.full, 'full', BadgeCheck],
          ['Temporary licences', stats.temporary, 'temporary', Timer],
          ['Unpaid / no licence', stats.unpaid, 'unpaid', IdCard],
        ].map(([label, value, licence, Icon]) => (
          <button type="button" key={label} className="pp-stat" data-licence={licence}
            aria-pressed={(view === 'directory' ? filters.licence : '') === licence}
            onClick={() => filter({ licence, visibility: '', q: '', region: '', category: '' })}>
            <span>{createElement(Icon, {size:16, 'aria-hidden':true})}{label}</span>
            <strong><AnimatedCount value={value} />
              <i aria-hidden="true" style={{ '--share': `${stats.total ? value * 100 / stats.total : 0}%` }} />
            </strong>
          </button>
        ))}
      </div>
      {view === 'dashboard' && <MobilePlatformStats counts={stats.mobilePlatformCounts} />}
      {view === 'dashboard' && <><div className="pp-dashboard-grid"><Distribution title="Players by region" values={distribution(players, 'region')} total={players.length} onPick={region => filter({ region: region === 'Unassigned' ? '__unassigned' : region })} /><Distribution title="Playing level" values={distribution(players, 'category')} total={players.length} onPick={category => filter({ category: category === 'Unassigned' ? '__unassigned' : category })} tone="info" /><Distribution title="Gender" values={distribution(players, 'gender')} total={players.length} tone="info" /><Distribution title="New profiles by month" values={distribution(players.filter(p => p.created_at), 'created_at').reduce((acc, [date, count]) => { const month = date.slice(0, 7); const found = acc.find(a => a[0] === month); if (found) found[1] += count; else acc.push([month, count]); return acc; }, []).sort((a, b) => b[0].localeCompare(a[0]))} total={players.length} /></div><div className="pp-section-title"><h2><button type="button" className="ap-collapse-title" aria-expanded={recentOpen} onClick={() => setRecentOpen(open => !open)}>Recently registered <ChevronRight size={16} /></button></h2><button className="ap-text-button" onClick={() => update({ view: 'directory' })}>All players <ArrowRight size={16} /></button></div></>}
      {view === 'licences' && <section className="ap-section"><h2>Licences have moved to the register</h2><p>View annual coverage, purchase dates, temporary event licences and full change history in the dedicated module.</p><Link className="ap-primary" to="/admin/licenses">Open licence register <ArrowRight size={16}/></Link></section>}
      {showPlayerList && <div className="ap-section pp-directory">
      {view === 'directory' && <div className="pp-filters"><label className="pp-search"><Search size={17} /><span className="ap-visually-hidden">Search players</span><input placeholder="Name, email, phone, club or player ID…" value={filters.q} onChange={e => update({ q: e.target.value, p: '' }, true)} /></label><label>Licence<SearchableDropdown value={filters.licence} onChange={e => update({ licence: e.target.value, p: '' })}><option value="">All licences</option><option value="full">Full</option><option value="temporary">Temporary</option><option value="unpaid">Unpaid / none</option><option value="unknown">Needs checking</option></SearchableDropdown></label><label>Approval<SearchableDropdown value={filters.visibility} onChange={e => update({ visibility: e.target.value, p: '' })}><option value="">All profiles</option><option value="visible">Approved</option><option value="hidden">Unapproved</option></SearchableDropdown></label>{['region', 'category'].map(field => <label key={field}>{field === 'region' ? 'Region' : 'Playing level'}<SearchableDropdown value={filters[field]} onChange={e => update({ [field]: e.target.value, p: '' })}><option value="">All {field === 'region' ? 'regions' : 'playing levels'}</option><option value="__unassigned">Unassigned</option>{distribution(players, field).filter(([name]) => name !== 'Unassigned').sort((a, b) => a[0].localeCompare(b[0])).map(([name]) => <option key={name}>{name}</option>)}</SearchableDropdown></label>)}<label>Sort<SearchableDropdown value={table.label ? 'column' : filters.sort} onChange={e => { table.reset(); update({ sort: e.target.value, p: '' }); }}>{table.label && <option value="column" disabled>{table.description}</option>}<option value="">Newest first</option><option value="name">Name A–Z</option><option value="points">Points: highest</option></SearchableDropdown></label><button className="ap-text-button" onClick={() => { table.reset(); update({ q: '', licence: '', visibility: '', category: '', region: '', sort: '', p: '' }); }}>Clear filters</button></div>}
      <div className="pp-table-wrap" role="region" aria-label="Player list" tabIndex={0}><RecordTable sort={table} className="pp-table">{currentRows.map(player => {
        const licence = directoryLicense(player);
        const paidAt = membershipResult?.dates?.get(String(player.id));
        const latestAward = latestAwardsResult?.awards?.get(String(player.id));
        return <tr key={player.id} className="pp-player-row" onClick={event => {
        if (event.target.closest('button, a, input, select, textarea')) return;
        if (window.getSelection()?.toString()) return;
        update({ player: player.id, detail: '' });
      }}><td><button className="pp-person" onClick={() => update({ player: player.id })}><Avatar player={player} /><span><b className="pp-player-name"><span>{player.name || 'Unnamed player'}</span><MobilePlatformIcon platform={getPlayerMobilePlatform(player)} /></b><small>{player.email || `ID ${player.id}`}</small></span></button></td><td><Badge tone={licence.tone}>{licence.label}</Badge>{player.license_type === 'temporary' && <small>{player.temporary_licenses?.length || 0} event licence records</small>}{paidAt && <small>Paid {dateLabel(paidAt)}</small>}</td><td><Badge tone={isPublicPlayer(player) ? 'positive' : 'neutral'}>{isPublicPlayer(player) ? 'Approved' : 'Unapproved'}</Badge></td><td>{dateLabel(player.created_at)}<small>Login: {dateLabel(player.last_login)}</small></td><td>{textValue(player.category, '—')}<small>{textValue(player.region, '—')}</small></td><td>{textValue(player.age_group, '—')}{player.age != null && <small>Age {player.age}</small>}</td><td>{textValue(player.home_club, '—')}</td>
        <td className="pp-points">{publishedPoints(player.points)}
          {latestAward && <small className="pp-latest-award"><strong>Latest SAPA award</strong>{latestAwardLabel(latestAward)}</small>}
        </td><td><button className="ap-icon-button" aria-label={`View ${player.name || 'player'}`} onClick={() => update({ player: player.id })}><ChevronRight size={18} /></button></td></tr>;
      })}</RecordTable>{(view === 'dashboard' ? !players.length : !filtered.length) && <div className="pp-gate"><h3>No players found</h3><p>{players.length ? 'Try clearing the filters or searching another name.' : 'Your current permissions returned no player records.'}</p></div>}</div>
      {view === 'directory' && <nav className="ap-pagination" aria-label="Player pages"><span>{filtered.length ? `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, filtered.length)}` : '0'} of {filtered.length.toLocaleString()} {filtered.length === 1 ? 'player' : 'players'} · 50 per page</span><div><button className="ap-secondary" disabled={page === 1} onClick={() => update({ p: page - 1 })}><ChevronLeft size={16} />Previous</button><span>Page {page} of {pageCount}</span><button className="ap-secondary" disabled={page >= pageCount} onClick={() => update({ p: page + 1 })}>Next<ChevronRight size={16} /></button></div></nav>}
      </div>}
      {params.has('player') && !selected && <div className="pp-notice">This player is not available to the current account.<button className="ap-text-button" onClick={() => update({ player: '' })}>Dismiss</button></div>}
      {selected && <PlayerDrawer userId={sessionId} scopeId={scopeId} canEditProfile={canEditProfile} canManageAccounts={canManageAccounts} canManageLicences={canManageLicences} initialTab={location.state?.managePlayer && canManageAccounts ? 'Manage' : canManageLicences && params.get('detail') === 'Licences' ? 'Licences' : 'Profile'} client={client} key={selected.id} player={selected} latestAward={latestAwardsResult?.awards?.get(String(selected.id))} onClose={() => update({ player: '', detail: '' })} onPlayer={id => update({ player: id })} onAction={openAction} />}
    </>}
    {testingActive && <PlayerTestingMode onOpenAdmin={playerWorkspace?.open} player={selected} client={client} userId={sessionId} scopeId={scopeId}
      canManageLicences={canManageLicences} onPlayerSaved={changes => {
        const updated = directoryPlayer({ ...selected, ...changes });
        setData(current => current && ({ ...current, players: current.players.map(row => row === selected ? updated : row) }));
        setTesting({ player: updated, userId: sessionId, client });
      }}
      onClose={() => returning ? playerWorkspace.leave() : navigate(-1)} />}
{sessionId && (canManageAccounts || (canEditProfile && action?.name === 'Edit profile')) && (['Edit profile', 'Add player'].includes(action?.name) ? <PlayerProfileEditDialog key={`${sessionId}:${scopeId}:${action.player?.id || "new"}`} client={client} creating={action.name === "Add player"} canManageLicences={canManageLicences} canManageIdentity={canManageAccounts} canAssignPlayerTeams={canManageAccounts} playerTeamsAvailable={data?.playerTeamsAvailable} userId={sessionId} scopeId={scopeId} player={action.player} onClose={() => setAction(null)} onSaved={saved => { setData(current => current ? ({ ...current, players: action.name === "Add player" ? [directoryPlayer(saved), ...current.players] : current.players.map(player => String(player.id) === String(saved.id) ? directoryPlayer({ ...player, ...saved }) : player) }) : current); setAction(null); setNotice('Player profile changes saved. No payment was collected or sign-in account migrated.'); }}/> : action && <PlayerAccountDialog client={client} userId={sessionId} scopeId={scopeId} key={`${sessionId}:${scopeId}:${action.name}:${action.player?.id}`} action={action.name} player={action.player} onClose={() => setAction(null)} onDeleted={id => {
  setAction(null);
  update({ player: '', detail: '' });
  setData(current => current ? { ...current, players: current.players.filter(player => String(player.id) !== String(id)) } : current);
  setNotice('Player profile deleted.');
}} />)}
  </div>;
}
