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

export default function EventTeamDivisions({ groups, renderTeam, formatMoney }) {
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
        {group.teams.length ? <><div className="ap-team-row ap-event-demo-head"><span>Seed</span><span>Players</span><span>Payment</span><span>Amount paid</span><span>Licence status</span><span>Manage</span></div>{group.teams.map(renderTeam)}</>
          : <p className="ap-empty-inline">No teams in this division.</p>}
      </div>
    </details>)}
  </div>;
}
