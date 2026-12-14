import { createElement, useEffect, useState } from 'react';
import { CalendarDays, CreditCard, ExternalLink, Swords, Trophy, UserRound } from 'lucide-react';
import { FOURM_PUBLIC_ORIGIN } from '../../constants/site';
import { profileEventDestination } from '../../utils/profileTournamentSources';
import { Avatar, Dialog, Facts } from './PlayersWorkspace';
import { dateLabel, directoryLicense, moneyLabel } from './playersData';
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

function Group({ title, empty, children }) {
  return <section className="pp-test-group">
    <h4>{title}</h4>
    {children.length ? <ul>{children}</ul> : <p>{empty}</p>}
  </section>;
}

function Events({ upcoming, past }) {
  return [['Upcoming events', upcoming], ['Past events', past]].map(([title, events]) =>
    <Group key={title} title={title} empty={'No ' + title.toLowerCase() + ' to show.'}>
      {events.map(event => {
        const link = profileEventDestination(event, false);
        return <li key={event.id}>
          <div><strong>{link ? <a href={FOURM_PUBLIC_ORIGIN + link.path} target="_blank" rel="noreferrer">
            {event.name} <ExternalLink size={13} aria-label="Open public event in a new tab" />
          </a> : event.name}</strong>
            <small>{detail(dateLabel(event.start_date), event.venue)}</small></div>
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

function Section({ tab, profile, content }) {
  if (tab === 'My Events') return <Events {...content} />;
  if (tab === 'My Matches') return <Matches {...content} />;
  if (tab === 'My Rankings') {
    const rankings = Array.isArray(profile.rankings) ? profile.rankings.filter(Boolean) : [];
    return <Group title="My rankings" empty="No additional ranking records available.">
      {rankings.map((row, i) => <li key={i}>
        <div><strong>{detail(row.org, row.age_group, row.match_type) || 'Ranking'}</strong>
          <small>{row.rank != null ? 'Rank ' + row.rank : 'Unranked'}</small></div>
        <b>{row.points != null ? row.points + ' points' : 'Points unavailable'}</b>
      </li>)}
    </Group>;
  }
  if (tab === 'Payments') return <Group title="Recent payments" empty="No payments linked to this player.">
    {content.map(row => <li key={row.id}>
      <div><strong>{row.calendar?.event_name || label(row.payment_type) || 'Payment'}</strong>
        <small>{detail(dateLabel(row.created_at), row.calendar && label(row.payment_type))}</small></div>
      <div><strong>{moneyLabel(row.amount)}</strong><small>{label(row.status)}</small></div>
    </li>)}
  </Group>;
  return <>
    <section className="pp-test-group"><h4>My profile</h4>
      <Facts entries={[['Email', profile.email], ['Region', profile.region], ['Playing hand', profile.playing_hand],
        ['Court side', profile.court_side], ['Home club', profile.home_club], ['Licence', directoryLicense(profile).label]]} />
      {profile.bio && <p>{profile.bio}</p>}
    </section>
    <Group title="Temporary licences" empty="No temporary licences on record.">
      {content.map(row => <li key={row.id}><strong>{row.event_name || 'Event ' + row.event_id}</strong><b>{dateLabel(row.event_date)}</b></li>)}
    </Group>
  </>;
}

export default function PlayerTestingMode({ client, player, scopeId, userId, onClose }) {
  const [tab, setTab] = useState('My Events');
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState(null);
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
  const title = state?.error ? 'Player view unavailable' : 'Impersonating ' + (player.name || 'player #' + player.id);
  return <Dialog className="pp-testing" title={title}
    kicker="Testing mode · Read only" closeLabel="Exit impersonation" onClose={onClose}>
    <div className="pp-test-scroll"><div className="pp-test-page">
      {!state?.error && <div className="pp-test-identity">
        <Avatar player={profile} large />
        <div><h3>{profile.name || 'Player'}</h3><p>{detail(profile.category, profile.home_club) || 'Player #' + profile.id}</p>
          <span className={'ap-status ap-status--' + licence.tone}>{licence.label}</span>
        </div>
        <dl>{[['Rank', profile.rank_label], ['Points', profile.points]].map(([name, value]) =>
          <div key={name}><dt>{name}</dt><dd>{value ?? '–'}</dd></div>)}</dl>
      </div>}
      <nav aria-label="Player account">{tabs.map(([name, Icon]) =>
        <button type="button" key={name} aria-current={tab === name ? 'page' : undefined} onClick={() => setTab(name)}>
          {createElement(Icon, { size: 17, 'aria-hidden': true })}{name}
        </button>)}</nav>
      <div className="pp-test-content">
        {state?.tab !== tab ? <RecordLoading label={'Loading ' + tab + '…'} />
          : state.error ? <div role="alert"><p>{state.error}</p><button className="ap-secondary" type="button"
            onClick={() => { setState(null); setRetry(i => i + 1); }}>Try again</button></div>
            : <Section tab={tab} profile={profile} content={state.content} />}
      </div>
    </div></div>
  </Dialog>;
}
