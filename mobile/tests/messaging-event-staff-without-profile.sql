-- Invoked by messaging.sql after the existing suite exercises the deployed stack.
savepoint profileless_event_staff;
select set_config('request.jwt.claims','{}',true);
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-0000-0000-000000000071','profileless-host@test.test',now()),
 ('00000000-0000-0000-0000-000000000072','profileless-recipient@test.test',now()),
 ('00000000-0000-0000-0000-000000000073','profileless-ordinary@test.test',now()),
 ('00000000-0000-0000-0000-000000000074','profileless-unconfirmed@test.test',null),
 ('00000000-0000-0000-0000-000000000075','profileless-duplicate@test.test',now()),
 ('00000000-0000-0000-0000-000000000076','profileless-linked@test.test',now()),
 ('00000000-0000-0000-0000-000000000077','profileless-platform@test.test',now());
insert into auth.sessions(id,user_id) select ('10000000-0000-0000-0000-'||right(id::text,12))::uuid,id
from auth.users where id between '00000000-0000-0000-0000-000000000071'::uuid and '00000000-0000-0000-0000-000000000077'::uuid;
insert into public.admin_sidebar_permissions(email,allowed_tabs,role) values ('profileless-platform@test.test','{}','super_admin');
insert into public.players(id,email,name) values
 (70072,'profileless-recipient@test.test','Fixture adult player'),
 (70075,'profileless-duplicate@test.test','Fixture duplicate one'),
 (70076,'PROFILELESS-DUPLICATE@test.test','Fixture duplicate two'),
 (70077,'profileless-linked@test.test','Fixture linked staff without date of birth');
insert into public.player_profile_details(player_id,date_of_birth) values (70072,'1990-01-01');
insert into public.player_push_tokens(email,token) values('profileless-recipient@test.test','ExponentPushToken[profileless-fixture]');

insert into public.calendar(id,event_name,start_date,end_date,event_status,organiser_email,event_co_admins) values
 (701,'Fictional staffed event',current_date,current_date,'active','profileless-host@test.test',
  array['profileless-unconfirmed@test.test','profileless-linked@test.test']),
 (702,'Fictional retained assignment',current_date,current_date,'active','profileless-host@test.test',array['profileless-duplicate@test.test']),
 (703,'Fictional foreign event',current_date,current_date,'active','staff@test.test','{}'),
 (704,'Fictional expired assignment',current_date-100,current_date-100,'active','profileless-host@test.test','{}'),
 (705,'Fictional temporarily read-only event',current_date-15,current_date-15,'completed','profileless-host@test.test','{}');
insert into public.tournament_divisions(id,event_id,name) values
 ('70000000-0000-0000-0000-000000000001',701,'Fixture Open');
insert into public.event_registrations(event_id,division_id,email,payment_status) values
 (701,'70000000-0000-0000-0000-000000000001','profileless-recipient@test.test','paid'),(703,null,'profileless-host@test.test','paid');
update messaging.configuration set enabled=true,sending_enabled=true,requests_enabled=true,groups_enabled=true,pilot_player_ids='{}';

set local role authenticated;
select pg_temp.login(71);
select pg_temp.reject($q$select public.messaging_api('status')$q$,'Complete your player profile');
select pg_temp.reject($q$select public.messaging_event_directory('')$q$,'Complete your player profile');
reset role;

\ir ../../supabase/migrations/20261208055258_profileless_event_staff_messaging.sql
select pg_temp.expect(not exists(select from messaging.accounts where player_id is null),'migration provisions no existing staff rows');
select pg_temp.expect(not has_function_privilege('authenticated','messaging.event_staff_actor(bigint)','execute')
  and not has_function_privilege('anon','messaging.event_staff_scope(bigint,uuid)','execute')
  and not has_table_privilege('authenticated','messaging.accounts','SELECT,INSERT,UPDATE,DELETE'),'staff helper and account stay private');

set local role authenticated;
select pg_temp.login(72);
select pg_temp.expect(public.messaging_api('status') @> '{"interactive":true,"groupsEnabled":true}'::jsonb
  and not public.messaging_api('status')?'eventStaffOnly','eligible player status remains unchanged');
select public.messaging_api('open_event','{"eventId":701}') as player_channels \gset

select pg_temp.login(71);
select pg_temp.expect(public.messaging_api('status') @> '{"eventStaffOnly":true,"enabled":true,"interactive":false,"rulesAccepted":false,
  "needsBirthDate":false,"junior":false,"allowRequests":false,"supportAllowed":false,"groupsEnabled":false,"consents":[]}',
  'verified event-only staff can load Messaging without a player row');
select pg_temp.expect(public.messaging_snapshot(true)->'status' @> '{"eventStaffOnly":true,"enabled":true}'
  and public.messaging_snapshot(true)->'rows'='[]'::jsonb,
  'installed app can load its snapshot without requesting staff access to the player inbox');
select pg_temp.reject($q$select public.messaging_api('list')$q$,'Complete your player profile');
select pg_temp.expect((select array_agg((item->>'id')::int order by item->>'id') from jsonb_array_elements(public.messaging_event_directory('')) item)
  =array[701,702],'directory exposes only fresh open assigned events');
select pg_temp.expect((select array_agg((item->>'id')::int order by item->>'id') from jsonb_array_elements(public.messaging_api('events')) item)
  =array[701,702,705],'retained assigned event remains available without granting foreign entry access');
select pg_temp.reject($q$select public.messaging_api('open_event','{"eventId":703}')$q$,'Event messaging access denied');
select pg_temp.reject($q$select public.messaging_event_analytics(704)$q$,'Event messaging access denied');
select pg_temp.reject($q$select public.messaging_api('request','{"playerId":70072}')$q$,'Complete your player profile');
select pg_temp.reject($q$select public.messaging_api('group_create','{}')$q$,'Complete your player profile');
select pg_temp.reject($q$select public.messaging_api('admin_scopes','{}')$q$,'Complete your player profile');
select pg_temp.reject($q$select public.messaging_api('guardian_invite','{}')$q$,'Complete your player profile');
select pg_temp.reject($q$select public.messaging_api('support_reports','{}')$q$,'Complete your player profile');
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'incoming_dm')),'Complete your player profile');

select public.messaging_api('open_event','{"eventId":701}') as staff_channels \gset
select pg_temp.expect((select count(*) from jsonb_array_elements(:'staff_channels'::jsonb) channel
  where channel @> '{"manager":true,"canSend":false}')=2,'staff can read either channel before accepting the posting rules');
select item->>'id' ann from jsonb_array_elements(:'staff_channels'::jsonb) item where item->>'kind'='event_announcements' \gset
select item->>'id' chat from jsonb_array_elements(:'staff_channels'::jsonb) item where item->>'kind'='event_discussion' \gset
select pg_temp.expect(public.messaging_api('audience',jsonb_build_object('conversationId',:'ann'))
  @> '{"allCount":1,"selectedCount":1,"unassignedCount":0}', 'the announcement review counts only eligible players');
select pg_temp.expect(public.messaging_api('audience',jsonb_build_object('conversationId',:'ann',
  'divisionIds',jsonb_build_array('70000000-0000-0000-0000-000000000001')))
  @> '{"selectedCount":1,"divisions":[{"name":"Fixture Open","count":1}]}', 'staff can preview their exact division audience');
select pg_temp.expect(messaging.realtime_can_read('messaging-thread:'||:'ann')
  and messaging.realtime_can_read('messaging-thread:'||:'chat'),'active assigned staff can receive both exact event realtime topics');
select pg_temp.expect(not messaging.realtime_can_read('messaging-thread:'||:'incoming_dm'),'private DM realtime topic stays denied');
select gen_random_uuid() staff_send_key \gset
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object('conversationId',:'ann',
  'clientId',:'staff_send_key','body','Staff rules required')),'Complete messaging setup');
select public.messaging_api('accept_rules','{"version":"2026-11-05"}');
select pg_temp.expect(public.messaging_api('status') @> '{"eventStaffOnly":true,"rulesAccepted":true,"interactive":false}',
  'accepting staff posting rules does not establish player interaction eligibility');
select public.messaging_api('send',jsonb_build_object('conversationId',:'ann','clientId',:'staff_send_key','body','Fictional match starts shortly')) staff_post \gset
select pg_temp.expect(:'staff_post'::jsonb#>>'{sender,name}'='Event team'
  and :'staff_post'::jsonb#>>'{sender,role}'='organiser','announcements show the official role and private email stays hidden');
select pg_temp.expect(public.messaging_api('send',jsonb_build_object('conversationId',:'ann','clientId',:'staff_send_key','body','Fictional match starts shortly'))->>'id'
  =:'staff_post'::jsonb->>'id','the existing announcement receipt remains idempotent');
select public.messaging_api('send',jsonb_build_object('conversationId',:'chat','clientId',gen_random_uuid(),'body','Fictional competition team is ready')) staff_discussion \gset
select pg_temp.expect(:'staff_discussion'::jsonb#>>'{sender,role}'='organiser','discussion send uses the same exact staff authority');
select public.messaging_api('pin',jsonb_build_object('conversationId',:'ann','messageId',:'staff_post'::jsonb->>'id'));
select pg_temp.expect(public.messaging_api('read',jsonb_build_object('conversationId',:'ann'))#>>'{conversation,pinned,id}'=:'staff_post'::jsonb->>'id',
  'announcement pin remains scoped to the existing event policy');
select public.messaging_api('pause',jsonb_build_object('conversationId',:'chat','paused',true));
select pg_temp.expect(public.messaging_api('read',jsonb_build_object('conversationId',:'chat'))#>>'{conversation,paused}'='true',
  'staff can moderate the discussion without adding private player authority');
select public.messaging_api('pause',jsonb_build_object('conversationId',:'chat','paused',false));
select pg_temp.expect((public.messaging_event_analytics(701)#>>'{summary,audience}')::int=1
  and public.messaging_event_analytics(701)#>>'{announcements,0,sender,name}'='Event team','staff do not inflate the player audience or appear as former players');
select item->>'id' staff_archive from jsonb_array_elements(public.messaging_api('open_event','{"eventId":705}')) item
  where item->>'kind'='event_announcements' \gset
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object('conversationId',:'staff_archive',
  'clientId',gen_random_uuid(),'body','Closed event')),'read-only');

reset role;
select pg_temp.expect((select player_id is null and rules_version='2026-11-05' and not allow_requests from messaging.accounts
  where user_id='00000000-0000-0000-0000-000000000071'),'nullable staff identity keeps no player preferences');
select pg_temp.expect(not exists(select from public.players where lower(email)='profileless-host@test.test'),'no fabricated player profile');
select pg_temp.expect((select count(*) from messaging.deliveries
  where message_id=(:'staff_post'::jsonb->>'id')::uuid and user_id='00000000-0000-0000-0000-000000000072')=1,
  'normal queued player push delivery remains intact');

set local role authenticated;
select pg_temp.login(72);
select pg_temp.expect(public.messaging_api('read',jsonb_build_object('conversationId',:'ann'))#>>'{messages,0,sender,name}'='Event team',
  'eligible existing player reads the staff announcement normally');
select pg_temp.login(77);
select pg_temp.expect(public.messaging_api('status')->>'eventStaffOnly'='true','the platform admin can open Messaging without a player profile');
select pg_temp.expect((select array_agg((item->>'id')::int order by item->>'id')
  from jsonb_array_elements(public.messaging_event_directory_preview('profileless-host@test.test','')) item)=array[701,702],
  'the profileless platform admin may review the organiser’s scoped directory');
select public.messaging_api('accept_rules','{"version":"2026-11-05"}');
select item->>'id' platform_ann from jsonb_array_elements(public.messaging_api('open_event','{"eventId":703}')) item
  where item->>'kind'='event_announcements' \gset
select pg_temp.expect(public.messaging_api('send',jsonb_build_object('conversationId',:'platform_ann','clientId',gen_random_uuid(),
  'body','Fictional platform announcement'))#>>'{sender,name}'='4M Admin','platform announcements carry the official platform identity');
select pg_temp.login(73);
select pg_temp.reject($q$select public.messaging_api('status')$q$,'Complete your player profile');
select pg_temp.login(74);
select pg_temp.reject($q$select public.messaging_api('status')$q$,'Sign in again');
select pg_temp.login(75);
select pg_temp.expect(public.messaging_api('status') @> '{"eventStaffOnly":true,"interactive":false,"groupsEnabled":false}',
  'duplicate profiles stay unlinked while currently assigned staff can work');
select pg_temp.expect(public.messaging_event_directory('')->0->>'id'='702','duplicate profiles do not broaden the event assignment');
select pg_temp.reject($q$select public.messaging_api('admin_scopes','{}')$q$,'Complete your player profile');
select pg_temp.login(76);
select pg_temp.expect(public.messaging_api('status') @> '{"needsBirthDate":true,"interactive":false}',
  'linked staff still require eligibility for personal player conversations');
select pg_temp.expect((select count(*) from jsonb_array_elements(public.messaging_api('open_event','{"eventId":701}')) c
  where c @> '{"manager":true,"canSend":false}')=2,'linked staff without player eligibility must also accept the event posting rules');
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object('conversationId',:'chat',
  'clientId',gen_random_uuid(),'body','Linked staff rules required')),'Complete messaging setup');
select public.messaging_api('accept_rules','{"version":"2026-11-05"}');
select pg_temp.expect((select count(*) from jsonb_array_elements(public.messaging_api('open_event','{"eventId":701}')) c
  where c @> '{"manager":true,"canSend":true}')=2,'a linked manager without date of birth gets both exact event channels');
select pg_temp.expect(public.messaging_api('send',jsonb_build_object('conversationId',:'chat','clientId',gen_random_uuid(),
  'body','Linked staff official update'))#>>'{sender,role}'='organiser','linked staff can post without broadening private messages');
select pg_temp.reject($q$select public.messaging_api('request','{"playerId":70072}')$q$,'Complete messaging setup');
select pg_temp.login(5);
select pg_temp.expect(public.messaging_api('status') @> '{"junior":true}' and not public.messaging_api('status')?'eventStaffOnly',
  'junior remains in the existing player safety flow');

reset role;
update public.players set email='profileless-former-duplicate@test.test' where id=70076;
set local role authenticated;
select pg_temp.login(75);
select pg_temp.expect(public.messaging_api('status')->>'eventStaffOnly'='true','a unique incomplete profile still cannot take over the player identity');
reset role;
insert into public.player_profile_details(player_id,date_of_birth) values(70075,'1990-01-01');
set local role authenticated;
select pg_temp.login(75);
select pg_temp.expect(public.messaging_api('status') @> '{"interactive":true,"groupsEnabled":true,"allowRequests":false}'
  and not public.messaging_api('status')?'eventStaffOnly','fresh unique completed player profile links without enabling incoming requests');
reset role;
select pg_temp.expect((select player_id=70075 from messaging.accounts where user_id='00000000-0000-0000-0000-000000000075'),
  'the original authenticated account kept its identity after linking its own profile');

reset role;
update public.calendar set organiser_email='staff@test.test' where id=701;
set local role authenticated;
select pg_temp.login(71);
select pg_temp.expect(public.messaging_api('status')->>'eventStaffOnly'='true','another assigned event still admits staff');
select pg_temp.expect(not messaging.realtime_can_read('messaging-thread:'||:'ann'),'revocation closes the old event realtime topic');
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'ann')),'Event messaging access denied');
select pg_temp.reject(format('select public.messaging_api(''audience'',%L)',jsonb_build_object('conversationId',:'ann')),'Event messaging access denied');
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object('conversationId',:'chat','clientId',gen_random_uuid(),'body','Revoked')),
  'Event messaging access denied');
select pg_temp.reject($q$select public.messaging_event_analytics(701)$q$,'Event messaging access denied');
reset role;
update messaging.accounts set suspended=true where user_id='00000000-0000-0000-0000-000000000071';
set local role authenticated;
select pg_temp.login(71);
select pg_temp.reject($q$select public.messaging_api('status')$q$,'Messaging is unavailable');
reset role;
update messaging.accounts set suspended=false where user_id='00000000-0000-0000-0000-000000000071';
update auth.sessions set not_after=now()-interval '1 minute' where user_id='00000000-0000-0000-0000-000000000071';
set local role authenticated;
select pg_temp.login(71);
select pg_temp.reject($q$select public.messaging_api('status')$q$,'Sign in again');
reset role;
rollback to profileless_event_staff;
release savepoint profileless_event_staff;
