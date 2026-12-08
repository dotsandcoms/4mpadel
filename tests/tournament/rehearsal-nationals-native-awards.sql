-- Verify and publish the exact awards and ranking edition from the completed disposable Nationals.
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
