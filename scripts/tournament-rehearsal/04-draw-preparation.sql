-- Controlled staging release after the isolated account, licence, and staff
-- readback packages. Set fourm.rehearsal_target in the release transaction.
do $draw_preparation$
declare
  mismatch text;
begin
  if current_setting('fourm.rehearsal_target', true) is distinct from 'isolated-staging' then
    raise exception 'Draw preparation requires an explicit isolated staging target' using errcode = '55000';
  end if;

  if (select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) <> 3
    or not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('auth') is null or to_regnamespace('private') is null then
    raise exception 'Draw preparation requires the reviewed Supabase roles and Auth and private schemas'
      using errcode = '55000';
  end if;
  if not has_schema_privilege(current_user, 'public', 'CREATE')
    or not has_schema_privilege(current_user, 'private', 'CREATE') then
    raise exception 'Draw preparation requires creation access to the public and private schemas'
      using errcode = '55000';
  end if;

  select string_agg(v.signature, ', ' order by v.signature) into mismatch
  from (values
    ('auth.uid()', 'uuid'), ('auth.email()', 'text'), ('public.is_super_admin(text)', 'boolean'),
    ('private.permission_actor_active()', 'boolean'), ('public.has_full_license(bigint,integer)', 'boolean'),
    ('public.tm_capabilities(bigint)', 'text[]'), ('public.tm_list_events()', 'jsonb'),
    ('public.tm_snapshot(bigint)', 'jsonb'), ('private.tm_review_snapshot(bigint,uuid)', 'jsonb'),
    ('public.tm_player_fingerprint(uuid)', 'text'), ('public.tm_source_fingerprint(bigint)', 'text')
  ) v(signature, result_type)
  left join pg_proc p on p.oid = to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.result_type) or p.prokind <> 'f' or p.proretset
    or p.provolatile not in ('s','i') or not has_function_privilege(current_user, p.oid, 'EXECUTE');
  if mismatch is not null then
    raise exception 'Missing or incompatible draw preparation routines: %', mismatch using errcode = '55000';
  end if;
  if exists (
    select from (values ('public.tm_list_events()'), ('public.tm_snapshot(bigint)')) v(signature)
    where not has_function_privilege('authenticated', v.signature, 'EXECUTE')
      or has_function_privilege('anon', v.signature, 'EXECUTE')
      or has_function_privilege('service_role', v.signature, 'EXECUTE')
  ) or exists (
    select from (values ('public.tm_capabilities(bigint)'), ('private.tm_review_snapshot(bigint,uuid)'),
      ('public.tm_player_fingerprint(uuid)'), ('public.tm_source_fingerprint(bigint)')) v(signature)
    cross join (values ('authenticated'), ('anon'), ('service_role')) r(role_name)
    where has_function_privilege(r.role_name, v.signature, 'EXECUTE')
  ) then
    raise exception 'Draw preparation requires the reviewed staff readback grants' using errcode = '55000';
  end if;

  with expected as (
    select relation, field, typ
    from (values
      ('public.calendar', 'bigint', array['id']),
      ('public.calendar', 'uuid', array['organisation_id']),
      ('public.calendar', 'text', array['event_status']),
      ('public.calendar', 'boolean', array['is_manual','is_visible']),
      ('public.calendar', 'date', array['start_date']),
      ('public.calendar', 'timestamptz', array['cancelled_at']),
      ('public.organisations', 'uuid', array['id']),
      ('public.organisations', 'text', array['status']),
      ('public.organisation_members', 'uuid', array['organisation_id']),
      ('public.organisation_members', 'text', array['user_email','role']),
      ('public.tournament_access', 'bigint', array['event_id']),
      ('public.tournament_access', 'uuid', array['user_id']),
      ('public.tournament_access', 'text[]', array['capabilities']),
      ('public.tournament_divisions', 'uuid', array['id']),
      ('public.tournament_divisions', 'bigint', array['event_id']),
      ('public.tournament_divisions', 'text', array['name','seeding_ranking_source']),
      ('public.tournament_divisions', 'boolean', array['is_active']),
      ('public.tournament_divisions', 'integer', array['sort_order']),
      ('public.tournament_divisions', 'timestamptz', array['cancelled_at']),
      ('public.tournament_confirmations', 'uuid', array['division_id','updated_by']),
      ('public.tournament_confirmations', 'bigint', array['event_id']),
      ('public.tournament_confirmations', 'integer', array['revision']),
      ('public.tournament_confirmations', 'jsonb', array['configuration','review']),
      ('public.tournament_confirmations', 'text', array['players_fingerprint']),
      ('public.tournament_confirmations', 'timestamptz', array['players_confirmed_at','seeds_confirmed_at','format_confirmed_at']),
      ('public.tournament_schedules', 'bigint', array['event_id']),
      ('public.tournament_schedules', 'text', array['status','source_fingerprint']),
      ('public.tournament_schedules', 'jsonb', array['published_assignments']),
      ('public.tournament_finalisations', 'uuid', array['division_id']),
      ('public.tournament_audit', 'bigint', array['id','event_id']),
      ('public.tournament_audit', 'text', array['action']),
      ('public.tournament_audit', 'uuid', array['actor']),
      ('public.tournament_audit', 'jsonb', array['details']),
      ('public.event_registrations', 'uuid', array['id','division_id']),
      ('public.event_registrations', 'bigint', array['event_id']),
      ('public.event_registrations', 'text', array['division','full_name','email','partner_name','partner_email','status','payment_status']),
      ('public.players', 'bigint', array['id']),
      ('public.players', 'text', array['email']),
      ('public.temporary_licenses', 'bigint', array['event_id','player_id']),
      ('public.temporary_licenses', 'timestamptz', array['revoked_at']),
      ('public.draws', 'uuid', array['id','division_id']),
      ('public.draws', 'bigint', array['event_id']),
      ('public.draws', 'text', array['draw_kind','format','status','seeding_method']),
      ('public.draws', 'jsonb', array['scoring_rules']),
      ('public.draws', 'smallint', array['group_count','advancers_per_group']),
      ('public.draws', 'timestamptz', array['generated_at','published_at','completed_at','updated_at']),
      ('public.draw_groups', 'uuid', array['id','draw_id']),
      ('public.draw_groups', 'text', array['name']),
      ('public.draw_groups', 'smallint', array['display_order']),
      ('public.draw_entries', 'uuid', array['id','draw_id','group_id','source_registration_id']),
      ('public.draw_entries', 'bigint', array['player_one_id','player_two_id']),
      ('public.draw_entries', 'text', array['team_name','player_one_name','player_two_name','status']),
      ('public.draw_entries', 'smallint', array['seed_number']),
      ('public.draw_entries', 'numeric', array['seeding_value']),
      ('public.draw_entries', 'jsonb', array['snapshot']),
      ('public.draw_matches', 'uuid', array['id','draw_id','group_id','entry_one_id','entry_two_id','winner_entry_id',
        'loser_entry_id','winner_to_match_id','loser_to_match_id']),
      ('public.draw_matches', 'text', array['stage','round_code','round_label','status','result_type','court_name',
        'notes','americano_fixture_key']),
      ('public.draw_matches', 'smallint', array['round_number','bracket_position','winner_to_slot','loser_to_slot']),
      ('public.draw_matches', 'smallint[]', array['result_summary']),
      ('public.draw_matches', 'timestamptz', array['scheduled_start','scheduled_end','actual_start','actual_finish','updated_at']),
      ('public.draw_match_sets', 'uuid', array['match_id']),
      ('public.draw_standings', 'uuid', array['draw_id','group_id','entry_id'])
    ) v(relation, typ, fields)
    cross join lateral unnest(v.fields) f(field)
  )
  select string_agg(e.relation || '.' || e.field, ', ' order by e.relation, e.field) into mismatch
  from expected e
  left join pg_class c on c.oid = to_regclass(e.relation) and c.relkind in ('r','p')
  left join pg_attribute a on a.attrelid = c.oid and a.attname = e.field and a.attnum > 0 and not a.attisdropped
  where a.atttypid is distinct from to_regtype(e.typ) or not has_table_privilege(current_user, c.oid, 'SELECT');
  if mismatch is not null then
    raise exception 'Missing or incompatible draw preparation columns: %', mismatch using errcode = '55000';
  end if;

  select string_agg(v.relation, ', ' order by v.relation) into mismatch
  from (values
    ('public.calendar', array['id']), ('public.organisations', array['id']),
    ('public.tournament_divisions', array['id']), ('public.tournament_confirmations', array['division_id']),
    ('public.event_registrations', array['id']), ('public.draws', array['id']),
    ('public.draws', array['division_id','draw_kind']), ('public.draw_groups', array['id']),
    ('public.draw_matches', array['id']), ('public.draw_entries', array['id'])
  ) v(relation, key_fields)
  where not exists (
    select from pg_index i
    where i.indrelid = to_regclass(v.relation) and i.indisunique and i.indisvalid and i.indisready
      and i.indimmediate and i.indpred is null and i.indexprs is null
      and (select array_agg(a.attname::text order by a.attname)
        from unnest(i.indkey) with ordinality k(attnum, position)
        join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
        where k.position <= i.indnkeyatts) = v.key_fields
  );
  if mismatch is not null then
    raise exception 'Missing or incompatible draw preparation keys: %', mismatch using errcode = '55000';
  end if;

  if not exists (
    select from pg_trigger t where t.tgrelid = 'public.event_registrations'::regclass
      and t.tgname = 'reject_cancelled_division_entry' and t.tgenabled in ('O','A')
      and t.tgtype = 23 and t.tgfoid = to_regprocedure('public.reject_cancelled_division_entry()')
  ) or to_regclass('private.host_rotation_draft_schedules') is null then
    raise exception 'Draw preparation requires the reviewed registration guard and staff readback foundation'
      using errcode = '55000';
  end if;

  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into mismatch
  from pg_proc p
  where (p.pronamespace = 'public'::regnamespace and p.proname in (
      'tm_require','tm_log','tm_host_draw_preparation','tm_confirm','tm_save_draw','tm_save_registration',
      'tm_save_division','tm_opening_pairing','tm_publish_draw'
    )) or (p.pronamespace = 'private'::regnamespace and p.proname in (
      'tm_prepare_event','tm_prepare_division','tm_host_draw_token','tm_validate_host_fixed_draw',
      'tm_review_confirm','tm_review_save_draw','tm_review_publish_draw'
    ));
  if mismatch is not null then
    raise exception 'The draw preparation release overlaps installed objects: %', mismatch using errcode = '55000';
  end if;

  -- Keep the platform capability check internal. Organisation authority is
  -- evaluated separately and never creates a platform capability.
  create function public.tm_require(p_event bigint, p_cap text) returns void
  language plpgsql stable security definer set search_path = '' as $definition$
  begin
    if private.permission_actor_active() is distinct from true
      or (p_cap = any(public.tm_capabilities(p_event))) is distinct from true
      or not exists (
        select from public.calendar c where c.id = p_event and c.is_manual is true and c.cancelled_at is null
          and lower(coalesce(c.event_status,'')) not in ('cancelled','canceled','withdrawn','archived')
      ) then
      raise exception 'You do not have % access for this tournament', p_cap using errcode = '42501';
    end if;
  end;
  $definition$;

  create function public.tm_log(p_event bigint, p_action text, p_details jsonb default '{}') returns void
  language sql security definer set search_path = '' as $definition$
    insert into public.tournament_audit(event_id, action, details, actor)
    values(p_event, p_action, p_details, auth.uid());
  $definition$;

  -- Lock only exact records for a write. The caller owns the tournament
  -- advisory lock and, for platform operations, checks its capability first.
  create function private.tm_prepare_event(p_event bigint, p_host_organisation uuid, p_lock boolean)
  returns public.calendar
  language plpgsql set search_path = '' as $definition$
  declare
    event public.calendar;
  begin
    if private.permission_actor_active() is distinct from true then
      raise exception 'Sign in again to prepare this tournament' using errcode = '42501';
    end if;

    if p_host_organisation is not null then
      if p_lock then
        perform 1 from public.organisation_members m join public.organisations o on o.id = m.organisation_id
        where m.organisation_id = p_host_organisation and o.status = 'approved' and m.role in ('owner','admin')
          and lower(btrim(m.user_email)) = lower(btrim(auth.email())) for share of m,o nowait;
      else
        perform 1 from public.organisation_members m join public.organisations o on o.id = m.organisation_id
        where m.organisation_id = p_host_organisation and o.status = 'approved' and m.role in ('owner','admin')
          and lower(btrim(m.user_email)) = lower(btrim(auth.email()));
      end if;
      if not found then
        raise exception 'Current owner or admin access to the approved host organisation is required'
          using errcode = '42501';
      end if;
    end if;

    if p_lock then
      select c.* into event from public.calendar c where c.id = p_event
        and (p_host_organisation is null or c.organisation_id = p_host_organisation) for share nowait;
    else
      select c.* into event from public.calendar c where c.id = p_event
        and (p_host_organisation is null or c.organisation_id = p_host_organisation);
    end if;
    if not found or event.is_manual is distinct from true or event.cancelled_at is not null
      or lower(coalesce(event.event_status,'')) in ('cancelled','canceled','withdrawn','archived') then
      raise exception 'Choose an active 4M event in the reviewed scope' using errcode = '42501';
    end if;
    return event;
  end;
  $definition$;

  create function private.tm_prepare_division(p_event bigint, p_division uuid) returns void
  language plpgsql set search_path = '' as $definition$
  begin
    perform 1 from public.tournament_divisions v where v.id = p_division and v.event_id = p_event
      and v.is_active is distinct from false and v.cancelled_at is null for update nowait;
    if not found then
      raise exception 'Choose an active division in the reviewed event' using errcode = '42501';
    end if;

    perform 1 from public.event_registrations r where r.division_id = p_division order by r.id for share nowait;
    perform 1 from public.draws d where d.division_id = p_division order by d.id for update nowait;
    perform 1 from public.tournament_confirmations c where c.division_id = p_division for update nowait;
    if exists (select from public.event_registrations r where r.division_id = p_division
        and r.event_id is distinct from p_event)
      or exists (select from public.draws d where d.division_id = p_division
        and d.event_id is distinct from p_event)
      or exists (select from public.tournament_confirmations c where c.division_id = p_division
        and c.event_id is distinct from p_event) then
      raise exception 'This division has a registration, draw or confirmation from another event. Ask an administrator to review it'
        using errcode = '42501';
    end if;
  end;
  $definition$;

  -- Draft version and fixed-pair topology validation from 20261120072537.
  -- A read of the exact stored bracket binds both save and publish to the
  -- version the organiser had open, including edits to its child rows.
  create function private.tm_host_draw_token(p_draw uuid) returns text
  language sql stable set search_path = ''
  as $$
      select md5(jsonb_build_array(
          to_jsonb(d),
          (select jsonb_agg(g order by g.id) from public.draw_groups g where g.draw_id = d.id),
          (select jsonb_agg(e order by e.id) from public.draw_entries e where e.draw_id = d.id),
          (select jsonb_agg(m order by m.id) from public.draw_matches m where m.draw_id = d.id)
      )::text)
      from public.draws d where d.id = p_draw;
  $$;

  create function private.tm_validate_host_fixed_draw(p_draw uuid, p_format text, p_groups integer) returns void
  language plpgsql stable set search_path = ''
  as $$
  begin
      if p_format not in ('knockout', 'group_only', 'group_knockout') then
          raise exception 'Choose a supported fixed-pair format';
      end if;

      if exists (
          select 1 from public.draw_entries e
          left join public.draw_groups g on g.id = e.group_id and g.draw_id = p_draw
          where e.draw_id = p_draw and (
              (p_format = 'knockout' and e.group_id is not null)
              or (p_format <> 'knockout' and g.id is null)
          )
      ) or exists (
          select 1 from public.draw_matches m
          left join public.draw_groups g on g.id = m.group_id and g.draw_id = p_draw
          left join public.draw_entries one on one.id = m.entry_one_id and one.draw_id = p_draw
          left join public.draw_entries two on two.id = m.entry_two_id and two.draw_id = p_draw
          where m.draw_id = p_draw and (
              m.entry_one_id is not null and one.id is null
              or m.entry_two_id is not null and two.id is null
              or m.entry_one_id is not null and m.entry_one_id = m.entry_two_id
              or m.round_number is null or m.round_number < 1
              or (m.result_type is null and (m.winner_entry_id is not null or m.status <> 'pending'))
              or (m.result_type is not null and (
                  m.result_type <> 'walkover' or m.status <> 'walkover' or m.stage <> 'knockout'
                  or m.round_number <> 1 or (one.id is null) = (two.id is null)
                  or m.winner_entry_id is distinct from coalesce(one.id,two.id)
              ))
              or (p_format = 'knockout' and (m.group_id is not null or m.stage not in ('knockout','placement')))
              or (p_format <> 'knockout' and (
                  m.stage <> 'group' or g.id is null or one.id is null or two.id is null
                  or one.group_id is distinct from m.group_id or two.group_id is distinct from m.group_id
              ))
          )
      ) then
          raise exception 'A fixture references a different draw or group, or has invalid entrants';
      end if;

      if p_format <> 'knockout' then
          if (select count(*) from public.draw_groups where draw_id = p_draw) is distinct from p_groups::bigint
              or exists (
                  select 1 from public.draw_groups g
                  cross join lateral (select count(*) n from public.draw_entries e where e.draw_id = p_draw and e.group_id = g.id) teams
                  cross join lateral (select count(*) n from public.draw_matches m where m.draw_id = p_draw and m.group_id = g.id) fixtures
                  where g.draw_id = p_draw and (teams.n < 2 or fixtures.n <> teams.n * (teams.n - 1) / 2)
              ) or exists (
                  select 1 from public.draw_matches m where m.draw_id = p_draw
                  group by m.group_id, least(m.entry_one_id,m.entry_two_id), greatest(m.entry_one_id,m.entry_two_id)
                  having count(*) > 1
              ) then
              raise exception 'Every group must contain each pairing exactly once';
          end if;
      elsif exists (select 1 from public.draw_groups where draw_id = p_draw) then
          raise exception 'Knockout draws cannot contain groups';
      end if;

      -- A feeder must advance within the same bracket. Every destination slot
      -- has at most one feeder, and only a known opening-round bye may prefill it.
      if exists (
          select 1 from public.draw_matches source
          cross join lateral (values
              (source.winner_to_match_id,source.winner_to_slot,source.winner_entry_id,true),
              (source.loser_to_match_id,source.loser_to_slot,null::uuid,false)
          ) route(target_id,slot,known_entry,is_winner)
          left join public.draw_matches target on target.id = route.target_id and target.draw_id = p_draw
          where source.draw_id = p_draw and (
              (route.target_id is null and route.slot is not null)
              or (route.target_id is not null and (
                  route.slot is null or route.slot not in (1,2) or target.id is null
                  or source.stage = 'group' or target.stage = 'group' or target.round_number <= source.round_number
                  or (target.stage = 'knockout' and (source.stage <> 'knockout' or not route.is_winner
                      or target.round_number <> source.round_number + 1))
                  or (case route.slot when 1 then target.entry_one_id else target.entry_two_id end)
                     is distinct from case when source.result_type = 'walkover' and route.is_winner then route.known_entry end
              ))
          )
      ) or exists (
          select 1 from public.draw_matches m
          cross join lateral (values (m.winner_to_match_id,m.winner_to_slot), (m.loser_to_match_id,m.loser_to_slot)) route(target_id,slot)
          where m.draw_id = p_draw and route.target_id is not null
          group by route.target_id,route.slot having count(*) > 1
      ) then
          raise exception 'A match feeds a different draw or an invalid or already occupied slot';
      end if;

      if p_format = 'knockout' and (
          (select count(*) from public.draw_matches
           where draw_id = p_draw and stage = 'knockout' and winner_to_match_id is null) <> 1
          or exists (
              select 1 from public.draw_matches m
              left join lateral (
                  select count(*) n from public.draw_matches source
                  cross join lateral (values (source.winner_to_match_id),(source.loser_to_match_id)) route(target_id)
                  where source.draw_id = p_draw and route.target_id = m.id
              ) feeds on true
              where m.draw_id = p_draw and (
                  (m.stage = 'placement' or m.round_number > 1) and feeds.n <> 2
                  or m.stage = 'knockout' and m.winner_to_match_id is not null and not exists (
                      select 1 from public.draw_matches target where target.id = m.winner_to_match_id and target.stage = 'knockout'
                  )
              )
          ) or exists (
              select 1 from public.draw_entries e
              left join lateral (
                  select count(*) n from public.draw_matches m
                  where m.draw_id = p_draw and m.stage = 'knockout' and m.round_number = 1
                    and e.id in (m.entry_one_id,m.entry_two_id)
              ) opening on true
              where e.draw_id = p_draw and opening.n <> 1
          )
      ) then
          raise exception 'Every team needs one opening slot and every later match needs two feeders';
      end if;
  end;
  $$;

  -- Current confirmation and generated-draft save contracts from 20261203074024.
  -- Keep the existing preparation entry points and rules, reserving the native source for the reviewed path.
  create function private.tm_review_confirm(p_event bigint, p_division uuid, p_kind text, p_payload jsonb, p_expected integer, p_host_organisation uuid) returns void
  language plpgsql security definer set search_path = ''
  as $$
  #variable_conflict use_column
  DECLARE c public.tournament_confirmations; r record; cfg jsonb; v_review jsonb; participant text;
  BEGIN
   IF p_host_organisation IS NULL THEN PERFORM public.tm_require(p_event,CASE WHEN p_kind='players' THEN 'players' ELSE 'seeds' END); END IF;
   IF p_kind IS NULL OR p_kind NOT IN ('players','seeds','format') THEN RAISE EXCEPTION 'Unknown confirmation'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
   PERFORM private.tm_prepare_event(p_event,p_host_organisation,true);
   PERFORM private.tm_prepare_division(p_event,p_division);
   IF EXISTS(SELECT 1 FROM public.draws WHERE division_id=p_division AND status IN('published','in_progress','completed')) THEN RAISE EXCEPTION 'Published preparation is locked. Reopen the draw through the existing correction workflow first.'; END IF;
   INSERT INTO public.tournament_confirmations(division_id,event_id) VALUES(p_division,p_event) ON CONFLICT DO NOTHING;
   SELECT * INTO c FROM public.tournament_confirmations WHERE division_id=p_division AND event_id=p_event FOR UPDATE;
   IF c.revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Preparation changed elsewhere. Reload.' USING ERRCODE='40001'; END IF;
   IF p_kind='players' THEN
    v_review:=jsonb_build_object('excluded',COALESCE(p_payload->'excluded','[]'),'exceptions',COALESCE(p_payload->'exceptions','{}'),'seeds','[]'::jsonb);
    IF NOT EXISTS(SELECT 1 FROM public.event_registrations r WHERE division_id=p_division AND status<>'withdrawn' AND NOT (v_review->'excluded')?r.id::text) THEN RAISE EXCEPTION 'Include at least one registration'; END IF;
    FOR r IN SELECT * FROM public.event_registrations WHERE division_id=p_division AND status<>'withdrawn' AND NOT (v_review->'excluded')?id::text LOOP
     IF lower(COALESCE(r.payment_status,'')) NOT IN('paid','comped') AND length(trim(COALESCE(v_review->'exceptions'->>r.id::text,'')))=0 THEN RAISE EXCEPTION 'Payment check needs an exception: %',r.full_name; END IF;
     FOREACH participant IN ARRAY ARRAY[r.email,r.partner_email] LOOP
      IF NULLIF(trim(participant),'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.players p WHERE lower(p.email)=lower(participant) AND (public.has_full_license(p.id,(select extract(year from start_date)::integer from public.calendar where id=p_event)) OR EXISTS(SELECT 1 FROM public.temporary_licenses t WHERE t.player_id=p.id AND t.event_id=p_event and t.revoked_at is null))) AND length(trim(COALESCE(v_review->'exceptions'->>r.id::text,'')))=0 THEN RAISE EXCEPTION 'Licence check needs an exception: %',participant; END IF;
     END LOOP;
    END LOOP;
    UPDATE public.tournament_confirmations SET review=v_review,players_fingerprint=public.tm_player_fingerprint(p_division),players_confirmed_at=now(),seeds_confirmed_at=NULL WHERE division_id=p_division;
   ELSIF p_kind='seeds' THEN
    IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' OR p_payload ? 'native_seeding' THEN
     RAISE EXCEPTION 'Review the 4M edition to confirm native SAPA Main seeding.';
    END IF;
    IF c.players_confirmed_at IS NULL OR c.players_fingerprint IS DISTINCT FROM public.tm_player_fingerprint(p_division) THEN RAISE EXCEPTION 'Confirm the current players first'; END IF;
    IF jsonb_typeof(p_payload->'seeds') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Seed order is required'; END IF;
    IF EXISTS(SELECT seed FROM jsonb_array_elements_text(p_payload->'seeds') seed GROUP BY seed HAVING count(*)>1) OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_payload->'seeds') seed WHERE NOT EXISTS(SELECT 1 FROM public.event_registrations r WHERE r.id::text=seed AND r.division_id=p_division AND r.status<>'withdrawn' AND NOT (c.review->'excluded')?r.id::text)) THEN RAISE EXCEPTION 'Seed order contains duplicate or ineligible registrations'; END IF;
    UPDATE public.tournament_confirmations SET review=jsonb_set(tournament_confirmations.review,'{seeds}',p_payload->'seeds'),seeds_confirmed_at=now() WHERE division_id=p_division;
   ELSE
    cfg:=p_payload;
    IF cfg->>'ranking_source' LIKE 'fourm:sapa-main:%' OR cfg ?| ARRAY['native_seed_edition','native_seeding'] THEN
     RAISE EXCEPTION 'Review the 4M edition to confirm native SAPA Main seeding.';
    END IF;
    IF COALESCE(cfg->>'format','') NOT IN('knockout','group_only','group_knockout','americano','team_americano') THEN RAISE EXCEPTION 'Choose a valid format'; END IF;
    IF COALESCE((cfg->>'sets_to_win')::integer,2) NOT IN(1,2) OR (cfg->>'format' IN('group_only','group_knockout') AND COALESCE((cfg->>'groups')::integer,0)<1) OR (cfg->>'format'='group_knockout' AND COALESCE((cfg->>'groups')::integer,0)*COALESCE((cfg->>'advancers')::integer,0)<2) THEN RAISE EXCEPTION 'Check format settings'; END IF;
    UPDATE public.tournament_confirmations SET configuration=cfg,format_confirmed_at=now(),
      review=review-'native_seeding',
      seeds_confirmed_at=CASE WHEN configuration->>'format' IS DISTINCT FROM cfg->>'format'
        OR configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN NULL ELSE seeds_confirmed_at END
      WHERE division_id=p_division;
    IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
      UPDATE public.tournament_divisions SET seeding_ranking_source=COALESCE(cfg->>'ranking_source','active')
        WHERE id=p_division AND event_id=p_event;
    END IF;
   END IF;
   UPDATE public.tournament_confirmations SET revision=revision+1,updated_by=auth.uid() WHERE division_id=p_division;
   PERFORM public.tm_log(p_event,p_kind||'.confirmed',jsonb_build_object('division_id',p_division));
  END $$;

  create function private.tm_review_save_draw(p_event bigint,p_division uuid,p_expected integer,p_draw jsonb, p_host_organisation uuid) returns void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  #variable_conflict use_column
  DECLARE
   c public.tournament_confirmations; d public.draws; x jsonb; v_draw uuid; rotation jsonb;
   format_name text; r public.event_registrations; native jsonb; native_entry jsonb; rule_snapshot jsonb;
  BEGIN
   IF p_host_organisation IS NULL THEN PERFORM public.tm_require(p_event,'draws'); END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
   PERFORM private.tm_prepare_event(p_event,p_host_organisation,true);
   PERFORM private.tm_prepare_division(p_event,p_division);
   SELECT * INTO c FROM public.tournament_confirmations WHERE division_id=p_division AND event_id=p_event FOR UPDATE;
   IF c.division_id IS NOT NULL AND c.revision IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'Preparation changed elsewhere. Reload.' USING ERRCODE='40001';
   END IF;
   IF c.division_id IS NULL OR c.players_confirmed_at IS NULL OR c.format_confirmed_at IS NULL OR c.players_fingerprint IS DISTINCT FROM public.tm_player_fingerprint(p_division) OR (c.configuration->>'format' NOT IN('americano','team_americano') AND c.seeds_confirmed_at IS NULL) THEN RAISE EXCEPTION 'Confirm the current players, seeds and format first'; END IF;
   SELECT * INTO d FROM public.draws WHERE division_id=p_division AND event_id=p_event AND draw_kind='main' FOR UPDATE;
   IF d.id IS NOT NULL THEN
    IF d.status<>'draft' OR d.published_at IS NOT NULL OR d.completed_at IS NOT NULL THEN
     RAISE EXCEPTION 'Published draws cannot be regenerated';
    END IF;
    PERFORM 1 FROM public.draw_groups g WHERE g.draw_id=d.id ORDER BY g.id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.draw_entries e WHERE e.draw_id=d.id ORDER BY e.id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.draw_matches m WHERE m.draw_id=d.id ORDER BY m.id FOR UPDATE NOWAIT;
    IF EXISTS (
     SELECT FROM public.draw_matches m WHERE m.draw_id=d.id AND (
      m.scheduled_start IS NOT NULL OR m.scheduled_end IS NOT NULL OR m.actual_start IS NOT NULL
      OR m.actual_finish IS NOT NULL OR m.status NOT IN ('pending','walkover') OR m.result_summary IS NOT NULL
      OR EXISTS (SELECT FROM public.draw_match_sets s WHERE s.match_id=m.id)
     )
    ) THEN RAISE EXCEPTION 'A draw with booked or scored matches cannot be regenerated'; END IF;
    -- These references have actions on delete. Refuse a replacement that could
    -- change records belonging to another draw through an existing linkage.
    IF EXISTS (
     SELECT FROM public.draw_matches m WHERE m.draw_id<>d.id AND (
      m.winner_to_match_id IN (SELECT id FROM public.draw_matches WHERE draw_id=d.id)
      OR m.loser_to_match_id IN (SELECT id FROM public.draw_matches WHERE draw_id=d.id)
      OR m.group_id IN (SELECT id FROM public.draw_groups WHERE draw_id=d.id)
      OR EXISTS (SELECT FROM public.draw_entries e WHERE e.draw_id=d.id
         AND e.id IN (m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id))
     )
    ) OR EXISTS (
     SELECT FROM public.draw_entries e JOIN public.draw_groups g ON g.id=e.group_id WHERE e.draw_id<>d.id AND g.draw_id=d.id
    ) OR EXISTS (
     SELECT FROM public.draw_standings s WHERE s.draw_id<>d.id AND (
      s.entry_id IN (SELECT id FROM public.draw_entries WHERE draw_id=d.id)
      OR s.group_id IN (SELECT id FROM public.draw_groups WHERE draw_id=d.id)
     )
    ) THEN RAISE EXCEPTION 'This draft has records linked to another draw. Ask an administrator to review the links'
     USING ERRCODE='42501'; END IF;
   END IF;
   format_name:=CASE WHEN c.configuration->>'format'='team_americano' THEN 'americano' ELSE c.configuration->>'format' END;
   IF p_draw->>'format' IS DISTINCT FROM format_name THEN RAISE EXCEPTION 'Format changed. Generate a fresh preview'; END IF;
   rule_snapshot:=(c.configuration-ARRAY['native_seeding','native_seed_edition'])||jsonb_build_object('preparation_revision',c.revision);
   IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
    native:=c.review->'native_seeding';
    IF jsonb_typeof(native->'entries') IS DISTINCT FROM 'array'
      OR c.configuration->>'ranking_source' IS DISTINCT FROM 'fourm:sapa-main:'||(native->>'category')
      OR format_name='americano' THEN
     RAISE EXCEPTION 'Confirm the current 4M SAPA Main seeds before saving the draw.';
    END IF;
    rule_snapshot:=rule_snapshot||jsonb_build_object('native_seed_edition',native-'entries');
   END IF;
   v_draw:=COALESCE(d.id,gen_random_uuid());
   INSERT INTO public.draws(id,event_id,division_id,draw_kind,format,status,seeding_method,scoring_rules,group_count,advancers_per_group,generated_at)
   VALUES(v_draw,p_event,p_division,'main',format_name,'draft','manual',rule_snapshot,(c.configuration->>'groups')::integer,(c.configuration->>'advancers')::integer,now())
   ON CONFLICT(id) DO UPDATE SET format=excluded.format,scoring_rules=excluded.scoring_rules,group_count=excluded.group_count,advancers_per_group=excluded.advancers_per_group,generated_at=now(),updated_at=clock_timestamp();
   DELETE FROM public.draw_matches WHERE draw_id=v_draw;
   DELETE FROM public.draw_entries WHERE draw_id=v_draw;
   DELETE FROM public.draw_groups WHERE draw_id=v_draw;
   IF format_name='americano' THEN
    rotation:=p_draw->'rotation';
    IF jsonb_typeof(rotation->'players') IS DISTINCT FROM 'array' OR jsonb_array_length(rotation->'players')<4 OR (rotation->>'points')::integer IS DISTINCT FROM (c.configuration->>'points')::integer OR jsonb_array_length(rotation->'fixtures')<1 THEN RAISE EXCEPTION 'Invalid rotation'; END IF;
    FOR x IN SELECT value FROM jsonb_array_elements(rotation->'players') LOOP
     IF NOT EXISTS(SELECT 1 FROM public.event_registrations WHERE division_id=p_division AND id::text=replace(x->>'id',':partner','') AND status<>'withdrawn' AND NOT (c.review->'excluded')?id::text) THEN RAISE EXCEPTION 'Unknown rotation entrant'; END IF;
    END LOOP;
    UPDATE public.draws SET scoring_rules=scoring_rules||jsonb_build_object('americano',rotation) WHERE id=v_draw;
    FOR x IN SELECT value FROM jsonb_array_elements(rotation->'fixtures') LOOP
     IF jsonb_array_length(x->'one')<>2 OR jsonb_array_length(x->'two')<>2 OR x->'score'<>'null'::jsonb THEN RAISE EXCEPTION 'Invalid new fixture'; END IF;
     INSERT INTO public.draw_matches(draw_id,americano_fixture_key,stage,round_code,round_label,round_number,bracket_position,status,court_name,notes)
     VALUES(v_draw,x->>'id','group','americano_r'||(x->>'round'),'Americano · Round '||(x->>'round'),(x->>'round')::integer,(x->>'wave')::integer,'pending','Court '||(x->>'court'),'Americano');
    END LOOP;
   ELSE
    IF native IS NOT NULL THEN
     IF jsonb_typeof(p_draw->'entries') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Every reviewed team must appear once'; END IF;
     IF jsonb_array_length(p_draw->'entries')<>jsonb_array_length(native->'entries') OR EXISTS(
       SELECT 1 FROM jsonb_array_elements(p_draw->'entries') supplied
       WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(native->'entries') reviewed
         WHERE reviewed->'registrationId'=supplied->'source_registration_id')
     ) OR (SELECT count(DISTINCT supplied->'source_registration_id') FROM jsonb_array_elements(p_draw->'entries') supplied)
       <>jsonb_array_length(native->'entries') THEN
      RAISE EXCEPTION 'Every reviewed team must appear once';
     END IF;
    ELSIF jsonb_array_length(p_draw->'entries') IS DISTINCT FROM (SELECT count(DISTINCT ARRAY[least(lower(trim(email)),lower(trim(partner_email))),greatest(lower(trim(email)),lower(trim(partner_email)))])::integer FROM public.event_registrations WHERE division_id=p_division AND status<>'withdrawn' AND NOT (c.review->'excluded')?id::text) THEN
     RAISE EXCEPTION 'Every included team must appear once';
    END IF;
    IF jsonb_array_length(p_draw->'entries')<2 OR jsonb_array_length(p_draw->'matches')<1 THEN RAISE EXCEPTION 'At least two teams are required'; END IF;
    FOR x IN SELECT value FROM jsonb_array_elements(p_draw->'groups') LOOP
     INSERT INTO public.draw_groups(id,draw_id,name,display_order) VALUES((x->>'id')::uuid,v_draw,x->>'name',(x->>'display_order')::integer);
    END LOOP;
    FOR x IN SELECT value FROM jsonb_array_elements(p_draw->'entries') LOOP
     SELECT * INTO r FROM public.event_registrations WHERE id=(x->>'source_registration_id')::uuid AND division_id=p_division
      AND (status<>'withdrawn' OR (native IS NOT NULL AND status IS NULL)) AND NOT (c.review->'excluded')?id::text;
     IF r.id IS NULL OR NULLIF(trim(r.partner_email),'') IS NULL OR NULLIF(trim(r.partner_name),'') IS NULL THEN RAISE EXCEPTION 'Each team needs an included registration and partner'; END IF;
     IF x->>'group_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.draw_groups WHERE id=(x->>'group_id')::uuid AND draw_id=v_draw) THEN RAISE EXCEPTION 'Group belongs to another draw'; END IF;
     IF native IS NOT NULL THEN
      SELECT value INTO STRICT native_entry FROM jsonb_array_elements(native->'entries') WHERE value->>'registrationId'=r.id::text;
     END IF;
     INSERT INTO public.draw_entries(id,draw_id,source_registration_id,player_one_id,player_two_id,team_name,player_one_name,player_two_name,seed_number,seeding_value,group_id,snapshot)
     VALUES((x->>'id')::uuid,v_draw,r.id,
      CASE WHEN native IS NULL THEN (SELECT id FROM public.players WHERE lower(email)=lower(r.email) LIMIT 1)
        ELSE (SELECT id FROM public.players WHERE id=(native_entry#>>'{players,0,playerId}')::bigint) END,
      CASE WHEN native IS NULL THEN (SELECT id FROM public.players WHERE lower(email)=lower(r.partner_email) LIMIT 1)
        ELSE (SELECT id FROM public.players WHERE id=(native_entry#>>'{players,1,playerId}')::bigint) END,
      r.full_name||' / '||r.partner_name,r.full_name,r.partner_name,
      (SELECT ord::integer FROM jsonb_array_elements_text(c.review->'seeds') WITH ORDINALITY seed(value,ord)
        WHERE value=r.id::text AND (native IS NULL OR ord<=(c.configuration->>'seeded_team_count')::integer)),
      (native_entry->>'points')::numeric,(x->>'group_id')::uuid,jsonb_build_object('registration_email',r.email,'partner_email',r.partner_email));
    END LOOP;
    IF EXISTS(SELECT email FROM (SELECT lower(snapshot->>'registration_email') email FROM public.draw_entries WHERE draw_id=v_draw UNION ALL SELECT lower(snapshot->>'partner_email') FROM public.draw_entries WHERE draw_id=v_draw) people GROUP BY email HAVING count(*)>1) THEN RAISE EXCEPTION 'Each player must belong to one team only'; END IF;
    FOR x IN SELECT value FROM jsonb_array_elements(p_draw->'matches') LOOP
     IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(jsonb_build_array(x->>'entry_one_id',x->>'entry_two_id',x->>'winner_entry_id')) candidate(value) WHERE candidate.value IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.draw_entries WHERE draw_id=v_draw AND draw_entries.id=candidate.value::uuid)) THEN RAISE EXCEPTION 'Match entrant belongs to another draw'; END IF;
     INSERT INTO public.draw_matches(id,draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,entry_one_id,entry_two_id,winner_entry_id,status,result_type)
     VALUES((x->>'id')::uuid,v_draw,(x->>'group_id')::uuid,x->>'stage',x->>'round_code',x->>'round_label',(x->>'round_number')::integer,(x->>'bracket_position')::integer,(x->>'entry_one_id')::uuid,(x->>'entry_two_id')::uuid,(x->>'winner_entry_id')::uuid,CASE WHEN x->>'result_type'='walkover' AND (x->>'entry_one_id' IS NULL OR x->>'entry_two_id' IS NULL) THEN 'walkover' ELSE 'pending' END,CASE WHEN x->>'result_type'='walkover' THEN 'walkover' ELSE NULL END);
    END LOOP;
    FOR x IN SELECT value FROM jsonb_array_elements(p_draw->'matches') LOOP
     IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(jsonb_build_array(x->>'winner_to_match_id',x->>'loser_to_match_id')) candidate(value) WHERE candidate.value IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.draw_matches WHERE draw_id=v_draw AND draw_matches.id=candidate.value::uuid)) THEN RAISE EXCEPTION 'Feeder belongs to another draw'; END IF;
     UPDATE public.draw_matches SET winner_to_match_id=(x->>'winner_to_match_id')::uuid,winner_to_slot=(x->>'winner_to_slot')::integer,loser_to_match_id=(x->>'loser_to_match_id')::uuid,loser_to_slot=(x->>'loser_to_slot')::integer WHERE id=(x->>'id')::uuid AND draw_id=v_draw;
    END LOOP;
   END IF;
   PERFORM public.tm_log(p_event,'draw.saved',jsonb_build_object('division_id',p_division,'draw_id',v_draw));
  END $$;

  -- Platform entry points from 20261120072537 and 20260916130000.
  create function public.tm_confirm(p_event bigint, p_division uuid, p_kind text, p_payload jsonb, p_expected integer) returns void
  language sql security definer set search_path = ''
  as $$ select private.tm_review_confirm(p_event,p_division,p_kind,p_payload,p_expected,null::uuid); $$;

  create function public.tm_save_draw(p_event bigint,p_division uuid,p_expected integer,p_draw jsonb) returns void
  language sql security definer set search_path = ''
  as $$ select private.tm_review_save_draw(p_event,p_division,p_expected,p_draw,null::uuid); $$;

  CREATE FUNCTION public.tm_save_registration(p_event bigint,p_division uuid,p_registration uuid,p_payload jsonb,p_expected text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  #variable_conflict use_column
  DECLARE v public.tournament_divisions; r public.event_registrations;
  BEGIN
   PERFORM public.tm_require(p_event,'players'); PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
   PERFORM private.tm_prepare_event(p_event,null::uuid,true);
   PERFORM private.tm_prepare_division(p_event,p_division);
   SELECT * INTO v FROM public.tournament_divisions WHERE id=p_division AND event_id=p_event;
   IF p_registration IS NOT NULL THEN
    SELECT * INTO r FROM public.event_registrations WHERE id=p_registration AND event_id=p_event FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose a registration in the reviewed event' USING ERRCODE='42501'; END IF;
    IF r.division_id IS NOT NULL AND r.division_id IS DISTINCT FROM p_division THEN
     PERFORM private.tm_prepare_division(p_event,r.division_id);
    END IF;
    IF md5(to_jsonb(r)::text) IS DISTINCT FROM p_expected THEN
     RAISE EXCEPTION 'Registration changed. Reload first' USING ERRCODE='40001';
    END IF;
   END IF;
   IF EXISTS(SELECT 1 FROM public.draws WHERE division_id IN(v.id,r.division_id) AND status IN('published','in_progress','completed')) THEN RAISE EXCEPTION 'Published entrants are locked'; END IF;
   IF length(trim(COALESCE(p_payload->>'full_name','')))=0 OR COALESCE(p_payload->>'email','') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'Enter a player name and valid email'; END IF;
   IF NULLIF(trim(p_payload->>'partner_email'),'') IS NOT NULL AND (COALESCE(p_payload->>'partner_email','') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(trim(COALESCE(p_payload->>'partner_name','')))=0 OR lower(p_payload->>'partner_email')=lower(p_payload->>'email')) THEN RAISE EXCEPTION 'Enter a different partner with a name and valid email'; END IF;
   IF EXISTS(SELECT 1 FROM public.event_registrations WHERE division_id=v.id AND lower(email)=lower(trim(p_payload->>'email')) AND status<>'withdrawn' AND id IS DISTINCT FROM p_registration) THEN RAISE EXCEPTION 'This player already has an entry in this division'; END IF;
   IF p_registration IS NULL THEN
    INSERT INTO public.event_registrations(event_id,division_id,division,full_name,email,partner_name,partner_email,status,payment_status)
    VALUES(p_event,v.id,v.name,trim(p_payload->>'full_name'),lower(trim(p_payload->>'email')),NULLIF(trim(p_payload->>'partner_name'),''),NULLIF(lower(trim(p_payload->>'partner_email')),''),'registered','pending');
   ELSE
    UPDATE public.event_registrations SET division_id=v.id,division=v.name,full_name=trim(p_payload->>'full_name'),email=lower(trim(p_payload->>'email')),partner_name=NULLIF(trim(p_payload->>'partner_name'),''),partner_email=NULLIF(lower(trim(p_payload->>'partner_email')),'') WHERE id=r.id;
   END IF;
   UPDATE public.tournament_confirmations SET players_confirmed_at=NULL,seeds_confirmed_at=NULL,revision=revision+1 WHERE division_id IN(v.id,r.division_id);
   PERFORM public.tm_log(p_event,'registration.saved',jsonb_build_object('division_id',v.id,'registration_id',r.id));
  END $$;
  CREATE FUNCTION public.tm_save_division(p_event bigint,p_division uuid,p_name text,p_active boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  #variable_conflict use_column
  BEGIN
   PERFORM public.tm_require(p_event,'settings'); PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
   PERFORM private.tm_prepare_event(p_event,null::uuid,true);
   IF length(trim(COALESCE(p_name,'')))=0 THEN RAISE EXCEPTION 'Division name is required'; END IF;
   IF p_division IS NULL THEN
    INSERT INTO public.tournament_divisions(event_id,name,is_active,sort_order) VALUES(p_event,trim(p_name),p_active,COALESCE((SELECT max(sort_order)+1 FROM public.tournament_divisions WHERE event_id=p_event),0));
   ELSE
    PERFORM private.tm_prepare_division(p_event,p_division);
    IF EXISTS(SELECT 1 FROM public.draws WHERE event_id=p_event AND division_id=p_division AND status IN('published','in_progress','completed')) THEN RAISE EXCEPTION 'Published divisions are locked'; END IF;
    UPDATE public.tournament_divisions SET name=trim(p_name),is_active=p_active WHERE id=p_division AND event_id=p_event;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown division'; END IF;
   END IF;
   PERFORM public.tm_log(p_event,'division.saved',jsonb_build_object('division_id',p_division));
  END $$;

  -- Host entry point from 20261120072537. Publication is a separate release.
  create function public.tm_host_draw_preparation(
      p_organisation uuid, p_event bigint, p_action text, p_payload jsonb default '{}'::jsonb
  ) returns jsonb
  language plpgsql security definer set search_path = ''
  as $$
  declare
      event public.calendar;
      draft public.draws;
      v_division uuid;
      selected_draw uuid;
      kind text := p_payload->>'p_kind';
      details jsonb := p_payload->'p_payload';
      configuration jsonb;
      snapshot jsonb;
  begin
      if p_organisation is null or private.permission_actor_active() is distinct from true then
          raise exception 'An active organisation administrator is required' using errcode = '42501';
      end if;
      if p_action is null or p_action not in ('snapshot','confirm','save_draw','publish_draw') then
          raise exception 'This Tournament Manager action is not available for organisation hosts' using errcode = '42501';
      end if;

      if p_action <> 'snapshot' then
          perform pg_advisory_xact_lock(hashtextextended('tm:' || p_event,0));
      end if;
      event := private.tm_prepare_event(p_event,p_organisation,p_action <> 'snapshot');

      if p_action = 'snapshot' then
          snapshot := private.tm_review_snapshot(p_event,p_organisation);
          return (snapshot - 'registrations' - 'playDays' - 'finalisations' - 'audit' - 'settings')
              || jsonb_build_object(
                  'organisationId',p_organisation,'hostDrawPreparation',true,
                  'event',snapshot->'event' || jsonb_build_object('is_visible',event.is_visible),
                  'playDays','[]'::jsonb,'finalisations','[]'::jsonb,'audit','[]'::jsonb,
                  'settings',jsonb_build_object('divisionColors',coalesce(snapshot->'settings'->'divisionColors','{}'::jsonb)),
                  'divisions',coalesce((select jsonb_agg(row) from jsonb_array_elements(snapshot->'divisions') row
                      where row->>'is_active' is distinct from 'false' and row->>'cancelled_at' is null),'[]'::jsonb),
                  'registrations',coalesce((
                      select jsonb_agg(jsonb_build_object(
                          'id',r.id,'event_id',r.event_id,'division_id',r.division_id,'status',r.status,
                          'full_name',r.full_name,'email',r.email,'partner_name',r.partner_name,'partner_email',r.partner_email,
                          'payment_status',r.payment_status) order by r.id)
                      from public.event_registrations r join public.tournament_divisions v on v.id = r.division_id and v.event_id = r.event_id
                      where r.event_id = p_event and v.is_active is distinct from false and v.cancelled_at is null
                  ),'[]'::jsonb),
                  'draws',coalesce((select jsonb_agg(row || jsonb_build_object('_review_token',
                      case when row->>'status' = 'draft' then private.tm_host_draw_token((row->>'id')::uuid) end))
                      from jsonb_array_elements(snapshot->'draws') row),'[]'::jsonb)
              );
      end if;

      if p_action = 'publish_draw' then
          select d.division_id into v_division from public.draws d
           where d.id = (p_payload->>'p_draw')::uuid and d.event_id = p_event and d.draw_kind = 'main';
      else
          v_division := (p_payload->>'p_division')::uuid;
      end if;
      perform private.tm_prepare_division(p_event,v_division);

      if p_action = 'confirm' then
          if kind in ('format','format_and_seeds') then
              configuration := case when kind = 'format' then details else details->'configuration' end;
              if jsonb_typeof(configuration) is distinct from 'object'
                  or coalesce(configuration->>'format','') not in ('knockout','group_only','group_knockout') then
                  raise exception 'Organisation hosts can prepare fixed-pair draws';
              end if;
              -- Only fields consumed by the fixed-pair format form belong in a
              -- delegated configuration. No operational or ranking writes.
              select jsonb_object_agg(key,value) into configuration from jsonb_each(configuration)
               where key in ('format','groups','group_seeding','advancers','ranking_source','sets_to_win',
                  'match_tiebreak','seeded_team_count','plate_mode','playoff_mode');
          end if;
          if kind = 'format_and_seeds' then
              -- Save the reviewed configuration and seed order together.
              perform private.tm_review_confirm(p_event,v_division,'format',configuration,
                  (p_payload->>'p_expected')::integer,p_organisation);
              perform private.tm_review_confirm(p_event,v_division,'seeds',jsonb_build_object('seeds',details->'seeds'),
                  (p_payload->>'p_expected')::integer + 1,p_organisation);
          else
              perform private.tm_review_confirm(p_event,v_division,kind,case when kind = 'format' then configuration else details end,
                  (p_payload->>'p_expected')::integer,p_organisation);
          end if;
      else
          select * into draft from public.draws d where d.event_id = p_event and d.division_id = v_division
              and d.draw_kind = 'main' for update;
          if draft.id is not null then
              perform 1 from public.draw_groups where draw_id = draft.id order by id for share;
              perform 1 from public.draw_entries where draw_id = draft.id order by id for share;
              perform 1 from public.draw_matches where draw_id = draft.id order by id for share;
          end if;
          if private.tm_host_draw_token(draft.id) is distinct from (p_payload->>'p_draw_token') then
              raise exception 'The saved draw changed. Reload and review the draft again' using errcode = '40001';
          end if;

          if p_action = 'save_draw' then
              if coalesce(p_payload->'p_draw'->>'format','') not in ('knockout','group_only','group_knockout')
                  or jsonb_typeof(p_payload->'p_draw'->'groups') is distinct from 'array'
                  or jsonb_typeof(p_payload->'p_draw'->'entries') is distinct from 'array'
                  or jsonb_typeof(p_payload->'p_draw'->'matches') is distinct from 'array' then
                  raise exception 'Generate a complete fixed-pair preview';
              end if;
              perform private.tm_review_save_draw(p_event,v_division,(p_payload->>'p_expected')::integer,p_payload->'p_draw',p_organisation);
              select * into strict draft from public.draws d where d.event_id = p_event and d.division_id = v_division
                  and d.draw_kind = 'main';
              perform private.tm_validate_host_fixed_draw(draft.id,draft.format,draft.group_count);
              selected_draw := draft.id;
          else
              if draft.id is distinct from (p_payload->>'p_draw')::uuid or draft.status is distinct from 'draft' then
                  raise exception 'Choose the saved main draw in this division';
              end if;
              if to_regprocedure('private.tm_review_publish_draw(bigint,uuid,timestamptz,uuid)') is null then
                  raise exception 'Draw publication is unavailable until the reviewed publication release is installed'
                      using errcode = '55000';
              end if;
              if event.is_visible is distinct from true then
                  raise exception 'Make the event public before publishing its draw';
              end if;
              perform private.tm_validate_host_fixed_draw(draft.id,draft.format,draft.group_count);
              -- Resolve the exact publication signature only after that release exists.
              execute 'select private.tm_review_publish_draw($1,$2,$3,$4)'
                  using p_event,draft.id,(p_payload->>'p_expected')::timestamptz,p_organisation;
              selected_draw := draft.id;
          end if;
      end if;

      return jsonb_build_object('organisationId',p_organisation,'eventId',p_event,'action',p_action,
          'divisionId',v_division,'drawId',selected_draw);
  end;
  $$;

  -- Saved opening-position review and swap from 20261201141818.
  -- Reposition teams in an exact, prepared private main knockout without
  -- recreating entries, fixtures, feeders, or reviewed court allocations.
  create function public.tm_opening_pairing(
      p_event bigint,p_draw uuid,p_action text,p_payload jsonb default '{}',p_organisation uuid default null
  ) returns jsonb language plpgsql security definer set search_path = '' as $$
  declare
      draft public.draws;
      preparation public.tournament_confirmations;
      timetable public.tournament_schedules;
      first_match public.draw_matches;
      second_match public.draw_matches;
      first_slot jsonb := p_payload->'first';
      second_slot jsonb := p_payload->'second';
      first_side integer;
      second_side integer;
      first_entry uuid;
      second_entry uuid;
      draw_token text;
      reviewed_slots jsonb;
      changed_at timestamptz;
  begin
      if private.permission_actor_active() is distinct from true then
          raise exception 'Sign in again to review saved opening positions' using errcode='42501';
      end if;
      if p_event is null or p_draw is null or p_action is null or p_action not in ('review','swap') then
          raise exception 'Choose a saved draw and an opening-pairing action';
      end if;

      if p_organisation is null and public.is_super_admin(lower(btrim(auth.email()))) is distinct from true then
          perform 1 from public.tournament_access a where a.event_id=p_event and a.user_id=auth.uid()
              and 'draws'=any(a.capabilities) for share nowait;
          if not found then raise exception 'Draw access is required for this tournament' using errcode='42501'; end if;
      end if;

      -- Older court writes can hold row locks before the court advisory lock.
      -- Fail cleanly under contention and require a fresh review.
      if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
          or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
          raise lock_not_available;
      end if;
      perform private.tm_prepare_event(p_event,p_organisation,true);
      select * into timetable from public.tournament_schedules where event_id=p_event for update nowait;
      select d.* into draft from public.draws d join public.tournament_divisions v
          on v.id=d.division_id and v.event_id=d.event_id
          where d.id=p_draw and d.event_id=p_event and d.draw_kind='main'
              and v.is_active is distinct from false and v.cancelled_at is null
          for update of d,v nowait;
      if draft.id is null then
          raise exception 'Choose an active division and draw in the reviewed event' using errcode='42501';
      end if;
      perform private.tm_prepare_division(p_event,draft.division_id);
      if draft.format is distinct from 'knockout' or draft.status is distinct from 'draft'
          or draft.published_at is not null or draft.completed_at is not null then
          raise exception 'Choose a private main knockout draw that has never been published';
      end if;
      perform 1 from public.draw_groups where draw_id=p_draw order by id for share nowait;
      perform 1 from public.draw_entries where draw_id=p_draw order by id for share nowait;
      perform 1 from public.draw_matches where draw_id=p_draw order by id for update nowait;
      perform 1 from public.event_registrations where division_id=draft.division_id order by id for share nowait;
      select * into preparation from public.tournament_confirmations
          where division_id=draft.division_id and event_id=p_event for share nowait;
      if preparation.players_confirmed_at is null or preparation.seeds_confirmed_at is null
          or preparation.format_confirmed_at is null or preparation.configuration->>'format' is distinct from 'knockout'
          or draft.scoring_rules->>'preparation_revision' is distinct from preparation.revision::text
          or preparation.players_fingerprint is distinct from public.tm_player_fingerprint(draft.division_id) then
          raise exception 'Preparation changed. Confirm the players, format and seeds and save a fresh draw';
      end if;
      if timetable.status='published' or exists (
          select 1 from public.draw_matches m where m.draw_id=p_draw and (
              m.scheduled_start is not null or m.scheduled_end is not null
              or coalesce(timetable.published_assignments ? m.id::text,false)
          )
      ) then raise exception 'This draw has published or applied court bookings'; end if;
      if exists (
          select 1 from public.draw_matches m where m.draw_id=p_draw and (
              m.status not in ('pending','walkover') or m.loser_entry_id is not null or m.result_summary is not null
              or m.americano_fixture_key is not null
              or exists (select 1 from public.draw_match_sets s where s.match_id=m.id)
          )
      ) or exists (select 1 from public.tournament_finalisations f where f.division_id=draft.division_id)
      then raise exception 'Match results already exist for this draw'; end if;
      if exists (
          select 1 from public.draw_matches m where m.draw_id<>p_draw and (
              m.winner_to_match_id in (select id from public.draw_matches where draw_id=p_draw)
              or m.loser_to_match_id in (select id from public.draw_matches where draw_id=p_draw)
          )
      ) or exists (select 1 from public.draw_entries e where e.draw_id=p_draw and e.status<>'active')
      or exists (
          select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout' and m.round_number=1
          group by m.bracket_position
          having count(*)<>1 or m.bracket_position is null or m.bracket_position<1
             or bool_or(num_nonnulls(m.entry_one_id,m.entry_two_id) <> case when m.status='walkover' then 1 else 2 end)
      ) then raise exception 'The saved bracket contains unsafe opening positions or linked fixtures'; end if;
      perform private.tm_validate_host_fixed_draw(p_draw,'knockout',draft.group_count);

      draw_token:=private.tm_host_draw_token(p_draw);
      if p_action='swap' then
          if p_payload->>'p_draw_token' is distinct from draw_token then
              raise exception 'The saved draw changed. Reload and review the opening positions again' using errcode='40001';
          end if;
          if jsonb_typeof(first_slot) is distinct from 'object' or jsonb_typeof(second_slot) is distinct from 'object'
              or jsonb_typeof(first_slot->'side') is distinct from 'number' or jsonb_typeof(second_slot->'side') is distinct from 'number'
              or coalesce(first_slot->>'side','') not in ('1','2') or coalesce(second_slot->>'side','') not in ('1','2')
              or not first_slot ? 'entryId' or not second_slot ? 'entryId' then
              raise exception 'Choose two reviewed opening positions';
          end if;

          first_side:=(first_slot->>'side')::integer;
          second_side:=(second_slot->>'side')::integer;
          select * into first_match from public.draw_matches where draw_id=p_draw and id::text=first_slot->>'matchId'
              and stage='knockout' and round_number=1;
          select * into second_match from public.draw_matches where draw_id=p_draw and id::text=second_slot->>'matchId'
              and stage='knockout' and round_number=1;
          if first_match.id is null or second_match.id is null or (first_match.id,first_side)=(second_match.id,second_side) then
              raise exception 'Choose two different reviewed opening positions';
          end if;
          first_entry:=case first_side when 1 then first_match.entry_one_id else first_match.entry_two_id end;
          second_entry:=case second_side when 1 then second_match.entry_one_id else second_match.entry_two_id end;
          if first_slot->'entryId' is distinct from coalesce(to_jsonb(first_entry),'null'::jsonb)
              or second_slot->'entryId' is distinct from coalesce(to_jsonb(second_entry),'null'::jsonb) then
              raise exception 'The reviewed team positions changed. Reload and review the opening positions again' using errcode='40001';
          end if;
          if first_entry is null and second_entry is null then raise exception 'Choose at least one team to swap'; end if;
          if first_match.id<>second_match.id and (
              (second_entry is null and first_match.status='walkover')
              or (first_entry is null and second_match.status='walkover')
          ) then raise exception 'Each opening match needs at least one team'; end if;

          changed_at:=clock_timestamp();
          with exchanged as (
              select m.id,
                  case when m.id=first_match.id and first_side=1 then second_entry
                      when m.id=second_match.id and second_side=1 then first_entry else m.entry_one_id end as entry_one,
                  case when m.id=first_match.id and first_side=2 then second_entry
                      when m.id=second_match.id and second_side=2 then first_entry else m.entry_two_id end as entry_two
              from public.draw_matches m where m.id in (first_match.id,second_match.id)
          ), updated as (
              update public.draw_matches m set entry_one_id=e.entry_one,entry_two_id=e.entry_two,
                  status=case when e.entry_one is null or e.entry_two is null then 'walkover' else 'pending' end,
                  result_type=case when e.entry_one is null or e.entry_two is null then 'walkover' end,
                  winner_entry_id=case when e.entry_one is null or e.entry_two is null then coalesce(e.entry_one,e.entry_two) end,
                  updated_at=changed_at
              from exchanged e where m.id=e.id
              returning m.winner_to_match_id,m.winner_to_slot,m.winner_entry_id
          ), feeds as (
              select winner_to_match_id,
                  bool_or(winner_to_slot=1) as first_affected,bool_or(winner_to_slot=2) as second_affected,
                  (array_agg(winner_entry_id) filter(where winner_to_slot=1))[1] as first_winner,
                  (array_agg(winner_entry_id) filter(where winner_to_slot=2))[1] as second_winner
              from updated where winner_to_match_id is not null group by winner_to_match_id
          ), projected as (
              select m.id,
                  case when f.first_affected then f.first_winner else m.entry_one_id end as entry_one,
                  case when f.second_affected then f.second_winner else m.entry_two_id end as entry_two
              from public.draw_matches m join feeds f on f.winner_to_match_id=m.id
          )
          update public.draw_matches m set entry_one_id=p.entry_one,entry_two_id=p.entry_two,updated_at=changed_at
          from projected p where m.id=p.id and (m.entry_one_id,m.entry_two_id) is distinct from (p.entry_one,p.entry_two);

          perform private.tm_validate_host_fixed_draw(p_draw,'knockout',draft.group_count);
          update public.draws set updated_at=changed_at where id=p_draw returning * into draft;
          draw_token:=private.tm_host_draw_token(p_draw);
          perform public.tm_log(p_event,'draw.opening_pair_swapped',jsonb_build_object(
              'division_id',draft.division_id,'draw_id',p_draw,
              'first_match_id',first_match.id,'first_side',first_side,
              'second_match_id',second_match.id,'second_side',second_side));
      end if;

      select jsonb_agg(jsonb_build_object('matchId',m.id,'side',s.side,'entryId',s.entry_id)
          order by m.bracket_position,m.id,s.side) into reviewed_slots
      from public.draw_matches m
      cross join lateral (values (1,m.entry_one_id),(2,m.entry_two_id)) s(side,entry_id)
      where m.draw_id=p_draw and m.stage='knockout' and m.round_number=1;

      -- Retain the existing draft allocations and pins. The normal save path
      -- must validate them against the changed source before they can publish.
      return jsonb_build_object('action',p_action,'organisationId',p_organisation,'eventId',p_event,
          'divisionId',draft.division_id,'drawId',p_draw,'drawToken',draw_token,'updatedAt',draft.updated_at,
          'slots',reviewed_slots,'scheduleNeedsReview',coalesce(timetable.status='draft'
              and timetable.source_fingerprint is distinct from public.tm_source_fingerprint(p_event),false));
  exception when lock_not_available then
      raise exception 'The draw or court plan is being edited. Reload and try again' using errcode='55P03';
  end;
  $$;

  revoke all on function public.tm_require(bigint,text), public.tm_log(bigint,text,jsonb),
    private.tm_prepare_event(bigint,uuid,boolean), private.tm_prepare_division(bigint,uuid),
    private.tm_host_draw_token(uuid), private.tm_validate_host_fixed_draw(uuid,text,integer),
    private.tm_review_confirm(bigint,uuid,text,jsonb,integer,uuid),
    private.tm_review_save_draw(bigint,uuid,integer,jsonb,uuid)
    from public, anon, authenticated, service_role;
  revoke all on function public.tm_host_draw_preparation(uuid,bigint,text,jsonb),
    public.tm_confirm(bigint,uuid,text,jsonb,integer), public.tm_save_draw(bigint,uuid,integer,jsonb),
    public.tm_save_registration(bigint,uuid,uuid,jsonb,text), public.tm_save_division(bigint,uuid,text,boolean),
    public.tm_opening_pairing(bigint,uuid,text,jsonb,uuid)
    from public, anon, authenticated, service_role;
  grant execute on function public.tm_host_draw_preparation(uuid,bigint,text,jsonb),
    public.tm_confirm(bigint,uuid,text,jsonb,integer), public.tm_save_draw(bigint,uuid,integer,jsonb),
    public.tm_save_registration(bigint,uuid,uuid,jsonb,text), public.tm_save_division(bigint,uuid,text,boolean),
    public.tm_opening_pairing(bigint,uuid,text,jsonb,uuid)
    to authenticated;

  notify pgrst, 'reload schema';
end;
$draw_preparation$;
