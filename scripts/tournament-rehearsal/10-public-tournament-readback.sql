-- Controlled staging release after native seeding and awards.
-- Set fourm.rehearsal_target to 'isolated-staging' inside the release transaction.
do $public_tournament_release$
declare
  mismatch text;
  prior_points oid := to_regprocedure('public.get_event_points_sheet(bigint)');
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging' then
    raise exception 'Public tournament readback requires an explicit isolated staging target' using errcode='55000';
  end if;
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role'))<>3
    or not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('auth') is null or to_regnamespace('private') is null
    or not has_schema_privilege(current_user,'public','CREATE')
    or not has_schema_privilege(current_user,'private','CREATE') then
    raise exception 'Public tournament readback requires the reviewed Supabase roles and database operator' using errcode='55000';
  end if;

  select string_agg(v.signature,', ' order by v.signature) into mismatch
  from (values
    ('auth.email()','text'),
    ('private.permission_actor_active()','boolean'),
    ('public.can_manage_native_draw(bigint)','boolean'),
    ('public.tm_capabilities(bigint)','text[]'),
    ('public.tm_result_fingerprint(uuid)','text'),
    ('public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)','jsonb')
  ) v(signature,result_type) left join pg_proc p on p.oid=to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.result_type) or p.prokind<>'f' or p.proretset
    or not has_function_privilege(current_user,p.oid,'EXECUTE');
  if mismatch is not null then
    raise exception 'Missing or incompatible public tournament readback routines: %',mismatch using errcode='55000';
  end if;
  if not exists (
    select from pg_proc p where p.oid=to_regprocedure('public.tm_result_fingerprint(uuid)')
      and p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='2c26abfb6f2b897f7f9caae77e0672d5'
  ) then
    raise exception 'Public points publication requires the reviewed results fingerprint' using errcode='55000';
  end if;

  if exists (
    select from (values
      ('public.draws','Public read published native draws'),
      ('public.draw_groups','Public read published native draw groups'),
      ('public.draw_entries','Public read published native draw entries'),
      ('public.draw_matches','Public read published native draw matches'),
      ('public.draw_match_sets','Public read published native draw match sets'),
      ('public.draw_standings','Public read published native draw standings'),
      ('public.native_draw_announcements','Public read native draw announcements')
    ) v(relation,policy)
    left join pg_class c on c.oid=to_regclass(v.relation)
    left join pg_policy p on p.polrelid=c.oid and p.polname=v.policy
    where c.relrowsecurity is distinct from true or p.polcmd is distinct from 'r' or p.polqual is null
  ) then
    raise exception 'Public tournament readback requires the reviewed native draw and announcement policies' using errcode='55000';
  end if;

  -- The installed results contract is an invoker reader. Its public source
  -- columns must already be readable without expanding any table grants here.
  select string_agg(v.relation||'.'||field.name||' ('||r.role_name||')',', ' order by v.relation,field.name,r.role_name)
    into mismatch
  from (values
    ('public.calendar',array['id','event_name','start_date','is_visible','cancelled_at','registration_access','sanction_status','event_status']),
    ('public.tournament_divisions',array['id','event_id','name','cancelled_at']),
    ('public.players_public',array['id'])
  ) v(relation,fields)
  cross join lateral unnest(v.fields) field(name)
  cross join (values ('anon'),('authenticated')) r(role_name)
  left join pg_attribute a on a.attrelid=to_regclass(v.relation) and a.attname=field.name and a.attnum>0 and not a.attisdropped
  where a.attnum is null or has_column_privilege(r.role_name,a.attrelid,a.attnum,'SELECT') is distinct from true;
  if mismatch is not null then
    raise exception 'Missing installed-app result read grants: %',mismatch using errcode='55000';
  end if;

  if exists (
    select from (values
      ('private.native_draw_has_public_scope(bigint,uuid)'),('private.public_fixture_timestamp(text)'),
      ('public.native_draw_manager_entries(bigint,uuid)'),('public.get_public_player_native_matches(bigint)'),
      ('public.get_public_player_completed_matches(bigint)'),('public.get_public_player_upcoming_fixtures(bigint)')
    ) r(signature) where to_regprocedure(r.signature) is not null
  ) then
    -- In particular, preserve a deployed upcoming reader that includes leagues.
    raise exception 'The public tournament readback release overlaps installed routines' using errcode='55000';
  end if;

  if prior_points is not null and not exists (
    select from pg_proc p where p.oid=prior_points and p.prorettype='jsonb'::regtype
      and p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) in (
        'f08f4bb0422af2ef52ae3957f6feb3dc','e86e44841dc4e94739205b321acceba3'
      )
  ) then
    raise exception 'The installed event points sheet is outside the reviewed release lineage' using errcode='55000';
  end if;

  -- Existing clients select the native draw tables directly. Start with the
  -- exact event and division so the existing child policies share this boundary.
  create function private.native_draw_has_public_scope(p_event_id bigint,p_division_id uuid)
  returns boolean language sql stable security definer set search_path='' as $scope$
    select exists (
      select from public.calendar c join public.tournament_divisions v on v.event_id=c.id and v.id=p_division_id
      where c.id=p_event_id and c.is_visible is distinct from false
        and c.cancelled_at is null and v.cancelled_at is null
        and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','withdrawn','cancelled','canceled')
        and coalesce(nullif(btrim(c.registration_access),''),'public')='public'
        and coalesce(nullif(btrim(c.sanction_status),''),'approved')='approved'
    );
  $scope$;
  revoke all on function private.native_draw_has_public_scope(bigint,uuid) from public,anon,authenticated,service_role;
  grant execute on function private.native_draw_has_public_scope(bigint,uuid) to anon,authenticated;

  alter policy "Public read published native draws" on public.draws to anon,authenticated
  using (status in ('published','in_progress','completed')
    and private.native_draw_has_public_scope(event_id,division_id));

  alter policy "Public read native draw announcements" on public.native_draw_announcements to anon,authenticated
  using (is_active and exists (
    select from public.draws d where d.event_id=native_draw_announcements.event_id
      and (native_draw_announcements.division_id is null or d.division_id=native_draw_announcements.division_id)
      and (native_draw_announcements.draw_id is null or d.id=native_draw_announcements.draw_id)
      and d.status in ('published','in_progress','completed')
      and private.native_draw_has_public_scope(d.event_id,d.division_id)
  ));

  -- Preserve the full entry for authorised organisers and draw staff.
  create function public.native_draw_manager_entries(p_event bigint,p_draw uuid)
  returns setof public.draw_entries language plpgsql stable security definer set search_path='' as $manager$
  begin
    if p_event is null or p_event<=0 or p_draw is null or private.permission_actor_active() is distinct from true then
      raise exception 'Choose a draw in an event you manage.' using errcode='42501';
    end if;
    if not (
      coalesce(public.can_manage_native_draw(p_event),false)
      or coalesce('draws'=any(public.tm_capabilities(p_event)),false)
      or exists (
        select from public.calendar c join public.organisations o on o.id=c.organisation_id and o.status='approved'
        join public.organisation_members m on m.organisation_id=o.id and m.role in ('owner','admin')
        where c.id=p_event and c.is_manual is true and lower(btrim(m.user_email))=lower(btrim(auth.email()))
      )
    ) or not exists (
      select from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
      where d.id=p_draw and d.event_id=p_event
    ) then
      raise exception 'Choose a draw in an event you manage.' using errcode='42501';
    end if;
    return query select e.* from public.draw_entries e where e.draw_id=p_draw order by e.seed_number nulls last,e.id;
  end;
  $manager$;
  revoke all on function public.native_draw_manager_entries(bigint,uuid) from public,anon,authenticated,service_role;
  grant execute on function public.native_draw_manager_entries(bigint,uuid) to authenticated;

  -- The snapshot contains private registration contact details. Preserve the
  -- public projection and the existing staff mutation grants and policies.
  revoke select on table public.draw_entries from public,anon,authenticated;
  revoke select (snapshot) on table public.draw_entries from public,anon,authenticated;
  grant select (id,draw_id,source_registration_id,player_one_id,player_two_id,team_name,player_one_name,player_two_name,
    seed_number,seeding_value,group_id,status,created_at) on table public.draw_entries to anon,authenticated;
  if has_column_privilege('anon','public.draw_entries','snapshot','select')
    or has_column_privilege('authenticated','public.draw_entries','snapshot','select') then
    raise exception 'Remove inherited client snapshot reads before releasing the public draw projection' using errcode='55000';
  end if;

  -- Maintain the installed mobile contract and its on-award placement labels.
  create or replace function public.get_event_points_sheet(p_event bigint) returns jsonb
  language sql stable security definer set search_path='' as $points$
    with event as materialized (
      select c.id from public.calendar c where c.id=p_event and p_event>0
        and lower(btrim(coalesce(c.sapa_status,''))) not in ('','none')
        and (lower(btrim(coalesce(c.event_status,''))) in ('finished','completed')
          or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)
    ), finalised as materialized (
      select v.id,v.name,f.finalised_at from event c
      join public.tournament_finalisations f on f.event_id=c.id
      join public.tournament_divisions v on v.id=f.division_id and v.event_id=c.id
      where private.native_draw_has_public_scope(c.id,v.id)
        and f.fingerprint=public.tm_result_fingerprint(v.id)
        and exists(select from public.draws d where d.division_id=v.id and d.event_id=c.id
          and d.draw_kind='main' and d.status='completed')
    ), awards as (
      select f.id division_id,f.name division_name,f.finalised_at,p.id,p.name,a.points,
        coalesce(
          case when a.config_snapshot->>'source'='native_draw'
            and a.config_snapshot#>'{points_rule,round_code}'=to_jsonb(a.round_code)
            and jsonb_typeof(a.config_snapshot#>'{points_rule,round_label}')='string'
            and a.config_snapshot#>>'{points_rule,round_label}' ~ '[^[:space:]]'
            then a.config_snapshot#>>'{points_rule,round_label}'
          end,
          t.round_label,a.round_code
        ) position,coalesce(t.display_order,999) position_order
      from finalised f join public.player_ranking_points a on a.event_id=p_event and a.division_id=f.id
      join public.players_public p on p.id=a.player_id and p.approved is true and p.account_type='player'
      left join public.ranking_points_table t on t.id=a.points_table_id
      where a.reversal_of is null and a.points>=0
        and not exists(select from public.player_ranking_points reversed where reversed.reversal_of=a.id)
    ), divisions as (
      select division_id,division_name,max(finalised_at) updated_at,
        jsonb_agg(jsonb_build_object('position',position,'players',jsonb_build_array(name),'points',points)
          order by position_order,points desc,name,id) rows
      from awards group by division_id,division_name
    )
    select case when count(*)>0 then jsonb_build_object('updatedAt',max(updated_at),
      'divisions',jsonb_agg(jsonb_build_object('name',division_name,'rows',rows) order by division_name,division_id)) end
    from divisions;
  $points$;
  revoke all on function public.get_event_points_sheet(bigint) from public,anon,authenticated,service_role;
  grant execute on function public.get_event_points_sheet(bigint) to anon,authenticated,service_role;

  create index if not exists draw_entries_player_one_lookup
    on public.draw_entries(player_one_id) where player_one_id is not null;
  create index if not exists draw_entries_player_two_lookup
    on public.draw_entries(player_two_id) where player_two_id is not null;

  -- Keep the installed-app signature and invoker policy checks. Inline the
  -- public event and division scope before limiting matches so a staff caller
  -- cannot read private results through their broader table access.
  create function public.get_public_player_native_matches(p_player_id bigint)
  returns table(
    match_id uuid, event_name text, division_name text, round_label text, match_date timestamptz,
    team_one text[], team_two text[], winner_slot integer, retired boolean, sets jsonb, result_summary smallint[]
  )
  language sql stable security invoker set search_path = '' as $$
    with latest as materialized (
      select m.id, c.event_name, v.name as division_name, m.round_label,
        coalesce(m.scheduled_start, c.start_date::timestamp at time zone 'Africa/Johannesburg') as match_date,
        array_remove(array[mine.player_one_name, mine.player_two_name], null) as my_team,
        array_remove(array[opponent.player_one_name, opponent.player_two_name], null) as opponent_team,
        m.entry_one_id = mine.id as mine_is_first,
        case when m.winner_entry_id = m.entry_one_id then 1 else 2 end as winner_slot,
        m.status = 'retired' or m.result_type is not distinct from 'retirement' as retired,
        m.result_summary
      from public.draw_entries mine
      join public.draw_matches m on m.draw_id = mine.draw_id and mine.id in (m.entry_one_id, m.entry_two_id)
      join public.draw_entries opponent on opponent.draw_id = m.draw_id
        and opponent.id = case when m.entry_one_id = mine.id then m.entry_two_id else m.entry_one_id end
      join public.draws d on d.id = m.draw_id
      join public.calendar c on c.id = d.event_id
      join public.tournament_divisions v on v.id = d.division_id and v.event_id = c.id
      where p_player_id > 0 and (mine.player_one_id = p_player_id or mine.player_two_id = p_player_id)
        and exists (select 1 from public.players_public p where p.id = p_player_id)
        and opponent.player_one_id is distinct from p_player_id and opponent.player_two_id is distinct from p_player_id
        and c.is_visible is distinct from false and c.cancelled_at is null
        and coalesce(nullif(btrim(c.registration_access),''),'public')='public'
        and coalesce(nullif(btrim(c.sanction_status),''),'approved')='approved'
        and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','withdrawn','cancelled','canceled')
        and v.cancelled_at is null
        and d.status in ('published','in_progress','completed') and d.format in ('knockout','group_knockout','group_only')
        and m.status in ('completed','retired') and (m.result_type is null or m.result_type in ('played','retirement'))
        and m.winner_entry_id in (m.entry_one_id,m.entry_two_id)
      order by match_date desc nulls last, m.id
      limit 20
    )
    select l.id, l.event_name, l.division_name, l.round_label, l.match_date,
      case when l.mine_is_first then l.my_team else l.opponent_team end,
      case when l.mine_is_first then l.opponent_team else l.my_team end,
      l.winner_slot, l.retired, coalesce(scores.sets, '[]'::jsonb), l.result_summary
    from latest l
    cross join lateral (
      select jsonb_agg(jsonb_build_array(s.entry_one_games, s.entry_two_games) order by s.set_number) as sets
      from public.draw_match_sets s where s.match_id = l.id
    ) scores
    order by l.match_date desc nulls last, l.id
  $$;

  -- Extend the installed-app result reader with exact identity and the player's
  -- side so web clients can open a published result and label it accurately.
  create function public.get_public_player_completed_matches(p_player_id bigint)
  returns jsonb language sql stable security invoker set search_path='' as $$
    select jsonb_build_object('playerId',p_player_id::text,'matches',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',result.match_id,'eventId',d.event_id::text,
        'eventName',result.event_name,'divisionName',result.division_name,'roundLabel',result.round_label,
        'playedAt',case when isfinite(result.match_date) then result.match_date end,
        'teamOne',result.team_one,'teamTwo',result.team_two,
        'playerTeam',case when p_player_id in (first_side.player_one_id,first_side.player_two_id) then 1 else 2 end,
        'winnerTeam',result.winner_slot,'retired',result.retired,'sets',result.sets,'resultSummary',result.result_summary
      ) order by (case when isfinite(result.match_date) then result.match_date end) desc nulls last,result.match_id)
      from public.get_public_player_native_matches(p_player_id) result
      join public.draw_matches m on m.id=result.match_id
      join public.draw_entries first_side on first_side.id=m.entry_one_id and first_side.draw_id=m.draw_id
      join public.draws d on d.id=m.draw_id
    ),'[]'::jsonb))
    where p_player_id>0 and exists(select from public.players_public p where p.id=p_player_id)
  $$;

  revoke all on function public.get_public_player_native_matches(bigint),public.get_public_player_completed_matches(bigint)
    from public,anon,authenticated,service_role;
  grant execute on function public.get_public_player_native_matches(bigint),public.get_public_player_completed_matches(bigint)
    to anon,authenticated;

  create function private.public_fixture_timestamp(p_value text)
  returns timestamptz language plpgsql immutable strict set search_path='' as $$
  begin
    if p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
    then return null; end if;
    return p_value::timestamptz;
  exception when datetime_field_overflow or invalid_datetime_format or invalid_time_zone_displacement_value then return null;
  end $$;
  revoke all on function private.public_fixture_timestamp(text) from public,anon,authenticated,service_role;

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
        and private.native_draw_has_public_scope(c.id,v.id)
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
        case when s.event_id is null then m.scheduled_start else private.public_fixture_timestamp(released.value->>'scheduled_start') end starts_at,
        case when s.event_id is null then m.scheduled_end else private.public_fixture_timestamp(released.value->>'scheduled_end') end ends_at,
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

  notify pgrst, 'reload schema';
end;
$public_tournament_release$;
