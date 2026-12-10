-- A verified owner with no player profile can contact attendees of a past event.
savepoint profileless_past_organiser;
insert into auth.users(id,email) values ('00000000-0000-0000-0000-000000000015','profileless-host@test.test');
insert into auth.sessions(id,user_id) values ('10000000-0000-0000-0000-000000000015','00000000-0000-0000-0000-000000000015');
insert into public.organisations(id,name) values ('45000000-0000-0000-0000-000000000001','Offline fixture organiser');
insert into public.organisation_members(organisation_id,user_email,role)
values ('45000000-0000-0000-0000-000000000001','profileless-host@test.test','owner');
insert into public.calendar(id,event_name,start_date,end_date,event_status,organisation_id) values
  (4500,'Older profileless host event',current_date-151,current_date-150,'completed','45000000-0000-0000-0000-000000000001'),
  (4501,'Foreign profileless host event',current_date-151,current_date-150,'completed',null);
insert into public.event_registrations(event_id,email,payment_status) values (4500,'alice@test.test','paid');
-- Simulate an expired discussion still present immediately before cleanup.
insert into messaging.conversations (id,kind,event_id)
values ('45000000-0000-0000-0000-000000000002','event_discussion',4500);

set local role authenticated;
select pg_temp.login(15,'aal1');
select pg_temp.expect(public.messaging_api('status','{}') @>
  '{"enabled":true,"eventStaffOnly":true,"groupsEnabled":false,"rulesAccepted":false}',
  'a verified organiser assigned only historic events can open Messaging without a player profile');
select pg_temp.expect((public.messaging_event_directory('Older profileless host event')->0) @>
  '{"id":4500,"past":true,"announcementOpen":true,"postingOpen":false}',
  'profileless organiser can find own historic event');
select pg_temp.expect(public.messaging_event_directory('Foreign profileless host event')='[]',
  'profileless organiser search excludes another event');
select pg_temp.reject($q$select public.messaging_event_analytics(4501)$q$,'access denied');
select public.messaging_api('accept_rules','{"version":"2026-11-05"}');
select (public.messaging_api('open_event','{"eventId":4500}')) as profileless_channels \gset
select pg_temp.expect(jsonb_array_length(:'profileless_channels'::jsonb)=1 and
  (:'profileless_channels'::jsonb->0) @> '{"kind":"event_announcements","canSend":true,"manager":true}',
  'only announcements can be opened on the historic event');
select (:'profileless_channels'::jsonb->0->>'id') as profileless_announcement \gset
select pg_temp.reject($q$select public.messaging_api('read','{"conversationId":"45000000-0000-0000-0000-000000000002"}')$q$,'unavailable');
select pg_temp.reject($q$select public.messaging_api('list','{}')$q$,'Complete your player profile');
select pg_temp.expect(public.messaging_api('audience',jsonb_build_object('conversationId',:'profileless_announcement'))
  @> '{"allCount":1,"selectedCount":1}','the verified historic attendee is in the eligible audience');
select public.messaging_api('send',jsonb_build_object(
  'conversationId',:'profileless_announcement','body','Your event photos are available.','clientId',gen_random_uuid())) as profileless_post \gset
select pg_temp.expect((:'profileless_post'::jsonb->'sender') @> '{"role":"organiser","name":"Event team"}',
  'profileless sender is identified as the event team');
select pg_temp.login(1,'aal1');
select pg_temp.expect((public.messaging_api('read',jsonb_build_object('conversationId',:'profileless_announcement'))->'messages'->0)
  @> '{"body":"Your event photos are available."}','the attendee sees the profileless organiser message in 4M');
reset role;

update auth.sessions set not_after=now()-interval '1 second' where id='10000000-0000-0000-0000-000000000015';
set local role authenticated;
select pg_temp.login(15,'aal1');
select pg_temp.reject($q$select public.messaging_event_analytics(4500)$q$,'Sign in again');
reset role;
rollback to profileless_past_organiser;
