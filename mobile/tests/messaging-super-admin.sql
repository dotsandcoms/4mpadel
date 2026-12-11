-- Super Admin intervention is independent of a legacy single-event grant.
reset role;
savepoint super_admin_event_access;
insert into public.calendar(id,event_name,start_date,end_date,event_status,organisation_id) values
 (3100,'Cancelled intervention',current_date-14,current_date-14,'cancelled','30000000-0000-0000-0000-000000000001'),
 (3101,'Expired retention',current_date-100,current_date-100,null,'30000000-0000-0000-0000-000000000001');
set local role authenticated;
select pg_temp.login(4,'aal1');
select public.messaging_api('open_event','{"eventId":3100}') as intervention_channels \gset
select (select value->>'id' from jsonb_array_elements(:'intervention_channels'::jsonb) where value->>'kind'='event_announcements') as intervention_announcements \gset
select pg_temp.expect(jsonb_array_length(:'intervention_channels'::jsonb)=2,'Super Admin opens both channels in another organisation');
select pg_temp.expect((public.messaging_event_directory('Cancelled intervention')->0) @> '{"id":3100,"past":true,"postingOpen":false,"announcementOpen":false}','Super Admin can find a cancelled event in read-only mode');
select pg_temp.expect(not (public.messaging_event_analytics(3100)->'event'->>'postingOpen')::boolean,'past event analytics correctly reports read-only');
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object('conversationId',:'intervention_announcements','body','Cannot send to past event','clientId',gen_random_uuid())),'read-only');
reset role;
select pg_temp.expect(exists(select 1 from messaging.audit where actor_id='00000000-0000-0000-0000-000000000004' and action='event_admin_access' and event_id=3100),'cross-organisation access is audited against the event');
set local role authenticated;
select pg_temp.login(9,'aal1');
select pg_temp.expect(jsonb_array_length(public.messaging_api('open_event','{"eventId":3100}'))=2,'event owner keeps read access');
select pg_temp.reject(format('select public.messaging_api(''send'',%L)',jsonb_build_object('conversationId',:'intervention_announcements','body','Cannot bypass closure','clientId',gen_random_uuid())),'read-only');
select pg_temp.login(10,'aal2');
select pg_temp.reject($q$select public.messaging_api('open_event','{"eventId":3100}')$q$,'Register');
select pg_temp.login(4,'aal2');
select pg_temp.expect((public.messaging_event_directory('Expired retention')->0) @> '{"id":3101,"past":true,"postingOpen":false,"announcementOpen":true}','event age does not prevent a new announcement');
select pg_temp.reject(format('select public.messaging_api(''read'',%L)',jsonb_build_object('conversationId',:'dm')),'unavailable');
reset role;
update public.admin_sidebar_permissions set role='admin' where email='staff@test.test';
set local role authenticated;
select pg_temp.login(4,'aal2');
select set_config('request.jwt.claims',(current_setting('request.jwt.claims')::jsonb||'{"user_metadata":{"role":"super_admin"}}')::text,true);
select pg_temp.reject($q$select public.messaging_api('open_event','{"eventId":3100}')$q$,'Register');
reset role;
update public.admin_sidebar_permissions set role='super_admin' where email='staff@test.test';
rollback to savepoint super_admin_event_access;
release savepoint super_admin_event_access;
