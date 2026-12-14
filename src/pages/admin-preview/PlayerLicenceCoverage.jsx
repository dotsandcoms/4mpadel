import { useCallback } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, IdCard } from 'lucide-react';
import { currentLicenseYear, licenseStartDate, readLicenseRpc } from './licenseData';
import { coverageStatus } from '../../utils/licenseReporting';
import { usePlayerLicences } from './usePlayerLicences';

const longDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg',
});

function coverageDate(value) {
  const date = Date.parse(String(value).slice(0, 10) + 'T12:00:00+02:00');
  return Number.isFinite(date) ? longDate.format(date) : null;
}

function coverageNote(row) {
  const end = coverageDate(row.ends_on);
  const start = coverageDate(licenseStartDate(row));
  const kind = row.license_type === 'full' ? 'Annual coverage' : row.event_name || 'Event coverage';
  switch (coverageStatus({ ...row, starts_on: licenseStartDate(row) })) {
    case 'revoked': return kind + ' was revoked.';
    case 'expired': return kind + (end ? ' ended on ' + end + '.' : ' has expired.');
    case 'upcoming': return kind + (start ? ' starts on ' + start : ' is upcoming') + (end ? ' and runs through ' + end : '') + '.';
    case 'active': return kind + (end ? ' runs through ' + end + '.' : ' is active. No end date recorded.');
    default: return kind + ' · ' + (row.status || 'Status unavailable');
  }
}

export default function PlayerLicenceCoverage({ playerId, client, userId, scopeId, season, registerLocation }) {
  const read = useCallback((name, args, signal) =>
    readLicenseRpc(client, { user: { id: userId } }, scopeId, name, args, signal), [client, userId, scopeId]);
  const result = usePlayerLicences(String(playerId), read);
  const year = String(season || currentLicenseYear());
  const rows = result?.data?.licenses?.filter(row =>
    String(row.season_year || row.starts_on?.slice(0, 4) || row.ends_on?.slice(0, 4)) === year) || [];
  const types = [...new Set(rows.map(row => row.license_type === 'full' ? 'Full licence' : 'Temporary licence'))];
  return <section className="pp-coverage">
    <h3><IdCard size={18} aria-hidden="true"/>{year} coverage</h3>
    {!result ? <p role="status">Loading player licences…</p> : result.error ? <p role="alert">{result.error}</p> : <>
      <dl className="pp-facts">
        <div><dt>Licence</dt><dd>{types.join(' & ') || 'None recorded'}</dd></div>
        <div><dt>Player ID</dt><dd>#{playerId}</dd></div>
      </dl>
      {rows.map(row => <p key={row.id}>{coverageNote(row)}</p>)}
      {!rows.length && <p>No coverage recorded for {year}. Check the register for other seasons.</p>}
    </>}
    <Link className="pp-coverage-link" to={registerLocation || '/admin-preview/licenses?license_player=' + encodeURIComponent(playerId)}>
      Open player licences <ArrowRight size={16} aria-hidden="true"/>
    </Link>
  </section>;
}
