-- One event owns a private ladder. Published round metadata has a separate
-- revision so drafting or repairing the next round leaves the public receipt stable.
create table private.native_club_leagues (
  event_id bigint primary key references public.calendar(id) on delete cascade,
  revision integer not null check (revision>0),
  promote_count integer not null check (promote_count between 0 and 3),
  rounds jsonb not null check (jsonb_typeof(rounds)='array' and jsonb_array_length(rounds)>0),
  published_revision integer not null check (published_revision between 0 and revision),
  published_promote_count integer not null check (published_promote_count between 0 and 3)
);
alter table private.native_club_leagues enable row level security;
revoke all on private.native_club_leagues from public,anon,authenticated,service_role;

-- Both formats acquire the same Calendar lock before touching either season.
-- Use a non-key update lock so foreign-key checks can still share the event key.
create function private.native_league_event_context(p_event bigint,p_lock boolean,p_format text)
returns public.calendar language plpgsql set search_path='' as $$
declare event public.calendar; host_access boolean;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active organiser session is required' using errcode='42501';
  end if;
  if p_lock then
    select c.* into event from public.calendar c where c.id=p_event for no key update;
  else
    select c.* into event from public.calendar c where c.id=p_event;
  end if;
  if event.id is null or event.is_manual is distinct from true or event.is_league is distinct from true
    or event.is_weekly is true or event.is_quick_event is true or event.event_status='cancelled' then
    raise exception 'Choose an active native %',p_format using errcode='42501';
  end if;
  if private.admin_module('calendar') is true then return event; end if;
  if p_lock then
    select true into host_access from public.organisations o join public.organisation_members m on m.organisation_id=o.id
    where o.id=event.organisation_id and o.status='approved' and m.role in ('owner','admin')
      and lower(btrim(m.user_email))=lower(btrim(auth.email())) for share of o,m;
  else
    select exists(
      select 1 from public.organisations o join public.organisation_members m on m.organisation_id=o.id
      where o.id=event.organisation_id and o.status='approved' and m.role in ('owner','admin')
        and lower(btrim(m.user_email))=lower(btrim(auth.email()))
    ) into host_access;
  end if;
  if host_access is distinct from true then
    raise exception 'Current owner or admin access to the approved league organisation is required' using errcode='42501';
  end if;
  return event;
end $$;

create or replace function private.native_team_league_event(p_event bigint,p_lock boolean)
returns public.calendar language plpgsql set search_path='' as $$
declare event public.calendar;
begin
  event:=private.native_league_event_context(p_event,p_lock,'team league');
  if exists (select 1 from private.native_club_leagues c where c.event_id=p_event) then
    raise exception 'This event already has a native Club League' using errcode='42501';
  end if;
  return event;
end $$;

create function private.native_club_league_calendar_eligible(p_event public.calendar)
returns boolean language sql stable set search_path='' as $$
  select p_event.id>0 and p_event.is_manual is true and p_event.is_league is true
    and p_event.is_weekly is distinct from true and p_event.is_quick_event is distinct from true
    and p_event.event_status is distinct from 'cancelled'
    and source.link->>'providerId' is null and source.link->'conflict'='false'::jsonb
  from (select private.admin_migration_event_link(p_event.rankedin_id::text,p_event.rankedin_url,p_event.is_league,p_event.is_quick_event) link) source
$$;

create function private.native_club_league_calendar_public(p_event public.calendar)
returns boolean language sql stable set search_path='' as $$
  select private.native_club_league_calendar_eligible(p_event)
    and p_event.is_visible is distinct from false and coalesce(p_event.registration_access,'public')='public'
    and coalesce(p_event.sanction_status,'approved')='approved'
$$;

create function private.native_club_league_event(p_event bigint,p_lock boolean)
returns public.calendar language plpgsql set search_path='' as $$
declare event public.calendar;
begin
  event:=private.native_league_event_context(p_event,p_lock,'Club League');
  if private.native_club_league_calendar_eligible(event) is distinct from true then
    raise exception 'Choose a native Club League without a provider link' using errcode='42501';
  end if;
  if exists (select 1 from private.native_team_leagues t where t.event_id=p_event) then
    raise exception 'This event already has a native Team League' using errcode='42501';
  end if;
  return event;
end $$;

create function private.native_club_league_snapshot(p_event bigint,p_revision integer,p_promote integer,p_rounds jsonb)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object('source','native','eventId',p_event::text,'revision',coalesce(p_revision,0),
    'promoteCount',coalesce(p_promote,1),'rounds',coalesce(p_rounds,'[]'::jsonb))
$$;

create function public.get_native_club_league(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare season private.native_club_leagues;
begin
  perform private.native_club_league_event(p_event,false);
  select * into season from private.native_club_leagues c where c.event_id=p_event;
  return private.native_club_league_snapshot(p_event,season.revision,season.promote_count,season.rounds);
end $$;

create function public.manage_native_club_league(
  p_event bigint,p_expected_revision integer,p_action text,p_data jsonb default '{}'
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar;
  season private.native_club_leagues;
  current_round jsonb;
  current_number integer;
  current_state text;
  current_pools jsonb;
  previous_rounds jsonb;
  next_rounds jsonb;
  next_pools jsonb;
  next_state text;
  next_promote integer;
  setup jsonb;
  has_fixtures boolean;
  public_change boolean;
begin
  if p_expected_revision is null or p_expected_revision<0 or jsonb_typeof(p_data) is distinct from 'object'
    or p_action is null or p_action not in ('save_setup','generate','reset','save_schedule','publish','save_result','complete','next_round')
    or (p_action in ('generate','reset','publish','next_round') and p_data<>'{}'::jsonb)
    or (p_action='save_setup' and (p_data-array['promoteCount','pools']<>'{}'::jsonb or not (p_data ?& array['promoteCount','pools'])))
    or (p_action='save_schedule' and (p_data-'fixtures'<>'{}'::jsonb or jsonb_typeof(p_data->'fixtures') is distinct from 'array'))
    or (p_action='save_result' and (p_data-array['fixtureId','sets']<>'{}'::jsonb
      or jsonb_typeof(p_data->'fixtureId') is distinct from 'string' or jsonb_typeof(p_data->'sets') is distinct from 'array'))
    or (p_action='complete' and (p_data-'allowUnplayed'<>'{}'::jsonb or jsonb_typeof(p_data->'allowUnplayed') is distinct from 'boolean')) then
    raise exception 'Review the Club League revision and choose a valid action';
  end if;

  event:=private.native_club_league_event(p_event,true);
  select * into season from private.native_club_leagues c where c.event_id=p_event for update;
  season.revision:=coalesce(season.revision,0);
  if season.revision<>p_expected_revision then
    raise exception 'The Club League changed. Reload it before continuing' using errcode='40001';
  end if;
  season.rounds:=coalesce(season.rounds,'[]'::jsonb);
  season.promote_count:=coalesce(season.promote_count,1);
  current_number:=jsonb_array_length(season.rounds);
  if current_number=0 and p_action<>'save_setup' then raise exception 'Save the first round setup before continuing'; end if;
  current_round:=season.rounds->(current_number-1);
  current_state:=coalesce(current_round->>'state','draft');
  current_pools:=coalesce(current_round->'pools','[]'::jsonb);
  previous_rounds:=case when current_number>0 then season.rounds-(current_number-1) else '[]'::jsonb end;
  next_pools:=current_pools;
  next_state:=current_state;
  next_promote:=season.promote_count;
  has_fixtures:=exists (select 1 from jsonb_array_elements(current_pools) p where p->'fixtures'<>'[]'::jsonb);

  if p_action in ('save_setup','generate','reset','publish') and current_state<>'draft' then
    raise exception 'Only a draft round can change setup or generate fixtures';
  elsif p_action='save_schedule' and (not has_fixtures or current_state='completed') then
    raise exception 'Generate fixtures before scheduling and keep completed rounds unchanged';
  elsif p_action in ('save_result','complete') and current_state<>'published' then
    raise exception 'Publish the current round before recording or completing results';
  elsif p_action='next_round' and current_state<>'completed' then
    raise exception 'Complete the current round before opening the next round';
  end if;

  case p_action
    when 'save_setup' then
      setup:=private.native_club_league_setup(p_data);
      next_pools:=setup->'pools';
      next_promote:=(setup->>'promoteCount')::integer;
      if current_number>1 and (select array_agg(p.value->>'id' order by p.position)
        from jsonb_array_elements(next_pools) with ordinality p(value,position)) is distinct from (
        select array_agg(p.value->>'id' order by p.position)
        from jsonb_array_elements(current_pools) with ordinality p(value,position)) then
        raise exception 'Keep the order and identities of the promoted round pools when repairing its roster';
      end if;
      if has_fixtures then
        if next_promote=season.promote_count and next_pools=(
          select jsonb_agg(jsonb_set(p.value,'{fixtures}','[]'::jsonb) order by p.position)
          from jsonb_array_elements(current_pools) with ordinality p(value,position)) then
          return private.native_club_league_snapshot(p_event,season.revision,season.promote_count,season.rounds);
        end if;
        raise exception 'Reset the current draft fixtures before changing its setup';
      end if;
    when 'generate' then
      if has_fixtures then raise exception 'The current round already has fixtures'; end if;
      next_pools:=private.native_club_league_generate(current_pools);
    when 'reset' then
      select jsonb_agg(jsonb_set(p.value,'{fixtures}','[]'::jsonb) order by p.position) into next_pools
      from jsonb_array_elements(current_pools) with ordinality p(value,position);
    when 'save_schedule' then
      next_pools:=private.native_club_league_schedule(current_pools,previous_rounds,p_data->'fixtures',
        event.start_date,coalesce(event.end_date,event.start_date));
    when 'publish' then
      if not has_fixtures then raise exception 'Generate the current round before publishing'; end if;
      if private.native_club_league_calendar_public(event) is distinct from true then
        raise exception 'Make the approved event public before publishing the round';
      end if;
      perform private.native_club_league_check_roster(current_pools);
      next_pools:=private.native_club_league_schedule(current_pools,previous_rounds,'[]'::jsonb,
        event.start_date,coalesce(event.end_date,event.start_date));
      next_state:='published';
    when 'save_result' then
      next_pools:=private.native_club_league_result(current_pools,p_data->>'fixtureId',p_data->'sets');
    when 'complete' then
      if p_data->'allowUnplayed'='false'::jsonb and exists (
        select 1 from jsonb_array_elements(current_pools) p cross join lateral jsonb_array_elements(p->'fixtures') f
        where f->>'status'<>'played'
      ) then raise exception 'Resolve unplayed fixtures or explicitly confirm they will stay unplayed'; end if;
      next_state:='completed';
    when 'next_round' then
      next_pools:=private.native_club_league_promote(current_pools,next_promote);
      next_state:='draft';
      previous_rounds:=season.rounds;
      current_number:=current_number+1;
  end case;

  next_rounds:=previous_rounds||jsonb_build_array(jsonb_build_object(
    'number',greatest(current_number,1),'state',next_state,'pools',next_pools));
  if next_rounds=season.rounds and next_promote=season.promote_count then
    return private.native_club_league_snapshot(p_event,season.revision,season.promote_count,season.rounds);
  end if;

  public_change:=next_state in ('published','completed');
  insert into private.native_club_leagues as saved (event_id,revision,promote_count,rounds,published_revision,published_promote_count)
  values(p_event,season.revision+1,next_promote,next_rounds,
    case when public_change then season.revision+1 else coalesce(season.published_revision,0) end,
    case when public_change then next_promote else coalesce(season.published_promote_count,1) end)
  on conflict(event_id) do update set revision=excluded.revision,promote_count=excluded.promote_count,rounds=excluded.rounds,
    published_revision=excluded.published_revision,published_promote_count=excluded.published_promote_count
  returning saved.* into season;
  return private.native_club_league_snapshot(p_event,season.revision,season.promote_count,season.rounds);
end $$;

create function public.get_public_native_club_league(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.native_club_league_snapshot(p_event,l.published_revision,l.published_promote_count,released.rounds)
  from private.native_club_leagues l join public.calendar c on c.id=l.event_id
  cross join lateral (
    select jsonb_agg(r.value order by r.position) rounds
    from jsonb_array_elements(l.rounds) with ordinality r(value,position)
    where r.value->>'state' in ('published','completed')
  ) released
  where l.event_id=p_event and l.published_revision>0 and released.rounds is not null
    and private.native_club_league_calendar_public(c)
$$;

revoke all on function private.native_league_event_context(bigint,boolean,text),private.native_club_league_event(bigint,boolean),
  private.native_club_league_calendar_eligible(public.calendar),private.native_club_league_calendar_public(public.calendar),
  private.native_club_league_snapshot(bigint,integer,integer,jsonb)
  from public,anon,authenticated,service_role;
revoke all on function public.get_native_club_league(bigint),public.manage_native_club_league(bigint,integer,text,jsonb),
  public.get_public_native_club_league(bigint) from public,anon,authenticated,service_role;
grant execute on function public.get_native_club_league(bigint),public.manage_native_club_league(bigint,integer,text,jsonb) to authenticated;
grant execute on function public.get_public_native_club_league(bigint) to anon,authenticated;
notify pgrst,'reload schema';
