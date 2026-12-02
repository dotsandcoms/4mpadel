-- Keep named drafts available for recruitment before their first roster is ready.
-- Fixture generation and publication still require the complete approved roster.
create or replace function private.native_team_league_setup(p_data jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  team jsonb; player jsonb; rule_input jsonb:=p_data->'rules'; team_input jsonb:=p_data->'teams';
  team_id text; team_name text; captain_id text; player_id text; player_name text;
  team_ids text[]:='{}'; team_names text[]:='{}'; all_players bigint[]:='{}';
  team_players jsonb; teams jsonb:='[]'; rules jsonb;
begin
  if jsonb_typeof(rule_input) is distinct from 'object' or jsonb_typeof(team_input) is distinct from 'array' then
    raise exception 'Choose league teams and scoring rules';
  end if;
  if jsonb_array_length(team_input) not between 2 and 64 then raise exception 'Set up between 2 and 64 teams'; end if;
  rules:=jsonb_build_object(
    'gamesPerFixture',private.native_team_league_integer(rule_input->'gamesPerFixture',1,32),
    'winPoints',private.native_team_league_integer(rule_input->'winPoints',0,32767),
    'drawPoints',private.native_team_league_integer(rule_input->'drawPoints',0,32767),
    'lossPoints',private.native_team_league_integer(rule_input->'lossPoints',0,32767)
  );
  for team in select value from jsonb_array_elements(team_input) loop
    team_id:=lower(team->>'id'); team_name:=btrim(team->>'name'); captain_id:=team->>'captainId';
    if jsonb_typeof(team->'id') is distinct from 'string' or team_id !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or jsonb_typeof(team->'name') is distinct from 'string' or char_length(team_name) not between 1 and 120
      or coalesce(jsonb_typeof(team->'captainId'),'null') not in ('string','null')
      or team_id=any(team_ids) or lower(team_name)=any(team_names)
      or jsonb_typeof(team->'players') is distinct from 'array' then
      raise exception 'Give each team a unique identity and name, a roster and a captain';
    end if;
    if jsonb_array_length(team->'players')>64 then
      raise exception 'A team can have up to 64 players';
    end if;
    team_players:='[]';
    for player in select value from jsonb_array_elements(team->'players') loop
      player_id:=player->>'id';
      if jsonb_typeof(player->'id') is distinct from 'string' or player_id !~ '^[1-9][0-9]{0,18}$'
        or (char_length(player_id)=19 and player_id>'9223372036854775807') then
        raise exception 'Choose registered 4M players by their profile ID';
      end if;
      if player_id::bigint=any(all_players) then raise exception 'A player can appear on only one league team'; end if;
      select btrim(p.name) into player_name from public.players_public p
      where p.id=player_id::bigint and p.approved is true and p.account_type='player';
      if not found or nullif(player_name,'') is null then raise exception 'Choose approved 4M players for the league'; end if;
      all_players:=array_append(all_players,player_id::bigint);
      team_players:=team_players||jsonb_build_array(jsonb_build_object('id',player_id,'name',player_name));
    end loop;
    if captain_id is not null and not team_players @> jsonb_build_array(jsonb_build_object('id',captain_id)) then
      raise exception 'The captain must be on the team roster';
    end if;
    teams:=teams||jsonb_build_array(jsonb_build_object('id',team_id,'name',team_name,'captainId',captain_id,'players',team_players));
    team_ids:=array_append(team_ids,team_id); team_names:=array_append(team_names,lower(team_name));
  end loop;
  return jsonb_build_object('teams',teams,'rules',rules);
end $$;

create or replace function public.manage_native_team_league_registration(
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
      if rostered is distinct from request.team_id then raise exception 'The approved roster member changed'; end if;
      if team->>'captainId'=request.player_id::text then
        raise exception 'Change or unset the captain before reversing this approval';
      end if;
      select coalesce(jsonb_agg(m.value order by m.ordinality),'[]'::jsonb) into team_players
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

create function private.guard_native_team_league_roster_ready()
returns trigger language plpgsql set search_path='' as $$
begin
  -- Draft schedule edits, results and completion do not revalidate frozen rosters.
  if not ((old.fixtures='[]'::jsonb and new.fixtures<>'[]'::jsonb)
    or (old.state='draft' and new.state='published')) then return new; end if;

  if jsonb_array_length(new.teams)<2 or exists(
    select 1 from jsonb_array_elements(new.teams) t
    where t->>'captainId' is null or jsonb_array_length(t->'players')<2
  ) then raise exception 'Every team needs at least two approved players and a captain before generating or publishing fixtures'; end if;

  -- Season writers already hold the exact season row lock. Protect the current
  -- profile approvals while the verified roster becomes eligible for play.
  perform 1 from public.players p where p.id in (
    select (m->>'id')::bigint from jsonb_array_elements(new.teams) t,jsonb_array_elements(t->'players') m
  ) order by p.id for share;
  perform private.native_team_league_setup(jsonb_build_object('teams',new.teams,'rules',new.rules));
  return new;
end $$;

create trigger guard_native_team_league_roster_ready
before update of fixtures,state on private.native_team_leagues
for each row execute function private.guard_native_team_league_roster_ready();

revoke all on function private.native_team_league_setup(jsonb),private.guard_native_team_league_roster_ready()
  from public,anon,authenticated,service_role;
