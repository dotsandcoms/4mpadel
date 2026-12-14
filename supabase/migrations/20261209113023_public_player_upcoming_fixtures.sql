-- Released tournament bookings and exact sides. Use the published schedule
-- snapshot even while an organiser edits a newer draft.
do $install_player_fixtures$
declare
  installed oid := to_regprocedure('public.get_public_player_upcoming_fixtures(bigint)');
begin
  if installed is not null then
    -- This source is already installed on isolated Staging. Preserve extended
    -- reader versions by requiring their own compatibility review.
    if not exists (
      select from pg_proc p where p.oid=installed and p.prorettype='jsonb'::regtype
        and p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""']
        and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='691db2292add7b9549f820420dea3bef'
        and has_function_privilege('anon',p.oid,'EXECUTE')
        and has_function_privilege('authenticated',p.oid,'EXECUTE')
        and not has_function_privilege('service_role',p.oid,'EXECUTE')
    ) then
      raise exception 'Review the installed upcoming fixture reader before deploying this migration' using errcode='55000';
    end if;
    return;
  end if;

  create function private.published_player_fixture_timestamp(p_value text)
  returns timestamptz language plpgsql immutable strict set search_path='' as $$
  begin
    if p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
    then return null; end if;
    return p_value::timestamptz;
  exception when datetime_field_overflow or invalid_datetime_format or invalid_time_zone_displacement_value then return null;
  end $$;
  revoke all on function private.published_player_fixture_timestamp(text) from public,anon,authenticated,service_role;

  -- Install only on the tournament-only staging baseline. A project with the
  -- existing Team or Club League-aware function must keep that implementation.
  -- CREATE (without replacement) lets the release reject an overlap atomically.
  create function public.get_public_player_upcoming_fixtures(p_player_id bigint)
  returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare upcoming jsonb;
  begin
    if p_player_id is null or p_player_id<1 or not exists(
      select 1 from public.players p join public.players_public listed on listed.id=p.id
      where p.id=p_player_id and p.approved is true and p.account_type='player'
    ) then return null; end if;

    with active_draws as not materialized (
      select d.id,d.format,d.scoring_rules,c.id event_id,c.rankedin_id::text provider_event_id,c.event_name,c.venue,
        v.id division_id,v.name division_name
      from public.draws d join public.calendar c on c.id=d.event_id
      join public.tournament_divisions v on v.id=d.division_id and v.event_id=c.id
      where c.is_league is distinct from true
        and c.is_visible is distinct from false and c.cancelled_at is null and v.cancelled_at is null
        and coalesce(nullif(btrim(c.registration_access),''),'public')='public'
        and coalesce(nullif(btrim(c.sanction_status),''),'approved')='approved'
        and lower(btrim(coalesce(c.event_status,''))) not in (
          'draft','pending','private','withdrawn','cancelled','canceled','archived','finished','completed'
        )
        and v.is_active is distinct from false and d.status in ('published','in_progress')
    ), fixed_sides as (
      select m.id,m.draw_id,
        array_remove(array[nullif(btrim(first_side.player_one_name),''),nullif(btrim(first_side.player_two_name),'')],null) team_one,
        array_remove(array[nullif(btrim(second_side.player_one_name),''),nullif(btrim(second_side.player_two_name),'')],null) team_two,
        case when m.entry_one_id=mine.id then 1 else 2 end player_team
      from public.draw_entries mine
      join public.draw_matches m on m.draw_id=mine.draw_id and mine.id in (m.entry_one_id,m.entry_two_id)
      join public.draw_entries first_side on first_side.id=m.entry_one_id and first_side.draw_id=m.draw_id and first_side.status='active'
      join public.draw_entries second_side on second_side.id=m.entry_two_id and second_side.draw_id=m.draw_id and second_side.status='active'
      join active_draws d on d.id=m.draw_id and d.format in ('knockout','group_knockout','group_only')
      where (mine.player_one_id=p_player_id or mine.player_two_id=p_player_id)
        and not (p_player_id=any(array_remove(array[first_side.player_one_id,first_side.player_two_id],null))
          and p_player_id=any(array_remove(array[second_side.player_one_id,second_side.player_two_id],null)))
        and m.entry_one_id<>m.entry_two_id
        and nullif(btrim(first_side.player_one_name),'') is not null and nullif(btrim(second_side.player_one_name),'') is not null
    ), rotation_draws as materialized (
      select d.id,d.event_id,d.division_id,d.scoring_rules->'americano' rotation
      from active_draws d where d.format='americano'
        and jsonb_typeof(d.scoring_rules#>'{americano,players}')='array'
        and jsonb_typeof(d.scoring_rules#>'{americano,fixtures}')='array'
    ), rotation_registrations as materialized (
      select d.id draw_id,r.id registration_id
      from rotation_draws d join public.event_registrations r on r.event_id=d.event_id and r.division_id=d.division_id
      -- Legacy records without an exact player ID cannot confer match membership.
      where to_jsonb(r)->>'player_id'=p_player_id::text and lower(coalesce(r.status,''))<>'withdrawn'
    ), rotation_contact as materialized (
      select lower(btrim(p.email)) address from public.players p
      where p.id=p_player_id and lower(btrim(p.email)) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        and not exists(select 1 from public.players other where other.id<>p.id and other.account_type='player'
          and lower(btrim(other.email))=lower(btrim(p.email)))
    ), rotation_keys as (
      select keys.draw_id,array_agg(keys.key) as registration_keys from (
        select r.draw_id,r.registration_id::text key from rotation_registrations r
        union
        select r.draw_id,owner.id::text||':partner'
        from rotation_registrations r join rotation_draws d on d.id=r.draw_id and d.rotation->>'variant'='team'
        join public.event_registrations owner on owner.event_id=d.event_id and owner.division_id=d.division_id
          and to_jsonb(owner)->>'partner_registration_id'=r.registration_id::text
          and owner.id<>r.registration_id and lower(coalesce(owner.status,''))<>'withdrawn'
        union
        -- Older saved rotations retain the registration contact rather than a
        -- profile FK. Require the same exact scoped registration, its frozen
        -- contact and a single 4M owner. An explicit stable ID always wins.
        select d.id,roster.value->>'id'
        from rotation_draws d
        cross join lateral jsonb_array_elements(d.rotation->'players') roster(value)
        cross join lateral (select coalesce(roster.value->>'id' like '%:partner',false) as is_partner) side
        join public.event_registrations r on r.event_id=d.event_id and r.division_id=d.division_id
          and r.id::text=regexp_replace(roster.value->>'id',':partner$','')
        join rotation_contact contact on lower(btrim(roster.value->>'email'))=contact.address
          and lower(btrim(case when side.is_partner then r.partner_email else r.email end))=contact.address
        where lower(coalesce(r.status,''))<>'withdrawn' and (
          (not side.is_partner and nullif(to_jsonb(r)->>'player_id','') is null)
          or (side.is_partner and d.rotation->>'variant'='team' and nullif(to_jsonb(r)->>'partner_registration_id','') is null)
        )
      ) keys group by keys.draw_id
    ), rotation_sides as (
      select m.id,m.draw_id,names.team_one,names.team_two,
        case when fixture.value->'one' ?| keys.registration_keys then 1 else 2 end player_team
      from rotation_draws d join rotation_keys keys on keys.draw_id=d.id
      cross join lateral jsonb_array_elements(d.rotation->'fixtures') fixture(value)
      join public.draw_matches m on m.draw_id=d.id and m.americano_fixture_key=fixture.value->>'id'
      cross join lateral (
        select array_agg(btrim(p.value->>'name') order by side.position) filter(where side.team=1) team_one,
          array_agg(btrim(p.value->>'name') order by side.position) filter(where side.team=2) team_two
        from (
          select 1 as team,a.id,a.position from jsonb_array_elements_text(
            case when jsonb_typeof(fixture.value->'one')='array' then fixture.value->'one' else '[]'::jsonb end
          ) with ordinality a(id,position)
          union all
          select 2,b.id,b.position from jsonb_array_elements_text(
            case when jsonb_typeof(fixture.value->'two')='array' then fixture.value->'two' else '[]'::jsonb end
          ) with ordinality b(id,position)
        ) side
        join jsonb_array_elements(d.rotation->'players') p(value) on p.value->'id'=to_jsonb(side.id)
        where jsonb_typeof(p.value->'name')='string' and nullif(btrim(p.value->>'name'),'') is not null
        having count(*)=4 and count(distinct side.id)=4 and count(*) filter(where side.team=1)=2
          and count(*) filter(where side.id=any(keys.registration_keys))=1
      ) names
      where (fixture.value->'one' ?| keys.registration_keys or fixture.value->'two' ?| keys.registration_keys)
        and coalesce(fixture.value->'score','null'::jsonb)='null'::jsonb
    ), tournament_sides as (
      select * from fixed_sides union all select * from rotation_sides
    ), tournament_bookings as materialized (
      select m.id::text id,'tournament'::text kind,d.event_id::text,d.provider_event_id,
        d.event_name,d.division_name,m.round_label,d.venue,
        case when s.event_id is null then m.scheduled_start else private.published_player_fixture_timestamp(released.value->>'scheduled_start') end starts_at,
        case when s.event_id is null then m.scheduled_end else private.published_player_fixture_timestamp(released.value->>'scheduled_end') end ends_at,
        case when s.event_id is null then nullif(btrim(m.court_name),'')
          when jsonb_typeof(released.value->'court_name')='string' then nullif(btrim(released.value->>'court_name'),'') end court,
        case when m.status='in_progress' then 'live' else 'scheduled' end status,
        side.team_one,side.team_two,side.player_team,s.event_id is not null managed
      from tournament_sides side join public.draw_matches m on m.id=side.id and m.draw_id=side.draw_id
      join active_draws d on d.id=m.draw_id
      left join public.tournament_schedules s on s.event_id=d.event_id
      left join lateral (select s.published_assignments->(m.id::text) value where s.published_revision is not null) released on true
      where m.status in ('pending','scheduled','in_progress') and m.result_type is null and m.winner_entry_id is null
    ), ordered as (
      select * from tournament_bookings f where f.starts_at is not null and isfinite(f.starts_at) and f.court is not null
        and (not f.managed or f.ends_at is not null)
        and (f.ends_at is null or (isfinite(f.ends_at) and f.ends_at>f.starts_at))
        and greatest(f.starts_at+interval '2 hours',f.ends_at)>=statement_timestamp()
      order by f.starts_at,f.id limit 200
    )
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',o.id,'kind',o.kind,'eventId',o.event_id,
      'providerEventId',case when o.provider_event_id ~ '^[1-9][0-9]{0,18}$'
        and (length(o.provider_event_id)<19 or o.provider_event_id<='9223372036854775807') then o.provider_event_id end,
      'eventName',o.event_name,'divisionName',nullif(btrim(o.division_name),''),'roundLabel',nullif(btrim(o.round_label),''),
      'startsAt',to_char(o.starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'status',o.status,'court',o.court,'venue',nullif(btrim(o.venue),''),
      'teamOne',o.team_one,'teamTwo',o.team_two,'playerTeam',o.player_team
    )) order by o.starts_at,o.id),'[]'::jsonb) into upcoming from ordered o;

    return jsonb_build_object('playerId',p_player_id::text,'fixtures',upcoming);
  end $$;

  revoke all on function public.get_public_player_upcoming_fixtures(bigint) from public,anon,authenticated,service_role;
  grant execute on function public.get_public_player_upcoming_fixtures(bigint) to anon,authenticated;
end;
$install_player_fixtures$;

notify pgrst,'reload schema';
