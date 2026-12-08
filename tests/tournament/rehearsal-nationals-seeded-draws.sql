-- Staged native ranking baseline and reviewed seed draws for the disposable Nationals.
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
