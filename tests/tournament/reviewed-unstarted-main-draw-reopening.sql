-- Fork the real paid organiser rehearsal before play. Restore its original draw
-- and payment state before the ordinary group-to-knockout path continues.
\if :{?unstarted_draw_reopening_migration}
\else
\set unstarted_draw_reopening_migration supabase/migrations/20261210105229_reviewed_unstarted_main_draw_reopening.sql
\endif
reset role;
\i :unstarted_draw_reopening_migration

do $$ begin
  assert current_database()='fourm_prod_finish_fixture';
  assert has_function_privilege('authenticated','public.tm_review_unstarted_draw_reopening(bigint,uuid,uuid)','execute');
  assert has_function_privilege('authenticated','public.tm_reopen_unstarted_draw(bigint,uuid,uuid,text,text)','execute');
  assert not has_function_privilege('anon','public.tm_review_unstarted_draw_reopening(bigint,uuid,uuid)','execute');
  assert not has_function_privilege('anon','public.tm_reopen_unstarted_draw(bigint,uuid,uuid,text,text)','execute');
end $$;

savepoint unstarted_draw_reopening;
insert into public.tournament_access(event_id,user_id,capabilities)
values (940051,test_fixture.actor(5),array['corrections']);

-- This independent division already has a released court reservation and a
-- later private move in progress. Neither belongs to the reopened draw.
insert into public.tournament_divisions(id,event_id,name,format,gender,license_required,sort_order)
values(test_fixture.draw_object(260),940051,'Fictional social doubles','doubles','men',false,2);
insert into public.draws(id,event_id,division_id,draw_kind,format,status,published_at)
values (test_fixture.draw_object(22500),940051,test_fixture.draw_object(260),'main','knockout','published',now());
insert into public.players(id,name,email,approved)
select n,'Social player '||n,'unstarted-side-'||n||'@example.invalid',true
from generate_series(4201,4204) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_one_name,player_two_id,player_two_name)
select test_fixture.draw_object(22500+team),test_fixture.draw_object(22500),'Social pair '||team,
  4200+2*team-1,'Social player '||(4200+2*team-1),4200+2*team,'Social player '||(4200+2*team)
from generate_series(1,2) team;
insert into public.draw_matches(id,draw_id,stage,round_number,bracket_position,round_code,round_label,
  entry_one_id,entry_two_id,status,court_name,scheduled_start,scheduled_end)
values(test_fixture.draw_object(22601),test_fixture.draw_object(22500),'knockout',1,1,'r1','Final',
  test_fixture.draw_object(22501),test_fixture.draw_object(22502),'scheduled','Court 2',
  (current_date+time '14:00') at time zone 'Africa/Johannesburg',
  (current_date+time '14:45') at time zone 'Africa/Johannesburg');

create function pg_temp.unstarted_fixture_slot(p_court text,p_start time,p_end time) returns jsonb
language sql stable as $$
  select jsonb_build_object('court_name',p_court,'pinned',true,
    'scheduled_start',current_date::text||'T'||p_start::text||'+02:00',
    'scheduled_end',current_date::text||'T'||p_end::text||'+02:00')
$$;
update public.tournament_schedules s
set revision=revision+1,status='draft',source_fingerprint=public.tm_source_fingerprint(940051),
  published_assignments=published_assignments||jsonb_build_object(test_fixture.draw_object(22601),
    pg_temp.unstarted_fixture_slot('Court 2','14:00','14:45')),
  assignments=assignments||jsonb_build_object(test_fixture.draw_object(22601),
    pg_temp.unstarted_fixture_slot('Court 2','15:00','15:45')),
  fixtures=fixtures||jsonb_build_array(jsonb_build_object('id',test_fixture.draw_object(22601),'draw_id',test_fixture.draw_object(22500)))
where s.event_id=940051;

create temp table unstarted_draw_receipts(label text primary key,payload jsonb not null);
grant select,insert on unstarted_draw_receipts to authenticated;
insert into unstarted_draw_receipts values
 ('original-release',(select to_jsonb(s) from public.tournament_schedules s where s.event_id=940051)),
 ('other-match',(select to_jsonb(m) from public.draw_matches m where m.id=test_fixture.draw_object(22601))),
 ('payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.event_id=940051)),
 ('registrations',(select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r where r.event_id=940051));

create function pg_temp.unstarted_fixture_draw() returns uuid language sql stable as $$
  select d.id from public.draws d where d.event_id=940051 and d.division_id=test_fixture.draw_object(251) and d.draw_kind='main'
$$;
create function pg_temp.unstarted_fixture_review(p_organisation uuid default test_fixture.draw_object(101))
returns jsonb language sql as $$
  select public.tm_review_unstarted_draw_reopening(940051,pg_temp.unstarted_fixture_draw(),p_organisation)
$$;
create function pg_temp.unstarted_fixture_confirm(p_organisation uuid default test_fixture.draw_object(101))
returns jsonb language sql as $$
  select public.tm_reopen_unstarted_draw(940051,pg_temp.unstarted_fixture_draw(),p_organisation,
    payload->>'reviewToken','Fictional published draw used an incorrect opening configuration')
  from unstarted_draw_receipts where label='review'
$$;
create function pg_temp.unstarted_fixture_publish() returns jsonb language sql as $$
  select public.tm_host_draw_preparation(test_fixture.draw_object(101),940051,'publish_draw',jsonb_build_object(
    'p_draw',draw->>'id','p_expected',draw->>'updated_at','p_draw_token',draw->>'_review_token'))
  from jsonb_array_elements(public.tm_host_draw_preparation(test_fixture.draw_object(101),940051,'snapshot')->'draws') draw
  where draw->>'id'=pg_temp.unstarted_fixture_draw()::text
$$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
insert into unstarted_draw_receipts values ('review',pg_temp.unstarted_fixture_review());
do $$ begin
  assert (select payload @> jsonb_build_object('eventId','940051','drawId',pg_temp.unstarted_fixture_draw()::text,
    'matchCount',2,'bookingCount',5,'publishedBookingCount',5) and nullif(payload->>'reviewToken','') is not null
    from unstarted_draw_receipts where label='review');
end $$;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_review()','42501');
select test_fixture.expect_state('select pg_temp.unstarted_fixture_confirm()','42501');
select test_fixture.claims(10,10) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_review(null)','42501');
select test_fixture.claims(1,9) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_review()','42501');
select test_fixture.claims(5,5) as claims \gset
do $$ begin assert nullif(pg_temp.unstarted_fixture_review(null)->>'reviewToken','') is not null; end $$;

savepoint unstarted_reject_started;
select test_fixture.claims(10,10) as claims \gset
select test_fixture.composed_score(test_fixture.draw_object(10201),'scorer',true);
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_review()','40001');
rollback to savepoint unstarted_reject_started;

reset role;
savepoint unstarted_reject_linked;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
values(test_fixture.draw_object(22510),940051,test_fixture.draw_object(251),'silver','knockout','published',
  jsonb_build_object('parent_draw_id',pg_temp.unstarted_fixture_draw()));
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_confirm()','40001');
rollback to savepoint unstarted_reject_linked;

savepoint unstarted_reject_match_setup;
update public.draw_matches set notes='Fictional accessibility court note'
where id=test_fixture.draw_object(10201);
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_confirm()','40001');
rollback to savepoint unstarted_reject_match_setup;

savepoint unstarted_reject_stale;
update public.tournament_schedules s set revision=revision+1 where s.event_id=940051;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_confirm()','40001');
rollback to savepoint unstarted_reject_stale;

savepoint unstarted_reject_preparation_change;
update public.tournament_confirmations set revision=revision+1
where event_id=940051 and division_id=test_fixture.draw_object(251);
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_confirm()','40001');
rollback to savepoint unstarted_reject_preparation_change;

savepoint unstarted_platform_operator;
set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
do $$ declare review jsonb:=pg_temp.unstarted_fixture_review(null); begin
  assert public.tm_reopen_unstarted_draw(940051,pg_temp.unstarted_fixture_draw(),null,
    review->>'reviewToken','Fictional platform correction rehearsal')->>'reopened'='true';
end $$;
rollback to savepoint unstarted_platform_operator;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ declare receipt jsonb:=pg_temp.unstarted_fixture_confirm(); begin
  assert receipt @> jsonb_build_object('eventId','940051','drawId',pg_temp.unstarted_fixture_draw()::text,'reopened',true), receipt::text;
end $$;
reset role;
do $$ declare
  exact_draw uuid:=pg_temp.unstarted_fixture_draw();
  side_draw uuid:=test_fixture.draw_object(22500);
  side_match text:=test_fixture.draw_object(22601)::text;
  previous jsonb:=(select payload from unstarted_draw_receipts where label='original-release');
begin
  assert (select d.status='draft' and d.published_at is null from public.draws d where d.id=exact_draw);
  assert (select count(*)=2 and bool_and(status='pending' and scheduled_start is null
    and scheduled_end is null and court_name is null)
    from public.draw_matches where draw_id=exact_draw);
  assert (select c.revision=4 and c.players_confirmed_at is not null and c.format_confirmed_at is not null
    and c.seeds_confirmed_at is not null and c.configuration->>'format'='group_knockout'
    from public.tournament_confirmations c where c.event_id=940051 and c.division_id=test_fixture.draw_object(251));
  assert (select to_jsonb(m)=r.payload from public.draw_matches m cross join unstarted_draw_receipts r
    where r.label='other-match' and m.id::text=side_match);
  assert (select s.status='draft' and s.revision>(previous->>'revision')::integer
    and s.published_revision=(previous->>'published_revision')::integer
    and s.assignments=jsonb_build_object(side_match,previous->'assignments'->side_match)
    and s.published_assignments=jsonb_build_object(side_match,previous->'published_assignments'->side_match)
    and s.fixtures=jsonb_build_array(jsonb_build_object('id',side_match,'draw_id',side_draw))
    from public.tournament_schedules s where s.event_id=940051);
end $$;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
  assert (select count(*)=1 and bool_and(division_id='83000000-0000-4000-8000-000000000260'::uuid) from public.draws where event_id=940051);
end $$;
reset role;


-- A generated bye is bracket structure. It survives reopening when no
-- timetable has been saved, with no schedule row created as a side effect.
savepoint unstarted_no_timetable_bye;
delete from public.tournament_schedules where event_id=940051;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $bye_reopening$
declare
  org uuid:=test_fixture.draw_object(101);
  reopening_division uuid:=test_fixture.draw_object(251);
  exact_draw uuid:=pg_temp.unstarted_fixture_draw();
  preparation jsonb:=public.tm_host_draw_preparation(org,940051,'snapshot');
  confirmation jsonb:=(select value from jsonb_array_elements(preparation->'confirmations') where value->>'division_id'=reopening_division::text);
  revision integer:=(confirmation->>'revision')::integer;
  token text:=(select value->>'_review_token' from jsonb_array_elements(preparation->'draws') where value->>'id'=exact_draw::text);
  config jsonb:='{"format":"knockout","ranking_source":"active","sets_to_win":2,"seeded_team_count":3,"plate_mode":"none"}';
  bye_match uuid:=test_fixture.draw_object(23001);
  semifinal uuid:=test_fixture.draw_object(23002);
  final_match uuid:=test_fixture.draw_object(23003);
  first_team uuid:=test_fixture.draw_object(22901);
  second_team uuid:=test_fixture.draw_object(22902);
  third_team uuid:=test_fixture.draw_object(22903);
  excludes jsonb;
  draft jsonb;
  review jsonb;
begin
  select jsonb_agg(r.id) into excludes from public.event_registrations r
  join public.event_registrations absent on absent.id=test_fixture.composed_paid_entry(4)
  where r.event_id=940051 and r.division_id=reopening_division and r.email in (absent.email,absent.partner_email);
  assert jsonb_array_length(excludes)=2;
  perform public.tm_host_draw_preparation(org,940051,'confirm',jsonb_build_object(
    'p_kind','players','p_division',reopening_division,'p_expected',revision,'p_payload',jsonb_build_object('excluded',excludes)));
  perform public.tm_host_draw_preparation(org,940051,'confirm',jsonb_build_object('p_kind','format_and_seeds',
    'p_division',reopening_division,'p_expected',revision+1,'p_payload',jsonb_build_object('configuration',config,
      'seeds',(select jsonb_agg(test_fixture.composed_paid_entry(n) order by n) from generate_series(1,3) n))));
  draft:=jsonb_build_object('format','knockout','groups','[]'::jsonb,
    'entries',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(22900+n),
      'source_registration_id',test_fixture.composed_paid_entry(n)) order by n) from generate_series(1,3) n),
    'matches',jsonb_build_array(
      jsonb_build_object('id',bye_match,'stage','knockout','round_number',1,'bracket_position',1,
        'round_code','r2','round_label','Semifinals','entry_one_id',first_team,'result_type','walkover',
        'winner_entry_id',first_team,'winner_to_match_id',final_match,'winner_to_slot',1),
      jsonb_build_object('id',semifinal,'stage','knockout','round_number',1,'bracket_position',2,
        'round_code','r2','round_label','Semifinals','entry_one_id',second_team,'entry_two_id',third_team,
        'winner_to_match_id',final_match,'winner_to_slot',2),
      jsonb_build_object('id',final_match,'stage','knockout','round_number',2,'bracket_position',1,
        'round_code','r1','round_label','Final','entry_one_id',first_team)));
  assert public.tm_host_draw_preparation(org,940051,'save_draw',jsonb_build_object('p_division',reopening_division,
    'p_expected',revision+3,'p_draw_token',token,'p_draw',draft))->>'drawId'=exact_draw::text;
  assert pg_temp.unstarted_fixture_publish()->>'drawId'=exact_draw::text;
  review:=pg_temp.unstarted_fixture_review();
  assert review @> '{"matchCount":3,"bookingCount":0,"publishedBookingCount":0}'::jsonb,review::text;
  assert public.tm_reopen_unstarted_draw(940051,exact_draw,org,review->>'reviewToken',
    'Correct a fictional opening position before any play')->>'reopened'='true';
  assert (select status='walkover' and winner_entry_id=first_team and updated_at is not null
    from public.draw_matches where id=bye_match);
end
$bye_reopening$;
reset role;
do $$ begin
  assert not exists(select 1 from public.tournament_schedules where event_id=940051);
end $$;
rollback to savepoint unstarted_no_timetable_bye;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.unstarted_fixture_publish()','40001');
do $fresh_draw$
declare
  org uuid:=test_fixture.draw_object(101);
  division uuid:=test_fixture.draw_object(251);
  corrected uuid:=pg_temp.unstarted_fixture_draw();
  preparation jsonb:=public.tm_host_draw_preparation(org,940051,'snapshot');
  confirmation jsonb:=(select value from jsonb_array_elements(preparation->'confirmations') where value->>'division_id'=division::text);
  revision integer:=(confirmation->>'revision')::integer;
  token text:=(select value->>'_review_token' from jsonb_array_elements(preparation->'draws') where value->>'id'=corrected::text);
  config jsonb:='{"format":"knockout","ranking_source":"active","sets_to_win":2,"seeded_team_count":4,"plate_mode":"none"}';
  draft jsonb;
begin
  perform public.tm_host_draw_preparation(org,940051,'confirm',jsonb_build_object('p_kind','format_and_seeds',
    'p_division',division,'p_expected',revision,'p_payload',jsonb_build_object('configuration',config,
      'seeds',(select jsonb_agg(test_fixture.composed_paid_entry(n) order by n desc) from generate_series(1,4) n))));
  select jsonb_build_object('format','knockout','groups','[]'::jsonb,
    'entries',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(22700+n),
      'source_registration_id',test_fixture.composed_paid_entry(n)) order by n) from generate_series(1,4) n),
    'matches',jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',test_fixture.draw_object(22800+n),
      'stage','knockout','round_number',round_number,'bracket_position',position,
      'round_code',round_code,'round_label',round_label,
      'entry_one_id',test_fixture.draw_object(team_a),'entry_two_id',test_fixture.draw_object(team_b),
      'winner_to_match_id',case when round_number=1 then test_fixture.draw_object(22803) end,
      'winner_to_slot',case when round_number=1 then position end)) order by n))
  into draft from (values (1,1,1,'r2','Semifinals',22704,22701),
    (2,1,2,'r2','Semifinals',22703,22702),(3,2,1,'r1','Final',null,null))
    matches(n,round_number,position,round_code,round_label,team_a,team_b);
  assert public.tm_host_draw_preparation(org,940051,'save_draw',jsonb_build_object(
    'p_division',division,'p_expected',revision+2,'p_draw_token',token,'p_draw',draft))->>'drawId'=corrected::text;
  assert pg_temp.unstarted_fixture_publish()->>'drawId'=corrected::text;
end
$fresh_draw$;

-- Keep the other division's saved private pin while planning the corrected
-- semifinals and final against the same shared courts.
do $fresh_schedule$
declare
  snapshot jsonb:=test_fixture.composed_schedule('snapshot');
  corrected uuid:=pg_temp.unstarted_fixture_draw();
  side_match uuid:=test_fixture.draw_object(22601);
  side_draw uuid:=test_fixture.draw_object(22500);
  assignments jsonb;
  fixture_keys jsonb;
  receipt jsonb;
begin
  assignments:=jsonb_build_object(
    test_fixture.draw_object(22801),pg_temp.unstarted_fixture_slot('Court 1','10:00','10:45'),
    test_fixture.draw_object(22802),pg_temp.unstarted_fixture_slot('Court 2','10:00','10:45'),
    test_fixture.draw_object(22803),pg_temp.unstarted_fixture_slot('Court 1','11:15','12:00'),
    side_match,snapshot->'schedule'->'assignments'->(side_match::text));
  select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(22800+n),'draw_id',corrected))
    || jsonb_build_array(jsonb_build_object('id',side_match,'draw_id',side_draw))
  into fixture_keys from generate_series(1,3) n;
  receipt:=test_fixture.composed_schedule('save_schedule',jsonb_build_object(
    'p_expected',snapshot->'schedule'->'revision','p_source',snapshot->>'sourceFingerprint',
    'p_settings',snapshot->'schedule'->'settings','p_assignments',assignments,'p_fixtures',fixture_keys));
  assert receipt->>'status'='draft',receipt::text;
  receipt:=test_fixture.composed_schedule('publish_schedule',jsonb_build_object(
    'p_expected',receipt->'revision','p_source',test_fixture.composed_schedule('snapshot')->>'sourceFingerprint'));
  assert receipt->>'status'='published',receipt::text;
end
$fresh_schedule$;

select test_fixture.claims(10,10) as claims \gset
do $$ begin
  assert test_fixture.composed_score(test_fixture.draw_object(22801),'scorer',true)->>'status'='in_progress';
  assert test_fixture.composed_score(test_fixture.draw_object(22801),'scorer')->>'status'='completed';
end $$;
select test_fixture.claims(1,1) as claims \gset
do $finish_corrected_draw$
declare
  org uuid:=test_fixture.draw_object(101);
  division uuid;
  review jsonb;
  receipt jsonb;
begin
  assert test_fixture.composed_score(test_fixture.draw_object(22802),'host')->>'status'='completed';
  receipt:=test_fixture.composed_score(test_fixture.draw_object(22803),'host');
  assert receipt->>'winner_entry_id'=test_fixture.draw_object(22704)::text,receipt::text;
  assert test_fixture.composed_score(test_fixture.draw_object(22601),'host')->>'status'='completed';
  for division in select test_fixture.draw_object(n) from unnest(array[251,260]) n loop
    review:=public.tm_host_division_finalisation(org,940051,division);
    assert public.tm_host_division_finalisation(org,940051,division,review->>'fingerprint')=review;
  end loop;
  review:=public.tm_review_tournament_finish(940051,org);
  assert review->>'state'='ready',review::text;
  assert public.tm_finish_reviewed_tournament(940051,org,review->>'reviewToken')->>'state'='finished';
end
$finish_corrected_draw$;

select test_fixture.claims(6,6) as claims \gset
do $$ declare
  division uuid:=test_fixture.draw_object(251);
  corrected uuid:=pg_temp.unstarted_fixture_draw();
  review jsonb:=public.review_admin_native_ranking_awards(940051,division,corrected);
begin
  assert review->>'state'='ready',review::text;
  assert public.confirm_admin_native_ranking_awards(940051,division,corrected,(review->>'reviewToken')::uuid)
    ->>'awardCount'='8';
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ declare sheet jsonb:=public.get_event_points_sheet(940051); begin
  assert jsonb_array_length(sheet->'divisions')=1 and jsonb_array_length(sheet#>'{divisions,0,rows}')=8;
  assert (select array_agg(r#>>'{players,0}' order by r#>>'{players,0}')
    from jsonb_array_elements(sheet#>'{divisions,0,rows}') r where (r->>'points')::numeric=1000)
    = array['Combined player 3007','Combined player 3008'],sheet::text;
end $$;
reset role;
do $$ begin
  assert (select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.event_id=940051)
    = (select payload from unstarted_draw_receipts where label='payments');
  assert (select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r where r.event_id=940051)
    = (select payload from unstarted_draw_receipts where label='registrations');
end $$;
rollback to savepoint unstarted_draw_reopening;
release savepoint unstarted_draw_reopening;
set local role authenticated;
\echo Reviewed unstarted draw reopened, corrected, republished, scored and awarded signed-out points without altering paid entries.
