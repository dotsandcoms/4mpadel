\set ON_ERROR_STOP on
-- Continue the pinned fictional Nationals only in the disposable replay.
do $$ begin
  if current_database() <> 'fourm_staging_paid_checkout_test' or inet_server_addr() is not null
    or current_setting('fourm.disposable_fixture', true) is distinct from 'on'
    or to_regclass('paid_full_test.before') is null then
    raise exception 'Use the completed disposable paid tournament replay.' using errcode = '55000';
  end if;
end $$;

begin;
set local plpgsql.check_asserts = on;
set local timezone = 'UTC';

create temp table remaining_nationals_divisions on commit drop as
select v.sort_order, v.event_id, v.id as division_id, v.name, d.id as draw_id, t.id as tier_id,
  expected.ranking_category, expected.registrations, expected.awards, expected.winner_points, expected.finalist_points
from (values (1, 2, 38, 38, 780, 468), (2, 1, 20, 20, 2600, 1560), (4, 2, 49, 50, 780, 468))
  expected(sort_order, ranking_category, registrations, awards, winner_points, finalist_points)
join public.tournament_divisions v on v.event_id = 9981 and v.sort_order = expected.sort_order
join public.calendar c on c.id = v.event_id and c.slug like 'nationals-rehearsal-local-sql-%'
join public.draws d on d.event_id = v.event_id and d.division_id = v.id and d.draw_kind = 'main'
join public.tournament_finalisations f on f.event_id = v.event_id and f.division_id = v.id
join public.ranking_tiers t on t.code = 'major'
where c.is_manual and c.is_visible and d.status = 'completed' and v.ranking_tier_id is null
  and f.fingerprint = public.tm_result_fingerprint(v.id)
  and not exists (select from public.player_ranking_points a where a.division_id = v.id);
grant select on remaining_nationals_divisions to authenticated, anon;

create temp table remaining_nationals_original_sheet on commit drop as
select public.get_event_points_sheet(9981) as sheet;
grant select on remaining_nationals_original_sheet to anon;

do $$ begin
  assert (select count(*) = 3 from remaining_nationals_divisions);
  assert (select evidence from paid_full_test.before) = paid_full_test.nationals_evidence();
  assert (select jsonb_array_length(sheet->'divisions') = 1
    and jsonb_array_length(sheet#>'{divisions,0,rows}') = 94 from remaining_nationals_original_sheet);
  assert (select count(*) = 1 from private.tournament_finishes where event_id = 9981);
  assert not exists (
    select from remaining_nationals_divisions v
    where v.registrations <> (select count(*) from public.event_registrations r
      where r.event_id = v.event_id and r.division_id = v.division_id and r.is_test)
  );
end $$;

-- Fictional tier settings for divisions deliberately left unranked by the pinned test.
update public.tournament_divisions v set ranking_tier_id = d.tier_id, ranking_category = d.ranking_category
from remaining_nationals_divisions d where v.id = d.division_id;

create temp table remaining_nationals_actors on commit drop as
select u.email, jsonb_build_object('role', 'authenticated', 'sub', u.id, 'email', u.email,
  'session_id', s.id) as claims
from auth.users u join auth.sessions s on s.user_id = u.id
where u.email in ('platform@example.test', 'organiser@example.test')
  and (s.not_after is null or s.not_after > now());
grant select on remaining_nationals_actors to authenticated;

create temp table remaining_nationals_reviews (
  division_id uuid primary key, token uuid not null, manually_reviewed integer not null
) on commit drop;
grant select, insert on remaining_nationals_reviews to authenticated;

create function pg_temp.confirm_remaining_nationals(p_divisions integer[]) returns void language plpgsql as $$
declare
  target record;
  receipt jsonb;
begin
  for target in select * from remaining_nationals_divisions join remaining_nationals_reviews using (division_id)
    where sort_order = any(p_divisions) order by sort_order loop
    receipt := public.confirm_admin_native_ranking_awards(target.event_id, target.division_id, target.draw_id, target.token);
    assert (receipt->>'awardCount')::integer = target.awards, receipt::text;
    assert receipt->>'divisionId' = target.division_id::text and receipt->>'drawId' = target.draw_id::text;
    assert receipt = public.confirm_admin_native_ranking_awards(target.event_id, target.division_id, target.draw_id, target.token);
    assert (select count(*) = 2 from jsonb_array_elements(receipt->'awards') award
      where award->>'roundCode' = 'winner' and (award->>'points')::integer = target.winner_points);
    assert (select count(*) = 2 from jsonb_array_elements(receipt->'awards') award
      where award->>'roundCode' = 'finalist' and (award->>'points')::integer = target.finalist_points);
  end loop;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', claims::text, true) as actor from remaining_nationals_actors
where email = 'organiser@example.test' \gset
do $organiser$
declare
  target remaining_nationals_divisions;
begin
  select * into strict target from remaining_nationals_divisions where sort_order = 1;
  begin
    perform public.review_admin_native_ranking_awards(target.event_id, target.division_id, target.draw_id, '{}');
    raise exception 'The organiser could bypass ranking review authority.';
  exception when insufficient_privilege then null;
  end;
end
$organiser$;

select set_config('request.jwt.claims', claims::text, true) as actor from remaining_nationals_actors
where email = 'platform@example.test' \gset
do $handoff_pages$
declare
  full_page jsonb := public.list_admin_rankings_handoffs(25);
  page jsonb := public.list_admin_rankings_handoffs(1);
  visited jsonb := '[]';
  next_cursor jsonb;
begin
  -- The four divisions of one finished event share an exact finish timestamp.
  assert (select count(*)=4 and count(distinct entry->>'finishedAt')=1
    from jsonb_array_elements(full_page->'rows') entry where entry->>'eventId'='9981');
  assert (select count(*)=3 from jsonb_array_elements(full_page->'rows') entry
    join remaining_nationals_divisions v on v.division_id::text=entry->>'divisionId'
    where entry->>'state' in ('awaiting_review','needs_review'));
  for page_number in 1..jsonb_array_length(full_page->'rows') loop
    assert jsonb_array_length(page->'rows')=1;
    visited:=visited||(page->'rows');
    next_cursor:=page->'nextCursor';
    if page_number=jsonb_array_length(full_page->'rows') then
      assert next_cursor='null'::jsonb;
    else
      assert next_cursor=jsonb_build_object('finishedAt',page#>>'{rows,0,finishedAt}',
        'divisionId',page#>>'{rows,0,divisionId}');
      page:=public.list_admin_rankings_handoffs(1,(next_cursor->>'finishedAt')::timestamptz,
        (next_cursor->>'divisionId')::uuid);
    end if;
  end loop;
  assert visited=full_page->'rows', 'The exact cursor must neither repeat nor skip divisions with tied finish times';
  begin
    perform public.list_admin_rankings_handoffs(1,now(),null);
    raise exception 'The handoff queue accepted an incomplete cursor';
  exception when invalid_parameter_value then null;
  end;
end
$handoff_pages$;

do $review$
declare
  target remaining_nationals_divisions;
  initial_review jsonb;
  reviewed jsonb;
  choices jsonb;
  manual_count integer;
begin
  for target in select * from remaining_nationals_divisions order by sort_order loop
    initial_review := public.review_admin_native_ranking_awards(target.event_id, target.division_id, target.draw_id, '{}');
    select count(*), coalesce(jsonb_object_agg(row->>'entry_id', 'r16_13_16'), '{}'::jsonb)
      into manual_count, choices
    from jsonb_array_elements(initial_review->'rows') row where row->>'requiresManualPlacement' = 'true';

    if manual_count > 0 then
      assert initial_review->>'state' = 'blocked' and initial_review->>'reviewToken' is null, initial_review->>'issue';
      -- The fictional reviewer selects the lowest verified rule in the unresolved 9th–16th bracket.
      assert not exists (
        select from jsonb_array_elements(initial_review->'rows') row
        where row->>'requiresManualPlacement' = 'true'
          and not exists (select from jsonb_array_elements(row->'overrideRules') option
            where option->>'round_code' = 'r16_13_16')
      );
      reviewed := public.review_admin_native_ranking_awards(target.event_id, target.division_id, target.draw_id, choices);
    else
      reviewed := initial_review;
    end if;
    assert reviewed->>'state' = 'ready' and reviewed->>'reviewToken' is not null, reviewed->>'issue';
    insert into remaining_nationals_reviews values (target.division_id, (reviewed->>'reviewToken')::uuid, manual_count);
  end loop;
end
$review$;
reset role;

select set_config('request.jwt.claims', '{}', true) as signed_out \gset
set local role anon;
do $$ begin
  assert public.get_event_points_sheet(9981) = (select sheet from remaining_nationals_original_sheet),
    'Reviewing a finished division must not publish points before confirmation';
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', claims::text, true) as actor from remaining_nationals_actors
where email = 'platform@example.test' \gset
select pg_temp.confirm_remaining_nationals(array[1]) as confirmed \gset
reset role;
select set_config('request.jwt.claims', '{}', true) as signed_out \gset
set local role anon;
do $$ begin
  assert (select jsonb_array_length(public.get_event_points_sheet(9981)->'divisions') = 2);
  assert not exists (
    select from jsonb_array_elements(public.get_event_points_sheet(9981)->'divisions') published
    join remaining_nationals_divisions target on target.name = published->>'name' where target.sort_order in (2, 4)
  ), 'A finished division without confirmed awards must remain absent';
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', claims::text, true) as actor from remaining_nationals_actors
where email = 'platform@example.test' \gset
select pg_temp.confirm_remaining_nationals(array[2, 4]) as confirmed \gset
reset role;

create temp table remaining_nationals_expected_points on commit drop as
select v.name as division, p.name as player, r.round_label as position, r.points
from remaining_nationals_divisions v join public.player_ranking_points a
  on a.event_id = v.event_id and a.division_id = v.division_id
join public.players p on p.id = a.player_id
join public.ranking_points_table r on r.id = a.points_table_id
  and r.tier_id = v.tier_id and r.category = v.ranking_category and r.round_code = a.round_code and r.points = a.points
where a.config_snapshot->>'draw_id' = v.draw_id::text and a.reversal_of is null;
grant select on remaining_nationals_expected_points to anon;

do $$ begin
  assert (select sum(awards) from remaining_nationals_divisions) = 108;
  assert (select count(*) from public.player_ranking_points where event_id = 9981) = 202;
  assert (select count(*) from remaining_nationals_expected_points) = 108;
  assert (select count(*) from (select player_id from public.player_ranking_points where event_id = 9981
    group by player_id having count(*) = 2) in_two_divisions) = 6;
  assert not exists (
    select from remaining_nationals_divisions target
    cross join lateral (
      select m.winner_entry_id, m.loser_entry_id from public.draw_matches m
      where m.draw_id = target.draw_id and m.stage = 'knockout' order by m.round_number desc limit 1
    ) final
    cross join lateral (values (final.winner_entry_id, 'winner', target.winner_points),
      (final.loser_entry_id, 'finalist', target.finalist_points)) podium(entry_id, round_code, points)
    join public.draw_entries e on e.id = podium.entry_id
    cross join lateral (values (e.player_one_id), (e.player_two_id)) player(id)
    left join public.player_ranking_points a on a.event_id = target.event_id and a.division_id = target.division_id
      and a.player_id = player.id and a.round_code = podium.round_code and a.points = podium.points
    where a.id is null
  ), 'The recorded finalists must receive their exact division points';
  assert (select sum(manually_reviewed) > 0 from remaining_nationals_reviews);
  assert (select sum(manually_reviewed) * 2 from remaining_nationals_reviews) = (
    select count(*) from public.player_ranking_points a join remaining_nationals_divisions d on d.division_id = a.division_id
    where a.config_snapshot#>>'{points_rule,selection}' = 'manual'
  );
  assert (select evidence - array['points', 'awards'] from paid_full_test.before)
    = paid_full_test.nationals_evidence() - array['points', 'awards'];
end $$;

select set_config('request.jwt.claims', '{}', true) as signed_out \gset
set local role anon;
do $public_points$
declare
  sheet jsonb := public.get_event_points_sheet(9981);
begin
  assert jsonb_array_length(sheet->'divisions') = 4 and sheet::text not like '%@example.test%';
  assert (select count(*) from jsonb_array_elements(sheet->'divisions') section
    where section = (select original.sheet#>'{divisions,0}' from remaining_nationals_original_sheet original)) = 1;
  assert (select sum(jsonb_array_length(section->'rows')) from jsonb_array_elements(sheet->'divisions') section) = 202;
  assert not exists (
    (select section->>'name', award#>>'{players,0}', award->>'position', (award->>'points')::integer
      from jsonb_array_elements(sheet->'divisions') section
      join remaining_nationals_divisions target on target.name = section->>'name',
      jsonb_array_elements(section->'rows') award)
    except all
    (select division, player, position, points from remaining_nationals_expected_points)
  ), 'Signed-out projections must contain the exact player, position and points in each confirmed division';
end
$public_points$;
reset role;

-- Roll back the additional configuration and awards. The existing preservation check runs next.
rollback;
\echo PASS: Three additional fictional divisions published 108 reviewed awards, and the original 94 stayed intact.
