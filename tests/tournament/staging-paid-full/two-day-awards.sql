\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_staging_paid_checkout_test' or inet_server_addr() is not null
    or current_setting('fourm.disposable_fixture',true) is distinct from 'on' then
    raise exception 'Use the isolated tournament replay database.' using errcode='55000';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
set local timezone='UTC';

create temp table two_day_scope on commit drop as
select c.id as event_id,c.organisation_id,c.start_date,c.end_date,
  :'fixture_owner_id'::uuid as owner_id,:'fixture_scorer_id'::uuid as scorer_id,:'fixture_platform_id'::uuid as platform_id
from public.calendar c where c.id=:'fixture_event_id'::bigint and c.organisation_id=:'fixture_org_id'::uuid;
create temp table two_day_divisions on commit drop as
select s.event_id,s.organisation_id,v.id as division_id,v.sort_order,v.name,d.id as draw_id
from two_day_scope s join public.tournament_divisions v on v.event_id=s.event_id
join public.draws d on d.event_id=s.event_id and d.division_id=v.id and d.draw_kind='main' and d.status='published'
where v.is_active and v.cancelled_at is null;
create temp table two_day_matches on commit drop as
select v.sort_order,m.id as match_id,m.draw_id,m.round_number,m.bracket_position,m.court_name,m.scheduled_start,m.scheduled_end
from two_day_divisions v join public.draw_matches m on m.draw_id=v.draw_id where m.stage='knockout' and m.status='scheduled';
create temp table two_day_actors on commit drop as
select a.actor,u.email,jsonb_build_object('role','authenticated','sub',u.id,'email',u.email,'session_id',s.id) as claims
from two_day_scope scope cross join lateral
  (values ('owner',scope.owner_id),('scorer',scope.scorer_id),('platform',scope.platform_id)) a(actor,actor_id)
join auth.users u on u.id=a.actor_id
cross join lateral (
  select session.id from auth.sessions session where session.user_id=u.id
    and (session.not_after is null or session.not_after>now())
  order by session.id limit 1
) s
where u.deleted_at is null;
grant select on two_day_scope,two_day_divisions to authenticated,anon;
grant select on two_day_matches,two_day_actors to authenticated;

create function pg_temp.two_day_claims(p_actor text) returns void language plpgsql as $$
declare actor_claims jsonb;
begin
  select claims into strict actor_claims from two_day_actors where actor=p_actor;
  perform set_config('request.jwt.claims',actor_claims::text,true);
end $$;

do $$ begin
  assert (select count(*)=1 and bool_and(end_date=start_date+1 and end_date=(now() at time zone 'Africa/Johannesburg')::date)
    from two_day_scope);
  assert (select array_agg(name order by sort_order)=array['Men Open','Men Advanced'] from two_day_divisions);
  assert (select count(*)=6 and count(distinct (scheduled_start at time zone 'Africa/Johannesburg')::date)=2 from two_day_matches);
  assert (select count(*)=2 and bool_and((m.scheduled_start at time zone 'Africa/Johannesburg')::date=s.end_date)
    from two_day_matches m cross join two_day_scope s where m.sort_order=2 and m.round_number=1);
  assert (select count(*)=3 and count(distinct claims->>'sub')=3 from two_day_actors);
end $$;

set local role authenticated;
select pg_temp.two_day_claims('owner') as fixture_claims \gset
do $$ declare event_scope two_day_scope; scorer text; review jsonb;
begin
  select * into strict event_scope from two_day_scope;
  select email into strict scorer from two_day_actors where actor='scorer';
  review:=public.tm_host_scoring_access(event_scope.organisation_id,event_scope.event_id,'review_grant',jsonb_build_object('email',scorer));
  assert public.tm_host_scoring_access(event_scope.organisation_id,event_scope.event_id,'grant',
    jsonb_build_object('email',scorer,'reviewToken',review->>'reviewToken'))->>'status'='granted';
end $$;

select pg_temp.two_day_claims('scorer') as fixture_claims \gset
do $score$
declare event_scope two_day_scope; plan two_day_matches; snapshot jsonb;
  reviewed_draw jsonb; target jsonb; receipt jsonb; winning_entry uuid; score_sets jsonb;
begin
  select * into strict event_scope from two_day_scope;
  snapshot:=public.tm_snapshot(event_scope.event_id);
  assert snapshot->'capabilities'='["results"]'::jsonb
    and snapshot->'registrations'='[]'::jsonb and snapshot->'players'='[]'::jsonb;
  begin
    perform public.tm_review_tournament_finish(event_scope.event_id,null);
    raise exception 'An assigned scorer could open the finish review';
  exception when insufficient_privilege then null;
  end;

  for plan in select * from two_day_matches order by sort_order,round_number,bracket_position loop
    snapshot:=public.tm_snapshot(event_scope.event_id);
    select m into strict target from jsonb_array_elements(snapshot->'matches') m where m->>'id'=plan.match_id::text;
    assert target->>'status'='scheduled' and target->>'draw_id'=plan.draw_id::text and target->>'court_name'=plan.court_name;
    assert (target->>'scheduled_start')::timestamptz=plan.scheduled_start;
    if plan.round_number=2 then
      assert (select count(*)=2 and bool_and(m->>'status'='completed'
          and m->>'winner_entry_id'=target->>(case m->>'winner_to_slot' when '1' then 'entry_one_id' else 'entry_two_id' end))
        from jsonb_array_elements(snapshot->'matches') m where m->>'winner_to_match_id'=plan.match_id::text);
    end if;

    -- Use opposite winning sides in the finals to exercise exact division ownership.
    if plan.sort_order=2 and plan.round_number=2 then
      winning_entry:=(target->>'entry_two_id')::uuid;
      score_sets:='[{"games":[3,6]},{"games":[4,6]}]';
    else
      winning_entry:=(target->>'entry_one_id')::uuid;
      score_sets:='[{"games":[6,3]},{"games":[6,4]}]';
    end if;
    assert winning_entry is not null;
    perform public.tm_record_result(event_scope.event_id,plan.match_id,(target->>'updated_at')::timestamptz,'{"kind":"live"}');
    snapshot:=public.tm_snapshot(event_scope.event_id);
    select d into strict reviewed_draw from jsonb_array_elements(snapshot->'draws') d where d->>'id'=plan.draw_id::text;
    select m into strict target from jsonb_array_elements(snapshot->'matches') m where m->>'id'=plan.match_id::text;
    assert target->>'status'='in_progress';
    receipt:=public.tm_record_reviewed_result(event_scope.event_id,plan.draw_id,plan.match_id,
      (reviewed_draw->>'updated_at')::timestamptz,(target->>'updated_at')::timestamptz,
      jsonb_build_object('kind','played','winner',winning_entry,'sets',score_sets));
    assert receipt->>'status'='completed' and receipt->>'winnerEntryId'=winning_entry::text;
  end loop;
end
$score$;

select pg_temp.two_day_claims('owner') as fixture_claims \gset
do $finish$
declare event_scope two_day_scope; division two_day_divisions; review jsonb; fingerprint text; receipt jsonb;
begin
  select * into strict event_scope from two_day_scope;
  review:=public.tm_review_tournament_finish(event_scope.event_id,event_scope.organisation_id);
  assert review->>'state'='needs-finalisation' and jsonb_array_length(review->'divisions')=2;
  for division in select * from two_day_divisions order by sort_order loop
    fingerprint:=public.tm_host_division_finalisation(event_scope.organisation_id,event_scope.event_id,division.division_id)->>'fingerprint';
    assert fingerprint is not null;
    receipt:=public.tm_host_division_finalisation(event_scope.organisation_id,event_scope.event_id,division.division_id,fingerprint);
    assert receipt->>'fingerprint'=fingerprint and receipt->>'divisionId'=division.division_id::text;
    review:=public.tm_review_tournament_finish(event_scope.event_id,event_scope.organisation_id);
    assert (select count(*)=division.sort_order from jsonb_array_elements(review->'divisions') v where v->'finalised'='true');
    if division.sort_order=1 then
      assert review->>'state'='needs-finalisation' and review->'reviewToken'='null';
      assert public.tm_rankings_handoff_status(event_scope.event_id,event_scope.organisation_id)->'rows'='[]';
    else
      assert review->>'state'='ready' and review->>'reviewToken' is not null;
    end if;
  end loop;
  receipt:=public.tm_finish_reviewed_tournament(event_scope.event_id,event_scope.organisation_id,review->>'reviewToken');
  assert receipt->>'state'='finished' and receipt->>'eventId'=event_scope.event_id::text;
  assert (select count(*)=2 and bool_and(v->>'state'='awaiting_review')
    from jsonb_array_elements(public.tm_rankings_handoff_status(event_scope.event_id,event_scope.organisation_id)->'rows') v);
end
$finish$;
reset role;

create temp table two_day_expected on commit drop as
select v.sort_order,v.division_id,p.name,p.id as player_id,
  case e.id when m.winner_entry_id then 1000 when m.loser_entry_id then 600 else 360 end as points
from two_day_divisions v
join public.draw_matches m on m.draw_id=v.draw_id and m.round_number=2 and m.status='completed'
join public.draw_entries e on e.draw_id=v.draw_id
join public.players p on p.id in (e.player_one_id,e.player_two_id);
grant select on two_day_expected to anon;

create function pg_temp.two_day_public_points(p_divisions integer) returns void language plpgsql as $$
declare sheet jsonb;
begin
  select public.get_event_points_sheet(event_id) into strict sheet from two_day_scope;
  assert coalesce(jsonb_array_length(sheet->'divisions'),0)=p_divisions;
  assert not exists (
    (select d->>'name',r#>>'{players,0}',(r->>'points')::integer from jsonb_array_elements(sheet->'divisions') d
      cross join lateral jsonb_array_elements(d->'rows') r)
    except all
    (select v.name,p.name,p.points from two_day_expected p join two_day_divisions v using (division_id) where p.sort_order<=p_divisions)
  );
  assert (select count(*) from jsonb_array_elements(sheet->'divisions') d cross join lateral jsonb_array_elements(d->'rows'))
    =8*p_divisions;
end $$;

do $$ begin
  assert (select count(*)=16 and count(distinct player_id)=8 from two_day_expected);
  assert (select count(*)=12 and count(*) filter(where s.set_number in (1,2))=12 and bool_and(
      case when m.sort_order=2 and m.round_number=2 then
        s.entry_one_games=case s.set_number when 1 then 3 when 2 then 4 end and s.entry_two_games=6
      else
        s.entry_one_games=6 and s.entry_two_games=case s.set_number when 1 then 3 when 2 then 4 end
      end)
    from public.draw_match_sets s join two_day_matches m on m.match_id=s.match_id);
  assert not exists(select from two_day_matches expected join public.draw_matches actual on actual.id=expected.match_id
    where (expected.scheduled_start,expected.scheduled_end,expected.court_name)
      is distinct from (actual.scheduled_start,actual.scheduled_end,actual.court_name));
end $$;
select set_config('request.jwt.claims','{}',true) as fixture_claims \gset
set local role anon;
select pg_temp.two_day_public_points(0);
reset role;

create function pg_temp.two_day_award(p_sort integer) returns void language plpgsql as $$
declare division two_day_divisions; review jsonb; confirmed jsonb; review_token uuid;
begin
  select * into strict division from two_day_divisions where sort_order=p_sort;
  review:=public.review_admin_native_ranking_awards(division.event_id,division.division_id,division.draw_id,'{}');
  assert review->>'state'='ready',review::text;
  review_token:=(review->>'reviewToken')::uuid;
  confirmed:=public.confirm_admin_native_ranking_awards(division.event_id,division.division_id,division.draw_id,review_token);
  assert confirmed->>'awardCount'='8',confirmed::text;
  assert confirmed=public.confirm_admin_native_ranking_awards(division.event_id,division.division_id,division.draw_id,review_token);
  assert (select count(*)=2 and bool_and(h->>'state'=case when v.sort_order<=p_sort then 'recorded' else 'awaiting_review' end)
    from jsonb_array_elements(public.tm_rankings_handoff_status(division.event_id)->'rows') h
    join two_day_divisions v on v.division_id=(h->>'divisionId')::uuid and v.draw_id=(h->>'drawId')::uuid);
end $$;

set local role authenticated;
select pg_temp.two_day_claims('platform') as fixture_claims \gset
select pg_temp.two_day_award(1);
reset role;
create temp table two_day_first_ledger on commit drop as
select jsonb_agg(jsonb_build_array(to_jsonb(a),a.xmin::text) order by a.id) as awards
from public.player_ranking_points a join two_day_divisions v on v.event_id=a.event_id and v.division_id=a.division_id
where v.sort_order=1;
select set_config('request.jwt.claims','{}',true) as fixture_claims \gset
set local role anon;
select pg_temp.two_day_public_points(1);
reset role;

set local role authenticated;
select pg_temp.two_day_claims('platform') as fixture_claims \gset
select pg_temp.two_day_award(2);
reset role;
select set_config('request.jwt.claims','{}',true) as fixture_claims \gset
set local role anon;
select pg_temp.two_day_public_points(2);
reset role;

do $$ begin
  assert (select count(*)=16 and bool_and(a.points=p.points and a.reversal_of is null)
    from two_day_expected p join public.player_ranking_points a using (division_id,player_id)
    join two_day_scope s on s.event_id=a.event_id);
  assert (select awards from two_day_first_ledger)=(select jsonb_agg(jsonb_build_array(to_jsonb(a),a.xmin::text) order by a.id)
    from public.player_ranking_points a join two_day_divisions v on v.event_id=a.event_id and v.division_id=a.division_id
    where v.sort_order=1);
end $$;
rollback;
\echo PASS: Two fixed-pair divisions scored and finished together; the signed-out points sheet advanced independently from zero to eight to sixteen awards.
