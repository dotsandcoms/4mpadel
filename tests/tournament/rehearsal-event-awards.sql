-- Run from the repository root to load the synthetic Nationals and readiness reports.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_event_awards_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture', true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth','private'))
    or exists (select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_event_awards_test database';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
\set rehearsal_awards true
\ir rehearsal-nationals-roster.sql
alter table public.draw_matches add column is_featured boolean not null default false;
\ir ../../scripts/tournament-rehearsal/06-event-scheduling.sql
\ir ../../scripts/tournament-rehearsal/07-match-results.sql
\ir ../../scripts/tournament-rehearsal/08-group-qualification.sql
\ir rehearsal-nationals-schedule.sql
\ir rehearsal-nationals-results.sql

-- Already-installed ranking schema, documented points rules and public player projection.
alter table public.calendar add column sapa_status text,add column rankedin_id text,add column rankedin_url text,
  add column is_league boolean default false,add column is_quick_event boolean default false,
  add column is_weekly boolean default false,add column allow_payments boolean default false;
alter table public.tournament_divisions add column gender text,add column format text;
alter table public.event_registrations add column created_at timestamptz;
alter table public.players add column approved boolean not null default true,add column account_type text not null default 'player',
  add column rankedin_id text,add column visible boolean not null default true,add column gender text;
create view public.players_public as select id,name,approved,account_type from public.players where approved and visible;
grant select on public.players_public to anon,authenticated;
\ir ../../supabase/migrations/20260819_native_ranking_foundation.sql
\ir ../../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql

insert into auth.users(id,email) values (pg_temp.actor_id(5),'corrections@example.test'),(pg_temp.actor_id(6),'platform@example.test');
insert into auth.sessions values (pg_temp.session_id(6),pg_temp.actor_id(5),null),(pg_temp.session_id(7),pg_temp.actor_id(6),null),
  (pg_temp.session_id(8),pg_temp.actor_id(6),now()-interval '1 minute');
insert into public.tournament_access(event_id,user_id,capabilities) values (9981,pg_temp.actor_id(5),array['corrections']);

create function pg_temp.ranking_baseline() returns jsonb language sql stable as $$
  select jsonb_build_object('tiers',(select jsonb_agg(to_jsonb(t) order by t.id) from public.ranking_tiers t),
    'rules',(select jsonb_agg(to_jsonb(r) order by r.id) from public.ranking_points_table r),
    'awards',(select jsonb_agg(to_jsonb(p) order by p.id) from public.player_ranking_points p),
    'roster',(select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r))
$$;
create temporary table ranking_before as select pg_temp.ranking_baseline() as payload;

savepoint awards_without_attestation;
set local fourm.rehearsal_target='';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/09-native-seeding-and-awards.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to awards_without_attestation;
select pg_temp.expect_state(:'expected_failure','55000','Seeding and awards without staging attestation');

\ir ../../scripts/tournament-rehearsal/09-native-seeding-and-awards.sql
do $$ begin
  assert (select payload from ranking_before)=pg_temp.ranking_baseline(), '09 changed existing ranking rules or awards';
  assert not exists (select from private.native_sapa_main_ranking_editions);
  assert not has_table_privilege('authenticated','private.native_sapa_main_ranking_rows','select, insert, update, delete');
  assert not has_table_privilege('anon','private.admin_native_ranking_award_reviews','select, insert, update, delete');
end $$;

savepoint awards_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/09-native-seeding-and-awards.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to awards_overlap;
select pg_temp.expect_state(:'expected_failure','55000','Overlapping seeding and awards installation');

create temporary table award_reviews(label text primary key,payload jsonb not null);
grant select,insert,update on award_reviews to authenticated;
create function pg_temp.test_seed_rows(category text) returns jsonb language sql as $$
  with entrants as (
    select distinct (p->>'playerId')::bigint id,(p->>'points')::numeric points
    from nationals_scheduling_fixture cross join lateral jsonb_each(fixture->'seedReviews') seed
    cross join lateral jsonb_array_elements(seed.value->'entries') team
    cross join lateral jsonb_array_elements(team->'players') p where seed.value->>'category'=category
  ), ranked as (select id,points,row_number() over(order by points desc,id) rank from entrants)
  select jsonb_agg(jsonb_build_object('playerId',id::text,'points',points,'rank',rank) order by rank) from ranked
$$;
create function pg_temp.seed_edition_day() returns date language sql as $$
  select (fixture#>>'{event,start_date}')::date-1 from nationals_scheduling_fixture
$$;

set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select public.review_native_sapa_main_ranking_edition('men',pg_temp.seed_edition_day(),
  'Fictional seed edition',pg_temp.test_seed_rows('men'))$$,'42501');
select pg_temp.claims(6,'platform@example.test',8) as fixture_claims \gset
select pg_temp.schedule_error($$select public.review_native_sapa_main_ranking_edition('men',pg_temp.seed_edition_day(),
  'Fictional seed edition',pg_temp.test_seed_rows('men'))$$,'42501');
select pg_temp.claims(6,'platform@example.test',7) as fixture_claims \gset
do $$
declare
  category text;
  rows jsonb;
  review jsonb;
begin
  foreach category in array array['men','women'] loop
    rows:=pg_temp.test_seed_rows(category);
    review:=public.review_native_sapa_main_ranking_edition(category,pg_temp.seed_edition_day(),'Fictional seed edition',rows);
    assert review->>'reviewKey' is not null;
    perform public.publish_native_sapa_main_ranking_edition(category,pg_temp.seed_edition_day(),'Fictional seed edition',rows,review->>'reviewKey');
    assert public.get_public_native_sapa_main_ranking_edition(category,1)->>'revision'='1';
  end loop;
end $$;
reset role;

update public.calendar set sapa_status='Major' where id=9981;
update public.tournament_divisions v set gender=d.value->>'gender',format='doubles'
from nationals_scheduling_fixture,jsonb_array_elements(fixture->'divisions') d(value) where v.id=(d.value->>'id')::uuid;
select pg_temp.claims(6,'platform@example.test',7) as fixture_claims \gset
update public.tournament_divisions v set ranking_tier_id=t.id,ranking_category=1
from nationals_scheduling_fixture,public.ranking_tiers t where t.code='major' and v.id=(fixture#>>'{awardReference,divisionId}')::uuid;

set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
do $$
declare
  division jsonb;
  reference jsonb;
  division_id uuid;
  ranking_source text;
  review jsonb;
begin
  for division in select value from nationals_scheduling_fixture,jsonb_array_elements(fixture->'divisions') loop
    division_id:=(division->>'id')::uuid;
    select fixture->'seedReviews'->division_id::text into strict reference from nationals_scheduling_fixture;
    ranking_source:='fourm:sapa-main:'||(reference->>'category');
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101),9981,'confirm',jsonb_build_object(
      'p_division',division_id,'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
    review:=public.tm_review_native_sapa_seeding(9981,division_id,ranking_source,1,pg_temp.actor_id(101));
    assert review->>'editionRevision'='1' and review->>'edition'=pg_temp.seed_edition_day()::text;
    assert jsonb_array_length(review->'entries')=jsonb_array_length(reference->'entries') and not exists (
      select from jsonb_array_elements(reference->'entries') expected
      where not exists (select from jsonb_array_elements(review->'entries') actual
        where actual->'registrationId'=expected->'registrationId' and actual->'points'=expected->'points'
          and actual->'players'=expected->'players'));
    perform pg_temp.schedule_error(format('select public.tm_confirm_native_sapa_seeding(9981,%L,%L,%L,1,%L,%L)',
      division_id,division->'configuration'||jsonb_build_object('ranking_source',ranking_source),division->'seeds',
      'stale-edition-review',pg_temp.actor_id(101)),'40001');
    perform public.tm_confirm_native_sapa_seeding(9981,division_id,division->'configuration'||jsonb_build_object('ranking_source',ranking_source),
      division->'seeds',1,review->>'reviewToken',pg_temp.actor_id(101));
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101),9981,'save_draw',jsonb_build_object(
      'p_division',division_id,'p_expected',3,'p_draw',division->'draft'));
  end loop;
end $$;
reset role;

do $$ begin
  assert (select count(*) from public.draws where event_id=9981 and scoring_rules#>>'{native_seed_edition,editionRevision}'='1'
    and scoring_rules#>>'{native_seed_edition,edition}'=pg_temp.seed_edition_day()::text)=4;
  assert (select count(*) from public.draw_entries e join public.draws d on d.id=e.draw_id where d.event_id=9981
    and e.seeding_value is not null)=101;
  assert (select count(*) from public.draw_entries e join public.draws d on d.id=e.draw_id where d.event_id=9981
    and e.seed_number is not null)=32;
end $$;

set local role authenticated;
select pg_temp.nationals_availability();
select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(0));
reset role;
update public.calendar set is_visible=true where id=9981;
set local role authenticated;
select pg_temp.publish_nationals_draws();
select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1));
select pg_temp.score_nationals();
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.finalise_nationals();
reset role;
select pg_temp.assert_nationals_results();
update public.calendar set event_status='finished' where id=9981;

create temporary table award_scope as
select d.event_id,d.division_id,d.id draw_id,fixture->'awardReference' reference
from nationals_scheduling_fixture join public.draws d on d.division_id=(fixture#>>'{awardReference,divisionId}')::uuid and d.draw_kind='main';
grant select on award_scope to anon,authenticated;
create function pg_temp.review_awards(overrides jsonb default '{}') returns jsonb language sql as $$
  select public.review_admin_native_ranking_awards(event_id,division_id,draw_id,overrides) from award_scope
$$;
create function pg_temp.confirm_awards(review jsonb) returns jsonb language sql as $$
  select public.confirm_admin_native_ranking_awards(event_id,division_id,draw_id,(review->>'reviewToken')::uuid) from award_scope
$$;
create function pg_temp.awards_edition_day() returns date language sql stable as $$
  select (now() at time zone 'Africa/Johannesburg')::date
$$;

set local role authenticated;
select pg_temp.claims(4,'scorer@example.test',5) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.review_awards()$$,'42501');
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.review_awards()$$,'42501');
select pg_temp.claims(6,'platform@example.test',7) as fixture_claims \gset
do $$
declare review jsonb:=pg_temp.review_awards();
begin
  assert review->>'state'='blocked' and review->>'reviewToken' is null,
    'Large-bracket exits must have a reviewed points rule before awards can be authorised';
end $$;
insert into award_reviews
select 'ready',pg_temp.review_awards(reference->'overrides') from award_scope;
do $$ begin
  assert (select payload->>'state'='ready' and payload->>'reviewToken' is not null from award_reviews where label='ready');
end $$;
reset role;
do $$ begin assert not exists (select from public.player_ranking_points); end $$;

-- A real same-winner correction stales the reviewed award receipt even after a fresh division finalisation.
savepoint stale_award_results;
set local role authenticated;
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.reviewed_staff_result(pg_temp.match_review(r.match_id),r.score||jsonb_build_object(
  'reason','Cross-check the second set against the signed scoresheet',
  'sets',jsonb_set(r.score->'sets','{1,games}',case when r.score#>>'{sets,0,games,0}'='6' then '[6,2]'::jsonb else '[2,6]'::jsonb end)))
from expected_results r join award_scope a using (division_id) where r.match_order=1;
select public.tm_finalise_reviewed_division(event_id,division_id,
  public.tm_review_division_finalisation(event_id,division_id)->>'fingerprint') from award_scope;
select pg_temp.claims(6,'platform@example.test',7) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.confirm_awards(payload) from award_reviews where label='ready'$$,'40001');
reset role;
do $$ begin assert not exists (select from public.player_ranking_points); end $$;
rollback to stale_award_results;

set local role authenticated;
insert into award_reviews select 'awards',pg_temp.confirm_awards(payload) from award_reviews where label='ready';
do $$
declare receipt jsonb:=(select payload from award_reviews where label='awards');
begin
  assert receipt->>'eventId'='9981' and receipt->>'awardCount'='94' and jsonb_array_length(receipt->'awards')=94;
  assert (select receipt->>'divisionId'=division_id::text and receipt->>'drawId'=draw_id::text from award_scope);
  assert receipt=(select pg_temp.confirm_awards(payload) from award_reviews where label='ready');
end $$;
reset role;

do $$ begin
  assert (select count(*) from public.player_ranking_points where event_id=9981)=94;
  assert not exists (select from public.player_ranking_points where event_id<>9981);
  assert (select count(*) from public.player_ranking_points where event_id=9981 and points=2600 and round_code='winner')=2;
  assert (select count(*) from public.player_ranking_points where event_id=9981
    and round_code='r32_17' and config_snapshot#>>'{points_rule,selection}'='manual')=30;
  assert not exists (
    select from award_scope a cross join lateral jsonb_to_recordset(a.reference->'rows')
      expected(player_id bigint,round_code text,points integer,config_snapshot jsonb)
    left join public.player_ranking_points award on award.event_id=a.event_id and award.division_id=a.division_id and award.player_id=expected.player_id
    left join public.ranking_points_table rule on rule.id=award.points_table_id
    join public.calendar event on event.id=a.event_id
    where (award.round_code,award.points,award.event_date,rule.round_code,rule.points)
      is distinct from (expected.round_code,expected.points,event.start_date,expected.round_code,expected.points)
    or award.config_snapshot->>'draw_id' is distinct from a.draw_id::text
    or (award.config_snapshot->>'entry_id',award.config_snapshot->>'final_placement',award.config_snapshot#>>'{points_rule,selection}')
      is distinct from (expected.config_snapshot->>'entry_id',expected.config_snapshot->>'final_placement',
        expected.config_snapshot#>>'{points_rule,selection}')
  ), 'Staged award ledger differs from the independent Nationals placement and points calculation';
end $$;

set local role authenticated;
insert into award_reviews
select 'edition-ready',public.review_admin_native_sapa_ranking_edition('men',pg_temp.awards_edition_day(),array[division_id],
  'Fictional Nationals Best 8 policy',8) from award_scope;
do $$
declare review jsonb:=(select payload from award_reviews where label='edition-ready');
begin
  assert review->>'reviewToken' is not null and review->>'baseRevision'='1' and review->>'nextRevision'='2';
  assert review->>'standingCount'='94' and review->>'resultCount'='94' and review#>>'{baseline,source}'='fourm';
  assert review->>'removedPlayerCount'='32';
  assert public.get_public_native_sapa_main_ranking_edition('men',1)->>'revision'='1';
end $$;
insert into award_reviews select 'edition-published',public.confirm_admin_native_sapa_ranking_edition('men',pg_temp.awards_edition_day(),
  (payload->>'reviewToken')::uuid,true) from award_reviews where label='edition-ready';
do $$
declare receipt jsonb:=(select payload from award_reviews where label='edition-published');
begin
  assert receipt @> '{"editionRevision":2,"breakdownRevision":1,"standingCount":94,"resultCount":94}'::jsonb;
  assert receipt=(select public.confirm_admin_native_sapa_ranking_edition('men',pg_temp.awards_edition_day(),
    (payload->>'reviewToken')::uuid,true) from award_reviews where label='edition-ready');
end $$;
reset role;

set local role anon;
do $$
declare published jsonb:=public.get_public_native_sapa_main_ranking_edition('men',100);
begin
  assert published->>'revision'='2' and jsonb_array_length(published->'rows')=94;
  assert public.get_public_native_sapa_main_ranking_edition('women',1)->>'revision'='1';
  assert not exists (
    select from award_scope a cross join lateral jsonb_to_recordset(a.reference->'standings') expected("playerId" text,rank integer,points integer)
    left join jsonb_to_recordset(published->'rows') actual("playerId" text,rank integer,points integer) using ("playerId")
    cross join lateral (select public.get_public_native_ranking_breakdown('men',expected."playerId",2) evidence) result
    where (actual.rank,actual.points) is distinct from (expected.rank,expected.points)
      or result.evidence#>'{rows,0,points}' is distinct from to_jsonb(expected.points)
      or result.evidence#>>'{rows,0,eventId}' is distinct from '9981'
      or result.evidence#>>'{rows,0,divisionId}' is distinct from a.division_id::text
      or result.evidence#>'{rows,0,counted}' is distinct from 'true'::jsonb
      or public.get_public_native_ranking_breakdown('men',expected."playerId",1) is not null
  ), 'Public standing or breakdown differs from confirmed fictional Nationals awards';
end $$;
reset role;

-- Separate public points-sheet prerequisite for the next release, applied only to this disposable fixture.
\ir ../../mobile/supabase/migrations/20261201142649_preserve_published_event_points_award_labels.sql
set local role anon;
do $$
declare sheet jsonb:=public.get_event_points_sheet(9981);
begin
  assert jsonb_array_length(sheet->'divisions')=1 and jsonb_array_length(sheet#>'{divisions,0,rows}')=94;
  assert (select count(*) from jsonb_array_elements(sheet#>'{divisions,0,rows}') award
    where award->>'position'='Winner (1st)' and award->>'points'='2600')=2;
end $$;
reset role;

\set readiness_query `cat scripts/check-tournament-rehearsal.sql`
create temporary view awards_readiness as :readiness_query
do $$ begin
  assert (select r.found=10 and r.required=10 and r.phase_ready from awards_readiness r where r.phase='Seeding and awards'),
    (select r.issues::text from awards_readiness r where r.phase='Seeding and awards');
  assert (select count(*) from public.draws where event_id=9981 and scoring_rules#>>'{native_seed_edition,editionRevision}'='1')=4;
  assert (select count(*) from public.tournament_finalisations f where f.event_id=9981
    and f.fingerprint=public.tm_result_fingerprint(f.division_id))=4;
end $$;
rollback;
\echo 'Staging Nationals seeding, scores, awards and native ranking publication fixture passed'
