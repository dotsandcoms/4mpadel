-- Controlled staging release on an independently verified isolated connection.
-- Set fourm.rehearsal_target to 'isolated-staging' in the release transaction.
-- Sources are the reviewed Tournament Manager read contracts. The capability
-- gate requires a current Auth session before resolving exact event access.
do $staff_readback$
declare
  mismatch text;
begin
  if current_setting('fourm.rehearsal_target', true) is distinct from 'isolated-staging' then
    raise exception 'Staff readback requires an explicit isolated staging target' using errcode = '55000';
  end if;

  if (select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) <> 3
    or not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('auth') is null or to_regnamespace('private') is null then
    raise exception 'Staff readback requires the reviewed Supabase roles and Auth and private schemas' using errcode = '55000';
  end if;
  if not has_schema_privilege(current_user, 'public', 'CREATE')
    or not has_schema_privilege(current_user, 'private', 'CREATE') then
    raise exception 'Staff readback requires creation access to the public and private schemas' using errcode = '55000';
  end if;

  with expected as (
    select relation, field, typ
    from (values
      ('auth.users', 'uuid', array['id']),
      ('auth.users', 'varchar', array['email']),
      ('auth.users', 'jsonb', array['raw_user_meta_data']),
      ('public.calendar', 'bigint', array['id']),
      ('public.calendar', 'uuid', array['organisation_id']),
      ('public.calendar', 'text', array['event_name','venue','slug','event_status']),
      ('public.calendar', 'date', array['start_date','end_date']),
      ('public.calendar', 'boolean', array['is_manual','is_visible']),
      ('public.tournament_access', 'bigint', array['event_id']),
      ('public.tournament_access', 'uuid', array['user_id']),
      ('public.tournament_access', 'text[]', array['capabilities']),
      ('public.tournament_workspace', 'bigint', array['event_id']),
      ('public.tournament_workspace', 'jsonb', array['settings']),
      ('public.tournament_workspace', 'integer', array['revision']),
      ('public.tournament_confirmations', 'uuid', array['division_id']),
      ('public.tournament_confirmations', 'bigint', array['event_id']),
      ('public.tournament_confirmations', 'text', array['players_fingerprint']),
      ('public.tournament_confirmations', 'timestamptz', array['players_confirmed_at','seeds_confirmed_at','format_confirmed_at']),
      ('public.tournament_confirmations', 'jsonb', array['configuration']),
      ('public.tournament_confirmations', 'integer', array['revision']),
      ('public.tournament_schedules', 'bigint', array['event_id']),
      ('public.tournament_schedules', 'jsonb', array['assignments','published_assignments']),
      ('public.tournament_finalisations', 'bigint', array['event_id']),
      ('public.tournament_finalisations', 'uuid', array['division_id']),
      ('public.tournament_finalisations', 'text', array['fingerprint']),
      ('public.tournament_audit', 'bigint', array['id','event_id']),
      ('public.tournament_audit', 'text', array['action']),
      ('public.tournament_audit', 'jsonb', array['details']),
      ('public.tournament_audit', 'uuid', array['actor']),
      ('public.tournament_audit', 'timestamptz', array['created_at']),
      ('public.tournament_divisions', 'uuid', array['id']),
      ('public.tournament_divisions', 'bigint', array['event_id']),
      ('public.tournament_divisions', 'integer', array['sort_order']),
      ('public.tournament_divisions', 'boolean', array['is_active']),
      ('public.tournament_divisions', 'timestamptz', array['cancelled_at']),
      ('public.draws', 'uuid', array['id','division_id']),
      ('public.draws', 'bigint', array['event_id']),
      ('public.draws', 'text', array['status','format','draw_kind']),
      ('public.draws', 'jsonb', array['scoring_rules']),
      ('public.draw_entries', 'uuid', array['id','draw_id','group_id']),
      ('public.draw_entries', 'text', array['team_name','player_one_name','player_two_name']),
      ('public.draw_matches', 'uuid', array['id','draw_id','entry_one_id','entry_two_id','winner_entry_id','loser_entry_id',
        'winner_to_match_id','loser_to_match_id']),
      ('public.draw_matches', 'text', array['status','stage','result_type']),
      ('public.draw_matches', 'smallint', array['round_number','winner_to_slot','loser_to_slot']),
      ('public.draw_matches', 'timestamptz', array['scheduled_start','scheduled_end']),
      ('public.draw_match_sets', 'uuid', array['id','match_id']),
      ('public.draw_match_sets', 'smallint', array['set_number']),
      ('public.draw_standings', 'uuid', array['draw_id','group_id']),
      ('public.draw_standings', 'smallint', array['position']),
      ('public.event_registrations', 'uuid', array['id','division_id']),
      ('public.event_registrations', 'bigint', array['event_id']),
      ('public.event_registrations', 'text', array['email','partner_email']),
      ('public.event_play_days', 'bigint', array['event_id']),
      ('public.event_play_days', 'date', array['play_date']),
      ('public.event_play_days', 'boolean', array['is_removed']),
      ('public.players', 'bigint', array['id']),
      ('public.players', 'text', array['name','email']),
      ('public.annual_licenses', 'bigint', array['player_id']),
      ('public.annual_licenses', 'integer', array['season_year']),
      ('public.annual_licenses', 'date', array['valid_from']),
      ('public.annual_licenses', 'timestamptz', array['revoked_at']),
      ('public.temporary_licenses', 'bigint', array['player_id','event_id']),
      ('public.temporary_licenses', 'timestamptz', array['revoked_at'])
    ) v(relation, typ, fields)
    cross join lateral unnest(v.fields) as f(field)
  )
  select string_agg(e.relation || '.' || e.field, ', ' order by e.relation, e.field) into mismatch
  from expected e
  left join pg_class c on c.oid = to_regclass(e.relation) and c.relkind in ('r','p')
  left join pg_attribute a on a.attrelid = c.oid and a.attname = e.field
    and a.attnum > 0 and not a.attisdropped
  where a.atttypid is distinct from to_regtype(e.typ) or not has_table_privilege(current_user, c.oid, 'SELECT');
  if mismatch is not null then
    raise exception 'Missing or incompatible staff readback columns: %', mismatch using errcode = '55000';
  end if;

  select string_agg(v.relation, ', ' order by v.relation) into mismatch
  from (values
    ('auth.users', array['id']), ('public.calendar', array['id']), ('public.players', array['id']),
    ('public.draws', array['id']), ('public.draw_entries', array['id']), ('public.draw_matches', array['id']),
    ('public.draw_match_sets', array['id']), ('public.event_registrations', array['id']),
    ('public.tournament_divisions', array['id']), ('public.tournament_access', array['event_id','user_id']),
    ('public.tournament_workspace', array['event_id']), ('public.tournament_confirmations', array['division_id']),
    ('public.tournament_schedules', array['event_id']), ('public.tournament_finalisations', array['division_id']),
    ('public.tournament_audit', array['id'])
  ) v(relation, key_fields)
  where not exists (
    select from pg_constraint k
    where k.conrelid = to_regclass(v.relation) and k.contype = 'p' and not k.condeferrable
      and (select array_agg(a.attname::text order by keys.position)
        from unnest(k.conkey) with ordinality keys(number, position)
        join pg_attribute a on a.attrelid = k.conrelid and a.attnum = keys.number) = v.key_fields
  );
  if mismatch is not null
    or not has_column_privilege(current_user, 'public.draws', 'id', 'REFERENCES') then
    raise exception 'The staff readback key or draw-reference contract does not match: %',
      coalesce(mismatch, 'public.draws.id REFERENCES') using errcode = '55000';
  end if;

  select string_agg(v.signature, ', ' order by v.signature) into mismatch
  from (values
    ('auth.uid()', 'uuid'), ('public.is_super_admin()', 'boolean'),
    ('public.account_is_active()', 'boolean'), ('private.permission_actor_active()', 'boolean'),
    ('public.has_full_license(bigint,integer)', 'boolean'), ('public.player_license_eligibility(bigint,bigint)', 'jsonb')
  ) v(signature, result_type)
  left join pg_proc p on p.oid = to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.result_type) or p.prokind <> 'f' or p.proretset
    or p.provolatile not in ('s','i') or not has_function_privilege(current_user, p.oid, 'EXECUTE');
  if mismatch is not null then
    raise exception 'Missing or incompatible staff readback routines: %', mismatch using errcode = '55000';
  end if;

  select string_agg(target, ', ' order by target) into mismatch
  from (
    select p.oid::regprocedure::text as target
    from pg_proc p
    where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and left(p.proname, 3) = 'tm_'
    union all
    select 'private.host_rotation_draft_schedules' where to_regclass('private.host_rotation_draft_schedules') is not null
    union all
    select 'public.draw_matches.' || a.attname
    from pg_attribute a where a.attrelid = 'public.draw_matches'::regclass
      and a.attname in ('actual_start','actual_finish') and a.attnum > 0 and not a.attisdropped
  ) targets;
  if mismatch is not null then
    raise exception 'The staff readback release overlaps installed objects: %', mismatch using errcode = '55000';
  end if;

  -- Nullable timing fields from 20260916120000.
  alter table public.draw_matches add column actual_start timestamptz, add column actual_finish timestamptz;

  -- Canonical private rotation plan from 20261120085840.
  create table private.host_rotation_draft_schedules (
      draw_id uuid primary key references public.draws(id) on delete cascade,
      organisation_id uuid not null,
      match_versions jsonb not null check (jsonb_typeof(match_versions)='object'),
      bookings jsonb not null check (jsonb_typeof(bookings)='array'),
      match_minutes integer not null check (match_minutes between 1 and 1440),
      rest_minutes integer not null check (rest_minutes between 0 and 1440)
  );
  alter table private.host_rotation_draft_schedules enable row level security;
  revoke all on private.host_rotation_draft_schedules from public,anon,authenticated,service_role;

  -- Keep the original global administrator and explicit tournament access roles
  -- behind the same live-session boundary used by reviewed opening-pair operations.
  create function public.tm_capabilities(p_event bigint)
  returns text[] language sql stable security definer set search_path = '' as $readback$
    select case
      when private.permission_actor_active() is distinct from true then '{}'::text[]
      when not exists (select from public.calendar c where c.id = p_event and c.is_manual is true) then '{}'::text[]
      when public.is_super_admin() then array['settings','players','seeds','draws','schedule','results','corrections','finance','access']
      else coalesce((
      select a.capabilities from public.tournament_access a
      where a.event_id = p_event and a.user_id = auth.uid()
      ), '{}'::text[])
    end
  $readback$;

  -- Source and result fingerprints and the event list from 20260916100000.
  CREATE FUNCTION public.tm_source_fingerprint(p_event bigint) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER set search_path = '' AS $$
   SELECT md5(jsonb_build_array(
   (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM public.draws d WHERE event_id=p_event),
   (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM public.draw_matches m JOIN public.draws d ON d.id=m.draw_id WHERE d.event_id=p_event),
   (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM public.tournament_divisions d WHERE event_id=p_event),
   (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.play_date) FROM public.event_play_days p WHERE event_id=p_event),
   (SELECT settings FROM public.tournament_workspace WHERE event_id=p_event))::text);
  $$;
  CREATE FUNCTION public.tm_result_fingerprint(p_division uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER set search_path = '' AS $$
   SELECT md5(jsonb_build_array((SELECT jsonb_agg(jsonb_build_array(m.id,m.status,m.winner_entry_id,m.loser_entry_id) ORDER BY m.id) FROM public.draw_matches m JOIN public.draws d ON d.id=m.draw_id WHERE d.division_id=p_division),(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM public.draw_match_sets s JOIN public.draw_matches m ON m.id=s.match_id JOIN public.draws d ON d.id=m.draw_id WHERE d.division_id=p_division),(SELECT jsonb_agg(d.scoring_rules->'americano' ORDER BY d.id) FROM public.draws d WHERE d.division_id=p_division))::text);
  $$;
  CREATE FUNCTION public.tm_list_events() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER set search_path = '' AS $$
   SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'event_name',c.event_name,'start_date',c.start_date,'end_date',c.end_date,'venue',c.venue,'slug',c.slug,'capabilities',public.tm_capabilities(c.id)) ORDER BY c.start_date DESC),'[]') FROM public.calendar c WHERE c.is_manual AND cardinality(public.tm_capabilities(c.id))>0;
  $$;

  -- Licence-aware player fingerprint from 20261120071852.
  create function public.tm_player_fingerprint(p_division uuid) returns text
  language sql stable security definer set search_path = ''
  as $$
   SELECT md5(COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id)::text FROM public.event_registrations r WHERE r.division_id=p_division),'[]') || COALESCE((SELECT jsonb_agg(jsonb_build_array(p.id,p.email,(select jsonb_agg(jsonb_build_array(a.season_year,a.revoked_at) order by a.season_year) from public.annual_licenses a where a.player_id=p.id),(SELECT jsonb_agg(t.event_id ORDER BY t.event_id) FROM public.temporary_licenses t WHERE t.player_id=p.id and t.revoked_at is null)) ORDER BY p.id)::text FROM public.players p WHERE EXISTS(SELECT 1 FROM public.event_registrations r WHERE r.division_id=p_division AND lower(p.email) IN (lower(r.email),lower(r.partner_email)))),'[]'));
  $$;

  -- Group reservation evidence and the scoped snapshot projection from 20261120085850.
  -- Scope scores and standings to the same exact-event draws as matches and entries.
  create function private.tm_group_booking_review(p_event bigint,p_draw uuid)
  returns jsonb language sql stable set search_path = '' as $$
  with bookings as (
      select a.key,a.value,a.published from public.tournament_schedules s
      cross join lateral (
          select key, value, false published from jsonb_each(s.assignments)
          union all select key, value, true published from jsonb_each(s.published_assignments)
      ) a where s.event_id=p_event and starts_with(a.key,p_draw::text||':future:')
  ), announced as (
      select distinct on (key) key,value,published from bookings order by key,published desc
  )
  select jsonb_build_object(
      'token',md5(coalesce((select jsonb_agg(to_jsonb(b) order by b.key,b.published) from bookings b),'[]')::text),
      'fixtures',coalesce(jsonb_object_agg(substring(key from length(p_draw::text||':future:')+1),
          jsonb_build_object('court_name',value->>'court_name','scheduled_start',value->>'scheduled_start',
              'scheduled_end',value->>'scheduled_end','published',published)),'{}'))
  from announced
  $$;

  create function private.tm_review_snapshot(p_event bigint, p_host_organisation uuid) returns jsonb
  language plpgsql stable security definer set search_path = ''
  as $$
  #variable_conflict use_column
  DECLARE caps text[]:=CASE WHEN p_host_organisation IS NULL THEN public.tm_capabilities(p_event)
   ELSE ARRAY['host_players_review','seeds','draws'] END; prep boolean; finance boolean; result jsonb;
  BEGIN
   IF cardinality(caps)=0 THEN RAISE EXCEPTION 'No access to this tournament' USING ERRCODE='42501'; END IF;
   prep:=caps && ARRAY['players','host_players_review','seeds','draws']; finance:='finance'=ANY(caps);
   WITH visible_draws AS MATERIALIZED (
       SELECT d.* FROM public.draws d
       WHERE d.event_id=p_event AND (prep OR d.status IN ('published','in_progress','completed'))
   ), visible_matches AS MATERIALIZED (
       SELECT m.* FROM public.draw_matches m JOIN visible_draws d ON d.id=m.draw_id
   )
   SELECT jsonb_build_object(
   'event',(SELECT CASE WHEN 'settings'=ANY(caps) THEN to_jsonb(c) ELSE jsonb_build_object('id',c.id,'event_name',c.event_name,'start_date',c.start_date,'end_date',c.end_date,'venue',c.venue,'slug',c.slug) END FROM public.calendar c WHERE id=p_event),
   'capabilities',caps,
   'divisions',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.sort_order,d.id) FROM public.tournament_divisions d WHERE event_id=p_event),'[]'),
   'draws',COALESCE((SELECT jsonb_agg(CASE WHEN prep THEN to_jsonb(d) ELSE to_jsonb(d)-'created_by'-'seeding_method' || jsonb_build_object('scoring_rules',jsonb_build_object('sets_to_win',d.scoring_rules->'sets_to_win','match_tiebreak',d.scoring_rules->'match_tiebreak','americano',CASE WHEN d.format='americano' THEN d.scoring_rules->'americano' ELSE NULL END)
          || case when d.format='group_knockout' and 'schedule'=ANY(caps) then
              jsonb_build_object('qualification',d.scoring_rules->'qualification','plate_mode',d.scoring_rules->'plate_mode','playoff_mode',d.scoring_rules->'playoff_mode')
              else '{}'::jsonb end) END ORDER BY d.id) FROM visible_draws d),'[]'),
   'matches',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM visible_matches m),'[]'),
   'entries',COALESCE((SELECT jsonb_agg(CASE WHEN prep OR 'schedule'=ANY(caps) THEN to_jsonb(e) ELSE jsonb_build_object('id',e.id,'draw_id',e.draw_id,'team_name',e.team_name,'player_one_name',e.player_one_name,'player_two_name',e.player_two_name,'group_id',e.group_id) END ORDER BY e.id) FROM public.draw_entries e JOIN visible_draws d ON d.id=e.draw_id),'[]'),
   'sets',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.match_id,s.set_number) FROM public.draw_match_sets s JOIN visible_matches m ON m.id=s.match_id),'[]'),
   'standings',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.group_id,s.position) FROM public.draw_standings s JOIN visible_draws d ON d.id=s.draw_id),'[]'),
   'registrations',CASE WHEN prep OR finance THEN COALESCE((SELECT jsonb_agg((to_jsonb(r)-'pay_token')||jsonb_build_object('_revision',md5(to_jsonb(r)::text)) ORDER BY r.id) FROM public.event_registrations r WHERE event_id=p_event),'[]') ELSE '[]'::jsonb END,
   'players',CASE WHEN prep THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'email',p.email,'license_type',case when public.has_full_license(p.id,(select extract(year from start_date)::integer from public.calendar where id=p_event)) then 'full' else 'none' end,'event_license',public.player_license_eligibility(p.id,p_event),'points',to_jsonb(p)->'points','rankings',to_jsonb(p)->'rankings','preferred_ranking',to_jsonb(p)->'preferred_ranking','active_ranking_label',to_jsonb(p)->'active_ranking_label','rank_label',to_jsonb(p)->'rank_label','gender',to_jsonb(p)->'gender','category',to_jsonb(p)->'category','temporary_licenses',COALESCE((SELECT jsonb_agg(jsonb_build_object('event_id',t.event_id)) FROM public.temporary_licenses t WHERE t.player_id=p.id and t.revoked_at is null and (p_host_organisation is null or t.event_id=p_event)),'[]'))) FROM public.players p WHERE EXISTS(SELECT 1 FROM public.event_registrations r WHERE r.event_id=p_event AND lower(p.email) IN(lower(r.email),lower(r.partner_email)))),'[]') ELSE '[]'::jsonb END,
   'playDays',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.play_date) FROM public.event_play_days p WHERE event_id=p_event AND NOT COALESCE(is_removed,false)),'[]'),
   'settings',COALESCE((SELECT settings FROM public.tournament_workspace WHERE event_id=p_event),'{}'),
   'settingsRevision',COALESCE((SELECT revision FROM public.tournament_workspace WHERE event_id=p_event),0),
   'confirmations',CASE WHEN prep THEN COALESCE((SELECT jsonb_agg(to_jsonb(c)||jsonb_build_object('players_valid',c.players_fingerprint=public.tm_player_fingerprint(c.division_id),'seeds_valid',c.players_fingerprint=public.tm_player_fingerprint(c.division_id))) FROM public.tournament_confirmations c WHERE event_id=p_event),'[]') ELSE '[]'::jsonb END,
   'groupPlacementReservations',CASE WHEN p_host_organisation IS NOT NULL THEN coalesce((
       SELECT jsonb_object_agg(d.id,private.tm_group_booking_review(p_event,d.id))
       FROM public.draws d JOIN public.tournament_divisions v ON v.id=d.division_id AND v.event_id=d.event_id
       JOIN public.calendar c ON c.id=d.event_id AND c.organisation_id=p_host_organisation
       WHERE d.event_id=p_event AND c.is_visible AND v.is_active IS DISTINCT FROM false
         AND d.draw_kind='main' AND d.status IN ('published','in_progress') AND d.format='group_knockout'
         AND (coalesce(d.scoring_rules->'plate_mode','"none"'::jsonb) NOT IN ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
             OR coalesce(d.scoring_rules->>'playoff_mode','none')<>'none')
   ),'{}'::jsonb) END,
   'schedule',CASE WHEN 'schedule'=ANY(caps) THEN (SELECT to_jsonb(s) FROM public.tournament_schedules s WHERE event_id=p_event) ELSE NULL END,
   'sourceFingerprint',CASE WHEN 'schedule'=ANY(caps) THEN public.tm_source_fingerprint(p_event) ELSE NULL END,
   'finalisations',COALESCE((SELECT jsonb_agg(to_jsonb(f)||jsonb_build_object('valid',f.fingerprint=public.tm_result_fingerprint(f.division_id))) FROM public.tournament_finalisations f WHERE event_id=p_event),'[]'),
   'audit',COALESCE((SELECT jsonb_agg(to_jsonb(a) || jsonb_build_object('actor_name',(SELECT COALESCE(NULLIF(u.raw_user_meta_data->>'full_name',''),NULLIF(u.raw_user_meta_data->>'name',''),u.email) FROM auth.users u WHERE u.id=a.actor)) ORDER BY a.created_at DESC) FROM (SELECT id,event_id,action,CASE WHEN 'access'=ANY(caps) OR action NOT LIKE 'access.%' THEN details ELSE '{}'::jsonb END AS details,actor,created_at FROM public.tournament_audit WHERE event_id=p_event ORDER BY id DESC LIMIT 100) a),'[]'),
   'access',CASE WHEN 'access'=ANY(caps) THEN COALESCE((SELECT jsonb_agg(to_jsonb(a)||jsonb_build_object('email',u.email,'inheritedAccess',false)) FROM public.tournament_access a JOIN auth.users u ON u.id=a.user_id WHERE event_id=p_event),'[]') ELSE '[]'::jsonb END
   ) INTO result;
   RETURN result;
  END $$;

  -- Automatic placement and private schedule visibility from 20261201125348 and 20261201130935.
  create function private.tm_automatic_placement_routes(p_event bigint) returns jsonb
  language plpgsql stable set search_path = '' as $$
  declare
      fixture record;
      known jsonb := '{}';
      automatic jsonb := '{}';
      one_count integer;
      two_count integer;
      entrants integer;
      predecessors jsonb;
  begin
      for fixture in
          with scoped as materialized (
              select m.*,one.id is not null has_one,two.id is not null has_two
              from public.draw_matches m
              join public.draws d on d.id=m.draw_id and d.event_id=p_event and d.draw_kind='main'
                  and d.format in ('knockout','group_knockout') and d.status<>'archived'
              join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id and v.is_active
              left join public.draw_entries one on one.id=m.entry_one_id and one.draw_id=m.draw_id
              left join public.draw_entries two on two.id=m.entry_two_id and two.draw_id=m.draw_id
              where m.stage in ('knockout','placement')
          ), inbound as (
              select target.id,count(*) feed_count,
                  bool_and(source.draw_id=target.draw_id and source.round_number<target.round_number and route.slot in (1,2)
                      and source.stage in ('knockout','placement')) valid,
                  jsonb_agg(jsonb_build_object('id',source.id,'needed',route.needed)) filter(where route.slot=1)->0 one_source,
                  jsonb_agg(jsonb_build_object('id',source.id,'needed',route.needed)) filter(where route.slot=2)->0 two_source
              from public.draw_matches source
              cross join lateral (values (source.winner_to_match_id,source.winner_to_slot,1),
                  (source.loser_to_match_id,source.loser_to_slot,2)) route(target,slot,needed)
              join scoped target on target.id=route.target
              group by target.id
          )
          select m.*,coalesce(f.feed_count,0) feed_count,f.valid,f.one_source,f.two_source
          from scoped m left join inbound f on f.id=m.id
          order by m.round_number,m.id
      loop
          if (fixture.entry_one_id is not null and not fixture.has_one)
              or (fixture.entry_two_id is not null and not fixture.has_two)
              or (fixture.has_one and fixture.entry_one_id=fixture.entry_two_id) then continue; end if;
          if fixture.stage='knockout' and fixture.round_number=1 and fixture.feed_count=0 then
              if fixture.has_one and fixture.has_two then entrants:=2;
              elsif fixture.has_one<>fixture.has_two and fixture.status='walkover' and fixture.result_type='walkover'
                  and fixture.winner_entry_id=coalesce(fixture.entry_one_id,fixture.entry_two_id)
                  and fixture.loser_entry_id is null then entrants:=1;
              else continue;
              end if;
          elsif fixture.feed_count=2 and fixture.valid and fixture.one_source is not null and fixture.two_source is not null
              and fixture.one_source->>'id'<>fixture.two_source->>'id' then
              one_count:=(known->>(fixture.one_source->>'id'))::integer;
              two_count:=(known->>(fixture.two_source->>'id'))::integer;
              if one_count is null or two_count is null then continue; end if;
              one_count:=(one_count >= (fixture.one_source->>'needed')::integer)::integer;
              two_count:=(two_count >= (fixture.two_source->>'needed')::integer)::integer;
              if (fixture.has_one and one_count=0) or (fixture.has_two and two_count=0) then continue; end if;
              entrants:=one_count+two_count;
          else continue;
          end if;
          if (entrants=0 and fixture.winner_entry_id is not null)
              or (entrants<2 and fixture.loser_entry_id is not null) then continue; end if;
          known:=known||jsonb_build_object(fixture.id,entrants);
          if fixture.stage='placement' and entrants<2 and fixture.status='pending' and fixture.result_type is null
              and fixture.scheduled_start is null and fixture.scheduled_end is null
              and fixture.actual_start is null and fixture.actual_finish is null
              and fixture.winner_entry_id is null and fixture.loser_entry_id is null then
              select coalesce(jsonb_agg(distinct dependency.id order by dependency.id),'[]') into predecessors
              from unnest(array[fixture.one_source->>'id',fixture.two_source->>'id']) feeder(id)
              cross join lateral jsonb_array_elements_text(coalesce(automatic->feeder.id,jsonb_build_array(feeder.id))) dependency(id);
              automatic:=automatic||jsonb_build_object(fixture.id,predecessors);
          end if;
      end loop;
      return automatic;
  end;
  $$;

  create function private.tm_schedule_has_draft_draws(p_event bigint) returns boolean
  language sql stable set search_path = '' as $$
      select exists (
          select 1 from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
          where d.event_id=p_event and d.status='draft' and v.is_active
      );
  $$;

  -- The same readiness gate powers the organiser's checklist and private saves.
  create function private.tm_private_schedule_blockers(p_event bigint) returns jsonb
  language sql stable set search_path = '' as $$
      select coalesce(jsonb_agg(jsonb_build_object('divisionId',v.id,'reason',blocked.reason) order by v.sort_order,v.id)
          filter(where blocked.reason is not null),'[]')
      from public.tournament_divisions v
      left join public.draws d on d.event_id=v.event_id and d.division_id=v.id and d.draw_kind='main'
          and d.status in ('draft','published','in_progress','completed')
      left join public.tournament_confirmations c on c.event_id=v.event_id and c.division_id=v.id
      cross join lateral (select case
          when d.id is null then 'missing-draw'
          when exists (select 1 from public.draws other where other.event_id=v.event_id and other.division_id=v.id
              and other.id<>d.id and other.status='draft') then 'publish-other-draw'
          when d.status<>'draft' then null
          when exists (select 1 from private.host_rotation_draft_schedules plan where plan.draw_id=d.id) then 'review-rotation-courts'
          when c.players_confirmed_at is null or c.format_confirmed_at is null
              or (d.format<>'americano' and c.seeds_confirmed_at is null)
              or c.players_fingerprint is distinct from public.tm_player_fingerprint(v.id)
              or d.scoring_rules->>'preparation_revision' is distinct from c.revision::text
              or d.format is distinct from case when c.configuration->>'format'='team_americano' then 'americano' else c.configuration->>'format' end
              or not exists (select 1 from public.draw_matches m where m.draw_id=d.id) then 'refresh-draft'
      end reason) blocked
      where v.event_id=p_event and v.is_active;
  $$;

  -- Current public snapshot response from 20261207080309.
  create function public.tm_snapshot(p_event bigint) returns jsonb
  language sql stable security definer set search_path = '' as $$
      with reviewed as materialized (select private.tm_review_snapshot(p_event,null::uuid) snapshot),
      score_visibility as (
          select case when snapshot->'capabilities' ?| array['results','corrections'] then
              jsonb_set(snapshot, '{event,is_visible}', to_jsonb(coalesce((
                  select c.is_visible from public.calendar c where c.id = p_event
              ), false)))
          else snapshot end snapshot from reviewed
      )
      select (case
          when not (snapshot->'capabilities' ? 'schedule') then snapshot
          when snapshot->'capabilities' ? 'draws' then snapshot || jsonb_build_object(
              'automaticPlacementRoutes',private.tm_automatic_placement_routes(p_event),
              'privateSchedulePlanning',true,'privateScheduleBlockers',private.tm_private_schedule_blockers(p_event))
          when private.tm_schedule_has_draft_draws(p_event) then jsonb_set(snapshot,'{schedule}','null'::jsonb)
          else snapshot || jsonb_build_object('automaticPlacementRoutes',private.tm_automatic_placement_routes(p_event))
      end) || case when snapshot->'capabilities' ? 'draws' and coalesce(public.account_is_active(),false) then
          jsonb_build_object('groupPlacementReservations', coalesce((
              select jsonb_object_agg(d.id,private.tm_group_booking_review(p_event,d.id))
              from public.draws d
              join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
              join public.calendar c on c.id=d.event_id
              where d.event_id=p_event and c.is_manual is true and c.event_status is distinct from 'cancelled'
                  and v.is_active is distinct from false and d.draw_kind='main'
                  and d.status in ('published','in_progress') and d.format='group_knockout'
                  and not exists(select 1 from public.draw_matches m where m.draw_id=d.id and m.stage='knockout')
                  and (coalesce(d.scoring_rules->'plate_mode','"none"'::jsonb) not in ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
                      or coalesce(d.scoring_rules->>'playoff_mode','none')<>'none')
          ),'{}'::jsonb))
      else '{}'::jsonb end
      from score_visibility;
  $$;

  revoke all on function public.tm_capabilities(bigint), public.tm_player_fingerprint(uuid),
    public.tm_source_fingerprint(bigint), public.tm_result_fingerprint(uuid),
    private.tm_group_booking_review(bigint,uuid), private.tm_review_snapshot(bigint,uuid),
    private.tm_automatic_placement_routes(bigint), private.tm_schedule_has_draft_draws(bigint),
    private.tm_private_schedule_blockers(bigint)
    from public, anon, authenticated, service_role;
  revoke all on function public.tm_list_events(), public.tm_snapshot(bigint)
    from public, anon, authenticated, service_role;
  grant execute on function public.tm_list_events(), public.tm_snapshot(bigint) to authenticated;

  notify pgrst, 'reload schema';
end;
$staff_readback$;
