-- Reuse the two groups and seven knockout results from quick-match-day.
-- Both a previously completed draw and a freshly scored one can be reviewed.
savepoint quick_results;
-- A verified pair lets us check delivery timing without any external services.
select test_fixture.claims(6,6) as claims \gset
insert into public.players(id,name,email,approved)
  values (948141,'Fixture A','quick-a@example.invalid',true),(948142,'Fixture B','quick-b@example.invalid',true);
insert into auth.users(id,email,email_confirmed_at)
  select gen_random_uuid(),email,now() from public.players where id in (948141,948142);
insert into public.event_registrations(event_id,division_id,division,full_name,email,partner_name,partner_email,status,payment_status)
  values(948140,test_fixture.draw_object(1110),'Doubles','Fixture A','quick-a@example.invalid','Fixture B','quick-b@example.invalid','registered','paid');
update public.draw_entries set player_one_id=948141,player_two_id=948142 where id=test_fixture.draw_object(1211);
select test_fixture.claims(1,1) as claims \gset
savepoint existing_completed_draw;
do $$
declare
  org uuid:=test_fixture.draw_object(101);
  division uuid:=test_fixture.draw_object(1110);
  draw uuid:=test_fixture.draw_object(1111);
  completed timestamptz;
  proof jsonb;
begin
  update public.calendar set start_date=current_date,end_date=current_date where id=948140;
  select completed_at into strict completed from public.draws where id=draw and status='completed';
  assert completed is not null;
  proof:=public.tm_host_division_finalisation(org,948140,division);
  perform public.tm_host_division_finalisation(org,948140,division,proof->>'fingerprint');
  assert public.tm_review_tournament_finish(948140,org)->>'state'='ready';
  assert (select status='completed' and completed_at=completed from public.draws where id=draw);
  assert not exists(select from private.tournament_finishes where event_id=948140);
  assert not exists(select from private.tournament_result_emails where event_id=948140);
end $$;
rollback to existing_completed_draw;

do $$
declare
  org uuid:=test_fixture.draw_object(101);
  division uuid:=test_fixture.draw_object(1110);
  draw uuid:=test_fixture.draw_object(1111);
  proof jsonb;
  finish jsonb;
  event public.calendar;
  scores jsonb;
begin
  assert not has_function_privilege('authenticated','private.tm_confirmation_scope(bigint,uuid)','execute');
  assert not has_function_privilege('anon','private.tm_confirmation_event(public.calendar)','execute');
  assert not has_function_privilege('service_role','private.tm_confirmation_lock(bigint,uuid)','execute');
  select * into strict event from public.calendar where id=948140;
  assert event.is_quick_event and private.tm_confirmation_event(event);
  assert not private.tm_finish_public_tournament(event);
  assert not private.tm_confirmation_event(jsonb_populate_record(event,'{"is_manual":false}'));
  assert not private.tm_confirmation_event(jsonb_populate_record(event,'{"is_league":true}'));
  assert not private.tm_confirmation_event(jsonb_populate_record(event,'{"is_weekly":true}'));
  assert not private.tm_confirmation_event(jsonb_populate_record(event,'{"registration_access":"private"}'));
  assert not private.tm_confirmation_event(jsonb_populate_record(event,'{"sanction_status":"pending"}'));
  assert not private.tm_confirmation_event(jsonb_populate_record(event,'{"is_visible":false}'));
  assert not private.tm_confirmation_event(jsonb_populate_record(event,'{"event_status":"cancelled"}'));
  assert public.tm_review_tournament_finish(948140,org)->>'state'='before-end-date';
  update public.calendar set start_date=current_date,end_date=current_date where id=948140;
  assert public.tm_review_tournament_finish(948140,org)->>'state'='needs-finalisation';
  proof:=public.tm_host_division_finalisation(org,948140,division);
  assert length(proof->>'fingerprint')=32;
  for actor in 1..3 loop
    perform test_fixture.claims(actor,case when actor=1 then 9 else actor end);
    perform test_fixture.expect_state('select public.tm_review_tournament_finish(948140,test_fixture.draw_object(101))','42501');
    perform test_fixture.expect_state('select public.tm_host_division_finalisation(test_fixture.draw_object(101),948140,test_fixture.draw_object(1110))','42501');
  end loop;
  perform test_fixture.claims(4,4);
  perform test_fixture.expect_state('select public.tm_review_division_finalisation(948140,test_fixture.draw_object(1110))','42501');
  perform test_fixture.claims(6,6);
  assert public.tm_snapshot(948140)->'tournamentFinish'='{"finishedAt":null}'::jsonb;
  perform test_fixture.expect_state('select private.tm_finish_event_scope(948140,null)','42501');
  update public.draws set status='published',completed_at=null where id=draw;
  update public.draw_matches set status='in_progress' where id=test_fixture.draw_object(1307);
  perform test_fixture.expect_state('select public.tm_review_division_finalisation(948140,test_fixture.draw_object(1110))','P0001');
  update public.draw_matches set status='completed' where id=test_fixture.draw_object(1307);
  proof:=public.tm_review_division_finalisation(948140,division);
  update public.draw_matches set updated_at=clock_timestamp() where id=test_fixture.draw_object(1307);
  perform test_fixture.expect_state(format('select public.tm_finalise_reviewed_division(948140,%L,%L)',division,proof->>'fingerprint'),'40001');
  select jsonb_agg(jsonb_build_array(to_jsonb(m),to_jsonb(s)) order by m.id) into scores
    from public.draw_matches m join public.draw_match_sets s on s.match_id=m.id where m.draw_id=draw;
  assert jsonb_array_length(scores)=19;
  proof:=public.tm_review_division_finalisation(948140,division);
  perform public.tm_finalise_reviewed_division(948140,division,proof->>'fingerprint');
  assert (select status='completed' and completed_at is not null from public.draws where id=draw);
  assert not exists(select from private.tournament_finishes where event_id=948140);
  assert not exists(select from private.tournament_result_emails where event_id=948140);
  assert not exists(select from public.tournament_notification_jobs where event_id=948140 and type='tournament_finished');
  finish:=public.tm_review_tournament_finish(948140,null);
  assert finish->>'state'='ready';
  perform test_fixture.claims(1,1);
  perform test_fixture.expect_state(format('select public.tm_finish_reviewed_tournament(948140,%L,%L)',org,finish->>'reviewToken'),'40001');
  finish:=public.tm_review_tournament_finish(948140,org);
  perform public.tm_finish_reviewed_tournament(948140,org,finish->>'reviewToken');
  perform public.tm_finish_reviewed_tournament(948140,org,finish->>'reviewToken');
  assert public.tm_review_tournament_finish(948140,org)->>'state'='finished';
  assert (select count(*)=2 from private.tournament_result_emails where event_id=948140);
  assert (select count(*)=2 and count(distinct email)=2 from public.tournament_notification_jobs
    where event_id=948140 and type='tournament_finished');
  assert public.tm_rankings_handoff_status(948140,org)->>'eventId'='948140';
  assert private.tournament_result_summary(948140)->>'matches'='19';
  perform test_fixture.claims(6,6);
  assert public.tm_snapshot(948140)#>>'{tournamentFinish,finishedAt}' is not null;
  assert not exists(select from public.player_ranking_points where event_id=948140);
  assert scores=(select jsonb_agg(jsonb_build_array(to_jsonb(m),to_jsonb(s)) order by m.id)
    from public.draw_matches m join public.draw_match_sets s on s.match_id=m.id where m.draw_id=draw);
end $$;
rollback to quick_results;
\echo Quick Event review, permissions, stale results, finalisation and tournament finish passed.
