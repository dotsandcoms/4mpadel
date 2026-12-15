const activeMatchStatuses = ['pending', 'scheduled', 'in_progress'];
const scopes = {
  missing: match => !match.court_name || !match.scheduled_start,
  group: match => match.stage === 'group',
  elimination: match => ['knockout', 'placement'].includes(match.stage),
  all: () => true,
};

export const canScheduleNativeMatch = match => Boolean(match?.entry_one_id && match.entry_two_id && activeMatchStatuses.includes(match.status));
export const canEditNativeMatchTiming = match => canScheduleNativeMatch(match) && ['pending', 'scheduled'].includes(match.status)
  && !match.winner_entry_id && !match.result_type && !match.result_summary && !match.score_sets?.length;

export function nativeCourtDateInput(iso) {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time + 120 * 60000).toISOString().slice(0, 16) : '';
}

const courtInput = raw => String(raw || '').trim() || null;
const rowHasChanged = (row, fields) => Object.entries(fields).some(([field, value]) => (row[field] ?? null) !== value);

function parseTime(input, label) {
  if (!input) return null;
  const time = Date.parse(input + ':00+02:00');
  if (!Number.isFinite(time) || nativeCourtDateInput(timeToIso(time)) !== input) throw new Error('Enter a valid ' + label + ' in SAST.');
  return time;
}

const timeToIso = time => new Date(time).toISOString();

function scheduleTimes(start, playDays, duration, fallbackDuration = null) {
  if (start == null) return { scheduled_start: null, scheduled_end: null };
  const scheduled_start = timeToIso(start);
  const day = playDays.find(day => day.play_date === nativeCourtDateInput(scheduled_start).slice(0, 10));
  const minutes = duration ?? (Number(day?.match_duration_minutes) || fallbackDuration);
  return { scheduled_start, scheduled_end: minutes > 0 ? timeToIso(start + minutes * 60000) : null };
}

function matchTiming(match, form, start, playDays) {
  const fields = {};
  const startChanged = nativeCourtDateInput(match.scheduled_start) !== (form.start || '');
  const duration = form.duration == null ? match.match_duration_minutes : form.duration === '' ? null : Number(form.duration);
  if (duration != null && (!Number.isInteger(duration) || duration < 1 || duration > 2147483647)) {
    throw new Error('Enter a positive whole number for match minutes.');
  }
  const durationChanged = (duration ?? null) !== (match.match_duration_minutes ?? null);
  const earliestChanged = form.notBefore != null && nativeCourtDateInput(match.not_before) !== form.notBefore;
  if (!startChanged && !durationChanged && !earliestChanged) return fields;
  if (!canEditNativeMatchTiming(match)) throw new Error('Match timing is locked once play starts or a score is recorded.');

  const notBefore = earliestChanged ? parseTime(form.notBefore, 'earliest start') : Date.parse(match.not_before);
  const booking = startChanged ? start : match.scheduled_start ? Date.parse(match.scheduled_start) : null;
  if (booking != null && Number.isFinite(notBefore) && booking < notBefore) {
    throw new Error('Move the scheduled start to or after the earliest start.');
  }
  if (startChanged || durationChanged && booking != null) {
    const times = scheduleTimes(booking, playDays, duration);
    if (durationChanged && booking != null && !times.scheduled_end) {
      throw new Error('Set a default match duration for this play day before clearing the override.');
    }
    if (startChanged) fields.scheduled_start = times.scheduled_start;
    fields.scheduled_end = times.scheduled_end;
  }
  if (durationChanged) fields.match_duration_minutes = duration;
  if (earliestChanged) fields.not_before = notBefore == null ? null : timeToIso(notBefore);
  return fields;
}

export function planNativeMatchSchedule(matches, playDays, mode, form, { host = false } = {}) {
  const court = courtInput(form.court);
  const start = parseTime(form.start, 'scheduled start');
  if (mode === 'individual') {
    const match = matches.find(row => row.id === form.matchId);
    if (!canScheduleNativeMatch(match)) throw new Error('This match is unavailable for court setup.');
    const fields = matchTiming(match, form, start, playDays);
    if (court !== (match.court_name ?? null)) fields.court_name = court;
    if (host) {
      if (!canEditNativeMatchTiming(match)) throw new Error('Match timing is locked once play starts or a score is recorded.');
      if (match.scheduled_start && (!start || !court)) throw new Error('Keep a court and start time for this booked match.');
      if ('scheduled_start' in fields || 'scheduled_end' in fields || court && 'court_name' in fields) {
        const end = 'scheduled_end' in fields ? fields.scheduled_end : match.scheduled_end;
        if (!start || !end || !/^Court [1-9][0-9]*$/.test(court || '')) {
          throw new Error('Choose a court number and a start time with a match duration.');
        }
      }
    }
    return rowHasChanged(match, fields) ? [{ match, fields }] : [];
  }

  const scope = scopes[form.scope];
  if (mode !== 'bulk' || !scope) throw new Error('Choose which fixtures to update.');
  if (!court && start == null) throw new Error('Enter a court or the first scheduled start time.');
  const interval = Number(form.intervalMinutes);
  if (start != null && (!Number.isFinite(interval) || interval < 1)) throw new Error('Enter an interval of at least one minute.');
  const ordered = matches.filter(match => canScheduleNativeMatch(match) && scope(match)).sort((a, b) =>
    (a.round_number || 0) - (b.round_number || 0) || (a.bracket_position || 0) - (b.bracket_position || 0) || String(a.id).localeCompare(String(b.id)),
  );
  const updates = [];
  let offset = 0;
  for (const match of ordered) {
    const fields = {};
    if (court && (form.overwriteCourts || !match.court_name)) fields.court_name = court;
    if (start != null && canEditNativeMatchTiming(match) && (form.overwriteTimes || !match.scheduled_start)) {
      const scheduledStart = start + offset * interval * 60000;
      if (scheduledStart < Date.parse(match.not_before)) {
        throw new Error((match.label || match.round_label || 'A reviewed match') + ' would start before its earliest start.');
      }
      Object.assign(fields, scheduleTimes(scheduledStart, playDays, match.match_duration_minutes, interval));
      offset++;
    }
    if (rowHasChanged(match, fields)) updates.push({ match, fields });
  }
  return updates;
}

export function sameReviewedSchedule(review, fresh) {
  return review.length === fresh.length && review.every(({ match, fields }, i) => (
    match.id === fresh[i].match.id && match.draw_id === fresh[i].match.draw_id
    && match.updated_at === fresh[i].match.updated_at && match.status === fresh[i].match.status
    && JSON.stringify(fields) === JSON.stringify(fresh[i].fields)
  ));
}
