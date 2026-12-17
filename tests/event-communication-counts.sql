-- Run inside the isolated messaging fixture. Alice has posted in event 100,
-- and the signed-in manager has sent an announcement in the same event.
savepoint event_counts;
reset role;
select pg_temp.expect(not has_function_privilege('anon','public.event_communication_counts(bigint)','execute')
  and not has_function_privilege('service_role','private.event_communication_counts(bigint)','execute'), 'no unauthorised RPC grants');
insert into public.help_requests(owner_id,client_id,topic,event_id,team,status)
  select '00000000-0000-0000-0000-000000000001',gen_random_uuid(),'entry',case when n=54 then 200 else 100 end,
    'organiser',case n when 52 then 'resolved' when 53 then 'waiting_on_player' else 'open' end
  from generate_series(1,54) n;
update messaging.configuration set groups_enabled=true,requests_enabled=true;
update messaging.accounts set allow_requests=true where player_id=1;
set local role authenticated;
select pg_temp.login(3);
select pg_temp.reject('select public.event_communication_counts(100)','access required');
select pg_temp.login(4);
select pg_temp.expect(public.event_communication_counts(100) =
  '{"eventId":100,"openRequests":51,"unread":{"announcements":0,"discussions":1,"players":0}}'::jsonb,
  'badge counts incoming messages and all pages of open requests, excluding own messages and other events');
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'discussions'='1','checking does not mark messages read');
select public.messaging_api('mark_read',jsonb_build_object('conversationId',:'discussion','seq',:'before_bob'::jsonb->>'seq'));
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'discussions'='0','read discussion clears badge');
select pg_temp.expect(jsonb_array_length(public.messaging_api('admin_players','{"scope":"event:100","query":"alice"}'))=1,
  'eligible entrant is searchable');
select pg_temp.expect(public.messaging_api('admin_players','{"scope":"event:200","query":"alice"}')='[]'::jsonb,
  'search never widens to all players');
select public.messaging_api('admin_send',jsonb_build_object('scope','event:100','mode','private','playerIds',jsonb_build_array(1),
  'clientId',gen_random_uuid(),'body','Your court is ready')) -> 0 ->> 'id' as personal \gset
select pg_temp.login(2);
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'personal')),'unavailable');
select pg_temp.login(1);
select public.messaging_api('respond',jsonb_build_object('conversationId',:'personal','response','accept','groupsVersion','1'));
select public.messaging_api('send',jsonb_build_object('conversationId',:'personal','body','Thank you','clientId',gen_random_uuid())) as response \gset
select pg_temp.login(4);
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'players'='1','private reply counts for its sender');
select pg_temp.expect(public.event_communication_counts(200)->'unread'->>'players'='0','private replies stay within the event');
select public.messaging_api('mark_read',jsonb_build_object('conversationId',:'personal','seq',:'response'::jsonb->>'seq'));
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'players'='0','read private reply clears badge');
rollback to savepoint event_counts;
