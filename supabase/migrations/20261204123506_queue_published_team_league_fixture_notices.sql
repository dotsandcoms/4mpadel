-- Supersession touches only notices for the same public fixture.
create index push_outbox_current_team_league_fixture on public.push_outbox
  ((data->>'event_id'),(data->>'league_fixture_id'))
  where type='schedule_changed' and not obsolete and data ? 'league_fixture_id';

create function private.queue_team_league_fixture_move(
  p_event public.calendar,p_teams jsonb,p_fixture jsonb
) returns integer language plpgsql volatile set search_path='' as $$
declare
  notice_at timestamptz:=clock_timestamp();
  event_key text:=p_event.id::text;
  fixture_key text:=p_fixture->>'id';
  booking jsonb:=private.native_team_league_notice_booking(p_fixture);
  starts_at timestamptz:=(booking->>'startsAt')::timestamptz;
  notice_ids uuid[];
  queued integer;
begin
  -- Retire previous copies even if this move no longer qualifies for a notice.
  -- Marking sent copies obsolete also prevents their return if a booking is reverted.
  update public.push_outbox
  set obsolete=true,
    status=case when status='pending' and expanded_at is null then 'skipped' else status end,
    error=case when status='pending' and expanded_at is null then 'Fixture booking superseded' else error end
  where type='schedule_changed' and not obsolete and data ? 'league_fixture_id'
    and data->>'event_id'=event_key and data->>'league_fixture_id'=fixture_key;

  if booking is null or starts_at<=notice_at or p_event.is_visible is distinct from true
    or p_event.cancelled_at is not null or coalesce(p_event.event_status,'active')<>'active'
    or coalesce(p_event.registration_access,'public')<>'public'
    or coalesce(p_event.sanction_status,'approved')<>'approved' then return 0; end if;

  select array_agg(public.enqueue_push(
    recipient.email,'schedule_changed','Team League fixture moved',
    coalesce(nullif(btrim(p_event.event_name),''),'Your Team League')||' · '
      ||to_char(starts_at at time zone 'Africa/Johannesburg','Dy DD Mon, HH24:MI')||' SAST · '
      ||(booking->>'court')||'. Open the fixture for details.',
    '/events/'||event_key||'?tab=Draws&match='||fixture_key,
    jsonb_build_object('event_id',event_key,'league_fixture_id',fixture_key,
      'league_player_id',recipient.player_id::text,'league_booking',booking)
  )) into notice_ids
  from private.native_team_league_fixture_recipients(p_teams,p_fixture) recipient;

  with stamped as (
    update public.push_outbox
    set expires_at=least(starts_at,notice_at+interval '24 hours')
    where id=any(notice_ids)
    returning status
  )
  select count(*) filter (where status='pending') into queued from stamped;
  return queued;
end $$;
revoke all on function private.queue_team_league_fixture_move(public.calendar,jsonb,jsonb)
  from public,anon,authenticated,service_role;

-- Queue the notice in the same transaction as the exact move and use the existing season receipt.
create or replace function public.manage_native_team_league(p_event bigint,p_expected_revision integer,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; season private.native_team_leagues; setup jsonb; next_pools jsonb; next_fixtures jsonb;
  fixture_index integer; fixture jsonb; reviewed_schedule jsonb; moved_booking jsonb;
begin
  event:=private.native_team_league_event(p_event,true);
  if p_expected_revision is null or p_expected_revision<0 or jsonb_typeof(p_data) is distinct from 'object'
    or p_action is null or p_action not in ('save_setup','generate','reset','save_schedule','publish','move_fixture','save_result','complete')
    or (p_action in ('generate','reset','publish','complete') and p_data<>'{}'::jsonb) then
    raise exception 'Review the league revision and choose a valid action';
  end if;
  insert into private.native_team_leagues(event_id) values(p_event) on conflict(event_id) do nothing;
  select * into season from private.native_team_leagues where event_id=p_event for update;
  if season.revision<>p_expected_revision then raise exception 'The league changed. Reload it before continuing' using errcode='40001'; end if;
  if p_action in ('save_setup','generate','reset','save_schedule','publish') and season.state<>'draft' then
    raise exception 'Only a private draft league can change setup or schedule';
  end if;
  if p_action='move_fixture' and season.state<>'published' then
    raise exception 'Only a published league fixture can be moved here';
  end if;
  if p_action in ('save_result','complete') and season.state<>'published' then
    raise exception 'Publish the league before recording or completing results';
  end if;

  case p_action
    when 'save_setup' then
      if not (p_data ? 'pools') and season.pools<>'[]'::jsonb then
        raise exception 'Include the league pools when editing this setup';
      end if;
      next_pools:=private.native_team_league_pool_setup(coalesce(p_data->'pools','[]'::jsonb));
      setup:=private.native_team_league_setup(p_data);
      if next_pools<>'[]'::jsonb then
        setup:=jsonb_set(setup,'{teams}',private.native_team_league_pool_teams(setup->'teams',p_data->'teams',next_pools));
      end if;
      if setup->'teams'=season.teams and setup->'rules'=season.rules and next_pools=season.pools then
        return private.native_team_league_snapshot(p_event,season);
      end if;
      if season.fixtures<>'[]'::jsonb then raise exception 'Reset the generated fixtures before changing setup'; end if;
      season.teams:=setup->'teams'; season.rules:=setup->'rules'; season.pools:=next_pools;
    when 'generate' then
      if season.fixtures<>'[]'::jsonb then raise exception 'The league already has generated fixtures'; end if;
      season.fixtures:=private.native_team_league_pool_fixtures(season.teams,season.pools);
    when 'reset' then
      if season.fixtures='[]'::jsonb then return private.native_team_league_snapshot(p_event,season); end if;
      season.fixtures:='[]';
    when 'save_schedule' then
      next_fixtures:=private.native_team_league_schedule(season.fixtures,p_data->'fixtures',event.start_date::date,event.end_date::date);
      if next_fixtures=season.fixtures then return private.native_team_league_snapshot(p_event,season); end if;
      season.fixtures:=next_fixtures;
    when 'publish' then
      if event.is_visible is false or coalesce(event.registration_access,'public')<>'public'
        or (event.sanction_status is not null and event.sanction_status<>'approved') then
        raise exception 'The event needs public visibility, registration access and approval before publishing the league';
      end if;
      if season.fixtures='[]'::jsonb or exists(select 1 from jsonb_array_elements(season.fixtures) f
        where f->>'startsAt' is null or f->>'court' is null) then
        raise exception 'Schedule every league fixture before publishing';
      end if;
      perform private.native_team_league_schedule(season.fixtures,
        (select jsonb_agg(jsonb_build_object('id',f->>'id','startsAt',f->'startsAt','court',f->'court')) from jsonb_array_elements(season.fixtures) f),
        event.start_date::date,event.end_date::date);
      season.state:='published';
    when 'move_fixture' then
      if jsonb_typeof(p_data->'fixtureId') is distinct from 'string'
        or jsonb_typeof(p_data->'startsAt') is distinct from 'string'
        or jsonb_typeof(p_data->'court') is distinct from 'string'
        or jsonb_typeof(p_data->'durationMinutes') is distinct from 'number'
        or p_data-array['fixtureId','startsAt','court','durationMinutes']<>'{}'::jsonb then
        raise exception 'Review one fixture with a start time, court and duration';
      end if;
      select (f.ordinality-1)::integer,f.value into fixture_index,fixture
      from jsonb_array_elements(season.fixtures) with ordinality f(value,ordinality)
      where f.value->>'id'=p_data->>'fixtureId';
      if not found then raise exception 'Choose a fixture from this league'; end if;
      if fixture->'games' is distinct from '[]'::jsonb then
        raise exception 'A fixture with recorded games cannot be moved';
      end if;

      -- Check against bookings in every pool. Only the reviewed row is saved.
      select jsonb_agg(case when f.ordinality=fixture_index+1
          then jsonb_build_object('id',fixture->'id')||(p_data-'fixtureId') else f.value end order by f.ordinality)
        into reviewed_schedule
      from jsonb_array_elements(season.fixtures) with ordinality f(value,ordinality);
      next_fixtures:=private.native_team_league_schedule(season.fixtures,reviewed_schedule,event.start_date::date,event.end_date::date);
      moved_booking:=next_fixtures->fixture_index;
      if (fixture->>'startsAt')::timestamptz is not distinct from (moved_booking->>'startsAt')::timestamptz
        and fixture->'court' is not distinct from moved_booking->'court'
        and fixture->'durationMinutes' is not distinct from moved_booking->'durationMinutes' then
        return private.native_team_league_snapshot(p_event,season);
      end if;
      season.fixtures:=jsonb_set(season.fixtures,array[fixture_index::text],moved_booking,false);
    when 'save_result' then
      next_fixtures:=private.native_team_league_result(season.fixtures,season.teams,(season.rules->>'gamesPerFixture')::integer,p_data);
      if next_fixtures=season.fixtures then return private.native_team_league_snapshot(p_event,season); end if;
      season.fixtures:=next_fixtures;
    when 'complete' then
      if season.fixtures='[]'::jsonb or exists(select 1 from jsonb_array_elements(season.fixtures) f
        where jsonb_array_length(f->'games')<>(season.rules->>'gamesPerFixture')::integer) then
        raise exception 'Record the results for every league fixture before completing';
      end if;
      season.state:='completed';
  end case;
  update private.native_team_leagues s
    set revision=season.revision+1,state=season.state,teams=season.teams,rules=season.rules,fixtures=season.fixtures,pools=season.pools
    where s.event_id=p_event returning s.* into season;
  if p_action='move_fixture' then
    return private.native_team_league_snapshot(p_event,season)||jsonb_build_object('notifications',jsonb_build_object(
      'fixtureId',moved_booking->'id','queued',private.queue_team_league_fixture_move(event,season.teams,moved_booking)));
  end if;
  return private.native_team_league_snapshot(p_event,season);
end $$;
