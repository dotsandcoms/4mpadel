-- A manager can use event tools without a linked personal player profile.
savepoint event_staff_inbox;
reset role;
insert into auth.users(id,email) values ('00000000-0000-0000-0000-000000000015','event-host@test.test');
insert into auth.sessions(id,user_id) values ('10000000-0000-0000-0000-000000000015','00000000-0000-0000-0000-000000000015');
update public.calendar set organiser_email='event-host@test.test' where id=100;
update messaging.configuration set groups_enabled=true,requests_enabled=true;
update messaging.accounts set allow_requests=true where player_id in (1,2);
set local role authenticated;
select pg_temp.login(15);
select pg_temp.expect(public.messaging_api('status') @> '{"enabled":true,"eventStaffOnly":true,"interactive":false,"groupsEnabled":false}',
  'staff have no personal messaging permissions');
select pg_temp.expect(public.messaging_event_analytics(100)->>'privateMessaging'='false','rules required before private event outreach');
select pg_temp.reject($q$select public.messaging_api('admin_players','{"scope":"event:100","query":"alice"}')$q$,'access denied');
select public.messaging_api('accept_rules','{"version":"2026-11-05"}');
select pg_temp.expect(public.messaging_event_analytics(100)->>'privateMessaging'='true','private messaging available on the assigned event');
select pg_temp.expect(public.messaging_api('admin_players','{"scope":"event:100","query":"alice"}')->0->>'id'='1','staff can search entrants');
select pg_temp.expect(public.messaging_api('admin_players','{"scope":"event:100","query":"charlie"}')='[]','unregistered players excluded');
select pg_temp.reject($q$select public.messaging_api('admin_players','{"scope":"event:200","query":"alice"}')$q$,'access denied');
select pg_temp.reject($q$select public.messaging_api('admin_players','{"scope":"platform","query":"alice"}')$q$,'player profile');
select pg_temp.reject($q$select public.messaging_api('admin_scopes')$q$,'player profile');
select pg_temp.reject($q$select public.messaging_admin_inbox('{"scope":"all"}')$q$,'player profile');
select pg_temp.reject($q$select public.messaging_api('admin_send','{"scope":"event:100","mode":"group","playerIds":[1,2],"title":"Event group","body":"Hello"}')$q$,'player profile');
select pg_temp.reject($q$select public.messaging_api('admin_send','{"scope":"event:100","mode":"private","playerIds":[1,2],"body":"Hello"}')$q$,'single registered player');
select pg_temp.reject($q$select public.messaging_api('request','{"playerId":1,"body":"Hello"}')$q$,'player profile');
select pg_temp.reject($q$select public.messaging_api('admin_send','{"scope":"event:100","playerIds":[3],"body":"Hello"}')$q$,'unavailable');
select pg_temp.reject($q$select public.messaging_api('admin_send','{"scope":"event:200","playerIds":[1],"body":"Hello"}')$q$,'access denied');

select jsonb_build_object('scope','event:100','mode','private','playerIds',jsonb_build_array(1),
  'body','Court 3 is ready','clientId',gen_random_uuid()) as staff_send \gset
select public.messaging_api('admin_send',:'staff_send')->0 as receipt \gset
select pg_temp.expect(:'receipt'::jsonb->>'status'='sent','staff message goes straight to the player');
select :'receipt'::jsonb->>'id' as staff_chat \gset
select pg_temp.expect(public.messaging_admin_inbox('{"scope":"event:100"}')->'rows'->0->>'id'=:'staff_chat','staff have an event inbox');
select pg_temp.expect(public.messaging_snapshot(true)->'rows'='[]','no personal inbox opened for staff');
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'players'='0','own send is not unread');
select pg_temp.login(4);
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'staff_chat')),'unavailable');
select pg_temp.expect(public.messaging_admin_inbox('{"scope":"event:100"}')->'rows'='[]','even super admins cannot browse other staff conversations');
select pg_temp.login(1);
select public.messaging_api('read',jsonb_build_object('conversationId',:'staff_chat')) as staff_page \gset
select pg_temp.expect(:'staff_page'::jsonb->'conversation' @> '{"state":"accepted","canSend":true,"unread":1}',
  'a registered player can reply to staff without an invitation');
select pg_temp.expect(:'staff_page'::jsonb->'messages'->0->'sender'->>'name' in ('Event team','4M Admin'),'the sender is identified as event staff');
select public.messaging_api('send',jsonb_build_object('conversationId',:'staff_chat','clientId',gen_random_uuid(),'body','On my way')) as player_reply \gset
select pg_temp.login(15);
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'players'='1','staff see unread private replies');
select pg_temp.expect(public.messaging_api('read',jsonb_build_object('conversationId',:'staff_chat'))->'messages'->-1->>'body'='On my way','staff can read replies');
select public.messaging_api('mark_read',jsonb_build_object('conversationId',:'staff_chat','seq',:'player_reply'::jsonb->>'seq'));
select pg_temp.expect(public.event_communication_counts(100)->'unread'->>'players'='0','reading a reply clears the staff badge');
select public.messaging_api('send',jsonb_build_object('conversationId',:'staff_chat','clientId',gen_random_uuid(),'body','Thanks'));
reset role;
update public.calendar set event_status='cancelled' where id=100;
set local role authenticated;
select pg_temp.expect(public.messaging_api('read',jsonb_build_object('conversationId',:'staff_chat'))->'conversation'->>'canSend'='false','cancelled event becomes read-only');
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object('conversationId',:'staff_chat','clientId',gen_random_uuid(),'body','Closed event')),'read-only');
reset role;
update public.calendar set event_status=null where id=100;
update public.calendar set organiser_email=null where id=100;
set local role authenticated;
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'staff_chat')),'access denied');
select pg_temp.reject($q$select public.messaging_admin_inbox('{"scope":"event:100"}')$q$,'access denied');
select pg_temp.reject(format('select public.messaging_api(''admin_send'',%L)',:'staff_send'),'access denied');
select pg_temp.login(1);
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object('conversationId',:'staff_chat','clientId',gen_random_uuid(),'body','Late reply')),'unavailable');
rollback to savepoint event_staff_inbox;
