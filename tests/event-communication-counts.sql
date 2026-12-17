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
update messaging.accounts set allow_requests=true where player_id in (1,2);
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
select jsonb_build_object('scope','event:100','mode','private','playerIds',jsonb_build_array(1),
  'clientId',gen_random_uuid(),'body','Your court is ready') as send_data \gset
select pg_temp.reject(format('select public.messaging_api(''admin_send'',%L)', :'send_data'::jsonb || '{"scope":"event:200"}'), 'unavailable');
select pg_temp.reject(format('select public.messaging_api(''admin_send'',%L)', :'send_data'::jsonb || jsonb_build_object('body',repeat('x',4001))), '4,000');
select public.messaging_api('admin_send',:'send_data') as delivery \gset
select :'delivery'::jsonb->0->>'id' as personal \gset
select pg_temp.expect(:'delivery'::jsonb->0->>'status'='sent' and public.messaging_api('admin_send',:'send_data')=:'delivery'::jsonb,
  'event private messages send immediately and retries return the same receipt');
select pg_temp.expect(public.messaging_admin_inbox('{"scope":"event:100"}')->'rows'->0 @> '{"waitingCount":0,"canSend":true}',
  'organiser can follow up immediately');
reset role;
select pg_temp.expect((select count(*)=1 from messaging.deliveries where conversation_id=:'personal'),
  'one eligible device receives one queued notification across retries');
set local role authenticated;
select pg_temp.login(2);
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'personal')),'unavailable');
select pg_temp.reject(format('select public.messaging_api(''admin_send'',%L)',:'send_data'),'access denied');
select pg_temp.login(1);
select pg_temp.expect(exists(select 1 from jsonb_array_elements(public.messaging_snapshot(true)->'rows') item
  where item->>'id'=:'personal' and item @> '{"state":"accepted","unread":1,"canSend":true,"preview":"Your court is ready"}'),
  'the player sees an unread message in the normal inbox and can reply without responding to a request');
select pg_temp.expect(messaging.realtime_can_read('messaging-thread:'||:'personal'),'the player can subscribe right away');
select public.messaging_api('send',jsonb_build_object('conversationId',:'personal','body','Thank you','clientId',gen_random_uuid())) as response \gset
select pg_temp.login(4);
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'players'='1','private reply counts for its sender');
select pg_temp.expect(public.event_communication_counts(200)->'unread'->>'players'='0','private replies stay within the event');
select public.messaging_api('mark_read',jsonb_build_object('conversationId',:'personal','seq',:'response'::jsonb->>'seq'));
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'players'='0','read private reply clears badge');
-- Old pending conversations can receive a new event message, without rewriting
-- historical messages, marking them read or resurrecting a declined conversation.
reset role;
update messaging.group_members set status='invited' where conversation_id=:'personal' and user_id=(select user_id from messaging.accounts where player_id=1);
set local role authenticated;
select pg_temp.expect(public.messaging_api('admin_send',:'send_data'::jsonb || jsonb_build_object('body',repeat('x',4000),'clientId',gen_random_uuid()))=:'delivery'::jsonb,
  'the next send opens a pending conversation and allows a full-length message');
select pg_temp.login(1);
select pg_temp.expect(length(public.messaging_api('read',jsonb_build_object('conversationId',:'personal'))->'messages'->-1->>'body')=4000,
  'the new message is visible to the player');
select public.messaging_api('group_leave',jsonb_build_object('conversationId',:'personal'));
select pg_temp.login(4);
select pg_temp.reject(format('select public.messaging_api(''admin_send'',%L)',:'send_data'::jsonb || jsonb_build_object('clientId',gen_random_uuid())), 'unavailable');
select public.messaging_api('admin_send',jsonb_build_object('scope','event:100','mode','group','title','Group test','playerIds',jsonb_build_array(1,2),
  'clientId',gen_random_uuid(),'body','Group invitation')) as squad \gset
select pg_temp.expect(:'squad'::jsonb->0->>'status'='requested','an event group still requires invitations');
select jsonb_build_object('scope','event:100','mode','private','playerIds',jsonb_build_array(2),
  'clientId',gen_random_uuid(),'body','Check-in') as second_send \gset
reset role;
update messaging.accounts set allow_requests=false where player_id=2;
set local role authenticated;
select pg_temp.reject(format('select public.messaging_api(''admin_send'',%L)',:'second_send'),'unavailable');
reset role;
update messaging.accounts set allow_requests=true where player_id=2;
update public.event_registrations set status='withdrawn' where email='bob@test.test';
set local role authenticated;
select pg_temp.reject(format('select public.messaging_api(''admin_send'',%L)',:'second_send'),'unavailable');
reset role;
update public.event_registrations set status='registered' where email='bob@test.test';
insert into messaging.blocks(user_id,blocked_id) select a.user_id,b.user_id from messaging.accounts a,messaging.accounts b where a.player_id=2 and b.player_id=4;
set local role authenticated;
select pg_temp.reject(format('select public.messaging_api(''admin_send'',%L)',:'second_send'),'unavailable');
rollback to savepoint event_counts;
