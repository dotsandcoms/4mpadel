import test from 'node:test';
import assert from 'node:assert/strict';
import { canRequestAssignedDrawScoring } from '../src/pages/admin-preview/access.js';
import {
  canReadAssignedNativeDraw, loadNativeDrawOperations, readAssignedDrawScoringAccess, saveNativeDrawOperation, saveNativeMatchResult,
} from '../src/pages/admin-preview/nativeDrawOperations.js';
import { planNativeMatchSchedule } from '../src/pages/admin-preview/nativeMatchScheduling.js';

const event = { id: 71, is_manual: true };
const now = '2026-01-04T10:00:00Z';
const draw = { id: 'open', event_id: event.id, draw_kind: 'main', format: 'knockout', status: 'published', updated_at: now };
const match = {
  id: 'final', draw_id: draw.id, status: 'scheduled', stage: 'knockout',
  entry_one_id: 'one', entry_two_id: 'two', updated_at: now,
};
const score = { kind: 'played', winner: 'one', summary: [2, 0], sets: [] };
const context = { event, draw, scopeId: 'all', isCurrent: () => true, operation: { match, score } };

test('score entry is offered only for an exact numeric custom assignment in the account workspace', () => {
  const permission = allowedEvents => ({ role: 'custom', allowed_tabs: ['event-mgmt'], module_permissions: { 'event-mgmt': { allowedEvents } } });
  const scope = { id: 'all' };
  assert.equal(canRequestAssignedDrawScoring(permission([71]), scope, event), true);
  assert.equal(canRequestAssignedDrawScoring(permission(['71']), scope, event), false);
  assert.equal(canRequestAssignedDrawScoring(permission([72]), scope, event), false);
  assert.equal(canRequestAssignedDrawScoring(permission([]), scope, event), false);
  assert.equal(canRequestAssignedDrawScoring(permission([71]), { id: 'org:host' }, event), false);
  assert.equal(canRequestAssignedDrawScoring(permission([71]), scope, { ...event, is_manual: false }), false);
  assert.equal(canRequestAssignedDrawScoring({ ...permission([71]), role: 'super_admin' }, scope, event), false);
  assert.equal(canReadAssignedNativeDraw(draw), true);
  assert.equal(canReadAssignedNativeDraw({ ...draw, status: 'completed' }), false);
  assert.equal(canReadAssignedNativeDraw({ ...draw, status: 'draft' }), false);
  assert.equal(canReadAssignedNativeDraw({ ...draw, format: 'americano' }), false);
});

test('assigned score entry requires an affirmative capability from the saved event', async () => {
  let reads = 0;
  const client = { rpc: async (method, input) => {
    assert.equal(method, 'can_record_assigned_draw_result');
    assert.deepEqual(input, { p_event_id: 71 });
    return reads++ ? { error: { code: 'PGRST202' } } : { data: true };
  } };
  const request = { client, eventId: event.id, userId: 'staff' };
  assert.equal(await readAssignedDrawScoringAccess({ ...request, userId: null }), false);
  assert.equal(await readAssignedDrawScoringAccess(request), true);
  assert.equal(await readAssignedDrawScoringAccess(request), false);
  assert.equal(reads, 2);
});

test('assigned scoring checks the exact saved receipt and cannot submit tournament administration actions', async () => {
  let calls = 0;
  let responseEvent = event.id;
  const client = { rpc: async (method, input) => {
    calls++;
    assert.equal(method, 'native_record_assigned_draw_result');
    assert.deepEqual(input, {
      p_event_id: event.id, p_draw_id: draw.id, p_expected_draw: now, p_match_id: match.id,
      p_expected_match: now, p_result: score, p_is_plate: false,
    });
    return { data: {
      organisation_id: null, event_id: responseEvent, draw_id: draw.id, match_id: match.id,
      status: 'completed', winner_entry_id: 'one', updated_at: '2026-01-04T11:00:00Z',
    } };
  } };
  for (const type of ['complete', 'feature', 'reopen', 'announce']) {
    await assert.rejects(saveNativeDrawOperation({ ...context, assigned: true, operation: { type } }), /allows match scores and individual court bookings/);
  }
  await assert.rejects(saveNativeMatchResult({ ...context, assigned: true, draw: { ...draw, status: 'completed' }, client }), /published draw/);
  assert.equal(calls, 0);
  assert.equal(await saveNativeMatchResult({ ...context, assigned: true, client }), 'Match result saved.');
  responseEvent = event.id + 1;
  await assert.rejects(saveNativeMatchResult({ ...context, assigned: true, client }), /verify the saved result/);
});

const courtDay = { play_date: '2026-01-04', is_active: true, is_removed: false, match_duration_minutes: 45, courts_count: 2 };
const assignedContext = { ...context, assigned: true, expectedUserId: 'staff' };
const courtForm = { matchId: match.id, court: 'Court 2', start: '2026-01-04T13:00', duration: '', notBefore: '' };
const courtOperation = {
  type: 'schedule', mode: 'individual', form: courtForm,
  plan: planNativeMatchSchedule([match], [courtDay], 'individual', courtForm, { host: true }),
};

function assignedCourtClient({ courtResponse, saveResponse, liveMatch = match } = {}) {
  const requests = [];
  const relations = { calendar: [event], draws: [draw], draw_matches: [liveMatch], draw_entries: [] };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'staff' } } }) },
    from(relation) {
      assert.ok(Object.hasOwn(relations, relation), 'no platform-only read or raw write: ' + relation);
      let rows = relations[relation];
      const query = {
        select: () => query, order: () => query,
        eq(column, value) { rows = rows.filter(row => row[column] === value); return query; },
        single: async () => ({ data: rows[0] }),
        range: async (start, end) => ({ data: rows.slice(start, end + 1) }),
      };
      return query;
    },
    async rpc(name, input) {
      requests.push([name, input]);
      if (['can_manage_event', 'can_record_assigned_draw_result'].includes(name)) {
        assert.deepEqual(input, { p_event_id: event.id });
        return { data: true };
      }
      if (name === 'native_assigned_match_play_days') {
        assert.deepEqual(input, { p_event_id: event.id, p_draw_id: draw.id });
        return courtResponse ?? { data: {
          eventId: String(event.id), drawId: draw.id, pinnedBookings: [], playDays: [courtDay, { ...courtDay, is_removed: true }],
        } };
      }
      assert.equal(name, 'native_save_assigned_match_schedule');
      assert.deepEqual(input, {
        p_event_id: event.id, p_draw_id: draw.id, p_expected_draw: now, p_match_id: match.id,
        p_expected_match: now, p_changes: {
          scheduled_start: '2026-01-04T11:00:00.000Z', scheduled_end: '2026-01-04T11:45:00.000Z', court_name: 'Court 2',
        },
      });
      return saveResponse ?? { data: {
        eventId: String(event.id), drawId: draw.id, matchId: match.id, updatedAt: '2026-01-04T10:01:00Z',
        needsSchedulePublication: true,
      } };
    },
  };
  return { client, requests };
}

test('assigned match booking reads only the exact draw courts and saves the reviewed slot', async () => {
  const { client, requests } = assignedCourtClient();
  const snapshot = await loadNativeDrawOperations({ ...assignedContext, client, drawId: draw.id });
  assert.equal(snapshot.courtSetupAvailable, true);
  assert.deepEqual(snapshot.playDays, [courtDay]);
  assert.equal(snapshot.featuredAvailable, false);
  assert.equal(snapshot.announcements, null);
  let wrote = false;
  const result = await saveNativeDrawOperation({ ...assignedContext, client, operation: courtOperation, onAttempt: () => { wrote = true; } });
  assert.equal(wrote, true);
  assert.equal(requests.at(-1)[0], 'native_save_assigned_match_schedule');
  assert.match(result, /organiser can publish the updated schedule/);
});

test('assigned bookings leave scoring available when court data is unsupported or out of scope', async () => {
  const missing = assignedCourtClient({ courtResponse: { error: { code: 'PGRST202' } } });
  const legacy = await loadNativeDrawOperations({ ...assignedContext, client: missing.client, drawId: draw.id });
  assert.equal(legacy.courtSetupAvailable, false);
  assert.equal(legacy.matches[0].id, match.id);
  const foreign = assignedCourtClient({ courtResponse: { data: { eventId: 82, drawId: draw.id, playDays: [courtDay] } } });
  const rejected = await loadNativeDrawOperations({ ...assignedContext, client: foreign.client, drawId: draw.id });
  assert.equal(rejected.courtSetupUnavailable, true);
  await assert.rejects(saveNativeDrawOperation({ ...assignedContext, client: foreign.client, operation: courtOperation }), /verify court availability/);
  assert.ok(foreign.requests.every(([name]) => name !== 'native_save_assigned_match_schedule'));
});

test('assigned bookings reject bulk edits, live matches and stale reviews before a write', async () => {
  await assert.rejects(saveNativeDrawOperation({ ...assignedContext, operation: { ...courtOperation, mode: 'bulk' } }), /individual match/);
  const { client, requests } = assignedCourtClient({ liveMatch: { ...match, updated_at: '2026-01-04T10:06:00Z' } });
  await assert.rejects(saveNativeDrawOperation({ ...assignedContext, client, operation: courtOperation }), /changed after review/);
  assert.ok(requests.every(([name]) => name !== 'native_save_assigned_match_schedule'));
  const started = assignedCourtClient({ liveMatch: { ...match, status: 'in_progress' } });
  await assert.rejects(saveNativeDrawOperation({ ...assignedContext, client: started.client, operation: courtOperation }), /timing is locked/);
  assert.ok(started.requests.every(([name]) => name !== 'native_save_assigned_match_schedule'));
});
