-- Team league applications and approval live entirely in the native league.
alter table private.native_team_leagues
  add column signup_configured boolean not null default false,
  add column signup_open boolean not null default false,
  add constraint native_team_league_signup_configured check (not signup_open or signup_configured);

create table private.native_team_league_registration_requests (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null references private.native_team_leagues(event_id) on delete cascade,
  player_id bigint not null,
  player_name text not null,
  team_id uuid not null,
  team_name text not null,
  status text not null default 'pending' check (status in ('pending','approved','declined','withdrawn')),
  revision integer not null default 1 check (revision>0),
  unique(event_id,player_id)
);
alter table private.native_team_league_registration_requests enable row level security;
revoke all on private.native_team_league_registration_requests from public,anon,authenticated,service_role;

create function private.native_team_league_registration_visible(p_calendar public.calendar)
returns boolean language sql stable set search_path='' as $$
  select p_calendar.id is not null and p_calendar.is_manual is true and p_calendar.is_league is true
    and p_calendar.is_visible is distinct from false and p_calendar.is_weekly is distinct from true
    and p_calendar.is_quick_event is distinct from true and p_calendar.event_status is distinct from 'cancelled'
    and (p_calendar.sanction_status is null or p_calendar.sanction_status='approved')
    and coalesce(p_calendar.registration_access,'public')='public'
$$;

create function private.native_team_league_registration_window(p_calendar public.calendar,p_now timestamptz)
returns boolean language sql stable set search_path='' as $$
  select coalesce(p_calendar.event_status,'') not in ('closed','finished','completed')
    and coalesce(p_calendar.end_date::date,p_calendar.start_date::date,(p_now at time zone 'Africa/Johannesburg')::date)
      >= (p_now at time zone 'Africa/Johannesburg')::date
    and (p_calendar.registration_closes_at is null or p_calendar.registration_closes_at::timestamptz>p_now)
$$;

create function private.native_team_league_registration_open(p_calendar public.calendar,p_season private.native_team_leagues,p_now timestamptz)
returns boolean language sql stable set search_path='' as $$
  select p_season.signup_open and p_season.state='draft' and p_season.fixtures='[]'::jsonb
    and private.native_team_league_registration_visible(p_calendar)
    and private.native_team_league_registration_window(p_calendar,p_now)
    and (p_calendar.registration_opens_at is null or p_calendar.registration_opens_at::timestamptz<=p_now)
$$;

create function private.native_team_league_registration_player(p_lock boolean)
returns bigint language plpgsql set search_path='' as $$
declare address text:=nullif(lower(btrim(auth.email())),''); player_id bigint; matches bigint; eligible boolean;
begin
  if private.permission_actor_active() is distinct from true or address is null then return null; end if;
  if p_lock then
    perform 1 from public.players p where lower(btrim(p.email))=address order by p.id for share;
  end if;
  select count(*),min(p.id),bool_and(p.approved is true and p.account_type='player' and nullif(btrim(p.name),'') is not null)
    into matches,player_id,eligible from public.players p where lower(btrim(p.email))=address;
  return case when matches=1 and eligible is true then player_id end;
end $$;

create function private.native_team_league_registration_roster_team(p_teams jsonb,p_player bigint)
returns uuid language sql immutable set search_path='' as $$
  select (t->>'id')::uuid from jsonb_array_elements(p_teams) t
  where t->'players' @> jsonb_build_array(jsonb_build_object('id',p_player::text))
$$;

create function private.native_team_league_registration_mine(p_season private.native_team_leagues,p_player bigint)
returns jsonb language plpgsql stable set search_path='' as $$
declare request private.native_team_league_registration_requests; rostered uuid;
begin
  select r.* into request from private.native_team_league_registration_requests r
    where r.event_id=p_season.event_id and r.player_id=p_player;
  rostered:=private.native_team_league_registration_roster_team(p_season.teams,p_player);
  return jsonb_build_object('eventId',p_season.event_id,
    'status',case when rostered is not null and request.status is distinct from 'approved' then 'rostered'
      else coalesce(request.status,'none') end,
    'teamId',coalesce(rostered,request.team_id),'revision',coalesce(request.revision,0));
end $$;

create function private.native_team_league_registration_admin(p_season private.native_team_leagues)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('eventId',p_season.event_id,'seasonRevision',p_season.revision,
    'open',p_season.signup_open,'configured',p_season.signup_configured,
    'requests',coalesce((select jsonb_agg(jsonb_build_object(
      'id',r.id,'revision',r.revision,'playerId',r.player_id::text,'name',r.player_name,
      'teamId',r.team_id,'teamName',coalesce(t.value->>'name',r.team_name),'status',r.status
    ) order by case when r.status='pending' then 0 else 1 end,lower(r.player_name),r.player_id)
    from private.native_team_league_registration_requests r
    left join jsonb_array_elements(p_season.teams) t(value) on t.value->>'id'=r.team_id::text
    where r.event_id=p_season.event_id),'[]'::jsonb))
$$;

create function private.guard_native_team_league_registration()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.fixtures<>'[]'::jsonb and old.fixtures='[]'::jsonb then
    if new.signup_open or exists(select 1 from private.native_team_league_registration_requests r
      where r.event_id=new.event_id and r.status='pending') then
      raise exception 'Close league signup and review pending requests before generating fixtures';
    end if;
  end if;
  if new.teams is distinct from old.teams and exists (
    select 1 from private.native_team_league_registration_requests r
    where r.event_id=new.event_id and (
      (r.status='pending' and (
        not new.teams @> jsonb_build_array(jsonb_build_object('id',r.team_id::text))
        or private.native_team_league_registration_roster_team(new.teams,r.player_id) is not null
      )) or (r.status='approved' and
        private.native_team_league_registration_roster_team(new.teams,r.player_id) is distinct from r.team_id)
    )
  ) then raise exception 'Resolve the affected league signup request before changing its team or roster'; end if;
  return new;
end $$;
create trigger guard_native_team_league_registration before update of teams,fixtures on private.native_team_leagues
for each row execute function private.guard_native_team_league_registration();

create function public.get_public_native_team_league_registration(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('eventId',s.event_id,
    'open',private.native_team_league_registration_open(c,s,statement_timestamp()),
    'teams',coalesce((select jsonb_agg(jsonb_build_object('id',t.value->'id','name',t.value->'name') order by t.ordinality)
      from jsonb_array_elements(s.teams) with ordinality t(value,ordinality)),'[]'::jsonb))
  from private.native_team_leagues s join public.calendar c on c.id=s.event_id
  where s.event_id=p_event and s.signup_configured and private.native_team_league_registration_visible(c)
$$;

create function public.get_my_native_team_league_registration(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare season private.native_team_leagues; player_id bigint;
begin
  player_id:=private.native_team_league_registration_player(false);
  if player_id is null then return null; end if;
  select s.* into season from private.native_team_leagues s join public.calendar c on c.id=s.event_id
    where s.event_id=p_event and s.signup_configured and private.native_team_league_registration_visible(c);
  if not found then return null; end if;
  return private.native_team_league_registration_mine(season,player_id);
end $$;

create function public.save_my_native_team_league_registration(p_event bigint,p_team uuid,p_expected_revision integer,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  event public.calendar; season private.native_team_leagues; request private.native_team_league_registration_requests;
  applicant bigint; name text; team jsonb;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'Sign in with an approved 4M player profile' using errcode='42501';
  end if;
  if p_action is null or p_action not in ('request','withdraw') or p_expected_revision is null or p_expected_revision<0 then
    raise exception 'Choose a valid signup action and receipt revision';
  end if;
  select c.* into event from public.calendar c where c.id=p_event for share;
  if private.native_team_league_registration_visible(event) is distinct from true then
    raise exception 'League signup is unavailable for this event' using errcode='42501';
  end if;
  select s.* into season from private.native_team_leagues s where s.event_id=p_event for update;
  if not found or not season.signup_configured or season.state<>'draft' or season.fixtures<>'[]'::jsonb then
    raise exception 'League signup is unavailable for this event' using errcode='42501';
  end if;
  applicant:=private.native_team_league_registration_player(true);
  if applicant is null then raise exception 'Sign in with an approved 4M player profile' using errcode='42501'; end if;
  select r.* into request from private.native_team_league_registration_requests r
    where r.event_id=p_event and r.player_id=applicant for update;
  if coalesce(request.revision,0)<>p_expected_revision then
    raise exception 'The signup request changed. Reload it before continuing' using errcode='40001';
  end if;

  if p_action='withdraw' then
    if request.id is null or request.status not in ('pending','withdrawn')
      or (p_team is not null and p_team<>request.team_id) then
      raise exception 'Only your pending league signup request can be withdrawn';
    end if;
    if request.status='pending' then
      update private.native_team_league_registration_requests r set status='withdrawn',revision=r.revision+1 where r.id=request.id;
    end if;
  else
    if private.native_team_league_registration_open(event,season,clock_timestamp()) is distinct from true then
      raise exception 'League signup is closed';
    end if;
    if private.native_team_league_registration_roster_team(season.teams,applicant) is not null then
      raise exception 'You are already on a team for this league';
    end if;
    select t into team from jsonb_array_elements(season.teams) t where t->>'id'=p_team::text;
    if team is null then raise exception 'Choose a team from this league'; end if;
    if request.status='pending' and request.team_id=p_team then
      return private.native_team_league_registration_mine(season,applicant);
    end if;
    if request.id is not null and request.status not in ('withdrawn','declined') then
      raise exception 'Withdraw your pending request before choosing a different league team';
    end if;
    select btrim(p.name) into name from public.players p where p.id=applicant;
    if request.id is null then
      insert into private.native_team_league_registration_requests(event_id,player_id,player_name,team_id,team_name)
        values(p_event,applicant,name,p_team,team->>'name');
    else
      update private.native_team_league_registration_requests r
        set status='pending',revision=r.revision+1,player_name=name,team_id=p_team,team_name=team->>'name' where r.id=request.id;
    end if;
  end if;
  return private.native_team_league_registration_mine(season,applicant);
end $$;

create function public.get_native_team_league_registration(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare season private.native_team_leagues;
begin
  perform private.native_team_league_event(p_event,false);
  select s.* into season from private.native_team_leagues s where s.event_id=p_event;
  if not found then return null; end if;
  return private.native_team_league_registration_admin(season);
end $$;

create function public.manage_native_team_league_registration(
  p_event bigint,p_expected_revision integer,p_action text,p_request uuid,p_expected_request_revision integer
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  event public.calendar; season private.native_team_leagues; request private.native_team_league_registration_requests;
  team jsonb; team_players jsonb; player public.players; rostered uuid; next_status text;
begin
  event:=private.native_team_league_event(p_event,true);
  if p_action is null or p_action not in ('open','close','approve','decline') or p_expected_revision is null or p_expected_revision<0
    or (p_action in ('open','close') and (p_request is not null or p_expected_request_revision is not null))
    or (p_action in ('approve','decline') and (p_request is null or p_expected_request_revision is null or p_expected_request_revision<1))
    then raise exception 'Review the league and request revisions before continuing'; end if;
  select s.* into season from private.native_team_leagues s where s.event_id=p_event for update;
  if not found or season.state<>'draft' or season.fixtures<>'[]'::jsonb then
    raise exception 'Review league signup on a draft league before generating fixtures';
  end if;
  if season.revision<>p_expected_revision then
    raise exception 'The league changed. Reload it before continuing' using errcode='40001';
  end if;

  if p_action='open' then
    if jsonb_array_length(season.teams)<2 or not private.native_team_league_registration_visible(event)
      or not private.native_team_league_registration_window(event,clock_timestamp()) then
      raise exception 'Set up the teams and make the event available before opening league signup';
    end if;
    if season.signup_open then return private.native_team_league_registration_admin(season); end if;
    season.signup_configured:=true;
    season.signup_open:=true;
  elsif p_action='close' then
    if not season.signup_open then return private.native_team_league_registration_admin(season); end if;
    season.signup_open:=false;
  else
    select r.* into request from private.native_team_league_registration_requests r
      where r.event_id=p_event and r.id=p_request for update;
    if not found then raise exception 'Choose a signup request from this league' using errcode='42501'; end if;
    if request.revision<>p_expected_request_revision then
      raise exception 'The signup request changed. Reload it before continuing' using errcode='40001';
    end if;
    next_status:=case when p_action='approve' then 'approved' else 'declined' end;
    if request.status=next_status then return private.native_team_league_registration_admin(season); end if;
    if request.status<>'pending' and not (request.status='approved' and p_action='decline') then
      raise exception 'The signup request is no longer available for this review';
    end if;
    select t into team from jsonb_array_elements(season.teams) t where t->>'id'=request.team_id::text;
    if team is null then raise exception 'The requested league team is unavailable'; end if;
    if p_action='approve' then
      select p.* into player from public.players p where p.id=request.player_id for share;
      if player.approved is distinct from true or player.account_type is distinct from 'player'
        or nullif(btrim(player.name),'') is null or nullif(btrim(player.email),'') is null
        or exists(select 1 from public.players p where p.id<>player.id and lower(btrim(p.email))=lower(btrim(player.email))) then
        raise exception 'The applicant needs a unique approved 4M player profile';
      end if;
      if private.native_team_league_registration_roster_team(season.teams,request.player_id) is not null then
        raise exception 'This player is already rostered on a league team';
      end if;
      if jsonb_array_length(team->'players')>=64 then raise exception 'The requested league team is full'; end if;
      request.player_name:=btrim(player.name);
      team_players:=(team->'players')||jsonb_build_array(jsonb_build_object('id',request.player_id::text,'name',request.player_name));
    elsif request.status='approved' then
      rostered:=private.native_team_league_registration_roster_team(season.teams,request.player_id);
      if rostered is distinct from request.team_id or team->>'captainId'=request.player_id::text
        or jsonb_array_length(team->'players')<=2 then
        raise exception 'Assign a different captain and keep two other players before removing an approved signup';
      end if;
      select jsonb_agg(m.value order by m.ordinality) into team_players
      from jsonb_array_elements(team->'players') with ordinality m(value,ordinality) where m.value->>'id'<>request.player_id::text;
    end if;
    update private.native_team_league_registration_requests r
      set status=next_status,revision=r.revision+1,player_name=request.player_name,team_name=team->>'name'
      where r.id=request.id;
    if team_players is not null then
      select jsonb_agg(case when t.value->>'id'=request.team_id::text then t.value||jsonb_build_object('players',team_players)
        else t.value end order by t.ordinality) into season.teams from jsonb_array_elements(season.teams) with ordinality t(value,ordinality);
    end if;
  end if;
  update private.native_team_leagues s set revision=s.revision+1,teams=season.teams,
    signup_configured=season.signup_configured,signup_open=season.signup_open where s.event_id=p_event returning s.* into season;
  return private.native_team_league_registration_admin(season);
end $$;

revoke all on function private.native_team_league_registration_visible(public.calendar),
  private.native_team_league_registration_window(public.calendar,timestamptz),
  private.native_team_league_registration_open(public.calendar,private.native_team_leagues,timestamptz),
  private.native_team_league_registration_player(boolean),private.native_team_league_registration_roster_team(jsonb,bigint),
  private.native_team_league_registration_mine(private.native_team_leagues,bigint),
  private.native_team_league_registration_admin(private.native_team_leagues),private.guard_native_team_league_registration()
  from public,anon,authenticated,service_role;
revoke all on function public.get_public_native_team_league_registration(bigint),public.get_my_native_team_league_registration(bigint),
  public.save_my_native_team_league_registration(bigint,uuid,integer,text),public.get_native_team_league_registration(bigint),
  public.manage_native_team_league_registration(bigint,integer,text,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_public_native_team_league_registration(bigint) to anon,authenticated;
grant execute on function public.get_my_native_team_league_registration(bigint),
  public.save_my_native_team_league_registration(bigint,uuid,integer,text),public.get_native_team_league_registration(bigint),
  public.manage_native_team_league_registration(bigint,integer,text,uuid,integer) to authenticated;
notify pgrst,'reload schema';
