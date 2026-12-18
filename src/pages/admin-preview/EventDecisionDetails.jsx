import { categoryChoices, sapaCategoryLabel } from '../../utils/sapaSubmission.js';
import DOMPurify from 'dompurify';
import { CalendarClock } from 'lucide-react';
import { eventPhase } from './calendarData.js';
import { moneyLabel, textValue } from './playersData.js';
import { formatAuditDate } from './reviewAuditData.js';

const fieldLabels = {
  sapa_status: 'SAPA tier', default_match_format: 'Match format', license_required_default: 'Licence required by default',
  allow_temporary_license: 'Temporary licences allowed', max_teams_capacity: 'Team limit',
  registration_opens_at: 'Registration opens', registration_closes_at: 'Registration closes',
  early_bird_ends_at: 'Early bird deadline', rules_regs: 'Rules and regulations',
};
const fieldLabel = key => fieldLabels[key] || key.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());

function reviewValue(field, value) {
  if (value == null || value === '') return 'Not set';
  if (['start_date', 'end_date'].includes(field)) return formatAuditDate(value);
  if (field.endsWith('_at')) return formatAuditDate(value, true);
  if (['entry_fee', 'early_bird_fee', 'prize_money_total'].includes(field)) return moneyLabel(value);
  if (field === 'prize_money_breakdown' && Array.isArray(value) && value.length) {
    return value.map(item => item?.label && item.amount != null
      ? `${item.label} · ${moneyLabel(item.amount)}` : textValue(item)).join('\n');
  }
  if (typeof value === 'string' && /<\/?[a-z]/i.test(value)) {
    const spaced = value.replace(/<\/(p|div|li)>|<br\s*\/?>/gi, '\n');
    return DOMPurify.sanitize(spaced, { ALLOWED_TAGS: [], RETURN_DOM_FRAGMENT: true }).textContent.trim() || 'Not set';
  }
  return textValue(value, 'Not set');
}

function FieldChanges({ fields, saved = false }) {
  return <dl className="of-field-changes">{Object.entries(fields).map(([field, { from, to }]) => {
    const before = reviewValue(field, from);
    const after = reviewValue(field, to);
    // Never hide a formatting-only change or a different URL behind identical display text.
    const sameText = before === after;
    return <div key={field}>
      <dt>{fieldLabel(field)}</dt>
      <dd>
        <div><small>{saved ? 'Before' : 'Current'}</small>{sameText ? textValue(from) : before}</div>
        <div><small>{saved ? 'After' : 'Proposed'}</small>{sameText ? textValue(to) : after}</div>
      </dd>
    </div>;
  })}</dl>;
}

function SavedEdits({ history }) {
  if (history?.unavailable) return <p role="status">Recent event edits couldn’t be loaded. Reopen this review to try again.</p>;
  if (!history?.edits.length) return null;
  return <section className="of-saved-edits">
    <h4>Recent saved changes</h4>
    {history.edits.map(({ at, fields }, index) => <details open={index === 0} key={index}>
      <summary>{formatAuditDate(at, true)} · {Object.keys(fields).map(fieldLabel).join(', ')}</summary>
      <FieldChanges fields={fields} saved />
    </details>)}
  </section>;
}

function entryFeeLabel(fee) {
  if (fee == null || fee === '') return 'Not set';
  return Number(fee) === 0 ? 'Free' : moneyLabel(fee);
}

function DivisionFees({ divisions, defaultFee, categories, onCategory, disabled }) {
  return <table className="of-division-fees" aria-label="Divisions and entry fees">
    <thead><tr>
      <th scope="col">Requested divisions ({divisions.length})</th>
      {onCategory && <th scope="col">SAPA category</th>}
      <th scope="col">Entry fee per player</th>
    </tr></thead>
    <tbody>{divisions.map(division => <tr key={division.id}>
      <th scope="row">{division.name || 'Unnamed division'}</th>
      {onCategory && <td className="of-sapa-category">
        <small>Requested {sapaCategoryLabel(division.requested_ranking_category)}</small>
        <select aria-label={`Approved category for ${division.name}`} disabled={disabled}
          value={categories?.[division.id] ?? division.requested_ranking_category ?? ''}
          onChange={event => onCategory(division.id, Number(event.target.value))}>
          <option value="" disabled>Choose a category</option>
          {categoryChoices.map((label, index) => <option key={label} value={index + 1}>{label}</option>)}
        </select>
      </td>}
      <td>{entryFeeLabel(division.entry_fee ?? defaultFee)}</td>
    </tr>)}</tbody>
  </table>;
}

export function SanctionReview({ review, federation, onCategory, disabled }) {
  const { row, history, federationOnly } = review;
  const divisions = row.tournament_divisions;
  const tier = row.sapa_status?.trim();
  const ranked = tier && tier.toLowerCase() !== 'none';
  const amendment = row.pending_changes_status === 'pending';
  const dates = [...new Set([row.start_date, row.end_date].filter(Boolean))].map(date => formatAuditDate(date));
  const times = [row.start_time, row.end_time].filter(Boolean).map(time => time.slice(0, 5));
  const phase = eventPhase(row);
  const host = row.organisations?.name || row.organiser_name;
  const details = [
    ['Event dates', [dates.join(' – ') || 'No date supplied', times.join(' – ')].filter(Boolean).join(' · ')],
    ['Venue', [row.venue, row.city].filter(Boolean).join(' · ') || 'No venue supplied'],
    ['Match format', row.default_match_format],
    ['Ranking points', row.points != null && textValue(row.points)],
    ['Licence required by default', row.license_required_default != null && textValue(row.license_required_default)],
    ['Early bird fee per player', row.early_bird_fee != null && row.early_bird_ends_at
      && `${entryFeeLabel(row.early_bird_fee)} until ${formatAuditDate(row.early_bird_ends_at, true)}`],
    ['Requested divisions', !divisions.length && 'None listed'],
    ['Entry fee', !divisions.length && entryFeeLabel(row.entry_fee)],
  ];
  return <>
    <div className="of-request-details">{[
      host && `Hosted by ${host}`,
      history?.submittedAt && `${history.resubmitted ? 'Resubmitted' : 'Submitted'} ${formatAuditDate(history.submittedAt, true)}`,
    ].filter(Boolean).join(' · ')}</div>
    <div className="of-review-intent">
      <h4>Should {federation.short_name || 'the federation'} sanction this event{ranked ? ` at ${tier} level` : ''}?</h4>
      <p>{federationOnly ? 'Approval grants the sanction only. 4M reviews publication separately.'
        : row.is_visible ? 'The event is already visible. Approval confirms its sanction.'
          : 'Approval publishes this event.'} {amendment
          ? 'Review the pending amendment separately.'
          : 'No amendment is pending.'}</p>
    </div>
    {phase === 'Past' && <div className="of-date-warning"><CalendarClock size={18} aria-hidden="true" />
      {row.end_date ? 'The event dates have passed.' : 'The start date has passed.'} Check the dates before approving.
    </div>}
    {review.approvalBlock && <p role="status">{review.approvalBlock}</p>}
    <SavedEdits history={history} />
    <dl className="of-review-facts">
      {!ranked && <div><dt>Requested tier</dt><dd>{tier ? 'Unranked' : 'No tier supplied'}</dd></div>}
      {details.map(([label, value]) => (value || value === 0) && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    {divisions.length > 0 && <DivisionFees divisions={divisions} defaultFee={row.entry_fee} categories={review.categories}
      onCategory={row.sapa_sanction_key ? onCategory : null} disabled={disabled} />}
    {row.sanctioning_details && <details className="of-sanction-terms">
      <summary>Sanctioning details</summary><p>{reviewValue('sanctioning_details', row.sanctioning_details)}</p>
    </details>}
  </>;
}

export function AmendmentReview({ review }) {
  const fields = review.plan?.fields ?? Object.fromEntries(Object.entries(review.patch || {})
    .map(([field, to]) => [field, { from: review.row[field], to }]));
  const divisions = review.plan?.divisions ?? [];
  const count = Object.keys(fields).length + divisions.length;
  return <>
    <div className="of-review-intent">
      <h4>{count ? `${count} proposed ${count === 1 ? 'change' : 'changes'}` : 'Event amendment'}</h4>
      {review.row.pending_changes_submitted_at && <p>Submitted {formatAuditDate(review.row.pending_changes_submitted_at, true)}</p>}
      {review.approvalBlock ? <p role="status">{review.approvalBlock}</p>
        : <p>Approval applies the changes below. Rejection keeps the current event details.</p>}
    </div>
    {Object.keys(fields).length > 0 && <FieldChanges fields={fields} />}
    {divisions.length > 0 && <section aria-label="Division changes"><h4>Division changes</h4>
      {divisions.map(({ action, id, name, changes }, index) => <div key={id ?? index}>
        <h5>{({ add: 'Add', update: 'Update', remove: 'Remove' })[action]} {name}</h5>
        {changes && <FieldChanges fields={changes} />}
      </div>)}
    </section>}
  </>;
}
