import { useTableSort } from './useTableSort.jsx';
import React from 'react';
import { ChevronDown } from 'lucide-react';
import { nativeTeamSeedSummary } from './teamDivisions.js';
import './EventTeamDivisions.css';

export function EventTeamGroupStatus({ name, registration, checklist, canEdit, onRefresh }) {
  if (!Object.hasOwn(registration, 'whatsapp_added')) return null;
  const { value, busy, error, saved } = checklist.get(registration);
  const label = value ? 'On WhatsApp' : 'Not on WhatsApp';

  return <div className="ap-team-group-status">
    {canEdit ? <label>
      <input type="checkbox" checked={Boolean(value)} disabled={busy || Boolean(error)}
        aria-label={`${label} for ${name}`} onChange={() => void checklist.update(registration)} />
      <span>{busy ? 'Saving…' : label}</span>
    </label> : <span>{label}</span>}
    <span className="ap-visually-hidden" role="status">{saved && !error ? `${name} · ${label}. Group record saved.` : ''}</span>
    {error && <div className="ap-team-group-error"><p role="alert">{error}</p>
      {onRefresh && <button type="button" className="ap-text-button" onClick={onRefresh}>Reload entries</button>}
    </div>}
  </div>;
}

function TeamTable({ teams, renderTeam, personName, registrationEligibility }) {
  const table = useTableSort([
    ['Seed', 'seed'], ['Players', team => team.players.map(personName)],
    ['Payment', team => team.players.map(player => player._paymentDisplay.label)],
    ['Amount paid', team => team.players.map(player => player._entryAmount)],
    ['Licence status', team => team.players.map(player => registrationEligibility(player).label)], ['Manage'],
  ], { grid: true });
  return <>{table.mobileSort}<div className="ap-team-row ap-event-demo-head">{table.headers}</div>{table.order(teams).map(renderTeam)}</>;
}

export default function EventTeamDivisions({ groups, renderTeam, formatMoney, personName, registrationEligibility }) {
  return <div className="ap-team-divisions">
    {groups.length === 0 && <p className="ap-empty-inline">No teams match these filters.</p>}
    {groups.map(group => <details className="ap-section ap-team-division" key={group.key || group.name}>
      <summary>
        <span className="ap-team-division-title"><strong>{group.name}</strong><span>
          {group.division.entry_fee != null && <small>Entry fee {formatMoney(Number(group.division.entry_fee))}</small>}
          {group.division.license_required && <small>Licence required</small>}
          {group.nativeSeeding && <small>{nativeTeamSeedSummary(group.nativeSeeding)}</small>}
        </span></span>
        <span className="ap-team-division-count">{group.teams.length === group.total ? group.total : `${group.teams.length} of ${group.total}`} {group.total === 1 ? 'team' : 'teams'}</span>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <div className="ap-event-demo-table">
        {group.teams.length ? <TeamTable teams={group.teams} {...{ renderTeam, personName, registrationEligibility }} />
          : <p className="ap-empty-inline">No teams in this division.</p>}
      </div>
    </details>)}
  </div>;
}
