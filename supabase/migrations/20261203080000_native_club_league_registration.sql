-- Registration is opt-in for each Club League round. Requests remain separate from the draw roster.
create table private.native_club_signup (
  event_id bigint not null references private.native_club_leagues(event_id) on delete cascade,
  round_number integer not null check (round_number>0),
  revision integer not null default 1 check (revision>0),
  entry_size integer not null check (entry_size in (1,2)),
  is_open boolean not null,
  primary key(event_id,round_number)
);
create table private.native_club_signup_requests (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null,
  round_number integer not null,
  revision integer not null default 1 check (revision>0),
  player_id bigint not null check (player_id>0),
  partner_id bigint check (partner_id>0 and partner_id<>player_id),
  players jsonb not null check (jsonb_typeof(players)='array' and jsonb_array_length(players) between 1 and 2),
  status text not null check (status in ('invited','pending','approved','declined','withdrawn')),
  merged_into uuid,
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (event_id,round_number) references private.native_club_signup(event_id,round_number) on delete cascade
);
create unique index native_club_signup_active_player on private.native_club_signup_requests(event_id,round_number,player_id)
  where status in ('invited','pending','approved');
create unique index native_club_signup_active_partner on private.native_club_signup_requests(event_id,round_number,partner_id)
  where status in ('invited','pending','approved') and partner_id is not null;
create index native_club_signup_requests_event on private.native_club_signup_requests(event_id,round_number);
create index native_club_signup_player_email_lookup on public.players(lower(btrim(email)));
alter table private.native_club_signup enable row level security;
alter table private.native_club_signup_requests enable row level security;
revoke all on private.native_club_signup,private.native_club_signup_requests from public,anon,authenticated,service_role;

create function private.native_club_signup_editable(p_round jsonb) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(p_round->>'state'='draft' and not exists(
    select 1 from jsonb_array_elements(p_round->'pools') p where p->'fixtures'<>'[]'::jsonb
  ),false)
$$;

create function private.native_club_signup_open(
  p_event public.calendar,p_round jsonb,p_signup private.native_club_signup,p_now timestamptz
) returns boolean language sql stable set search_path='' as $$
  select coalesce(p_signup.is_open and private.native_club_signup_editable(p_round)
    and private.native_club_league_calendar_public(p_event)
    and private.native_team_league_registration_window(p_event,p_now)
    and (p_event.registration_opens_at is null or p_event.registration_opens_at<=p_now),false)
$$;

create function private.native_club_signup_roster(p_round jsonb,p_player bigint) returns jsonb
language sql immutable set search_path='' as $$
  select e->'players'
  from jsonb_array_elements(p_round->'pools') p cross join lateral jsonb_array_elements(p->'entries') e
  where e->'players' @> jsonb_build_array(jsonb_build_object('id',p_player::text))
$$;

-- Self-service players must be able to authenticate as the exact directory row.
-- Manual Club League rosters still use the existing approved-player rules.
create function private.native_club_signup_player_eligible(p_player public.players) returns boolean
language sql stable set search_path='' as $$
  select p_player.id>0 and p_player.approved is true and p_player.account_type='player'
    and char_length(btrim(p_player.name)) between 1 and 150 and p_player.name !~ '[[:cntrl:]]'
    and nullif(btrim(p_player.email),'') is not null
    and not exists (
      select 1 from public.players p
      where p.id<>p_player.id and lower(btrim(p.email))=lower(btrim(p_player.email))
    )
$$;

create function private.native_club_signup_conflict(p_event bigint,p_round integer,p_players bigint[],p_skip uuid[] default '{}')
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from private.native_club_signup_requests r
    where r.event_id=p_event and r.round_number=p_round and r.status in ('invited','pending','approved')
      and (r.player_id=any(p_players) or r.partner_id=any(p_players)) and not (r.id=any(p_skip)))
$$;

create function private.native_club_signup_receipt(p_request private.native_club_signup_requests)
returns jsonb language sql immutable set search_path='' as $$
  select case when p_request.id is not null then jsonb_build_object('id',p_request.id,'revision',p_request.revision,
    'status',p_request.status,'inviterId',p_request.player_id::text,'players',p_request.players) end
$$;

create function private.native_club_signup_request_for(p_event bigint,p_round integer,p_player bigint)
returns private.native_club_signup_requests language sql stable set search_path='' as $$
  select r from private.native_club_signup_requests r
    where r.event_id=p_event and r.round_number=p_round and r.merged_into is null
      and (p_player=r.player_id or p_player=r.partner_id)
    order by (r.status in ('invited','pending','approved')) desc,r.updated_at desc,r.id desc limit 1
$$;

create function private.native_club_signup_mine(
  p_round jsonb,p_signup private.native_club_signup,p_player bigint,p_request private.native_club_signup_requests
) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('eventId',p_signup.event_id::text,'round',p_signup.round_number,'signupRevision',p_signup.revision,
    'playerId',p_player::text,'rostered',private.native_club_signup_roster(p_round,p_player) is not null,
    'request',private.native_club_signup_receipt(p_request))
$$;

create function private.native_club_signup_admin(p_event bigint,p_season private.native_club_leagues)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('eventId',p_event::text,'round',coalesce((current_round->>'number')::integer,1),
    'seasonRevision',coalesce(p_season.revision,0),'signupRevision',coalesce(s.revision,0),'configured',s.event_id is not null,
    'open',coalesce(s.is_open,false),'editable',p_season.event_id is null or private.native_club_signup_editable(current_round),
    'entrySize',s.entry_size,'requests',coalesce((
      select jsonb_agg(private.native_club_signup_receipt(r) order by r.updated_at desc,r.id)
      from private.native_club_signup_requests r where r.event_id=p_event and r.round_number=s.round_number and r.merged_into is null
    ),'[]'::jsonb))
  from (select p_season.rounds->-1 current_round) d
  left join private.native_club_signup s on s.event_id=p_event and s.round_number=(current_round->>'number')::integer
$$;

create function public.get_public_native_club_league_registration(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('eventId',s.event_id::text,'round',s.round_number,'entrySize',s.entry_size,
    'open',private.native_club_signup_open(c,l.rounds->-1,s,statement_timestamp()))
  from private.native_club_signup s join private.native_club_leagues l on l.event_id=s.event_id
    join public.calendar c on c.id=l.event_id
  where s.event_id=p_event and s.round_number=(l.rounds->-1->>'number')::integer and private.native_club_league_calendar_public(c)
$$;

create function public.get_my_native_club_league_registration(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor_player bigint:=private.native_team_league_registration_player(false);
  draft jsonb; signup private.native_club_signup;
begin
  if actor_player is null then return null; end if;
  select l.rounds->-1 into draft from private.native_club_leagues l join public.calendar c on c.id=l.event_id
  where l.event_id=p_event and private.native_club_league_calendar_public(c);
  select s.* into signup from private.native_club_signup s where s.event_id=p_event and s.round_number=(draft->>'number')::integer;
  if not found then return null; end if;
  return private.native_club_signup_mine(draft,signup,actor_player,
    private.native_club_signup_request_for(p_event,signup.round_number,actor_player));
end $$;

create function public.search_native_club_league_partners(p_event bigint,p_round integer,p_query text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor_player bigint:=private.native_team_league_registration_player(false); term text:=coalesce(lower(btrim(p_query)),'');
  event public.calendar; draft jsonb; signup private.native_club_signup; candidates jsonb;
begin
  if actor_player is null or char_length(term) not between 2 and 120 then return '[]'::jsonb;end if;
  select c.* into event from public.calendar c where c.id=p_event;
  select l.rounds->-1 into draft from private.native_club_leagues l where l.event_id=p_event;
  select s.* into signup from private.native_club_signup s
    where s.event_id=p_event and s.round_number=p_round and s.round_number=(draft->>'number')::integer;
  if signup.entry_size is distinct from 2 or not private.native_club_signup_open(event,draft,signup,statement_timestamp())
    or private.native_club_signup_roster(draft,actor_player) is not null
    or private.native_club_signup_conflict(p_event,p_round,array[actor_player]) then return '[]'::jsonb;end if;
  select jsonb_agg(jsonb_build_object('id',candidate.id::text,'name',candidate.name) order by candidate.name,candidate.id) into candidates
  from (
    select p.id,btrim(p.name) name from public.players p
    where p.id<>actor_player and position(term in lower(p.name))>0
      and private.native_club_signup_player_eligible(p) and private.native_club_signup_roster(draft,p.id) is null
      and not private.native_club_signup_conflict(p_event,p_round,array[p.id])
    order by btrim(p.name),p.id limit 20
  ) candidate;
  return coalesce(candidates,'[]'::jsonb);
end $$;

create function public.save_my_native_club_league_registration(
  p_event bigint,p_round integer,p_expected_signup_revision integer,p_request uuid,
  p_expected_revision integer,p_action text,p_partner bigint
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; draft jsonb; signup private.native_club_signup; own private.native_club_signup_requests;
  actor_player bigint; players jsonb; next_status text;
begin
  if private.permission_actor_active() is distinct from true then raise exception 'An active player session is required' using errcode='42501';end if;
  if p_event is null or p_event<1 or p_round is null or p_round<1 or p_expected_signup_revision is null or p_expected_signup_revision<1
    or p_expected_revision is null or p_expected_revision<0 or p_action is null or p_action not in ('request','accept','decline','withdraw')
    or (p_request is null)<>(p_expected_revision=0) or (p_action<>'request' and (p_request is null or p_partner is not null)) then
    raise exception 'Review your current Club League signup request' using errcode='22023';
  end if;
  select c.* into event from public.calendar c where c.id=p_event for no key update;
  if private.native_club_league_calendar_public(event) is distinct from true then
    raise exception 'This Club League signup is unavailable' using errcode='42501';
  end if;
  select l.rounds->-1 into draft from private.native_club_leagues l where l.event_id=p_event for update;
  select s.* into signup from private.native_club_signup s where s.event_id=p_event and s.round_number=p_round for update;
  if (draft->>'number')::integer is distinct from p_round or not private.native_club_signup_editable(draft)
    or signup.revision is distinct from p_expected_signup_revision then
    raise exception 'The Club League signup changed. Reload it before continuing' using errcode='40001';
  end if;
  actor_player:=private.native_team_league_registration_player(true);
  if actor_player is null then raise exception 'An approved 4M player is required' using errcode='42501';end if;
  own:=private.native_club_signup_request_for(p_event,p_round,actor_player);
  if own.id is distinct from p_request or coalesce(own.revision,0)<>p_expected_revision then
    raise exception 'The Club League request changed. Reload it before continuing' using errcode='40001';
  end if;

  if p_action='request' then
    if not private.native_club_signup_open(event,draft,signup,clock_timestamp()) then
      raise exception 'Requests for this Club League round are closed' using errcode='42501';
    end if;
    if p_partner is not null and (signup.entry_size<>2 or p_partner<1 or p_partner=actor_player) then
      raise exception 'Choose a different approved doubles partner' using errcode='22023';
    end if;
    if private.native_club_signup_conflict(p_event,p_round,array[actor_player,p_partner])
      or private.native_club_signup_roster(draft,actor_player) is not null
      or (p_partner is not null and private.native_club_signup_roster(draft,p_partner) is not null) then
      raise exception 'A player already has a Club League entry or request' using errcode='40001';
    end if;
    -- Lock both approved directory records before storing the exact invitation.
    perform 1 from public.players p where p.id in (actor_player,p_partner) order by p.id for share;
    select jsonb_agg(jsonb_build_object('id',p.id::text,'name',btrim(p.name)) order by (p.id=actor_player) desc)
      into players from public.players p where p.id in (actor_player,p_partner) and private.native_club_signup_player_eligible(p);
    if coalesce(jsonb_array_length(players),0)<>(case when p_partner is null then 1 else 2 end) then
      raise exception 'Choose eligible 4M players before requesting entry' using errcode='42501';
    end if;
    insert into private.native_club_signup_requests(event_id,round_number,player_id,partner_id,status,players)
    values(p_event,p_round,actor_player,p_partner,case when p_partner is null then 'pending' else 'invited' end,players)
    returning * into own;
  else
    if p_action='withdraw' then
      if own.status not in ('invited','pending') or
        (own.player_id is distinct from actor_player and (own.status is distinct from 'pending' or own.partner_id is distinct from actor_player)) then
        raise exception 'Only an eligible member can withdraw this open entry' using errcode='42501';
      end if;
      next_status:='withdrawn';
    else
      if own.partner_id is distinct from actor_player or own.status is distinct from 'invited' then
        raise exception 'Only the invited player may answer this open invitation' using errcode='42501';
      end if;
      if p_action='accept' then
        perform 1 from public.players p where p.id in (own.player_id,own.partner_id) order by p.id for share;
        if (select count(*) from public.players p where p.id in (own.player_id,own.partner_id)
          and private.native_club_signup_player_eligible(p))<>2 then
          raise exception 'Both players need an eligible 4M account to accept this invitation' using errcode='42501';
        end if;
      end if;
      next_status:=case p_action when 'accept' then 'pending' else 'declined' end;
    end if;
    select r.* into own from private.native_club_signup_requests r
      where r.event_id=p_event and r.round_number=p_round and r.id=p_request for update;
    update private.native_club_signup_requests r
    set status=next_status,revision=r.revision+1,updated_at=clock_timestamp()
    where r.id=own.id returning r.* into own;
  end if;
  return private.native_club_signup_mine(draft,signup,actor_player,own);
end $$;

create function public.get_native_club_league_registration(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare season private.native_club_leagues;
begin
  perform private.native_club_league_event(p_event,false);
  select l.* into season from private.native_club_leagues l where l.event_id=p_event;
  return private.native_club_signup_admin(p_event,season);
end $$;

-- Compare exact participants, independent of name changes, order or entry UUID.
create function private.native_club_signup_same_players(p_rostered jsonb,p_requested jsonb) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(jsonb_array_length(p_rostered)=jsonb_array_length(p_requested) and not exists (
    select 1 from jsonb_array_elements(p_requested) member
    where not (p_rostered @> jsonb_build_array(jsonb_build_object('id',member->>'id')))
  ),false)
$$;

create function public.manage_native_club_league_registration(
  p_event bigint,p_round integer,p_expected_season_revision integer,p_expected_signup_revision integer,p_action text,p_data jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; season private.native_club_leagues; draft jsonb; signup private.native_club_signup;
  request private.native_club_signup_requests; partner_request private.native_club_signup_requests;
  request_id uuid; partner_request_id uuid; request_revision integer; partner_revision integer;
  selected_size integer; selected_open boolean; registered_players jsonb; partner_roster jsonb;
begin
  if p_event is null or p_event<1 or p_round is null or p_round<1
    or p_expected_season_revision is null or p_expected_season_revision<0
    or p_expected_signup_revision is null or p_expected_signup_revision<0
    or p_action is null or p_action not in ('configure','pair','approve','decline') or jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Review the current Club League signup action' using errcode='22023';
  end if;
  event:=private.native_club_league_event(p_event,true);
  select l.* into season from private.native_club_leagues l where l.event_id=p_event for update;
  draft:=season.rounds->-1;
  select s.* into signup from private.native_club_signup s where s.event_id=p_event and s.round_number=p_round for update;
  if coalesce(season.revision,0)<>p_expected_season_revision or coalesce((draft->>'number')::integer,1)<>p_round
    or coalesce(signup.revision,0)<>p_expected_signup_revision then
    raise exception 'The Club League signup changed. Reload it before continuing' using errcode='40001';
  end if;
  if not private.native_club_signup_editable(draft) and not (season.event_id is null and p_action='configure') then
    raise exception 'Manage signup before generating the round fixtures';
  end if;

  if p_action='configure' then
    if p_data-array['entrySize','open']<>'{}'::jsonb or jsonb_typeof(p_data->'open') is distinct from 'boolean' then
      raise exception 'Choose singles or doubles and whether signup is open' using errcode='22023';
    end if;
    selected_size:=private.native_team_league_integer(p_data->'entrySize',1,2);
    selected_open:=(p_data->>'open')::boolean;
    if selected_open and (private.native_club_league_calendar_public(event) is distinct from true
      or private.native_team_league_registration_window(event,clock_timestamp()) is distinct from true) then
      raise exception 'Open signup on a public, approved Club League within its registration dates' using errcode='42501';
    end if;
    if (signup.entry_size is not null and signup.entry_size<>selected_size and exists (
      select 1 from private.native_club_signup_requests r where r.event_id=p_event and r.round_number=p_round
    )) or exists (
      select 1 from jsonb_array_elements(draft->'pools') p cross join lateral jsonb_array_elements(p->'entries') e
      where jsonb_array_length(e->'players')<>selected_size
    ) then raise exception 'Keep the entry format once players or requests exist';end if;
    if season.event_id is null then
      insert into private.native_club_leagues(event_id,revision,promote_count,rounds,published_revision,published_promote_count)
      values(p_event,1,1,'[{"number":1,"state":"draft","pools":[]}]',0,1) returning * into season;
    end if;
    insert into private.native_club_signup as s(event_id,round_number,entry_size,is_open)
    values(p_event,p_round,selected_size,selected_open)
    on conflict(event_id,round_number) do update set
      entry_size=excluded.entry_size,is_open=excluded.is_open,revision=s.revision+1;
    return private.native_club_signup_admin(p_event,season);
  end if;

  if signup.revision is null or p_data-'id'-'revision'-'partnerRequestId'-'partnerRevision'<>'{}'::jsonb
    or jsonb_typeof(p_data->'id') is distinct from 'string'
    or (p_action<>'pair' and (p_data ?| array['partnerRequestId','partnerRevision'])) then
    raise exception 'Choose the exact signup request to review' using errcode='22023';
  end if;
  request_id:=(p_data->>'id')::uuid;
  request_revision:=private.native_team_league_integer(p_data->'revision',1,2147483647);
  if p_action='pair' then
    if jsonb_typeof(p_data->'partnerRequestId') is distinct from 'string' then
      raise exception 'Choose two exact requests seeking doubles partners' using errcode='22023';
    end if;
    partner_request_id:=(p_data->>'partnerRequestId')::uuid;
    partner_revision:=private.native_team_league_integer(p_data->'partnerRevision',1,2147483647);
    if partner_request_id=request_id then raise exception 'Choose two different requests' using errcode='22023';end if;
  end if;
  perform 1 from private.native_club_signup_requests r
  where r.event_id=p_event and r.round_number=p_round and r.id in (request_id,partner_request_id) order by r.id for update;
  select r.* into request from private.native_club_signup_requests r
    where r.event_id=p_event and r.round_number=p_round and r.id=request_id and r.merged_into is null;
  if request.revision is distinct from request_revision then
    raise exception 'The Club League request changed. Reload it before continuing' using errcode='40001';
  end if;

  if p_action='pair' then
    select r.* into partner_request from private.native_club_signup_requests r
      where r.event_id=p_event and r.round_number=p_round and r.id=partner_request_id and r.merged_into is null;
    if partner_request.revision is distinct from partner_revision then
      raise exception 'The partner request changed. Reload it before continuing' using errcode='40001';
    end if;
    if signup.entry_size<>2 or request.status<>'pending' or partner_request.status<>'pending'
      or request.partner_id is not null or partner_request.partner_id is not null then
      raise exception 'Choose two pending requests that still need a doubles partner';
    end if;
    perform 1 from public.players p where p.id in (request.player_id,partner_request.player_id) order by p.id for share;
    if (select count(*) from public.players p where p.id in (request.player_id,partner_request.player_id)
      and private.native_club_signup_player_eligible(p))<>2 then
      raise exception 'Both players need an eligible 4M account to pair these requests';
    end if;
    update private.native_club_signup_requests r set status='withdrawn',merged_into=request.id,
      revision=r.revision+1,updated_at=clock_timestamp() where r.id=partner_request.id;
    update private.native_club_signup_requests r set partner_id=partner_request.player_id,
      players=request.players||partner_request.players,revision=r.revision+1,updated_at=clock_timestamp() where r.id=request.id;
  elsif p_action='approve' then
    if request.status<>'pending' or jsonb_array_length(request.players)<>signup.entry_size then
      raise exception 'Resolve the pending partner choice before approving this entry';
    end if;
    perform 1 from public.players p where p.id in (request.player_id,request.partner_id) order by p.id for share;
    if (select count(*) from public.players p where p.id in (request.player_id,request.partner_id)
      and private.native_club_signup_player_eligible(p))<>signup.entry_size
      or private.native_club_signup_conflict(p_event,p_round,array[request.player_id,request.partner_id],array[request.id]) then
      raise exception 'Every entrant must still be an eligible, unique 4M player';
    end if;
    registered_players:=private.native_club_signup_roster(draft,request.player_id);
    partner_roster:=private.native_club_signup_roster(draft,request.partner_id);
    if (registered_players is not null or partner_roster is not null)
      and not private.native_club_signup_same_players(registered_players,request.players) then
      raise exception 'Place these players together in their exact entry before approving';
    end if;
    update private.native_club_signup_requests r set status='approved',revision=r.revision+1,updated_at=clock_timestamp() where r.id=request.id;
  else
    if request.status not in ('invited','pending','approved') then
      raise exception 'The Club League request changed. Reload it before continuing' using errcode='40001';
    end if;
    if request.status='approved' and (private.native_club_signup_roster(draft,request.player_id) is not null
      or private.native_club_signup_roster(draft,request.partner_id) is not null) then
      raise exception 'Remove the approved players from the draft roster before declining their entry';
    end if;
    update private.native_club_signup_requests r set status='declined',revision=r.revision+1,updated_at=clock_timestamp() where r.id=request.id;
  end if;
  return private.native_club_signup_admin(p_event,season);
end $$;

-- The ordinary Club League writer uses the same event lock. Manual roster
-- edits remain available, but fixture generation requires all accepted entries.
create function private.guard_native_club_signup_roster() returns trigger
language plpgsql set search_path='' as $$
declare draft jsonb:=new.rounds->-1; signup private.native_club_signup;
begin
  if draft->>'state' not in ('draft','published') or
    (old.rounds->-1->>'state'='published' and (old.rounds->-1->>'number')=(draft->>'number')) then return new;end if;
  select s.* into signup from private.native_club_signup s
    where s.event_id=new.event_id and s.round_number=(draft->>'number')::integer;
  if not found then return new;end if;
  if exists(
    select 1 from jsonb_array_elements(draft->'pools') p cross join lateral jsonb_array_elements(p->'entries') e
    where jsonb_array_length(e->'players')<>signup.entry_size
  ) then raise exception 'Use the configured singles or doubles format for every entry';end if;
  if draft->>'state'='published' or exists (
    select 1 from jsonb_array_elements(draft->'pools') p where p->'fixtures'<>'[]'::jsonb
  ) then
    if signup.is_open or exists (
      select 1 from private.native_club_signup_requests r
      where r.event_id=new.event_id and r.round_number=signup.round_number and r.status in ('invited','pending')
    ) then raise exception 'Close signup and review every pending request before generating fixtures';end if;
    if exists (
      select 1 from private.native_club_signup_requests r
      where r.event_id=new.event_id and r.round_number=signup.round_number and r.status='approved'
        and not private.native_club_signup_same_players(private.native_club_signup_roster(draft,r.player_id),r.players)
    ) then raise exception 'Place every approved signup together in its exact roster entry before generating fixtures';end if;
  end if;
  return new;
end $$;
create trigger guard_native_club_signup_roster before update of rounds on private.native_club_leagues
for each row when (old.rounds is distinct from new.rounds) execute function private.guard_native_club_signup_roster();

revoke all on function private.native_club_signup_editable(jsonb),
  private.native_club_signup_open(public.calendar,jsonb,private.native_club_signup,timestamptz),
  private.native_club_signup_roster(jsonb,bigint),private.native_club_signup_player_eligible(public.players),
  private.native_club_signup_conflict(bigint,integer,bigint[],uuid[]),
  private.native_club_signup_receipt(private.native_club_signup_requests),private.native_club_signup_request_for(bigint,integer,bigint),
  private.native_club_signup_mine(jsonb,private.native_club_signup,bigint,private.native_club_signup_requests),
  private.native_club_signup_admin(bigint,private.native_club_leagues),private.native_club_signup_same_players(jsonb,jsonb),
  private.guard_native_club_signup_roster() from public,anon,authenticated,service_role;
revoke all on function public.get_public_native_club_league_registration(bigint),
  public.get_my_native_club_league_registration(bigint),public.search_native_club_league_partners(bigint,integer,text),
  public.save_my_native_club_league_registration(bigint,integer,integer,uuid,integer,text,bigint),public.get_native_club_league_registration(bigint),
  public.manage_native_club_league_registration(bigint,integer,integer,integer,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.get_public_native_club_league_registration(bigint) to anon,authenticated;
grant execute on function public.get_my_native_club_league_registration(bigint), public.search_native_club_league_partners(bigint,integer,text),
  public.save_my_native_club_league_registration(bigint,integer,integer,uuid,integer,text,bigint),public.get_native_club_league_registration(bigint),
  public.manage_native_club_league_registration(bigint,integer,integer,integer,text,jsonb) to authenticated;

notify pgrst,'reload schema';
