import { createElement, useEffect, useState } from 'react';
import {
  CalendarDays, CreditCard, ExternalLink, History, IdCard, MapPin, Plus, ShieldCheck,
  SquarePen, Swords, Trophy, UserRound,
} from 'lucide-react';
import { FOURM_PUBLIC_ORIGIN } from '../../constants/site';
import { profileEventDestination } from '../../utils/profileTournamentSources';
import { Avatar, Dialog, Facts } from './PlayersWorkspace';
import { dateLabel, directoryLicense, moneyLabel } from './playersData';
import { OpenPlayerAdmin } from './PlayerAdminControls';
import PlayerProfileEditDialog from './PlayerProfileEditDialog';
import PlayerActionDialog from './PlayerActionDialog';
import { rankingKey, rankingTitle } from './playerDelegation';
import { readPlayerSection } from './playerTestingData';
import RecordLoading from './RecordLoading';
import './PlayerTestingMode.css';

const tabs = [
  ['My Events', CalendarDays], ['My Matches', Swords], ['My Rankings', Trophy],
  ['Payments', CreditCard], ['My Profile', UserRound],
];
const detail = (...parts) => parts.filter(Boolean).join(' · ');
const label = value => String(value || '').replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
const dateTime = value => new Intl.DateTimeFormat('en-ZA', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg',
}).format(new Date(value));

function Group({ title, empty, children, icon }) {
  return <section className="pp-test-group">
    <h4>{icon}{title}<span className="pp-test-count">{children.length}</span></h4>
    {children.length ? <ul>{children}</ul> : <p>{empty}</p>}
  </section>;
}

function EventLink({ eventId, registration, children }) {
  const path = new URLSearchParams({ event: eventId, tab: 'Registrations' });
  if (registration) path.set('registration', registration);
  return <a className="pp-manage-entry" href={'/admin/event?' + path} target="_blank" rel="noreferrer">
    {children} <ExternalLink size={13} aria-label="Open Event Manager in a new tab" />
  </a>;
}

function Events({ upcoming, past }) {
  return [['Upcoming events', upcoming], ['Past events', past]].map(([title, events]) =>
    <Group key={title} title={title} icon={title === 'Upcoming events'
      ? <CalendarDays size={19} aria-hidden="true" /> : <History size={19} aria-hidden="true" />} empty={'No ' + title.toLowerCase() + ' to show.'}>
      {events.map(event => {
        const link = profileEventDestination(event, false);
        return <li key={event.id}>
          <div><strong>{link ? <a href={FOURM_PUBLIC_ORIGIN + link.path} target="_blank" rel="noreferrer">
            {event.name} <ExternalLink size={13} aria-label="Open public event in a new tab" />
          </a> : event.name}</strong>
            <small>{detail(dateLabel(event.start_date), event.venue)}</small>
            {event.entries?.map(entry => <div className="pp-entry-links" key={entry.id}>
              <EventLink eventId={event.db_id} registration={entry.id}>
                {entry.own ? 'Manage entry' : 'Manage pair'}{entry.division && ' · ' + entry.division}
              </EventLink>
              {entry.canResolve && <a className="pp-manage-entry" target="_blank" rel="noreferrer"
                href={'/admin/payment?' + new URLSearchParams({ event: event.db_id, registration: entry.id })}>
                Resolve payment <ExternalLink size={13} aria-label="Opens in a new tab" />
              </a>}
            </div>)}
          </div>
          <b>{event.isPaid ? 'Paid' : event.isRegistered ? detail('Registered', label(event.payment_status))
            : 'Played'}</b>
        </li>;
      })}
    </Group>);
}

function Matches({ upcoming, history }) {
  return <>
    <Group title="Upcoming matches" empty="No upcoming matches published.">
      {upcoming.map(match => <li key={match.id}>
        <div><strong>{detail(match.eventName, match.roundLabel)}</strong>
          <small>{match.teamOne.join(' / ')} vs {match.teamTwo.join(' / ')}</small>
          <small>{detail(match.venue, match.court, match.divisionName)}</small></div>
        <b>{match.status === 'live' ? 'Live' : dateTime(match.startsAt) + ' SAST'}</b>
      </li>)}
    </Group>
    <Group title="Match history" empty="No published results to show.">
      {history.map(({ Info: info, Score, MatchId }) => {
        const team = (a, b) => [a?.Name, b?.Name].filter(Boolean).join(' / ');
        const sides = [team(info.Challenger, info.Challenger1), team(info.Challenged, info.Challenged1)];
        const scores = Score?.Score?.map(set => set.Score1 + '–' + set.Score2).join('  ');
        return <li key={MatchId}>
          <div><strong>{info.EventName}</strong>
            {sides.every(Boolean) && <small>{sides.join(' vs ')}</small>}
            <small>{detail(info.NativeRoundLabel, info.NativeResultId ? info.Date && dateLabel(info.Date) : info.Date || info.EventStartDate)}</small>
          </div>
          <b>{detail(info.IsWinner == null ? '' : info.IsWinner ? 'Won' : 'Lost', scores && (Score.IsSummary ? 'Sets ' : '') + scores)}</b>
        </li>;
      })}
    </Group>
  </>;
}

function PlayerProfile({ profile, licences }) {
  return <div className="pp-test-profile">
    <section className="pp-test-group pp-test-details">
      <h4><UserRound aria-hidden="true" size={19} />My profile</h4>
      <Facts entries={[['Email', profile.email], ['Home club', profile.home_club],
        ['Region', profile.region], ['Licence', directoryLicense(profile).label]]} />
      {profile.bio && <div className="pp-test-bio"><h5>About</h5><p>{profile.bio}</p></div>}
    </section>
    <div className="pp-test-aside">
      <section className="pp-test-group">
        <h4><Swords aria-hidden="true" size={18} />On court</h4>
        <div className="pp-test-play">
          <Facts entries={[['Playing hand', label(profile.playing_hand)], ['Court side', label(profile.court_side)]]} />
          <div className="pp-test-court" data-side={profile.court_side?.toLowerCase()} aria-hidden="true" />
        </div>
      </section>
      <Group title="Temporary licences" icon={<IdCard aria-hidden="true" size={19} />} empty="No temporary licences on record.">
        {licences.map(row => <li key={row.id}>
          <strong>{row.event_name || 'Event ' + row.event_id}</strong><b>{dateLabel(row.event_date)}</b>
        </li>)}
      </Group>
    </div>
  </div>;
}

function Section({ tab, profile, content, chooseRanking }) {
  if (tab === 'My Events') return <Events {...content} />;
  if (tab === 'My Matches') return <Matches {...content} />;
  if (tab === 'My Rankings') {
    const rankings = Array.isArray(profile.rankings) ? profile.rankings.filter(Boolean) : [];
    return <Group title="My rankings" empty="No additional ranking records available.">
      {rankings.map((row, i) => <li className="pp-ranking-row" key={i}>
        <div><strong>{detail(row.org, row.age_group, row.match_type) || 'Ranking'}</strong>
          <small>{row.rank != null ? 'Rank ' + row.rank : 'Unranked'}</small></div>
        <div><b>{row.points != null ? row.points + ' points' : 'Points unavailable'}</b>
          {profile.preferred_ranking === rankingKey(row) || (!profile.preferred_ranking && i === 0)
            ? <small className="pp-preferred">Primary ranking</small>
            : row.org && row.rank != null && row.points != null && <button type="button" className="ap-secondary pp-prefer"
              aria-label={'Make primary · ' + rankingTitle(row)} onClick={() => chooseRanking(row)}>Make primary</button>}
        </div>
      </li>)}
    </Group>;
  }
  if (tab === 'Payments') return <Group title="Recent payments" empty="No payments linked to this player.">
    {content.map(row => <li key={row.id}>
      <div><strong>{row.calendar?.event_name || label(row.payment_type) || 'Payment'}</strong>
        <small>{detail(dateLabel(row.created_at), row.calendar && label(row.payment_type))}</small>
        {row.event_id && <EventLink eventId={row.event_id}>Open event</EventLink>}
      </div>
      <div><strong>{moneyLabel(row.amount)}</strong><small>{label(row.status)}</small></div>
    </li>)}
  </Group>;
  return <PlayerProfile profile={profile} licences={content} />;
}

export default function PlayerTestingMode({ client, player, scopeId, userId, canManageLicences, onOpenAdmin, onPlayerSaved, onClose }) {
  const [tab, setTab] = useState('My Events');
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState(null);
  const [action, setAction] = useState(null);
  const [notice, setNotice] = useState('');
  const saved = (changes, message) => {
    setAction(null);
    setState(null);
    setNotice(message);
    if (changes) onPlayerSaved(changes);
    else setTab('My Events');
    setRetry(i => i + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    readPlayerSection(client, player, { userId, scopeId, isCurrent }, tab, controller.signal)
      .then(data => { if (isCurrent()) setState({ tab, ...data }); })
      .catch(error => { if (isCurrent()) setState({ tab, error: error.message || 'Could not load player view.' }); });
    return () => controller.abort();
  }, [client, player, scopeId, userId, tab, retry]);

  const profile = state?.profile || player;
  const licence = directoryLicense(profile);
  const title = state?.error ? 'Player view unavailable' : (player.name || 'Player #' + player.id);
  return <><Dialog tour="Player account" className="pp-testing" title={title}
    headerBrand={<div className="ap-brand" role="img" aria-label="4M Padel Admin">
      <strong>4M</strong><span>Padel<small>Admin</small></span>
    </div>}
    headerActions={onOpenAdmin && <OpenPlayerAdmin key={state?.profile?.id} player={state?.profile}
      userId={userId} scopeId={scopeId} client={client} onOpen={onOpenAdmin} />}
    kicker={<><ShieldCheck size={14} aria-hidden="true" />Admin · Acting on behalf of</>}
    closeLabel="Exit impersonation" onClose={onClose}>
    <div className="pp-test-scroll"><div className="pp-test-page">
      {!state?.error && <section className="pp-test-hero" aria-label="Player overview">
        <div className="pp-test-identity">
          <Avatar player={profile} large />
          <div className="pp-test-name">
            <div className="pp-test-meta">
              <span className={'ap-status ap-status--' + licence.tone}>{licence.label}</span>
              <span>Player #{profile.id}</span>
            </div>
            <h3>{profile.name || 'Player'}</h3>
            <p>{profile.category && <span><Trophy size={15} aria-hidden="true" />{profile.category}</span>}
              {profile.home_club && <span><MapPin size={16} aria-hidden="true" />{profile.home_club}</span>}</p>
          </div>
          <dl>
            <div><dt>Rank</dt><dd>{/^\d+$/.test(profile.rank_label) ? '#' + profile.rank_label : profile.rank_label || '–'}</dd></div>
            <div><dt>Points</dt><dd>{profile.points?.toLocaleString('en-ZA') ?? '–'}</dd></div>
          </dl>
        </div>
        <div className="pp-test-actions">
          <button className="ap-primary" type="button" disabled={!state?.profile || !profile.email?.trim()} onClick={() => setAction({ type:'entry' })}>
            <Plus size={16} aria-hidden="true" />Register for an event
          </button>
          <button className="ap-secondary" type="button" disabled={!state?.profile} onClick={() => setAction({ type:'profile' })}>
            <SquarePen size={16} aria-hidden="true" />Edit profile
          </button>
          {canManageLicences && <a className="ap-secondary" aria-disabled={!state?.profile}
            href={state?.profile ? '/admin/licenses?license_player=' + encodeURIComponent(profile.id) : undefined}
            target="_blank" rel="noreferrer">Manage licences <ExternalLink size={14} aria-label="Opens in a new tab" /></a>}
          {state?.profile && !profile.email?.trim() && <p>Add an email in the player directory before registering for an event.</p>}
        </div>
      </section>}
      {notice && <p className="pp-notice" role="status">{notice}</p>}
      <nav aria-label="Player account">{tabs.map(([name, Icon]) =>
        <button data-tour-tab={name} type="button" key={name} aria-label={name} aria-current={tab === name ? 'page' : undefined} onClick={() => { if (name !== tab) { setNotice(''); setState(null); setTab(name); } }}>
          {createElement(Icon, { size: 18, 'aria-hidden': true })}<span>
            {name.startsWith('My ') && <span className="pp-test-prefix">My </span>}{name.replace(/^My /, '')}
          </span>
        </button>)}</nav>
      <div className="pp-test-content">
        {state?.tab !== tab ? <RecordLoading label={'Loading ' + tab + '…'} />
          : state.error ? <div role="alert"><p>{state.error}</p><button className="ap-secondary" type="button"
            onClick={() => { setState(null); setRetry(i => i + 1); }}>Try again</button></div>
            : <Section tab={tab} profile={profile} content={state.content} chooseRanking={ranking => setAction({ type:'ranking', ranking })} />}
      </div>
    </div></div>
  </Dialog>
    {action && state?.profile && (action.type === 'profile'
      ? <PlayerProfileEditDialog player={profile} client={client} scopeId={scopeId} userId={userId} actingForPlayer
        onClose={() => setAction(null)} onSaved={changes => saved(changes, 'Profile changes saved.')} />
      : <PlayerActionDialog player={profile} client={client} scopeId={scopeId} userId={userId} ranking={action.ranking}
        onClose={() => setAction(null)} onSaved={saved} />)}
  </>;
}
