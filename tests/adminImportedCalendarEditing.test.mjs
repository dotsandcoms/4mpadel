import assert from 'node:assert/strict';
import test from 'node:test';
import { loadImportedCalendarEditor, saveImportedCalendarChanges } from '../src/pages/admin-preview/calendarImportedEditing.js';

function calendarClient(error) {
  const calls = [];
  const version = 'c'.repeat(32);
  const client = {
    auth: { getUser: async () => ({ data:{user:{id:'actor',email:'admin@example.test'}} }) },
    rpc(name, args) {
      if (name === 'account_is_active' || name === 'is_super_admin') return {data:true};
      assert.equal(name,'admin_review_imported_calendar_event');
      calls.push(args);
      if (args.p_changes) return { data:{event_id:42}, error };
      return { abortSignal: () => ({ data:{record:{id:42,is_manual:false},version},error }) };
    },
    from(table) {
      assert.equal(table,'organisations');
      return {
        select() { return this; }, eq() { return this; }, order() { return this; }, range() { return this; },
        abortSignal: () => ({data:[]}),
      };
    },
  };
  const context = {client, event:{id:42}, scopeId:'all', expectedUserId:'actor', signal:new AbortController().signal};
  return { calls, version, context };
}

test('the imported event editor sends the selected ID, then the reviewed version and changes', async () => {
  const { calls, version, context } = calendarClient(null);
  const source = await loadImportedCalendarEditor(context);
  const changes = {venue:'Fictional venue'};
  const result = await saveImportedCalendarChanges({...context,source,changes,isCurrent:()=>true,onAttempt:()=>{}});
  assert.equal(result.eventId,42);
  assert.deepEqual(calls,[{p_event_id:42},{p_event_id:42,p_expected:version,p_changes:changes}]);
});

test('unavailable imported event editing explains the problem without attempting a different write', async () => {
  const { context, calls } = calendarClient({code:'PGRST202',message:'Could not find the function in the schema cache'});
  await assert.rejects(loadImportedCalendarEditor(context), /Imported event editing is unavailable/);
  assert.deepEqual(calls,[{p_event_id:42}]);
  const changed = calendarClient({code:'P0001',message:'The event changed after review'});
  await assert.rejects(loadImportedCalendarEditor(changed.context), /The event changed after review/);
});
