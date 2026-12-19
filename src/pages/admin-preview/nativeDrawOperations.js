import { validateScheduleChanges } from '../../utils/drawScheduleBoard.js';
import { buildEventPlayDays, mergeEventPlayDays } from '../../utils/nativeDrawScheduler.js';
import { planNativeMatchSchedule, sameReviewedSchedule } from './nativeMatchScheduling.js';
import { nativeAutoBookingRows, prepareNativeAutoCourtPlan, readNativeAutoCourtPlan } from './nativeAutoCourtPlan.js';
import { readNativeDivisionSchedule, readNativeEventPlayPlan, writeNativeDivisionSchedule } from './nativeDrawPlayPlan.js';
import { readAll } from './playersData.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { completeReviewedNativeDraw } from './nativeDrawLifecycle.js';
import { confirmServerNativeAwards, reviewServerNativeAwards } from './nativeDrawRanking.js';
import { organisationDrawScope, saveOrganisationDrawOperation, verifyOrganisationDrawScope } from './nativeOrganisationDraw.js';
import { verifyEventOperationAccess } from './eventOperationAccess.js';

const drawFields = 'id,event_id,division_id,draw_kind,format,status,updated_at,scoring_rules,tournament_divisions(name,is_active)';
const matchFields = 'id,draw_id,entry_one_id,entry_two_id,round_label,round_number,bracket_position,stage,round_code,winner_entry_id,status,result_summary,result_type,court_name,scheduled_start,scheduled_end,match_duration_minutes,not_before,updated_at';
const scoreFields = 'score_sets:draw_match_sets(match_id,set_number,entry_one_games,entry_two_games,entry_one_tiebreak,entry_two_tiebreak,duration_minutes)';
const announcementFields = 'id,event_id,division_id,draw_id,title,message,is_pinned,is_active,created_at,updated_at';
const liveStatuses = ['pending', 'scheduled', 'in_progress'];
const recordedStatuses = ['completed', 'walkover', 'retired'];
const mainScoreStages = {
  group_only: ['group'],
  group_knockout: ['group', 'knockout', 'placement'],
  knockout: ['knockout', 'placement'],
};
const optionalSchema = new Set(['42P01', '42703', 'PGRST204', 'PGRST205']);

export async function readAssignedDrawScoringAccess({ client, eventId, userId, signal }) {
  if (!userId || !Number.isSafeInteger(Number(eventId)) || Number(eventId) < 1 || signal?.aborted) return false;
  let request = client.rpc('can_record_assigned_draw_result', { p_event_id: Number(eventId) });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  return !signal?.aborted && !error && data === true;
}

async function verifyNativeEvent({ client, event, expectedUserId, scopeId, isCurrent, signal, assigned = false }) {
  const host = organisationDrawScope(scopeId);
  if (assigned && scopeId !== 'all') throw new Error('Open the assigned event in your account workspace.');
  if (!host && !assigned) await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  const access = await verifyEventOperationAccess({ client, eventId: event.id, expectedUserId, scopeId, signal });
  if (!access.event.is_manual || access.event.event_status === 'cancelled' || !isCurrent()) {
    throw new Error('Choose an active 4M-hosted event.');
  }
  if (assigned && !await readAssignedDrawScoringAccess({ client, eventId: event.id, userId: access.user.id, signal })) {
    throw new Error('Your score entry access for this event could not be confirmed.');
  }
  if (host) await verifyOrganisationDrawScope({ client, event: access.event, expectedUserId, scopeId, isCurrent });
  return access.user;
}

async function verifyPlatformNativeEvent(context) {
  if (context.scopeId !== 'all' || context.assigned) throw new Error('This draw operation requires the platform workspace.');
  return verifyNativeEvent(context);
}

function nativeDrawSelect(client, event) {
  return client.from('draws').select(drawFields).eq('event_id', event.id);
}

export async function listNativeDrawOperations({ client, event, signal, ...access }) {
  await verifyNativeEvent({ client, event, signal, ...access });
  const draws = await readAll(() => nativeDrawSelect(client, event).order('id'), signal);
  return access.assigned ? draws.filter(canReadAssignedNativeDraw) : draws;
}

async function readNativeDraw(client, event, drawId) {
  const { data, error } = await nativeDrawSelect(client, event).eq('id', drawId).single();
  if (error || !data || String(data.event_id) !== String(event.id) || data.status === 'archived') {
    throw error || new Error('This draw is no longer available in the selected event.');
  }
  return data;
}

async function optionalRead(load) {
  try { return await load(); }
  catch (error) { if (optionalSchema.has(error.code)) return null; throw error; }
}

function eventAnnouncements(client, event, signal) {
  return optionalRead(() => readAll(() => client.from('native_draw_announcements')
    .select(announcementFields).eq('event_id', event.id).order('id'), signal));
}

function featuredMatches(client, draw, signal) {
  return optionalRead(() => readAll(() => client.from('draw_matches')
    .select('id,is_featured').eq('draw_id', draw.id).eq('is_featured', true).order('id'), signal));
}

function nativeMatches(client, draw, signal) {
  const fields = canScoreNativeDraw(draw) ? matchFields + ',' + scoreFields : matchFields;
  return readAll(() => client.from('draw_matches').select(fields).eq('draw_id', draw.id).order('id'), signal);
}

async function nativeEventPlayDays(client, event, signal) {
  const days = await readAll(() => client.from('event_play_days').select('play_date,match_duration_minutes,is_active,is_removed,start_time,end_time,courts_count,minimum_break_minutes')
    .eq('event_id', event.id).order('play_date'), signal);
  return mergeEventPlayDays(buildEventPlayDays(event), days);
}

async function readNativeCourtSetup({ client, event, draw, scopeId, signal, assigned = false }) {
  if (assigned) {
    const request = client.rpc('native_assigned_match_play_days', { p_event_id: event.id, p_draw_id: draw.id });
    const { data, error } = await (signal ? request.abortSignal(signal) : request);
    if (['PGRST202', '42883'].includes(error?.code)) return null;
    if (error) throw error;
    if (String(data?.eventId) !== String(event.id) || data.drawId !== draw.id
        || !Array.isArray(data.playDays) || !Array.isArray(data.pinnedBookings)) {
      throw new Error('Could not verify court availability for this assigned draw.');
    }
    return { playDays: data.playDays.filter(day => day.is_active && !day.is_removed), pinnedBookings: data.pinnedBookings };
  }
  if (scopeId === 'all') return canScheduleNativeDraw(draw) ? { playDays: await nativeEventPlayDays(client, event, signal) } : null;
  const organisationId = organisationDrawScope(scopeId);
  if (!organisationId || !canUpdateNativeMatches(draw) || !canScoreNativeDraw(draw)) return null;
  const request = client.rpc('tm_host_schedule', { p_organisation: organisationId, p_event: event.id, p_action: 'snapshot' });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
  if (data?.organisationId !== organisationId || String(data.event?.id) !== String(event.id) || data.hostSchedule !== true
      || !Array.isArray(data.divisions) || !Array.isArray(data.playDays)) {
    throw new Error('Could not verify court availability for the selected organisation and event.');
  }
  if (!data.divisions.some(division => division.id === draw.division_id && division.is_active === true)) return null;
  return { playDays: data.playDays.filter(day => day.is_active) };
}

function applyDraftPins(matches, pins) {
  if (!pins?.length) return matches;
  const byMatch = new Map(pins.map(pin => [pin.match_id, pin]));
  return matches.map(match => {
    const pin = byMatch.get(match.id);
    return pin ? { ...match, court_name: pin.court_name, scheduled_start: pin.scheduled_start,
      scheduled_end: pin.scheduled_end, private_booking: true } : match;
  });
}

export async function loadNativeDrawOperations({ client, event, drawId, signal, ...access }) {
  await verifyNativeEvent({ client, event, signal, ...access });
  const draw = await readNativeDraw(client, event, drawId);
  if (!access.isCurrent()) throw new Error('The draw workspace changed.');
  if (access.assigned && !canReadAssignedNativeDraw(draw)) throw new Error('Choose an active published draw.');
  const platform = access.scopeId === 'all' && !access.assigned;
  const [matches, entries, featured, announcements, courtSetup] = await Promise.all([
    nativeMatches(client, draw, signal),
    readAll(() => client.from('draw_entries').select('id,team_name,status').eq('draw_id', draw.id).order('id'), signal),
    access.assigned ? null : featuredMatches(client, draw, signal),
    platform ? eventAnnouncements(client, event, signal) : null,
    readNativeCourtSetup({ client, event, draw, scopeId: access.scopeId, signal, assigned: access.assigned })
      .then(setup => ({ ...setup, courtSetupAvailable: setup !== null }))
      .catch(error => {
        if (platform) throw error;
        return { courtSetupUnavailable: true };
      }),
  ]);
  const names = new Map(entries.map(entry => [entry.id, entry.team_name]));
  return {
    draw,
    matches: applyDraftPins(matches, courtSetup.pinnedBookings).map(match => ({
      ...match, label: [names.get(match.entry_one_id), names.get(match.entry_two_id)].filter(Boolean).join(' vs ') || match.round_label || 'Match',
      is_featured: featured?.some(item => item.id === match.id),
    })),
    entries,
    featuredAvailable: featured !== null,
    ...courtSetup,
    announcements: announcements?.filter(item => !item.division_id || item.division_id === draw.division_id && (!item.draw_id || item.draw_id === draw.id)) ?? null,
  };
}

export const canUpdateNativeMatches = draw => ['published', 'in_progress'].includes(draw.status);
export const canReadPublishedNativeDraw = draw => canUpdateNativeMatches(draw) || draw.status === 'completed';
function nativeScoreStages(draw) {
  if (draw.draw_kind === 'main') return mainScoreStages[draw.format] || [];
  return draw.format === 'knockout' && ['silver', 'bronze'].includes(draw.draw_kind) ? ['knockout'] : [];
}
export const canScoreNativeDraw = draw => draw?.tournament_divisions?.is_active !== false
  && Boolean(draw && canReadPublishedNativeDraw(draw) && nativeScoreStages(draw).length);
export const canReadAssignedNativeDraw = draw => canScoreNativeDraw(draw) && canUpdateNativeMatches(draw);
export const hasNativeMatchResult = match => recordedStatuses.includes(match?.status);
export const canScoreNativeMatch = (draw, match) => canScoreNativeDraw(draw) && match?.draw_id === draw.id
  && nativeScoreStages(draw).includes(match.stage) && Boolean(match.entry_one_id && match.entry_two_id)
  && (hasNativeMatchResult(match) || draw.status !== 'completed' && liveStatuses.includes(match.status));
export const canScheduleNativeDraw = draw => draw.format !== 'americano' && ['draft', 'published', 'in_progress'].includes(draw.status);
export const canReopenNativeDraw = draw => draw.draw_kind === 'main' && draw.status === 'published';

async function updateNativeMatch(client, draw, match, fields) {
  const { data, error } = await client.from('draw_matches').update({ ...fields, updated_at: new Date().toISOString() })
    .eq('id', match.id).eq('draw_id', draw.id).eq('status', match.status).eq('updated_at', match.updated_at).select('id').single();
  if (error || data?.id !== match.id) throw error || new Error('The match changed before the update was saved.');
}

async function applyNativeMatchSchedule({ client, event, draw, operation, scopeId, isCurrent, onAttempt, signal, assigned = false }) {
  const organisationId = organisationDrawScope(scopeId);
  const individualOnly = Boolean(organisationId) || assigned;
  if (individualOnly && operation.mode !== 'individual') throw new Error('Choose an individual match to update.');
  const [storedMatches, setup] = await Promise.all([
    nativeMatches(client, draw, signal), readNativeCourtSetup({ client, event, draw, scopeId, signal, assigned }),
  ]);
  if (!setup) throw new Error('Court setup is unavailable for this draw.');
  const matches = applyDraftPins(storedMatches, setup.pinnedBookings);
  const plan = planNativeMatchSchedule(matches, setup.playDays, operation.mode, operation.form, { host: individualOnly });
  if (!plan.length || !sameReviewedSchedule(operation.plan, plan)) throw new Error('The bookings changed after review. Reload before continuing.');
  if (!individualOnly && plan.some(({ match, fields }) => 'match_duration_minutes' in fields || 'not_before' in fields
      || 'scheduled_start' in fields && (match.match_duration_minutes != null || match.not_before))) {
    const calendar = await readNativeAutoCourtPlan(client, event, signal);
    const current = new Map(calendar.matches.map(match => [match.id, match]));
    if (plan.some(({ match }) => current.get(match.id)?.updated_at !== match.updated_at || current.get(match.id)?.status !== match.status)
        || !sameReviewedSchedule(plan, planNativeMatchSchedule(matches, calendar.playDays, operation.mode, operation.form))) {
      throw new Error('The bookings changed after review. Reload before continuing.');
    }
    const changes = Object.fromEntries(plan.map(({ match, fields }) => [match.id, fields]));
    const issues = validateScheduleChanges({ ...calendar, changes });
    if (issues.length) throw new Error(issues[0]);
  }
  const confirmedDraw = await readNativeDraw(client, event, draw.id);
  if (confirmedDraw.updated_at !== draw.updated_at || confirmedDraw.status !== draw.status || !isCurrent()) {
    throw new Error('The draw changed after review.');
  }
  if (operation.mode === 'individual') {
    const [{ match, fields }] = plan;
    onAttempt();
    if (!individualOnly && match.status === 'in_progress' && Object.keys(fields).length === 1 && 'court_name' in fields) {
      await updateNativeMatch(client, draw, match, fields);
    } else {
      const saveSchedule = assigned ? 'native_save_assigned_match_schedule' : 'native_save_reviewed_match_schedule';
      const { data, error } = await client.rpc(saveSchedule, {
        p_event_id: event.id, p_draw_id: draw.id, p_expected_draw: draw.updated_at,
        p_match_id: match.id, p_expected_match: match.updated_at, p_changes: fields,
        ...(!assigned && { p_organisation_id: organisationId }),
      });
      if (['PGRST202', '42883'].includes(error?.code)) throw new Error('Match timing is unavailable on this connection.');
      if (error) throw error;
      if (String(data?.eventId) !== String(event.id) || data.drawId !== draw.id || data.matchId !== match.id
          || typeof data.updatedAt !== 'string' || !Number.isFinite(Date.parse(data.updatedAt))
          || typeof data.needsSchedulePublication !== 'boolean' || !isCurrent()) {
        throw new Error('Could not verify the reviewed match timing change.');
      }
      if (data.needsSchedulePublication) {
        return assigned ? 'Match court setup saved to the draft. The organiser can publish the updated schedule.'
          : 'Match court setup saved. Open Schedule, rebuild the draft and publish it to share this booking.';
      }
    }
    return 'Match court setup saved.';
  }
  let saved = 0;
  for (const update of plan) {
    if (!isCurrent()) break;
    try {
      onAttempt();
      await updateNativeMatch(client, draw, update.match, update.fields);
      saved++;
    } catch (error) {
      throw new Error('Saved ' + saved + ' of ' + plan.length + ' reviewed matches before stopping. ' + (error.message || 'The next booking could not be verified.'));
    }
  }
  if (saved !== plan.length) throw new Error('Saved ' + saved + ' of ' + plan.length + ' reviewed matches before the workspace changed.');
  return saved === 1 ? 'Match court setup saved.' : 'Court setup saved for ' + saved + ' matches.';
}

export async function loadNativeCalendarPlan({ client, event, ...access }) {
  await verifyPlatformNativeEvent({ client, event, ...access });
  return readNativeEventPlayPlan(client, event, access.signal);
}

export async function loadNativeDivisionPlan({ client, event, divisionId, ...access }) {
  await verifyPlatformNativeEvent({ client, event, ...access });
  return readNativeDivisionSchedule(client, event.id, divisionId);
}

export async function previewNativeAutomaticCourts({ client, event, ...access }) {
  await verifyPlatformNativeEvent({ client, event, ...access });
  const data = await readNativeAutoCourtPlan(client, event, access.signal);
  if (!access.isCurrent()) throw new Error('The event workspace changed.');
  return prepareNativeAutoCourtPlan(data);
}

export async function saveNativeEventCalendarPlan({ client, event, operation, onAttempt, ...access }) {
  const user = await verifyPlatformNativeEvent({ client, event, ...access });
  if (operation.type === 'automatic-courts') {
    const plan = nativeAutoBookingRows(prepareNativeAutoCourtPlan(await readNativeAutoCourtPlan(client, event, access.signal)));
    if (!plan.length || !access.isCurrent() || JSON.stringify(plan) !== JSON.stringify(nativeAutoBookingRows(operation.plan))) {
      throw new Error('Court availability or division priorities changed after review. Generate the court plan again.');
    }
    onAttempt();
    const { data, error } = await client.rpc('native_apply_court_schedule', { p_event_id: event.id, p_bookings: plan });
    if (error || data !== plan.length) throw error || new Error('Could not confirm every reviewed court booking.');
    return 'Court bookings saved for ' + plan.length + (plan.length === 1 ? ' match.' : ' matches.');
  }
  if (operation.type === 'division-plan') {
    return writeNativeDivisionSchedule({ client, event, userId: user.id, operation, onAttempt, ...access });
  }
  if (operation.type === 'remove-day') {
    const { data, error } = await client.from('event_play_days').select('updated_at,is_removed')
      .eq('event_id', event.id).eq('play_date', operation.day).maybeSingle();
    if (data?.is_removed) return 'Play day already removed.';
    if (error || (data?.updated_at ?? null) !== operation.expected || !access.isCurrent()) {
      throw error || new Error('The play day changed. Review it again.');
    }
    onAttempt();
    const receipt = await client.rpc('remove_event_play_day', { p_event_id: event.id, p_play_date: operation.day });
    if (receipt.error) throw receipt.error;
    return 'Play day removed.';
  }
  if (operation.type !== 'play-days' || !access.isCurrent()) throw new Error('The review changed.');
  onAttempt();
  const { data, error } = await client.rpc('native_save_event_play_days', {
    p_event_id: event.id, p_days: operation.days, p_expected: operation.versions,
  });
  if (error) throw error;
  if (!Number.isSafeInteger(data) || data < 0 || data > operation.days.length) throw new Error('Could not verify the playing hours.');
  return data ? 'Playing hours and courts saved.' : 'Playing hours and courts are already current.';
}

export async function loadNativeDrawRanking({ client, event, draw, overrides, skipUnlinked, ...access }) {
  await verifyPlatformNativeEvent({ client, event, ...access });
  return reviewServerNativeAwards({ client, event, draw, overrides, skipUnlinked, ...access });
}

export async function saveNativeDrawRanking(context, onStale) {
  await verifyPlatformNativeEvent(context);
  try {
    return await confirmServerNativeAwards(context);
  } catch (issue) {
    if (issue.code !== '40001' || !context.isCurrent()) throw issue;
    onStale(issue.message || 'The ranking review changed. Reload points review before confirming.');
    return null;
  }
}

export async function saveReviewedPlate({ client, event, draw, operation, onAttempt, scopeId, isCurrent }) {
  const organisationId = organisationDrawScope(scopeId);
  const enable = operation.type === 'enable-silver';
  const expected = draw.updated_at;
  let request;
  onAttempt?.();
  if (organisationId) {
    request = client.rpc('native_manage_organisation_draw_plate', {
      p_organisation_id: organisationId, p_event_id: event.id, p_draw_id: draw.id, p_expected_draw: expected,
      p_action: enable ? 'enable-silver' : 'create-plate',
      ...(enable ? {} : { p_expected_matches: operation.plate.versions }),
    });
  } else if (enable) {
    request = client.rpc('native_enable_silver_plate', { p_event_id: event.id, p_draw_id: draw.id, p_expected_draw: expected });
  } else {
    request = client.rpc('native_create_linked_plate', {
      p_event_id: event.id, p_parent_draw: draw.id, p_expected_parent: expected, p_expected_matches: operation.plate.versions,
    });
  }
  const { data, error } = await request;
  if (error) throw error;
  if (!isCurrent() || (organisationId && (data?.organisation_id !== organisationId
      || String(data.event_id) !== String(event.id) || data.source_draw_id !== draw.id
      || data.action !== (enable ? 'enable-silver' : 'create-plate')))) {
    throw new Error('Could not verify the reviewed draw operation.');
  }
  if (enable) {
    if (data?.id !== draw.id || String(data.event_id) !== String(event.id) || data.division_id !== draw.division_id
        || data.plate_mode !== 'double' || !data.updated_at || data.updated_at === expected) {
      throw new Error('Could not confirm the Silver plate setting.');
    }
    return 'Silver plate enabled. Reopen draw operations to review creation after the opening round is complete.';
  }
  if (!data?.id || data.kind !== operation.plate.kind || typeof data.created !== 'boolean') {
    throw new Error('Could not verify the linked plate.');
  }
  const name = data.kind === 'silver' ? 'Silver plate' : 'Bronze plate';
  return data.created ? name + ' created and published.' : name + ' is already available.';
}

export async function saveNativeDrawOperation({ client, event, draw, operation, onAttempt, ...access }) {
  if (access.assigned && !['match-result', 'schedule'].includes(operation.type)) {
    throw new Error('This assignment allows match scores and individual court bookings.');
  }
  if (access.assigned && operation.type === 'schedule' && operation.mode !== 'individual') {
    throw new Error('Choose an individual match to update.');
  }
  const context = { client, event, ...access };
  await verifyNativeEvent(context);
  const fresh = await readNativeDraw(client, event, draw.id);
  if (fresh.updated_at !== draw.updated_at || !access.isCurrent()) throw new Error('The draw changed. Reopen it before continuing.');
  if (access.assigned && !canReadAssignedNativeDraw(fresh)) throw new Error('Choose an active published draw.');
  if (operation.type === 'enable-silver' || operation.type === 'plate') {
    return saveReviewedPlate({ client, event, draw: fresh, operation, onAttempt, ...access });
  }
  if (operation.type === 'match-result') {
    return saveNativeMatchResult({ client, event, draw: fresh, operation, onAttempt, ...access });
  }
  if (operation.type === 'schedule') {
    return applyNativeMatchSchedule({ client, event, draw: fresh, operation, onAttempt, ...access });
  }
  if (organisationDrawScope(access.scopeId)) return saveOrganisationDrawOperation({ client, event, draw: fresh, operation, onAttempt, ...access });

  if (operation.type === 'complete') {
    const matches = await nativeMatches(client, fresh, access.signal);
    return completeReviewedNativeDraw({ client, event, draw: fresh, reviewed: operation.matches, matches, onAttempt, ...access });
  }

  if (operation.type === 'reopen') {
    if (!canReopenNativeDraw(fresh)) throw new Error('Only a published main draw can be reopened here.');
    onAttempt();
    const { error } = await client.rpc('reopen_native_draw_for_corrections', { p_draw_id: fresh.id });
    if (error) {
      if (['PGRST202', '42883'].includes(error.code)) throw new Error('The draw correction service is unavailable on this connection.');
      throw error;
    }
    if ((await readNativeDraw(client, event, fresh.id)).status !== 'draft') throw new Error('Could not confirm that the draw was reopened.');
    return 'Draw reopened for corrections.';
  }

  if (operation.type === 'announce') {
    const { scope, message, title, pinned } = operation;
    if (!['event', 'division', 'draw'].includes(scope) || !message.trim()
      || scope !== 'event' && !fresh.division_id) throw new Error('Choose a valid announcement scope and enter a message.');
    onAttempt();
    const { data, error } = await client.from('native_draw_announcements').insert({
      event_id: event.id, division_id: scope === 'event' ? null : fresh.division_id,
      draw_id: scope === 'draw' ? fresh.id : null, title: title.trim() || null, message: message.trim(), is_pinned: Boolean(pinned),
    }).select('id').single();
    if (error || !data?.id) throw error || new Error('Could not confirm the published announcement.');
    return 'Announcement published.';
  }

  if (operation.type === 'remove-announcement') {
    const item = operation.announcement;
    if (item.event_id !== event.id || item.division_id && item.division_id !== fresh.division_id
      || item.draw_id && item.draw_id !== fresh.id) throw new Error('This announcement belongs to another scope.');
    let query = client.from('native_draw_announcements').delete().eq('id', item.id).eq('event_id', event.id).eq('updated_at', item.updated_at);
    for (const column of ['division_id', 'draw_id']) {
      query = item[column] == null ? query.is(column, null) : query.eq(column, item[column]);
    }
    onAttempt();
    const { data, error } = await query.select('id').single();
    if (error || data?.id !== item.id) throw error || new Error('The announcement changed before it was removed.');
    return 'Announcement removed.';
  }

  if (!canUpdateNativeMatches(fresh)) throw new Error('Publish the draw before changing public matches.');
  const match = operation.match;
  const updatingFeature = operation.type === 'feature';
  if (!match || match.draw_id !== fresh.id || !['live', 'feature'].includes(operation.type)) throw new Error('Choose a match in this draw.');
  let fields;
  if (updatingFeature) {
    const featured = await featuredMatches(client, fresh, access.signal);
    if (!featured) throw new Error('Featured-match controls are unavailable on this connection.');
    if (!match.is_featured && featured.length >= 4) throw new Error('Remove a featured match before adding another.');
    if (featured.some(item => item.id === match.id) !== match.is_featured) throw new Error('This match changed. Reload the draw.');
    fields = { is_featured: !match.is_featured };
  } else {
    if (!liveStatuses.includes(match.status) || !match.entry_one_id || !match.entry_two_id) throw new Error('This match cannot change live status.');
    fields = { status: match.status === 'in_progress' ? (match.scheduled_start ? 'scheduled' : 'pending') : 'in_progress' };
  }
  if (!access.isCurrent()) throw new Error('The draw workspace changed.');
  onAttempt();
  await updateNativeMatch(client, fresh, match, fields);
  return updatingFeature ? fields.is_featured ? 'Match featured on the public draw.' : 'Match removed from the featured list.'
    : fields.status === 'in_progress' ? 'Match marked live.' : 'Live status cleared.';
}

export const validNativeLiveMatch = match => Boolean(match?.entry_one_id && match.entry_two_id && liveStatuses.includes(match.status));

export async function saveNativeMatchResult({ client, event, draw, operation, onAttempt, scopeId, isCurrent, assigned = false }) {
  const { match, score } = operation;
  if (!isCurrent() || !canScoreNativeMatch(draw, match) || (assigned && (scopeId !== 'all' || !canReadAssignedNativeDraw(draw)))) throw new Error('Choose a match in this published draw.');
  const organisationId = organisationDrawScope(scopeId);
  const main = draw.draw_kind === 'main';
  const action = assigned ? 'native_record_assigned_draw_result' : main ? 'native_record_reviewed_main_result' : 'native_record_reviewed_plate_result';
  onAttempt?.();
  const { data, error } = await client.rpc(action, {
    p_event_id: event.id, p_draw_id: draw.id, p_expected_draw: draw.updated_at,
    p_match_id: match.id, p_expected_match: match.updated_at, p_result: score,
    ...(assigned ? { p_is_plate: !main } : { p_organisation_id: organisationId }),
  });
  if (assigned && ['PGRST202', '42883'].includes(error?.code)) throw new Error('Assigned score entry is unavailable on this connection.');
  if (error) throw error;
  const expectedStatus = { live: 'in_progress', played: 'completed', walkover: 'walkover', withdrawal: 'walkover', retirement: 'retired' }[score.kind];
  if (!isCurrent() || data?.organisation_id !== organisationId || String(data.event_id) !== String(event.id)
    || data.draw_id !== draw.id || data.match_id !== match.id || data.status !== expectedStatus
    || data.winner_entry_id !== score.winner || !data.updated_at || data.updated_at === match.updated_at) {
    throw new Error('Could not verify the saved result.');
  }
  if (score.kind === 'live') return 'Live score saved.';
  const subject = main ? 'Match' : 'Plate';
  return subject + (hasNativeMatchResult(match) ? ' result corrected.' : ' result saved.');
}
