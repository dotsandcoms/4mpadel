-- Resolve an exact saved provider tournament before the server fetches its roster.
create function private.admin_event_roster_provider(p_event bigint)
returns text language sql stable set search_path='' as $$
  select link.value->>'providerId'
  from public.calendar c
  cross join lateral (select private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event) value) link
  where c.id=p_event and not coalesce(c.is_league,false) and not coalesce(c.is_quick_event,false)
    and not coalesce(c.is_weekly,false) and link.value->>'eventType'='tournament' and link.value->'conflict'='false'::jsonb
    and not exists(select from private.event_competition_handovers h where h.provider_id=link.value->>'providerId')
    and not exists(select from public.calendar other where other.id<>p_event
      and (btrim(other.rankedin_id::text)=link.value->>'providerId'
        or other.rankedin_url ilike '%/tournament/'||(link.value->>'providerId')||'%')
      and link.value->>'providerId' in (select private.event_handover_tournament_ids(other.rankedin_id::text,other.rankedin_url,other.is_league)))
$$;

create function public.review_admin_event_roster_source(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare provider_id text;
begin
  perform private.require_event_competition_handover_admin();
  if p_event is null or p_event<1 then raise exception 'Choose an exact Calendar event.' using errcode='22023'; end if;
  provider_id:=private.admin_event_roster_provider(p_event);
  if provider_id is null then
    raise exception 'This Calendar event has no unique RankedIn tournament source.' using errcode='40001';
  end if;
  return jsonb_build_object('eventId',p_event::text,'providerId',provider_id);
end $$;

create function public.review_admin_event_roster_reconciliation(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  class_row jsonb;
  team_row jsonb;
  team_count integer:=0;
  report jsonb;
begin
  if not exists(select from auth.users u join auth.sessions s on s.user_id=u.id where u.id=p_actor
    and s.id=p_session_id and (s.not_after is null or s.not_after>clock_timestamp()) and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<clock_timestamp()) and not coalesce(u.is_anonymous,false)
    and public.is_super_admin(u.email) is true) then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or p_checked_at is null or jsonb_typeof(p_classes) is distinct from 'array'
    or coalesce(p_expected_provider_id,'') !~ '^[1-9][0-9]{0,18}$' or octet_length(p_classes::text)>1048576 then
    raise exception 'Provide a valid exact RankedIn roster snapshot.' using errcode='22023';
  end if;
  if private.admin_event_roster_provider(p_event) is distinct from p_expected_provider_id
    or p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'The RankedIn source or roster snapshot changed. Review the roster again.' using errcode='40001';
  end if;

  if jsonb_array_length(p_classes) not between 1 and 24 or exists (
    select from jsonb_array_elements(p_classes) c group by c->>'classId' having count(*)>1
  ) then raise exception 'Provide unique RankedIn classes for the roster review.' using errcode='22023'; end if;
  for class_row in select value from jsonb_array_elements(p_classes) loop
    if jsonb_typeof(class_row->'classId') is distinct from 'string'
      or coalesce(class_row->>'classId','') !~ '^[1-9][0-9]{0,18}$'
      or (length(class_row->>'classId')=19 and class_row->>'classId'>'9223372036854775807')
      or jsonb_typeof(class_row->'name') is distinct from 'string'
      or char_length(btrim(class_row->>'name')) not between 1 and 200 or class_row->>'name' ~ '[[:cntrl:]]'
      or jsonb_typeof(class_row->'teams') is distinct from 'array' then
      raise exception 'Invalid RankedIn class in the roster review.' using errcode='22023';
    end if;
    team_count:=team_count+jsonb_array_length(class_row->'teams');
    if team_count>4000 then raise exception 'The RankedIn roster review exceeds the team limit.' using errcode='22023'; end if;
    for team_row in select value from jsonb_array_elements(class_row->'teams') loop
      if jsonb_typeof(team_row->'players') is distinct from 'array' or (team_row->>'entryId' is not null and (
        jsonb_typeof(team_row->'entryId') is distinct from 'string' or team_row->>'entryId' !~ '^[1-9][0-9]{0,18}$'
        or (length(team_row->>'entryId')=19 and team_row->>'entryId'>'9223372036854775807')
      )) then raise exception 'Invalid RankedIn entry in the roster review.' using errcode='22023'; end if;
      if jsonb_array_length(team_row->'players')>2 or exists (
        select from jsonb_array_elements(team_row->'players') player
        where jsonb_typeof(player) is distinct from 'object'
          or (player->>'providerId' is not null and (jsonb_typeof(player->'providerId') is distinct from 'string'
            or player->>'providerId' !~ '^R[0-9]{9}$'))
          or (player->>'name' is not null and (jsonb_typeof(player->'name') is distinct from 'string'
            or char_length(player->>'name')>200 or player->>'name' ~ '[[:cntrl:]]'))
      ) then raise exception 'Invalid RankedIn players in the roster review.' using errcode='22023'; end if;
    end loop;
  end loop;

  with source_classes as materialized (
    select c.ordinality class_order,c.value->>'classId' class_id,btrim(c.value->>'name') class_name,c.value->'teams' teams,
      case when d.matches=1 and d.active then d.id end division_id,
      case when d.matches=1 and d.active then d.name end division_name,
      case when d.matches>1 then 'ambiguous_division' when d.active then 'mapped' else 'missing_division' end status
    from jsonb_array_elements(p_classes) with ordinality c
    cross join lateral (
      select count(*) matches,(array_agg(v.id order by v.id))[1] id,(array_agg(v.name order by v.id))[1] name,
        bool_and(coalesce(v.is_active,true) and v.cancelled_at is null) active
      from public.tournament_divisions v where v.event_id=p_event and btrim(v.rankedin_class_id)=c.value->>'classId'
    ) d
  ), source_teams as materialized (
    select c.class_order,c.division_id,t.ordinality team_order,t.value->>'entryId' entry_id,t.value->'players' players,
      count(*) over(partition by c.class_order,t.value->>'entryId') entry_uses
    from source_classes c cross join lateral jsonb_array_elements(c.teams) with ordinality t
  ), source_players as materialized (
    select t.class_order,t.team_order,p.ordinality player_order,p.value->>'providerId' provider_id,
      nullif(btrim(p.value->>'name'),'') name,count(*) over(partition by t.class_order,p.value->>'providerId') provider_uses
    from source_teams t cross join lateral jsonb_array_elements(t.players) with ordinality p
  ), profiles as materialized (
    select distinct on(source.provider_id) source.provider_id,p.id,p.name,nullif(lower(btrim(p.email)),'') email,
      count(*) over(partition by source.provider_id) owners
    from (select distinct provider_id from source_players where provider_id is not null) source
    join public.players p on p.approved is true and p.account_type='player' and p.rankedin_id is not null
      and upper(btrim(p.rankedin_id))=source.provider_id
    order by source.provider_id,p.id
  ), resolved_players as materialized (
    select s.*,p.id,p.name profile_name,p.email,p.owners,coalesce(shared.ambiguous,false) shared_email
    from source_players s
    left join profiles p on p.provider_id=s.provider_id
    left join lateral (select exists(select from public.players other where other.id<>p.id and other.approved is true
      and other.account_type='player' and lower(btrim(other.email))=p.email) ambiguous) shared on p.owners=1
  ), team_players as (
    select p.class_order,p.team_order,count(*) player_count,
      bool_or(p.provider_id is not null and p.provider_uses>1) duplicate_player,
      bool_or(p.owners>1 or p.shared_email) ambiguous_player,
      bool_or(p.id is null or coalesce(p.email,'') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') missing_identity,
      min(p.email) email_a,max(p.email) email_b,
      jsonb_agg(jsonb_build_object('providerId',p.provider_id,
        'name',coalesce(p.name,case when p.owners=1 and not p.shared_email then nullif(btrim(p.profile_name),'') end),
        'playerId',case when p.owners=1 and not p.shared_email then p.id::text end) order by p.player_order) people
    from resolved_players p group by p.class_order,p.team_order
  ), source_pairs as materialized (
    select t.class_order,t.team_order,t.entry_id,t.division_id,p.email_a,p.email_b,coalesce(p.people,'[]'::jsonb) people,
      case when t.division_id is null then 'invalid_class_link'
        when (t.entry_id is not null and t.entry_uses>1) or p.duplicate_player then 'duplicate_provider_entry'
        when t.entry_id is null or coalesce(p.player_count,0)<>2 then 'partial_team'
        when p.ambiguous_player then 'ambiguous_player_identity'
        when p.missing_identity then 'missing_player_identity' end source_status
    from source_teams t left join team_players p using (class_order,team_order)
  ), native_entries as materialized (
    select r.division_id,nullif(lower(btrim(r.email)),'') owner_email,nullif(lower(btrim(r.partner_email)),'') partner_email,
      nullif(btrim(r.partner_name),'') partner_name
    from public.event_registrations r join public.tournament_divisions d on d.id=r.division_id and d.event_id=r.event_id
    where r.event_id=p_event and r.status='registered' and not coalesce(r.is_test,false)
      and coalesce(d.is_active,true) and d.cancelled_at is null
  ), native_pairs as materialized (
    select division_id,least(owner_email,partner_email) email_a,greatest(owner_email,partner_email) email_b,
      count(*)=count(distinct owner_email) and bool_or(partner_name is not null) complete
    from native_entries where owner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and partner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' and owner_email<>partner_email
    group by division_id,least(owner_email,partner_email),greatest(owner_email,partner_email)
  ), sound_native_pairs as materialized (
    select n.* from native_pairs n where n.complete and not exists (
      select from native_entries r where r.division_id=n.division_id
        and (r.owner_email in (n.email_a,n.email_b) or r.partner_email in (n.email_a,n.email_b))
        -- Draw preparation absorbs a standalone row when its player is already in an explicit pair.
        and (r.partner_email is not null or r.partner_name is not null)
        and (r.owner_email is null or r.partner_email is null or least(r.owner_email,r.partner_email)<>n.email_a
          or greatest(r.owner_email,r.partner_email)<>n.email_b)
    )
  ), compared as materialized (
    select s.*,case when s.source_status is not null then s.source_status
      when matched.division_id is not null then 'matched'
      when exists(select from native_pairs other where other.division_id<>s.division_id
        and other.email_a=s.email_a and other.email_b=s.email_b) then 'conflicting_native_pair'
      when exists(select from native_entries r where r.division_id=s.division_id
        and (r.partner_email is not null or r.partner_name is not null)
        and (r.owner_email in (s.email_a,s.email_b) or r.partner_email in (s.email_a,s.email_b))) then 'conflicting_native_pair'
      else 'missing_native_pair' end status
    from source_pairs s left join sound_native_pairs matched
      on matched.division_id=s.division_id and matched.email_a=s.email_a and matched.email_b=s.email_b
  ), division_results as (
    select c.class_order,jsonb_build_object('classId',c.class_id,'name',c.class_name,'divisionId',c.division_id::text,
      'divisionName',c.division_name,'status',c.status,'teams',coalesce(jsonb_agg(jsonb_build_object('entryId',t.entry_id,
        'players',t.people,'status',t.status) order by t.team_order) filter(where t.team_order is not null),'[]'::jsonb)) info
    from source_classes c left join compared t using (class_order)
    group by c.class_order,c.class_id,c.class_name,c.division_id,c.division_name,c.status
  )
  select jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,
    'checkedAt',to_char(p_checked_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'summary',jsonb_build_object('providerTeams',count(*),'matched',count(*) filter(where t.status='matched'),
      'needsReview',count(*) filter(where t.status<>'matched'),'localOnly',case
        when not exists(select from source_classes c where c.status<>'mapped') and not exists(select from source_pairs s where s.source_status is not null)
          then (select count(*) from sound_native_pairs n where exists(select from source_classes c where c.division_id=n.division_id)
            and not exists(select from source_pairs s
            where n.division_id=s.division_id and n.email_a=s.email_a and n.email_b=s.email_b)) end),
    'classes',(select jsonb_agg(info order by class_order) from division_results)) into report from compared t;
  return report;
end $$;

revoke all on function private.admin_event_roster_provider(bigint),public.review_admin_event_roster_source(bigint),
  public.review_admin_event_roster_reconciliation(bigint,uuid,uuid,text,timestamptz,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.review_admin_event_roster_source(bigint) to authenticated;
grant execute on function public.review_admin_event_roster_reconciliation(bigint,uuid,uuid,text,timestamptz,jsonb) to service_role;
notify pgrst,'reload schema';
