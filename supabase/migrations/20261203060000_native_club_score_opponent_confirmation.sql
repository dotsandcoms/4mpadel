-- A Club League player can confirm a pending result reported by the other entry.
-- Resolve both sides from the released fixture so partners cannot confirm for it.
create function private.native_club_score_opposition(p_round jsonb,p_actor bigint)
returns table(fixture jsonb,opponents jsonb,pool_position bigint,fixture_position bigint)
language sql stable set search_path='' as $$
  select f.value,opposing_entry.value->'players',p.ordinality,f.ordinality
  from jsonb_array_elements(p_round->'pools') with ordinality p(value,ordinality)
  cross join lateral (
    select e.value->>'id' as entry_id
    from jsonb_array_elements(p.value->'entries') e(value)
    where e.value->'players' @> jsonb_build_array(jsonb_build_object('id',p_actor::text))
  ) own_entry
  join lateral jsonb_array_elements(p.value->'fixtures') with ordinality f(value,ordinality)
    on own_entry.entry_id in (f.value->>'homeId',f.value->>'awayId')
    and f.value->>'homeId'<>f.value->>'awayId'
  join lateral jsonb_array_elements(p.value->'entries') opposing_entry(value)
    on opposing_entry.value->>'id'=case when f.value->>'homeId'=own_entry.entry_id
      then f.value->>'awayId' else f.value->>'homeId' end
$$;

create function public.get_my_native_club_score_confirmations(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor_player bigint; current_round jsonb; target_round integer; proposals jsonb;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active player session is required' using errcode='42501';
  end if;
  if p_event is null or p_event<1 then
    raise exception 'Choose a Club League event' using errcode='22023';
  end if;
  actor_player:=private.native_team_league_registration_player(false);
  if actor_player is not null then
    current_round:=public.get_public_native_club_league(p_event)->'rounds'->-1;
    if current_round->>'state'='published' then
      select max((current_round->>'number')::integer),
        jsonb_agg(jsonb_build_object('id',s.id,'fixtureId',s.fixture_id,'revision',s.revision,'sets',s.sets)
          order by f.pool_position,f.fixture_position,s.id) filter (where s.id is not null)
      into target_round,proposals
      from private.native_club_score_opposition(current_round,actor_player) f
      left join private.native_club_score_submissions s on s.event_id=p_event
        and s.round_number=(current_round->>'number')::integer and s.fixture_id=(f.fixture->>'id')::uuid
        and f.fixture->>'status'='unplayed' and s.status='pending'
        and f.opponents @> jsonb_build_array(jsonb_build_object('id',s.player_id::text));
    end if;
  end if;
  return jsonb_build_object('eventId',p_event::text,'round',target_round,'submissions',coalesce(proposals,'[]'::jsonb));
end $$;

create function public.confirm_my_native_club_score_submission(
  p_event bigint,p_fixture uuid,p_submission uuid,p_expected_revision integer
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; season private.native_club_leagues; current_round jsonb;
  actor_player bigint; chosen_fixture jsonb; opponents jsonb; target_round integer;
  report private.native_club_score_submissions; next_pools jsonb; next_revision integer;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active player session is required' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or p_fixture is null or p_submission is null
    or p_expected_revision is null or p_expected_revision<1 then
    raise exception 'Choose a Club League fixture and its current score submission' using errcode='22023';
  end if;

  -- The same lock order is used by organiser scoring and report review.
  select c.* into event from public.calendar c where c.id=p_event for no key update;
  if private.native_club_league_calendar_public(event) is distinct from true then
    raise exception 'Choose a score from the opposing side of your released fixture' using errcode='42501';
  end if;
  select l.* into season from private.native_club_leagues l where l.event_id=p_event for update;
  current_round:=season.rounds->-1;
  actor_player:=private.native_team_league_registration_player(true);
  if actor_player is null or current_round->>'state' is distinct from 'published' or season.published_revision<1 then
    raise exception 'Choose a score from the opposing side of your released fixture' using errcode='42501';
  end if;
  select f.fixture,f.opponents into chosen_fixture,opponents
  from private.native_club_score_opposition(current_round,actor_player) f where f.fixture->>'id'=p_fixture::text;
  if chosen_fixture is null then
    raise exception 'Choose a score from the opposing side of your released fixture' using errcode='42501';
  end if;
  target_round:=(current_round->>'number')::integer;
  select s.* into report from private.native_club_score_submissions s
  where s.event_id=p_event and s.round_number=target_round and s.fixture_id=p_fixture and s.id=p_submission
    and opponents @> jsonb_build_array(jsonb_build_object('id',s.player_id::text))
  for update;
  if report.id is null then
    raise exception 'Choose a score from the opposing side of your released fixture' using errcode='42501';
  end if;
  if report.status is distinct from 'pending' or report.revision<>p_expected_revision
    or chosen_fixture->>'status' is distinct from 'unplayed' then
    raise exception 'This fixture or score submission changed. Reload it before confirming' using errcode='40001';
  end if;

  -- The existing scorer validates the exact saved sets and recalculates the pool standings.
  next_pools:=private.native_club_league_result(current_round->'pools',p_fixture::text,report.sets);
  update private.native_club_leagues l set
    rounds=jsonb_set(l.rounds,array[(jsonb_array_length(l.rounds)-1)::text,'pools'],next_pools),
    revision=l.revision+1,
    published_revision=l.revision+1
  where l.event_id=p_event
  returning l.revision into next_revision;

  update private.native_club_score_submissions s set status='approved',revision=s.revision+1
  where s.event_id=p_event and s.id=p_submission returning s.* into report;
  return jsonb_build_object('eventId',p_event::text,'round',target_round,'seasonRevision',next_revision,
    'submission',private.native_club_score_receipt(report,report.status));
end $$;

revoke all on function private.native_club_score_opposition(jsonb,bigint) from public,anon,authenticated,service_role;
revoke all on function public.get_my_native_club_score_confirmations(bigint),
  public.confirm_my_native_club_score_submission(bigint,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_my_native_club_score_confirmations(bigint),
  public.confirm_my_native_club_score_submission(bigint,uuid,uuid,integer) to authenticated;

notify pgrst,'reload schema';
