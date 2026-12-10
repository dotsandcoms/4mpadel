import test from 'node:test';
import assert from 'node:assert/strict';
import { canRequestAssignedDrawScoring } from '../src/pages/admin-preview/access.js';
import {
  canReadAssignedNativeDraw, readAssignedDrawScoringAccess, saveNativeDrawOperation, saveNativeMatchResult,
} from '../src/pages/admin-preview/nativeDrawOperations.js';

const event = { id: 71, is_manual: true };
const now = '2026-01-04T10:00:00Z';
const draw = { id: 'open', draw_kind: 'main', format: 'knockout', status: 'published', updated_at: now };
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

test('assigned scoring checks the exact saved receipt and cannot submit scheduling or completion', async () => {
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
  for (const type of ['schedule', 'complete', 'feature', 'reopen']) {
    await assert.rejects(saveNativeDrawOperation({ ...context, assigned: true, operation: { type } }), /allows match scores only/);
  }
  await assert.rejects(saveNativeMatchResult({ ...context, assigned: true, draw: { ...draw, status: 'completed' }, client }), /published draw/);
  assert.equal(calls, 0);
  assert.equal(await saveNativeMatchResult({ ...context, assigned: true, client }), 'Match result saved.');
  responseEvent = event.id + 1;
  await assert.rejects(saveNativeMatchResult({ ...context, assigned: true, client }), /verify the saved result/);
});
