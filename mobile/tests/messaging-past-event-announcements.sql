-- A 120-day-old event can send new entrant announcements via the installed app's inbox.
savepoint past_event_announcements;
set local timezone to 'Africa/Johannesburg';
insert into auth.users(id,email) values ('00000000-0000-0000-0000-000000000014','signed-in-late@test.test');
insert into auth.sessions(id,user_id) values
  ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000003'),
  ('10000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000014');
insert into public.players(id,email,name) values (14,'signed-in-late@test.test','Late app entrant');
insert into public.player_profile_details(player_id,date_of_birth) values (14,date '1990-01-01');
insert into public.calendar(id,event_name,start_date,end_date,event_status,organisation_id,cancelled_at) values
  (3300,'Archive tournament needle',current_date-121,current_date-120,'completed','30000000-0000-0000-0000-000000000001',null),
  (3301,'Foreign archive tournament',current_date-121,current_date-120,'completed','30000000-0000-0000-0000-000000000002',null),
  (3302,'Timestamp cancellation archive tournament',current_date-3,current_date-2,'completed','30000000-0000-0000-0000-000000000001',now()-interval '2 days');
insert into public.calendar(id,event_name,start_date,end_date,organisation_id)
  select n,'Newer managed fixture '||n,current_date+n-3499,current_date+n-3499,'30000000-0000-0000-0000-000000000001'
  from generate_series(3500,3604) n;
insert into public.tournament_divisions(id,event_id,entry_fee,name)
  values ('33000000-0000-0000-0000-000000000001',3300,50,'Open');
insert into public.event_registrations(event_id,division_id,email,partner_email,payment_status,partner_payment_status,status) values
  (3300,'33000000-0000-0000-0000-000000000001','alice@test.test','partner@test.test','paid','paid','registered'),
  (3300,'33000000-0000-0000-0000-000000000001','alice@test.test','partner@test.test','paid','paid','confirmed'),
  (3300,'33000000-0000-0000-0000-000000000001','bob@test.test',null,'paid',null,'withdrawn'),
  (3300,'33000000-0000-0000-0000-000000000001','signed-in-late@test.test',null,'paid',null,'registered');
insert into public.tournament_participants(event_id,email,class_name) values (3300,'bob@test.test','Open');
insert into public.player_push_tokens(email,token) values
  ('partner@test.test','ExponentPushToken[partner]'),('charlie@test.test','ExponentPushToken[charlie]');
update public.players set notification_prefs='{"chat_announcements":true}' where id in (1,2,3);
update public.players set notification_prefs='{"chat_announcements":false}' where id=8;

set local role authenticated;
select pg_temp.login(9,'aal1');
select pg_temp.expect(jsonb_array_length(public.messaging_event_directory('Newer managed fixture'))=105,'manager has more than a directory page of newer events');
select pg_temp.expect((public.messaging_event_directory('Archive tournament needle')->0) @>
  '{"id":3300,"past":true,"postingOpen":false,"announcementOpen":true,"accessMode":"event_team"}',
  'archive search finds an exact event beyond newer events without re-opening discussion');
select pg_temp.expect(public.messaging_event_directory('Foreign archive tournament')='[]','organiser search cannot list another tenant');
select pg_temp.expect((public.messaging_event_analytics(3300)->'event') @>
  '{"id":3300,"past":true,"postingOpen":false,"announcementOpen":true}',
  'exact-event analytics separates announcement and discussion access');
select pg_temp.reject($q$select public.messaging_event_analytics(3301)$q$,'access denied');
select public.messaging_api('open_event','{"eventId":3302}') as timestamp_cancelled_channels \gset
select max(value->>'id') filter (where value->>'kind'='event_announcements') as timestamp_cancelled_announcement
  from jsonb_array_elements(:'timestamp_cancelled_channels'::jsonb) \gset
select pg_temp.expect((public.messaging_event_analytics(3302)->'event') @>
  '{"id":3302,"past":true,"postingOpen":false,"announcementOpen":false}',
  'cancellation timestamp closes announcements even with a completed status');
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object(
  'conversationId',:'timestamp_cancelled_announcement','body','Closed event','clientId',gen_random_uuid())),'read-only');

select public.messaging_api('open_event','{"eventId":3300}') as past_channels \gset
select pg_temp.expect(jsonb_array_length(:'past_channels'::jsonb)=1,'old composer does not recreate expired discussion');
select max(value->>'id') filter (where value->>'kind'='event_announcements') as past_announcement
  from jsonb_array_elements(:'past_channels'::jsonb) \gset
select pg_temp.expect((public.messaging_api('audience',jsonb_build_object('conversationId',:'past_announcement'))) @>
  '{"allCount":2,"selectedCount":2}', 'primary and partner count once despite duplicate rows and withdrawn import');

-- Cleanup runs before the worker claims jobs. It also must leave a newly opened composer usable.
reset role;
select messaging.maintenance();
delete from realtime.test_signals;
set local role authenticated;
select pg_temp.login(9,'aal1');
select public.messaging_api('send',jsonb_build_object('conversationId',:'past_announcement',
  'body','The archive photos are available.','clientId',gen_random_uuid())) as past_post \gset
select pg_temp.expect(:'past_post'::jsonb->'sender'->>'role'='organiser','scoped organiser can post without an authenticator');
select pg_temp.login(10,'aal1');
select pg_temp.reject($q$select public.messaging_api('open_event','{"eventId":3300}')$q$,'Register');
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object(
  'conversationId',:'past_announcement','body','Wrong tenant','clientId',gen_random_uuid())),'unavailable|access denied');
select pg_temp.login(4,'aal1');
select pg_temp.expect((public.messaging_event_directory_preview('org-a@test.test','Archive tournament needle')->0) @>
  '{"id":3300,"past":true,"postingOpen":false,"announcementOpen":true}',
  'super admin preview uses the selected organiser’s exact historical scope');
select pg_temp.expect(public.messaging_event_directory_preview('org-b@test.test','Archive tournament needle')='[]',
  'another organisation preview cannot widen event scope');

reset role;
select pg_temp.expect((select expires_at>=created_at+interval '90 days' from messaging.messages
  where id=(:'past_post'::jsonb->>'id')::uuid),'new announcement receives 90 days of retention from sending');
select pg_temp.expect((select array_agg(user_id::text order by user_id)=array['00000000-0000-0000-0000-000000000001']
  from messaging.deliveries where message_id=(:'past_post'::jsonb->>'id')::uuid),
  'only eligible recipients with announcement push enabled get a job, deduplicated by device');
select pg_temp.expect((select array_agg(distinct topic order by topic)=array[
  'messaging:00000000-0000-0000-0000-000000000001','messaging:00000000-0000-0000-0000-000000000008']
  from realtime.test_signals where starts_with(topic,'messaging:') and payload='{}'::jsonb),
  'only eligible signed-in inboxes receive the content-free change signal');
-- The fixture keeps one transaction; mark the new job due as if the worker
-- had opened its own transaction a moment after publishing.
update messaging.deliveries set available_at=now() where message_id=(:'past_post'::jsonb->>'id')::uuid;
select id as past_job from messaging.deliveries where message_id=(:'past_post'::jsonb->>'id')::uuid \gset
set local role service_role;
select item->>'lease' as past_lease from jsonb_array_elements(public.messaging_delivery_api('claim')) item
  where item->>'id'=:'past_job' \gset
select pg_temp.expect(public.messaging_delivery_api('context',jsonb_build_object('id',:'past_job','lease',:'past_lease')) @>
  jsonb_build_object('token','ExponentPushToken[alice]','body','New event announcement','path','/messages/'||:'past_announcement'),
  'worker survives old-event cleanup and returns the approved recipient’s app Messages link');

reset role;
set local role authenticated;
select pg_temp.login(1);
select pg_temp.expect(exists(select 1 from jsonb_array_elements(public.messaging_snapshot(true)->'rows') item
  where item->>'id'=:'past_announcement' and item->>'lastMessageId'=:'past_post'::jsonb->>'id'),
  'primary entrant sees a new historical announcement in the app inbox');
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object(
  'conversationId',:'past_announcement','body','Entrants cannot post','clientId',gen_random_uuid())),'access denied|read-only');
select pg_temp.login(8);
select pg_temp.expect(exists(select 1 from jsonb_array_elements(public.messaging_api('list')) item
  where item->>'id'=:'past_announcement' and item->>'lastMessageId'=:'past_post'::jsonb->>'id'),
  'partner sees the same announcement in the app inbox with push disabled');
select pg_temp.expect(public.messaging_api('read',jsonb_build_object('conversationId',:'past_announcement'))->'messages'->0->>'body'=
  'The archive photos are available.','the app opens the new body by the original conversation ID');
select pg_temp.login(2);
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'past_announcement')),'unavailable');
select pg_temp.login(3);
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'past_announcement')),'unavailable');

reset role;
select pg_temp.expect(not exists(select 1 from messaging.accounts where player_id=14),'entrant had no app Messaging account at publication');
set local role authenticated;
select pg_temp.login(14);
select pg_temp.expect(exists(select 1 from jsonb_array_elements(public.messaging_snapshot(true)->'rows') item
  where item->>'id'=:'past_announcement' and item->>'lastMessageId'=:'past_post'::jsonb->>'id'),
  'the installed app’s first inbox snapshot finds the existing announcement');

reset role;
update messaging.messages set expires_at=now()-interval '1 hour' where id=(:'past_post'::jsonb->>'id')::uuid;
update messaging.conversations set updated_at=now()-interval '2 days' where id=:'past_announcement'::uuid;
select messaging.maintenance();
select pg_temp.expect(not exists(select 1 from messaging.conversations where id=:'past_announcement'::uuid),
  'past conversation ages out once its final unexpired announcement is gone');
set local role authenticated;
select pg_temp.login(1);
select pg_temp.expect(not exists(select 1 from jsonb_array_elements(public.messaging_snapshot(true)->'rows') item
  where item->>'id'=:'past_announcement'),'expired past conversation disappears from the inbox');
reset role;
rollback to savepoint past_event_announcements;
release savepoint past_event_announcements;
\echo 'Messaging DB: past event scope, deduplicated primary and partner inbox access, cancellation, expiry and push context passed.'
