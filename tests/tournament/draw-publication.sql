-- Synthetic entries and the real mobile queue functions, inside live-admin-order's rollback.
\i :draw_worker
-- Production stores the venue address on calendar, in scope alongside the signed-in email.
alter table public.calendar add column if not exists address text;
\ir ../../supabase/migrations/20261217070700_draw_publication_and_player_fixtures.sql
\ir ../../supabase/migrations/20261217074600_quick_event_draw_publication.sql
\ir ../../supabase/migrations/20261217114640_fix_home_draw_fixture_email.sql
select set_config('request.jwt.claims','{}',true) as claims \gset
-- Exercise both host and platform access to a real generated rotation.
create function test_fixture.check_published_rotation(e bigint, draw_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  assert (select count(*)=4 and count(distinct email)=4 and bool_and(starts_at>now() and court is not null
    and partner is not null and opponents is not null) from private.draw_player_fixtures(draw_id)),
    'Rotation needs both actual sides, a court and the published start';
  perform private.plan_draw_player_alerts();
  assert not exists(select from public.tournament_notification_jobs j where j.event_id=e and j.topic like 'draw-player:%'),
    'Silent publication must not alert players';
end $$;
\ir live-organiser-rotations.sql
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_quick_event)
values (947810,'Draw test',current_date,current_date+3,'Court club','draw-test',true,test_fixture.draw_object(101),:quick_draw);
insert into public.tournament_divisions(id,event_id,name,format) values (test_fixture.draw_object(721),947810,'Open','doubles');
insert into public.admin_sidebar_permissions(email,role,module_permissions)
values ('operator-3@example.invalid','custom','{"event-mgmt":{"allowedEvents":[947810]}}');
insert into public.players(id,name,email,notification_prefs)
select i+500,'Player '||i,'operator-'||i||'@example.invalid',
  case when i=4 then '{"draws_ready":false}'::jsonb else '{}'::jsonb end from generate_series(1,4) i;
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status)
select test_fixture.draw_object(750+i),947810,test_fixture.draw_object(721),'Open','Player '||i,'operator-'||i||'@example.invalid',
  'Player '||(i+1),'operator-'||(i+1)||'@example.invalid','paid' from generate_series(1,3,2) i;
insert into public.tournament_confirmations(division_id,event_id,revision,players_confirmed_at,format_confirmed_at,seeds_confirmed_at,players_fingerprint)
values (test_fixture.draw_object(721),947810,3,now(),now(),now(),public.tm_player_fingerprint(test_fixture.draw_object(721)));
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
values(test_fixture.draw_object(741),947810,test_fixture.draw_object(721),'main','knockout','draft','{"preparation_revision":3}');
insert into public.draw_entries(id,draw_id,source_registration_id,team_name,player_one_name,player_two_name,player_one_id,player_two_id)
select test_fixture.draw_object(760+i),test_fixture.draw_object(741),test_fixture.draw_object(750+i),
  'Team '||i,'Player '||i,'Player '||(i+1),500+i,501+i from generate_series(1,3,2) i;
insert into public.draw_matches(id,draw_id,round_code,round_label,round_number,bracket_position,stage,status,entry_one_id,entry_two_id)
values(test_fixture.draw_object(771),test_fixture.draw_object(741),'final','Final',1,1,'knockout','pending',
  test_fixture.draw_object(761),test_fixture.draw_object(763));
insert into public.tournament_schedules(event_id,source_fingerprint,assignments)
values(947810,'test',jsonb_build_object(test_fixture.draw_object(771)::text,
  jsonb_build_object('court_name','Court 8','scheduled_start',current_date+1+time '10:00','scheduled_end',current_date+1+time '11:00')));

\if :quick_draw
do $$ declare event public.calendar;
begin
  select * into strict event from public.calendar where id=947810;
  assert event.is_quick_event and private.tm_public_draw_event(event);
  assert not private.tm_finish_public_tournament(event), 'No Quick Event ranking handover';
  assert not has_function_privilege('authenticated','private.tm_assigned_draw_publisher(bigint,boolean)','execute');
  assert not has_function_privilege('anon','private.tm_public_draw_event(public.calendar)','execute');
  assert not private.tm_public_draw_event(jsonb_populate_record(event,'{"registration_access":"private"}'));
  assert not private.tm_public_draw_event(jsonb_populate_record(event,'{"sanction_status":"pending"}'));
  assert not private.tm_public_draw_event(jsonb_populate_record(event,'{"is_visible":false}'));
  assert not private.tm_public_draw_event(jsonb_populate_record(event,'{"is_league":true}'));
  assert not private.tm_public_draw_event(jsonb_populate_record(event,'{"is_weekly":true}'));
  assert not private.tm_public_draw_event(jsonb_populate_record(event,'{"event_status":"completed"}'));
  perform test_fixture.claims(3,3);
  assert private.tm_assigned_draw_publisher(947810,false);
  assert not private.tm_assigned_draw_score_allowed(947810), 'Score permissions must be unchanged';
end $$;
\endif
set local role authenticated;
select test_fixture.claims(7,7) as claims \gset
select test_fixture.expect_state('select public.tm_draw_publication(947810,null)','42501');
select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state('select public.tm_draw_publication(940031,null)','42501');
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select public.tm_draw_publication(947810,test_fixture.draw_object(102))','42501');
do $$ begin
  assert public.get_my_draw_fixtures()='[]';
  assert public.tm_draw_publication(947810,test_fixture.draw_object(101))#>>'{draws,0,status}'='draft';
  assert public.tm_draw_publication(947810,test_fixture.draw_object(101))->>'available'='true';
  assert not has_function_privilege('anon','public.get_my_draw_fixtures()','EXECUTE');
  assert not has_table_privilege('authenticated','private.draw_player_alerts','SELECT');
end $$;
select test_fixture.claims(3,3) as claims \gset
\if :quick_draw
\ir private-scheduling.sql
\endif
do $$ declare review jsonb:=public.tm_draw_publication(947810,null); saved jsonb;
begin
  assert review#>>'{draws,0,pairings,0,one}'='Team 1';
  assert review::text not like '%@%';
  saved:=public.tm_draw_publication(947810,null,test_fixture.draw_object(741),review#>>'{draws,0,review}',true);
  assert saved#>>'{draws,0,status}'='published' and saved#>>'{draws,0,notify}'='true';
  begin
    perform public.tm_draw_publication(947810,null,test_fixture.draw_object(741),review#>>'{draws,0,review}',false);
    raise exception 'Stale publication accepted';
  exception when serialization_failure then null; end;
  assert public.get_my_draw_fixtures()#>>'{0,opponents}'='Player 1 & Player 2';
  assert public.get_my_draw_fixtures()#>>'{0,startsAt}' is null;
end $$;
reset role;
select public.refresh_tournament_notifications();
do $$ begin
  assert not exists(select from public.push_outbox where type='draws_ready');
end $$;
update public.tournament_schedules set published_assignments=assignments,status='published',published_revision=revision
where event_id=947810;
select public.refresh_tournament_notifications();
select public.refresh_tournament_notifications();
select test_fixture.claims(2,2) as claims \gset
do $$ declare f jsonb:=public.get_my_draw_fixtures(); message public.push_outbox;
begin
  assert jsonb_array_length(f)=1 and f#>>'{0,partner}'='Player 1' and f#>>'{0,court}'='Court 8';
  assert (select count(*)=4 from public.push_outbox where type='draws_ready');
  assert (select count(*)=1 from public.push_outbox where type='draws_ready' and status='skipped');
  assert not exists(select from public.tournament_notification_jobs where event_id=947810 and type='schedule_published');
  select * into strict message from public.push_outbox where email=auth.email() and type='draws_ready';
  assert message.body like '%10:00 SAST%Court 8%With Player 1 vs Player 3 & Player 4%';
  assert message.path like '%&match='||test_fixture.draw_object(771)||'%';
  assert not (public.push_delivery_context(message.id) ? 'skip');
end $$;
select test_fixture.claims(6,6) as claims \gset
do $$ declare review jsonb:=public.tm_draw_publication(947810,null);
begin
  assert public.get_my_draw_fixtures()='[]';
  perform public.tm_draw_publication(947810,null,test_fixture.draw_object(741),review#>>'{draws,0,review}',false);
  assert (select bool_and(public.push_delivery_context(id) ? 'skip') from public.push_outbox where type='draws_ready');
end $$;
select test_fixture.claims(1,1) as claims \gset
do $$ begin assert jsonb_array_length(public.get_my_draw_fixtures())=1; end $$;
update public.calendar set event_status='cancelled' where id=947810;
do $$ begin assert public.get_my_draw_fixtures()='[]'; end $$;
\echo Draw publication, private schedules, participant feeds and push delivery checks passed.
