import { categoryChoices, sapaCategoryLabel } from '../../utils/sapaSubmission.js';
import DOMPurify from 'dompurify';
import { CalendarClock, TriangleAlert } from 'lucide-react';
import { eventPhase } from './calendarData.js';
import { moneyLabel, textValue } from './playersData.js';
import { formatAuditDate } from './reviewAuditData.js';

const fieldLabels = {
  sapa_status: 'SAPA tier', default_match_format: 'Match format', license_required_default: 'Licence required by default',
  allow_temporary_license: 'Temporary licences allowed', max_teams_capacity: 'Team limit',
  registration_opens_at: 'Registration opens', registration_closes_at: 'Registration closes',
  early_bird_ends_at: 'Early bird deadline', rules_regs: 'Rules and regulations',
  points: 'Points on event listing', ranking_category: 'Ranking category',
  requested_ranking_category: 'Requested ranking category', license_required: 'Licence required',
  is_league: 'League', event_dates: 'Dates on event listing', is_active: 'Active division',
};
const fieldLabel = key => fieldLabels[key] || key.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());
function tierLabel(tier) {
  const name = String(tier ?? '').trim();
  return name.toLowerCase() === 'none' ? 'None · Unranked' : name || 'No tier supplied';
}
const statusLabels = { approved: 'Approved', pending: 'Pending', rejected: 'Declined', not_requested: 'Not requested' };
const divisionAction = ({ action, name }) => `${({ add: 'Add', update: 'Update', remove: 'Remove' })[action]} ${name}`;
const pointsLabel = value => Number(value).toLocaleString('en-GB');

function reviewValue(field, value) {
  if (value == null || value === '') return 'Not set';
  if (field === 'sapa_status') return tierLabel(value);
  if (['ranking_category', 'requested_ranking_category'].includes(field)) return `Category ${value}`;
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
    <h4>Already saved · for reference</h4>
    {history.edits.map(({ at, fields }, index) => <details key={index}
      open={index === 0 || ['sapa_status', 'venue', 'venues', 'start_date', 'end_date'].some(field => field in fields)}>
      <summary>{formatAuditDate(at, true)} · {Object.keys(fields).map(fieldLabel).join(', ')}</summary>
      <FieldChanges fields={fields} saved />
    </details>)}
  </section>;
}

function entryFeeLabel(fee) {
  if (fee == null || fee === '') return 'Not set';
  return Number(fee) === 0 ? 'Free' : moneyLabel(fee);
}

function divisionRanking(division, review) {
  const { row, categories, rules } = review;
  const requested = division.requested_ranking_category;
  const assigning = review.action === 'sanction' && row.sapa_sanction_key;
  const category = assigning ? categories?.[division.id] ?? requested : division.ranking_category ?? requested;
  // Only a keyed decision assigns the event tier to the division. Older
  // submissions may have a different division tier, or no ranking setup.
  const rule = rules?.find(r => r.category === Number(category) && (assigning
    ? r.ranking_tiers.code === row.sapa_status?.trim().toLowerCase()
    : r.tier_id === division.ranking_tier_id && division.ranking_category != null));
  const label = rule?.schedule_version === 2 ? sapaCategoryLabel(category) : category ? `Category ${category}` : 'Not set';
  return { category, requested, rule, label };
}

function DivisionFees({ review, onCategory, disabled }) {
  const { row } = review;
  const divisions = row.tournament_divisions;
  const editable = row.sapa_sanction_key && onCategory;
  return <table className="of-division-fees" aria-label="Divisions, ranking categories and entry fees">
    <thead><tr>
      <th scope="col">{review.action === 'amendment' ? 'Current' : 'Requested'} divisions ({divisions.length})</th>
      <th scope="col">Ranking category</th>
      <th scope="col">Entry fee per player</th>
    </tr></thead>
    <tbody>{divisions.map(division => {
      const { category, requested, rule, label } = divisionRanking(division, review);
      return <tr key={division.id}>
        <th scope="row">{division.name || 'Unnamed division'}</th>
        <td className="of-sapa-category">
          <small className="of-category-label">Ranking category</small>
          {editable ? <>
            {division.ranking_category != null && <small>Current Category {division.ranking_category}</small>}
            <small>Requested {sapaCategoryLabel(requested)}</small>
            <select aria-label={`Approved category for ${division.name}`} disabled={disabled}
              value={category ?? ''} onChange={event => onCategory(division.id, Number(event.target.value))}>
              <option value="" disabled>Choose a category</option>
              {categoryChoices.map((option, index) => <option key={option} value={index + 1}>{option.replace('Category ', '')}</option>)}
            </select>
          </> : <>
            {division.ranking_category == null && requested != null && 'Requested '}{label}
            {requested != null && String(requested) !== String(category) && <small>Requested Category {requested}</small>}
          </>}
          {rule && <small>{rule.ranking_tiers.name} · {pointsLabel(rule.points)} points for first</small>}
          {!rule && category && review.rules && <small>Winner points unconfirmed</small>}
        </td>
        <td>{entryFeeLabel(division.entry_fee ?? row.entry_fee)}</td>
      </tr>;
    })}</tbody>
  </table>;
}

function Facts({ items }) {
  return <dl className="of-review-facts">
    {items.map(([label, value]) => (value || value === 0) && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

function EventFacts({ review, federation, onCategory, disabled }) {
  const { row, action } = review;
  const amendment = action === 'amendment';
  const dates = [...new Set([row.start_date, row.end_date].filter(Boolean))].map(date => formatAuditDate(date));
  const times = [row.start_time, row.end_time].filter(Boolean).map(time => time.slice(0, 5));
  // Event Builder also stores the combined venue names in the single venue field.
  const venues = Array.isArray(row.venues) && row.venues.length ? row.venues.join(' / ') : row.venue;
  const divisions = row.tournament_divisions;
  const details = [
    ['SAPA tier', amendment && tierLabel(row.sapa_status)],
    [`${federation?.short_name || 'Federation'} status`, statusLabels[row.federation_sanction_status] || 'Not recorded'],
    ['Event type', !amendment && (row.is_league ? 'League' : row.is_quick_event ? 'Quick event' : row.is_weekly ? 'Weekly event' : 'Tournament')],
    ['Event dates', <>{dates.join(' – ') || row.event_dates || 'No date supplied'}{times.length > 0 && <><br />{times.join(' – ')}</>}</>],
    ['Venue', [venues || row.address, row.city].filter(Boolean).join(' · ') || 'No venue supplied'],
    [amendment ? 'Current divisions' : 'Requested divisions', !divisions.length && 'None listed'],
    ['Entry fee', !divisions.length && entryFeeLabel(row.entry_fee)],
  ];
  return <>
    <Facts items={details} />
    {divisions.length > 0 && <DivisionFees {...{ review, onCategory, disabled }} />}
    {!amendment && <Facts items={[
      ['Match format', row.default_match_format],
      ['Team limit', row.max_teams_capacity],
      ['Licence required by default', row.license_required_default != null && textValue(row.license_required_default)],
      ['Default entry fee per player', divisions.length > 0 && row.entry_fee != null && entryFeeLabel(row.entry_fee)],
      ['Early bird fee per player', row.early_bird_fee != null && row.early_bird_ends_at
        && `${entryFeeLabel(row.early_bird_fee)} until ${formatAuditDate(row.early_bird_ends_at, true)}`],
    ]} />}
  </>;
}

export function SanctionReview({ review, federation, onCategory, disabled }) {
  const { row, history, federationOnly } = review;
  const host = row.organisations?.name || row.organiser_name;
  const sanction = `${federation?.short_name || 'Federation'} sanction`;
  const decision = row.sapa_sanction_key ? 'SAPA sanction, division categories and publication'
    : !federation ? '4M publication' : federationOnly || row.is_visible ? sanction : `${sanction} and publication`;
  const noRanking = !row.sapa_sanction_key && !row.tournament_divisions.some(d => d.ranking_tier_id && d.ranking_category);
  return <>
    <div className="of-request-details">{[
      host && `Hosted by ${host}`,
      history?.submittedAt && `${history.resubmitted ? 'Resubmitted' : 'Submitted'} ${formatAuditDate(history.submittedAt, true)}`,
    ].filter(Boolean).join(' · ')}</div>
    <div className="of-review-intent">
      <dl className="of-approval-summary">
        <div><dt>{federation || row.sapa_sanction_key ? 'Requested SAPA tier' : 'SAPA tier'}</dt><dd>{tierLabel(row.sapa_status)}</dd></div>
        <div><dt>Needs approval</dt><dd>{decision}</dd></div>
      </dl>
      <p>{row.is_visible ? 'The event is already visible.'
        : federationOnly ? '4M reviews publication separately.'
          : review.approvalBlock ? 'Publication is on hold.' : 'Approval publishes this event.'} {row.pending_changes_status === 'pending'
        ? 'Review the pending amendment separately.' : 'No amendment is pending.'}</p>
    </div>
    {noRanking && Number(row.points) > 0 && <div className="of-date-warning">
      <TriangleAlert size={18} aria-hidden="true" />
      The listing shows {pointsLabel(row.points)} points. No active division has both a ranking tier and a category. Check the tier before approving.
    </div>}
    {eventPhase(row) === 'Past' && <div className="of-date-warning"><CalendarClock size={18} aria-hidden="true" />
      {row.end_date ? 'The event dates have passed.' : 'The start date has passed.'} Check the dates before approving.
    </div>}
    {review.approvalBlock && <p role="status">{review.approvalBlock}</p>}
    <EventFacts {...{ review, federation, onCategory, disabled }} />
    <SavedEdits history={history} />
    {row.sanctioning_details && <details className="of-sanction-terms">
      <summary>Organiser’s sanctioning text</summary><p>{reviewValue('sanctioning_details', row.sanctioning_details)}</p>
    </details>}
  </>;
}

function DivisionChange({ division, current }) {
  const { changes } = division;
  const category = current?.ranking_category ?? current?.requested_ranking_category;
  const requestedOnly = current?.ranking_category == null && current?.requested_ranking_category != null;
  const categoryChanged = changes?.ranking_category || changes?.requested_ranking_category;
  return <div className="of-division-change">
    <h5>{divisionAction(division)}</h5>
    {!categoryChanged && <span>{requestedOnly ? 'Requested ranking category' : 'Ranking category'} · {category
      ?? (division.action === 'add' ? 'None submitted' : current ? 'Not set' : 'Unavailable')}</span>}
    {changes && <FieldChanges fields={changes} />}
  </div>;
}

export function AmendmentReview({ review, federation }) {
  const proposed = review.plan?.fields ?? Object.fromEntries(Object.entries(review.patch || {})
    .map(([field, to]) => [field, { from: review.row[field], to }]));
  const fields = proposed.sapa_status ? { sapa_status: proposed.sapa_status, ...proposed } : proposed;
  const divisions = review.plan?.divisions ?? [];
  const changes = [...Object.keys(fields).map(fieldLabel), ...divisions.map(divisionAction)];
  const count = changes.length;
  return <>
    <div className="of-review-intent">
      <h4>{count ? `${count} proposed ${count === 1 ? 'change' : 'changes'}` : 'Event amendment'}</h4>
      {count > 0 && <p className="of-amendment-summary">{changes.join(' · ')}</p>}
      {review.row.pending_changes_submitted_at && <p>Submitted {formatAuditDate(review.row.pending_changes_submitted_at, true)}</p>}
      {review.approvalBlock ? <p role="status">{review.approvalBlock}</p>
        : <p>Approval applies the changes below. Rejection keeps the current event details.</p>}
    </div>
    {Object.keys(fields).length > 0 && <FieldChanges fields={fields} />}
    {divisions.length > 0 && <section aria-label="Division changes"><h4>Division changes</h4>
      {divisions.map((division, index) => <DivisionChange key={division.id ?? index} division={division}
        current={review.row.tournament_divisions.find(item => item.id === division.id)} />)}
    </section>}
    <section className="of-current-event"><h4>Current event</h4><EventFacts {...{ review, federation }} /></section>
  </>;
}
