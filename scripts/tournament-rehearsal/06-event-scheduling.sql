-- Controlled staging release after isolated draw publication. Set
-- fourm.rehearsal_target to 'isolated-staging' in the release transaction.
do $event_scheduling$
declare
  mismatch text;
begin
  if current_setting('fourm.rehearsal_target', true) is distinct from 'isolated-staging' then
    raise exception 'Event scheduling requires an explicit isolated staging target' using errcode = '55000';
  end if;
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role')) <> 3
    or not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('auth') is null or to_regnamespace('private') is null then
    raise exception 'Event scheduling requires the reviewed Supabase roles and database operator' using errcode = '55000';
  end if;
  if not has_schema_privilege(current_user,'public','CREATE')
    or not has_schema_privilege(current_user,'private','CREATE') then
    raise exception 'Event scheduling requires creation access to the public and private schemas' using errcode = '55000';
  end if;

  select string_agg(v.signature, ', ' order by v.signature) into mismatch
  from (values
    ('auth.uid()', 'uuid'), ('private.permission_actor_active()', 'boolean'),
    ('public.tm_require(bigint,text)', 'void'), ('public.tm_capabilities(bigint)', 'text[]'),
    ('public.tm_log(bigint,text,jsonb)', 'void'),
    ('private.tm_prepare_event(bigint,uuid,boolean)', 'public.calendar'),
    ('private.tm_prepare_division(bigint,uuid)', 'void'),
    ('private.tm_schedule_has_draft_draws(bigint)', 'boolean'),
    ('private.tm_private_schedule_blockers(bigint)', 'jsonb'),
    ('private.tm_automatic_placement_routes(bigint)', 'jsonb'),
    ('public.tm_source_fingerprint(bigint)', 'text'), ('public.tm_match_players(uuid)', 'text[]'),
    ('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)', 'jsonb'),
    ('public.tm_publish_draw(bigint,uuid,timestamptz)', 'void'),
    ('private.tm_review_publish_draw(bigint,uuid,timestamptz,uuid)', 'void')
  ) v(signature, result_type)
  left join pg_proc p on p.oid = to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.result_type) or p.prokind <> 'f' or p.proretset
    or not has_function_privilege(current_user,p.oid,'EXECUTE');
  if mismatch is not null then
    raise exception 'Missing or incompatible event scheduling routines: %', mismatch using errcode = '55000';
  end if;
  if exists (
    select from (values ('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)'),
      ('public.tm_publish_draw(bigint,uuid,timestamptz)')) v(signature)
    where not has_function_privilege('authenticated',v.signature,'EXECUTE')
      or has_function_privilege('anon',v.signature,'EXECUTE')
      or has_function_privilege('service_role',v.signature,'EXECUTE')
  ) or exists (
    select from (values ('public.tm_require(bigint,text)'), ('public.tm_capabilities(bigint)'),
      ('public.tm_log(bigint,text,jsonb)'), ('private.tm_prepare_event(bigint,uuid,boolean)'),
      ('private.tm_prepare_division(bigint,uuid)'), ('private.tm_schedule_has_draft_draws(bigint)'),
      ('private.tm_private_schedule_blockers(bigint)'), ('private.tm_automatic_placement_routes(bigint)'),
      ('public.tm_source_fingerprint(bigint)'), ('public.tm_match_players(uuid)'),
      ('private.tm_review_publish_draw(bigint,uuid,timestamptz,uuid)')) v(signature)
    cross join (values ('authenticated'),('anon'),('service_role')) r(role_name)
    where has_function_privilege(r.role_name,v.signature,'EXECUTE')
  ) then
    raise exception 'Event scheduling requires the reviewed draw preparation and publication grants' using errcode = '55000';
  end if;

  with expected as (
    select relation,field,types
    from (values
      ('public.calendar', array['bigint'], array['id']),
      ('public.calendar', array['boolean'], array['is_visible','is_manual']),
      ('public.calendar', array['text'], array['event_status','registration_access','sanction_status']),
      ('public.calendar', array['timestamptz'], array['cancelled_at']),
      ('public.tournament_workspace', array['bigint'], array['event_id']),
      ('public.tournament_workspace', array['integer'], array['revision']),
      ('public.tournament_workspace', array['jsonb'], array['settings']),
      ('public.tournament_workspace', array['timestamptz'], array['updated_at']),
      ('public.tournament_schedules', array['bigint'], array['event_id']),
      ('public.tournament_schedules', array['integer'], array['revision','published_revision']),
      ('public.tournament_schedules', array['text'], array['status','source_fingerprint']),
      ('public.tournament_schedules', array['jsonb'], array['assignments','published_assignments','fixtures','settings']),
      ('public.tournament_schedules', array['uuid'], array['updated_by']),
      ('public.tournament_schedules', array['timestamptz'], array['updated_at']),
      ('public.tournament_divisions', array['uuid'], array['id']),
      ('public.tournament_divisions', array['bigint'], array['event_id']),
      ('public.tournament_divisions', array['boolean'], array['is_active']),
      ('public.tournament_divisions', array['timestamptz'], array['cancelled_at']),
      ('public.draws', array['uuid'], array['id','division_id']),
      ('public.draws', array['bigint'], array['event_id']),
      ('public.draws', array['text'], array['format','status','draw_kind']),
      ('public.draws', array['smallint'], array['group_count','advancers_per_group']),
      ('public.draws', array['jsonb'], array['scoring_rules']),
      ('public.draws', array['timestamptz'], array['updated_at']),
      ('public.draw_matches', array['uuid'], array['id','draw_id','winner_to_match_id','loser_to_match_id']),
      ('public.draw_matches', array['text'], array['stage','status','court_name','americano_fixture_key']),
      ('public.draw_matches', array['timestamptz'], array['scheduled_start','scheduled_end','actual_start','actual_finish',
        'not_before','updated_at']),
      ('public.draw_matches', array['integer'], array['match_duration_minutes']),
      ('public.event_play_days', array['uuid'], array['id']),
      ('public.event_play_days', array['bigint'], array['event_id']),
      ('public.event_play_days', array['date'], array['play_date']),
      ('public.event_play_days', array['time'], array['start_time','end_time']),
      ('public.event_play_days', array['smallint','integer'], array['courts_count','match_duration_minutes','minimum_break_minutes']),
      ('public.event_play_days', array['boolean'], array['is_active','is_removed'])
    ) v(relation,types,fields) cross join lateral unnest(v.fields) f(field)
  )
  select string_agg(e.relation || '.' || e.field, ', ' order by e.relation,e.field) into mismatch
  from expected e
  left join pg_class c on c.oid = to_regclass(e.relation) and c.relkind in ('r','p')
  left join pg_attribute a on a.attrelid = c.oid and a.attname = e.field and a.attnum > 0 and not a.attisdropped
  where not exists (select from unnest(e.types) allowed(typ) where a.atttypid = to_regtype(allowed.typ))
    or not has_table_privilege(current_user,c.oid,'SELECT');
  if mismatch is not null then
    raise exception 'Missing or incompatible event scheduling columns: %', mismatch using errcode = '55000';
  end if;

  select string_agg(v.relation, ', ' order by v.relation) into mismatch
  from (values
    ('public.event_play_days', array['event_id','play_date']), ('public.tournament_schedules', array['event_id']),
    ('public.tournament_workspace', array['event_id']), ('public.draw_matches', array['id'])
  ) v(relation,key_fields)
  where not exists (
    select from pg_index i
    where i.indrelid = to_regclass(v.relation) and i.indisunique and i.indisvalid and i.indisready
      and i.indimmediate and i.indpred is null and i.indexprs is null
      and (select array_agg(a.attname::text order by a.attname)
        from unnest(i.indkey) with ordinality k(attnum,position)
        join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
        where k.position <= i.indnkeyatts) = v.key_fields
  );
  if mismatch is not null then
    raise exception 'Missing or incompatible event scheduling keys: %', mismatch using errcode = '55000';
  end if;

  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into mismatch
  from pg_proc p
  where (p.pronamespace = 'public'::regnamespace and p.proname in (
      'tm_validate_schedule','tm_save_settings','tm_save_schedule','tm_publish_schedule','tm_host_schedule'
    )) or (p.pronamespace = 'private'::regnamespace and p.proname in (
      'tm_group_elimination_plan','tm_future_group_elimination','tm_validate_schedule',
      'tm_lock_event_schedule','tm_save_event_schedule','tm_publish_event_schedule','tm_host_schedule_settings',
      'tm_host_schedule_assignments','tm_save_event_availability','tm_host_save_availability'
    ));
  if mismatch is not null then
    raise exception 'The event scheduling release overlaps installed objects: %', mismatch using errcode = '55000';
  end if;

  -- The callers hold the tournament and court advisory locks before taking
  -- row locks. Freeze the inputs during validation and publication.
  create function private.tm_lock_event_schedule(p_event bigint) returns void
  language plpgsql set search_path = '' as $definition$
  declare
    division uuid;
  begin
    if exists (
      select from public.draws d left join public.tournament_divisions v on v.id=d.division_id
      where d.event_id=p_event and v.event_id is distinct from p_event
    ) then
      raise exception 'A draw belongs to a division from another event' using errcode = '42501';
    end if;
    for division in select v.id from public.tournament_divisions v
      where v.event_id=p_event and v.is_active and v.cancelled_at is null order by v.id
    loop
      perform private.tm_prepare_division(p_event,division);
    end loop;
    perform 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
      join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
      where d.event_id=p_event and v.is_active and v.cancelled_at is null and d.status<>'archived'
      order by m.id for update of m nowait;
    perform 1 from public.event_play_days day where day.event_id=p_event
      order by day.play_date for update nowait;
  end;
  $definition$;

  -- Group reservations from 20261120085850.
  -- Build the same future bracket keys and feeds as nativeDrawGenerator and
  -- drawBackplates. Inputs come from the saved division rules and qualifier count.
  create function private.tm_group_elimination_plan(p_teams integer,p_plate jsonb,p_playoff text)
  returns jsonb language plpgsql immutable set search_path = '' as $$
  declare
      fixture record;
      fixture_plan jsonb:='{}';
      entrants integer;
      predecessors jsonb;
      total_rounds integer;
      bracket integer;
      custom boolean:=jsonb_typeof(p_plate)='array';
      plate text:=case when jsonb_typeof(p_plate)='array' then 'all' else coalesce(p_plate #>> '{}','none') end;
      top_four boolean:=p_playoff in ('top4','top8');
      top_eight boolean:=p_playoff='top8';
  begin
      if p_teams is null or p_teams not between 2 and 512 or plate not in ('none','double','triple','all')
          or coalesce(p_playoff,'none') not in ('none','top4','top8') then
          raise exception 'Review the saved elimination and placement settings';
      end if;
      select n into total_rounds from generate_series(1,9) n where 1<<n>=p_teams order by n limit 1;
      bracket:=1<<total_rounds;
      if top_eight and bracket<8 then raise exception 'Top 8 placement requires an 8-slot elimination draw'; end if;

      for fixture in
          with recursive seed_order(level,seeds) as (
              values(1,array[1,2])
              union all
              select level+1,array(
                  select mirrored.seed from unnest(s.seeds) with ordinality slots(seed,pos)
                  cross join lateral unnest(case when pos%2=1 then array[slots.seed,(1<<(s.level+1))+1-slots.seed]
                      else array[(1<<(s.level+1))+1-slots.seed,slots.seed] end) with ordinality mirrored(seed,pos)
                  order by slots.pos,mirrored.pos)
              from seed_order s where level<total_rounds
          ), roots(path,main_round,low,width,full_tree) as (
              select array[0],total_rounds-2,5,4,true where top_eight
              union all
              select array[r],r,(bracket>>r)+1,bracket>>r,plate='all'
              from generate_series(1,total_rounds-1) r
              where (plate='all' or (plate in ('double','triple') and r=1))
                  and not (top_eight and bracket>>r=4)
          ), branches(path,source_round,low,width,full_tree) as (
              select path,main_round,low,width,full_tree from roots
              union all
              select b.path||i,i,b.low+(b.width>>i),b.width>>i,b.full_tree
              from branches b cross join generate_series(1,total_rounds-1) i
              where b.width>>i>=2 and (b.full_tree or (plate='triple' and cardinality(b.path)=1 and i=1))
          ), indexed as (
              select b.*,
                  'places_'||low||'_'||(low+width-1) placement_key,
                  total_rounds+coalesce(sum(log(2,width)::integer) over(order by path rows between unbounded preceding and 1 preceding),0)::integer round_base
              from branches b
          ), rows as (
              select 'r'||r||'-m'||pos key,'knockout' stage,r round_number,pos bracket_position,
                  'r'||(total_rounds-r+1) round_code,
                  case total_rounds-r when 0 then 'Final' when 1 then 'Semifinals' when 2 then 'Quarterfinals'
                      else 'Round of '||(1<<(total_rounds-r+1)) end round_label,
                  case when r=1 then seed_order.seeds[2*pos-1]<=p_teams end opening_one,
                  case when r=1 then seed_order.seeds[2*pos]<=p_teams end opening_two,
                  case when r>1 then 'r'||(r-1)||'-m' end source_prefix,'winner' source_kind
              from seed_order cross join generate_series(1,total_rounds) r
              cross join lateral generate_series(1,bracket>>r) pos where seed_order.level=total_rounds
              union all
              select 'placement-3-4','placement',total_rounds,2,'3_4','3rd place playoff',
                  null,null,'r'||(total_rounds-1)||'-m','loser'
              where top_four and total_rounds>=2 and plate<>'all' and not (bracket=4 and plate in ('double','triple'))
              union all
              select b.placement_key||'_r'||local_round||'_m'||pos,'placement',b.round_base+local_round,pos,
                  b.placement_key||'_r'||local_round,
                  'Places '||b.low||'–'||(b.low+b.width-1)||' · '||case when b.width>>(local_round-1)=2
                      then 'Final' else 'Round of '||(b.width>>(local_round-1)) end,
                  null,null,
                  case when local_round>1 then b.placement_key||'_r'||(local_round-1)||'_m'
                      when parent.path is null then 'r'||b.source_round||'-m'
                      else parent.placement_key||'_r'||b.source_round||'_m' end,
                  case when local_round>1 then 'winner' else 'loser' end
              from indexed b left join indexed parent on parent.path=b.path[1:cardinality(b.path)-1]
              cross join lateral generate_series(1,log(2,b.width)::integer) local_round
              cross join lateral generate_series(1,b.width>>local_round) pos
          ), feeds as (
              select target.key target,slot,target.source_kind kind,
                  target.source_prefix||case when target.key='placement-3-4' then slot
                      else 2*target.bracket_position-2+slot end source
              from rows target cross join generate_series(1,2) slot where target.source_prefix is not null
          ), retained(key) as (
              select r.key from rows r cross join lateral (
                  select regexp_replace(r.round_code,'_r[0-9]+$','') placement_key
              ) branch
              where not coalesce(custom,false) or r.stage='knockout' or p_plate ? branch.placement_key
                  or (top_four and branch.placement_key='places_3_4')
                  or (top_eight and branch.placement_key in ('places_5_8','places_7_8'))
              union
              select feeds.source from retained join feeds on feeds.target=retained.key
          ), exact_feeds as (
              select feeds.* from feeds join retained on retained.key=feeds.target
          )
          select r.*, incoming.one_source,incoming.two_source,
              winner.target winner_target,winner.slot winner_slot,loser.target loser_target,loser.slot loser_slot
          from rows r join retained on retained.key=r.key
          left join exact_feeds winner on winner.source=r.key and winner.kind='winner'
          left join exact_feeds loser on loser.source=r.key and loser.kind='loser'
          cross join lateral (select min(source) filter(where slot=1) one_source,min(source) filter(where slot=2) two_source
              from exact_feeds where target=r.key) incoming
          order by r.round_number,r.bracket_position
      loop
          if fixture.opening_one is not null then
              entrants:=fixture.opening_one::integer+fixture.opening_two::integer;
          else
              entrants:=case when fixture.source_kind='loser' then 2 else 1 end;
              entrants:=(((fixture_plan->fixture.one_source->>'entry_count')::integer>=entrants)::integer
                  + ((fixture_plan->fixture.two_source->>'entry_count')::integer>=entrants)::integer);
          end if;
          if entrants is null then raise exception 'A finishing-place fixture has an incomplete route'; end if;
          select coalesce(jsonb_agg(distinct dependency.key),'[]') into predecessors
          from unnest(array[fixture.one_source,fixture.two_source]) feed(key)
          cross join lateral jsonb_array_elements_text(case when (fixture_plan->feed.key->>'entry_count')::integer=2
              then jsonb_build_array(feed.key) else fixture_plan->feed.key->'predecessors' end) dependency(key);
          fixture_plan:=fixture_plan||jsonb_build_object(fixture.key,
              to_jsonb(fixture)-'key'-'source_prefix'-'source_kind'
                  || jsonb_build_object('entry_count',entrants,'predecessors',predecessors));
      end loop;
      return fixture_plan;
  end;
  $$;

  -- Use persisted groups to establish All and Best Placed booking capacity.
  create function private.tm_future_group_elimination(p_draw uuid,p_rules jsonb,p_groups integer,p_places integer)
  returns jsonb language plpgsql stable set search_path = '' as $$
  declare
      mode text:=coalesce(p_rules->'qualification'->>'mode','fixed');
      extras integer:=coalesce((p_rules->'qualification'->>'extras')::integer,0);
      teams integer;
      eligible_groups integer;
  begin
      if mode='fixed' then teams:=p_groups*p_places;
      elsif mode='all' then
          select count(*) into teams from public.draw_entries where draw_id=p_draw;
      elsif mode='best_placed' then
          select sum(least(group_size,p_places))+extras,count(*) filter(where group_size>p_places)
          into teams,eligible_groups from (
              select count(*) group_size from public.draw_entries where draw_id=p_draw and group_id is not null group by group_id
          ) groups;
          if p_places is null or p_places<1 or extras<1 or extras>eligible_groups then
              raise exception 'Review the saved best-placed qualifier settings before scheduling';
          end if;
      end if;
      return private.tm_group_elimination_plan(teams,p_rules->'plate_mode',p_rules->>'playoff_mode');
  end;
  $$;

  -- Schedule validation from 20261201130935.
  create function private.tm_validate_schedule(p_event bigint,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb,p_allow_drafts boolean)
  returns void language plpgsql set search_path = '' as $$
  #variable_conflict use_column
  DECLARE
   a record; m public.draw_matches; d public.draws; day public.event_play_days;
   start_at timestamptz; end_at timestamptz; court integer; rest interval;
   player_keys text[]; fixture jsonb; graph jsonb; planned jsonb:='{}'; prefix text;
   automatic_slots jsonb; bookings jsonb:='{}'; court_overlap boolean; player_overlap boolean;
  BEGIN
   IF NOT EXISTS(SELECT 1 FROM public.tournament_divisions WHERE event_id=p_event AND is_active AND cancelled_at IS NULL) THEN
    RAISE EXCEPTION 'Add active divisions first';
   END IF;
   IF private.tm_schedule_has_draft_draws(p_event) AND NOT p_allow_drafts THEN
    RAISE EXCEPTION 'Publish every active division draw before scheduling';
   END IF;
   IF private.tm_private_schedule_blockers(p_event)<>'[]'::jsonb THEN
    IF p_allow_drafts THEN RAISE EXCEPTION 'Save a current draw for every active division before planning courts'; END IF;
    RAISE EXCEPTION 'Publish every active division draw before scheduling';
   END IF;
   IF jsonb_typeof(p_assignments) IS DISTINCT FROM 'object' OR (p_settings->>'rest')::integer<0 THEN RAISE EXCEPTION 'Invalid schedule'; END IF;
   rest:=make_interval(mins=>GREATEST(COALESCE((p_settings->>'rest')::integer,10),
    COALESCE((SELECT max(minimum_break_minutes) FROM public.event_play_days
     WHERE event_id=p_event AND is_active AND NOT COALESCE(is_removed,false)),0)));
   automatic_slots:=private.tm_automatic_placement_routes(p_event);
   IF EXISTS (
    SELECT FROM public.draw_matches m JOIN public.draws d ON d.id=m.draw_id
    JOIN public.tournament_divisions v ON v.id=d.division_id AND v.event_id=d.event_id
    WHERE d.event_id=p_event AND v.is_active AND v.cancelled_at IS NULL
     AND d.status IN ('draft','published','in_progress','completed') AND m.status IN ('pending','scheduled','in_progress')
     AND NOT p_assignments ? m.id::text AND NOT automatic_slots ? m.id::text
   ) THEN RAISE EXCEPTION 'Every active match needs a court and time'; END IF;
   IF jsonb_typeof(p_fixtures) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Review the current tournament fixtures'; END IF;
   FOR d IN SELECT dd.* FROM public.draws dd JOIN public.tournament_divisions v ON v.id=dd.division_id AND v.event_id=dd.event_id
     WHERE dd.event_id=p_event AND v.is_active AND v.cancelled_at IS NULL AND dd.format='group_knockout' AND dd.status<>'archived'
     AND NOT EXISTS(SELECT 1 FROM public.draw_matches m WHERE m.draw_id=dd.id AND m.stage='knockout') LOOP
     graph:=private.tm_future_group_elimination(d.id,d.scoring_rules,d.group_count,d.advancers_per_group);
     prefix:=d.id::text||':future:';
     IF EXISTS(SELECT 1 FROM jsonb_each(graph) f WHERE (f.value->>'entry_count')::integer=2
         AND (NOT p_assignments ? (prefix||f.key) OR
             (SELECT count(*) FROM jsonb_array_elements(p_fixtures) row WHERE row->>'id'=prefix||f.key AND row->>'draw_id'=d.id::text)<>1))
     THEN RAISE EXCEPTION 'Reserve the exact elimination and placement rounds before publication'; END IF;
     SELECT planned||coalesce(jsonb_object_agg(prefix||f.key,f.value),'{}') INTO planned
         FROM jsonb_each(graph) f WHERE (f.value->>'entry_count')::integer=2;
   END LOOP;
   FOR a IN SELECT * FROM jsonb_each(p_assignments) LOOP
    start_at:=(a.value->>'scheduled_start')::timestamptz; end_at:=(a.value->>'scheduled_end')::timestamptz;
    IF start_at IS NULL OR end_at IS NULL OR end_at<=start_at THEN RAISE EXCEPTION 'Invalid match times'; END IF;
    SELECT * INTO day FROM public.event_play_days WHERE event_id=p_event AND is_active AND NOT COALESCE(is_removed,false) AND play_date=(start_at AT TIME ZONE 'Africa/Johannesburg')::date;
    court:=substring(a.value->>'court_name' FROM '^Court ([0-9]+)$')::integer;
    IF day.id IS NULL OR court IS NULL OR court<1 OR court>day.courts_count OR start_at<((day.play_date+day.start_time) AT TIME ZONE 'Africa/Johannesburg') OR end_at>((day.play_date+day.end_time) AT TIME ZONE 'Africa/Johannesburg') THEN RAISE EXCEPTION 'A booking is outside court availability'; END IF;
    IF position(':future:' IN a.key)>0 THEN
     SELECT * INTO d FROM public.draws WHERE id=split_part(a.key,':',1)::uuid AND event_id=p_event AND format='group_knockout';
     IF d.id IS NULL THEN RAISE EXCEPTION 'Unknown provisional fixture'; END IF;
     fixture:=planned->a.key;
     IF fixture IS NULL THEN RAISE EXCEPTION 'Unknown or unplayable provisional fixture'; END IF;
     prefix:=d.id::text||':future:';
     IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(fixture->'predecessors') f(key)
          WHERE (p_assignments->(prefix||f.key)->>'scheduled_end')::timestamptz+rest>start_at)
        OR EXISTS(SELECT 1 FROM public.draw_matches m WHERE m.draw_id=d.id AND m.stage='group'
          AND m.status NOT IN ('completed','walkover','retired','cancelled') AND (
             NOT p_assignments ? m.id::text OR (p_assignments->m.id::text->>'scheduled_end')::timestamptz+rest>start_at))
     THEN RAISE EXCEPTION 'A predecessor must finish and leave enough rest'; END IF;
     SELECT COALESCE(array_agg(DISTINCT k),'{}') INTO player_keys FROM public.draw_matches mm CROSS JOIN LATERAL unnest(public.tm_match_players(mm.id)) k WHERE mm.draw_id=d.id;
    ELSE
     SELECT mm.* INTO m FROM public.draw_matches mm JOIN public.draws dd ON dd.id=mm.draw_id
     JOIN public.tournament_divisions v ON v.id=dd.division_id AND v.event_id=dd.event_id
     WHERE mm.id=a.key::uuid AND dd.event_id=p_event AND v.is_active AND v.cancelled_at IS NULL
      AND dd.status IN ('draft','published','in_progress','completed');
     IF m.id IS NULL THEN RAISE EXCEPTION 'Unknown match'; END IF;
     SELECT * INTO d FROM public.draws WHERE id=m.draw_id;
     IF (m.status NOT IN('pending','scheduled') OR d.status='completed'
          OR m.actual_start IS NOT NULL OR m.actual_finish IS NOT NULL)
        AND (m.scheduled_start IS DISTINCT FROM start_at OR m.scheduled_end IS DISTINCT FROM end_at
          OR m.court_name IS DISTINCT FROM a.value->>'court_name') THEN
      RAISE EXCEPTION 'Started or resolved matches cannot be moved';
     END IF;
     IF m.not_before IS NOT NULL AND start_at<m.not_before THEN RAISE EXCEPTION 'Match scheduled before its earliest start'; END IF;
     IF m.match_duration_minutes IS NOT NULL AND end_at-start_at<make_interval(mins=>m.match_duration_minutes) THEN RAISE EXCEPTION 'Match duration is too short'; END IF;
     player_keys:=public.tm_match_players(m.id);
     IF EXISTS(SELECT 1 FROM public.draw_matches f
        CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(automatic_slots->f.id::text,jsonb_build_array(f.id))) dependency(id)
        JOIN public.draw_matches earlier ON earlier.id=dependency.id::uuid AND earlier.draw_id=m.draw_id
        WHERE f.draw_id=m.draw_id AND (f.winner_to_match_id=m.id OR f.loser_to_match_id=m.id)
        AND earlier.status NOT IN('completed','walkover','retired','cancelled')
        AND (NOT p_assignments?earlier.id::text OR (p_assignments->earlier.id::text->>'scheduled_end')::timestamptz+rest>start_at))
     THEN RAISE EXCEPTION 'A predecessor must finish and leave enough rest'; END IF;
    END IF;
    IF jsonb_array_length(COALESCE(p_settings->'divisionDays'->d.division_id::text,'[]'))>0 AND NOT (p_settings->'divisionDays'->d.division_id::text)?day.play_date::text THEN RAISE EXCEPTION 'Division cannot play on this day'; END IF;
    -- Compute the possible players once per fixture, including qualifier slots.
    bookings:=bookings||jsonb_build_object(a.key,jsonb_build_object(
      'court',a.value->>'court_name','starts',start_at,'finishes',end_at,'players',player_keys));
   END LOOP;

   WITH slots AS MATERIALIZED (
    SELECT b.key,b.value->>'court' court,(b.value->>'starts')::timestamptz starts,
      (b.value->>'finishes')::timestamptz finishes,
      ARRAY(SELECT jsonb_array_elements_text(b.value->'players')) players
    FROM jsonb_each(bookings) b
   )
   SELECT bool_or(first.court=second.court AND first.starts<second.finishes AND first.finishes>second.starts),
     bool_or(first.players && second.players)
   INTO court_overlap,player_overlap
   FROM slots first JOIN slots second ON first.key<second.key
     AND first.starts<second.finishes+rest AND first.finishes+rest>second.starts;

   IF court_overlap THEN RAISE EXCEPTION 'Court overlap'; END IF;
   IF player_overlap THEN RAISE EXCEPTION 'Player clash or insufficient rest'; END IF;
  END $$;

  -- The unchanged publication endpoint still uses this strict validator.
  create function public.tm_validate_schedule(p_event bigint,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb)
  returns void language sql security definer set search_path = '' as $$
      select private.tm_validate_schedule(p_event,p_assignments,p_fixtures,p_settings,false);
  $$;

  -- Event timetable transactions and role gates from 20261201132336.
  -- Share the existing timetable transactions across separately authorised entry points.
  create function private.tm_save_event_schedule(p_event bigint,p_expected integer,p_source text,p_assignments jsonb,
      p_fixtures jsonb,p_settings jsonb,allow_drafts boolean,allow_retry boolean)
  returns jsonb language plpgsql set search_path = '' as $$
  #variable_conflict use_column
  DECLARE s public.tournament_schedules;
  BEGIN
   PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
   PERFORM pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
   PERFORM private.tm_prepare_event(p_event,null::uuid,true);
   PERFORM private.tm_lock_event_schedule(p_event);
   -- A zero-revision retry must not expose a private plan to schedule-only staff.
   IF NOT allow_drafts AND private.tm_schedule_has_draft_draws(p_event) THEN
    RAISE EXCEPTION 'Publish every active division draw before scheduling';
   END IF;
   SELECT * INTO s FROM public.tournament_schedules WHERE event_id=p_event FOR UPDATE;
   IF allow_retry AND p_expected=0 AND s.event_id IS NOT NULL THEN RETURN to_jsonb(s); END IF;
   IF COALESCE(s.revision,0) IS DISTINCT FROM p_expected OR p_source IS DISTINCT FROM public.tm_source_fingerprint(p_event) THEN
    RAISE EXCEPTION 'The tournament changed. Reload and review the schedule.' USING ERRCODE='40001';
   END IF;
   PERFORM private.tm_validate_schedule(p_event,p_assignments,p_fixtures,p_settings,allow_drafts);
   INSERT INTO public.tournament_schedules(event_id,source_fingerprint,assignments,fixtures,settings,updated_by) VALUES(p_event,p_source,p_assignments,p_fixtures,p_settings,auth.uid())
   ON CONFLICT(event_id) DO UPDATE SET source_fingerprint=p_source,assignments=p_assignments,fixtures=p_fixtures,settings=p_settings,status='draft',revision=tournament_schedules.revision+1,updated_at=clock_timestamp(),updated_by=auth.uid() RETURNING * INTO s;
   PERFORM public.tm_log(p_event,'schedule.draft_saved',jsonb_build_object('revision',s.revision)); RETURN to_jsonb(s);
  END $$;

  create function private.tm_publish_event_schedule(p_event bigint,p_expected integer,p_host_scoped boolean)
  returns void language plpgsql set search_path = '' as $$
  #variable_conflict use_column
  DECLARE s public.tournament_schedules; d record; event public.calendar;
  BEGIN
   PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
   PERFORM pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
   event:=private.tm_prepare_event(p_event,null::uuid,true);
   IF event.is_visible IS DISTINCT FROM true
    OR lower(coalesce(event.event_status,'')) IN ('draft','pending','private','withdrawn','cancelled','canceled')
    OR coalesce(nullif(event.registration_access,''),'public')<>'public' THEN
    RAISE EXCEPTION 'Make the active event public before publishing the court schedule';
   END IF;
   IF coalesce(nullif(event.sanction_status,''),'approved')<>'approved' THEN
    RAISE EXCEPTION 'Confirm the event sanction before publishing the court schedule';
   END IF;
   PERFORM private.tm_lock_event_schedule(p_event);
   SELECT * INTO s FROM public.tournament_schedules WHERE event_id=p_event FOR UPDATE;
   IF s.event_id IS NULL OR s.revision IS DISTINCT FROM p_expected
      OR s.source_fingerprint IS DISTINCT FROM public.tm_source_fingerprint(p_event) THEN
    RAISE EXCEPTION 'The tournament changed. Reload and review the schedule.' USING ERRCODE='40001';
   END IF;
   PERFORM public.tm_validate_schedule(p_event,s.assignments,s.fixtures,s.settings);
   -- Vacate provisional slots before moving matches onto their reviewed courts.
   UPDATE public.draw_matches m SET scheduled_start=NULL,scheduled_end=NULL
   FROM public.draws d JOIN public.tournament_divisions v ON v.id=d.division_id AND v.event_id=d.event_id
   WHERE d.id=m.draw_id AND d.event_id=p_event AND d.status IN ('published','in_progress')
    AND v.is_active AND v.cancelled_at IS NULL AND m.status IN ('pending','scheduled')
    AND m.actual_start IS NULL AND m.actual_finish IS NULL AND s.assignments ? m.id::text;
   UPDATE public.draw_matches m SET court_name=a.value->>'court_name',
    scheduled_start=(a.value->>'scheduled_start')::timestamptz,scheduled_end=(a.value->>'scheduled_end')::timestamptz,
    status='scheduled',updated_at=clock_timestamp()
   FROM jsonb_each(s.assignments) a, public.draws d
   JOIN public.tournament_divisions v ON v.id=d.division_id AND v.event_id=d.event_id
   WHERE d.id=m.draw_id AND d.event_id=p_event AND d.status IN ('published','in_progress')
    AND v.is_active AND v.cancelled_at IS NULL AND m.id::text=a.key AND m.status IN ('pending','scheduled')
    AND m.actual_start IS NULL AND m.actual_finish IS NULL;
   FOR d IN
    SELECT draw.* FROM public.draws draw JOIN public.tournament_divisions v
      ON v.id=draw.division_id AND v.event_id=draw.event_id
    WHERE draw.event_id=p_event AND draw.format='americano' AND draw.status IN ('published','in_progress')
     AND v.is_active AND v.cancelled_at IS NULL AND (NOT p_host_scoped OR draw.draw_kind='main')
     AND EXISTS (SELECT FROM public.draw_matches m WHERE m.draw_id=draw.id AND s.assignments ? m.id::text)
   LOOP
    UPDATE public.draws
    SET scoring_rules=jsonb_set(scoring_rules,'{americano,fixtures}',(
        SELECT jsonb_agg(f||jsonb_build_object('scheduled_start',m.scheduled_start,'scheduled_end',m.scheduled_end,
          'court',substring(m.court_name FROM '[0-9]+$')::integer) ORDER BY ord)
        FROM jsonb_array_elements(d.scoring_rules->'americano'->'fixtures') WITH ORDINALITY x(f,ord)
        JOIN public.draw_matches m ON m.draw_id=d.id AND m.americano_fixture_key=f->>'id'
      )),updated_at=clock_timestamp()
    WHERE id=d.id;
   END LOOP;
   UPDATE public.tournament_schedules SET status='published',published_assignments=assignments,published_revision=revision,source_fingerprint=public.tm_source_fingerprint(p_event),updated_at=clock_timestamp() WHERE event_id=p_event;
   PERFORM public.tm_log(p_event,'schedule.published',jsonb_build_object('revision',s.revision));
  END $$;

  create function public.tm_save_schedule(p_event bigint,p_expected integer,p_source text,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb)
  returns jsonb language plpgsql security definer set search_path = '' as $$
  begin
      perform public.tm_require(p_event,'schedule');
      return private.tm_save_event_schedule(p_event,p_expected,p_source,p_assignments,p_fixtures,p_settings,
          'draws'=any(public.tm_capabilities(p_event)),true);
  end;
  $$;

  create function public.tm_publish_schedule(p_event bigint,p_expected integer)
  returns void language plpgsql security definer set search_path = '' as $$
  begin
      perform public.tm_require(p_event,'schedule');
      perform private.tm_publish_event_schedule(p_event,p_expected,false);
  end;
  $$;

  -- Project the known scheduling options without copying other workspace fields.
  create function private.tm_host_schedule_settings(p_event bigint,p_settings jsonb) returns jsonb
  language sql stable set search_path = '' as $$
      with input as (select * from jsonb_each(case when jsonb_typeof(p_settings)='object' then p_settings else '{}' end)),
      scalars as (
          select key,value from input where case key
              when 'duration' then case when value#>>'{}' ~ '^[0-9]{1,4}$' then (value#>>'{}')::integer between 1 and 1440 end
              when 'rest' then case when value#>>'{}' ~ '^[0-9]{1,4}$' then (value#>>'{}')::integer between 0 and 1440 end
              when 'centreCourt' then value#>>'{}' ~ '^Court [1-9][0-9]{0,3}$'
              when 'finalsTime' then value#>>'{}' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          end
      ), division_options as (
          select i.key,coalesce(jsonb_object_agg(option.key,option.value) filter(where v.id is not null and case i.key
              when 'divisionRoles' then option.value#>>'{}' in ('ladies_open','mens_advanced','mens_open','other')
              when 'divisionFinalTimes' then option.value#>>'{}' ~ '^$|^([01][0-9]|2[0-3]):[0-5][0-9]$'
              when 'divisionDurations' then case when option.value#>>'{}' ~ '^[0-9]{1,4}$' then (option.value#>>'{}')::integer between 1 and 1440 end
              when 'divisionDays' then jsonb_typeof(option.value)='array' and not exists (
                  select 1 from jsonb_array_elements_text(case when jsonb_typeof(option.value)='array' then option.value else '[]' end) day
                  where day is null or day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
          end),'{}') value
          from input i left join lateral jsonb_each(case when jsonb_typeof(i.value)='object' then i.value else '{}' end) option on true
          left join public.tournament_divisions v on v.id::text=option.key and v.event_id=p_event and v.is_active and v.cancelled_at is null
          where i.key in ('divisionRoles','divisionFinalTimes','divisionDurations','divisionDays') and jsonb_typeof(i.value)='object'
          group by i.key
      )
      select coalesce(jsonb_object_agg(key,value),'{}') from (select * from scalars union all select * from division_options) options;
  $$;

  -- A host may see and assign bookings for the event's active fixtures only. Old
  -- platform schedules can contain additional client metadata, so project only
  -- court times and the pin bit in host snapshots.
  create function private.tm_host_schedule_assignments(p_event bigint,p_assignments jsonb) returns jsonb
  language sql stable set search_path = '' as $$
      with event_draws as materialized (
          select d.id,d.format from public.draws d
          join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id and v.is_active and v.cancelled_at is null
          where d.event_id=p_event and d.status in ('draft','published','in_progress','completed')
      ), event_matches as materialized (
          select m.id::text id from public.draw_matches m join event_draws d on d.id=m.draw_id
      )
      select coalesce(jsonb_object_agg(a.key,jsonb_strip_nulls(jsonb_build_object(
          'court_name',a.value->'court_name','scheduled_start',a.value->'scheduled_start','scheduled_end',a.value->'scheduled_end',
          'pinned',case when jsonb_typeof(a.value->'pinned')='boolean' then a.value->'pinned' end))),'{}')
      from jsonb_each(case when jsonb_typeof(p_assignments)='object' then p_assignments else '{}' end) a
      where a.value->>'court_name' ~ '^Court [1-9][0-9]{0,3}$'
        and a.value->>'scheduled_start' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'
        and a.value->>'scheduled_end' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'
        and (
          exists(select 1 from event_matches m where m.id=a.key)
          or (a.key ~ '^[0-9a-f-]{36}:future:(r[0-9]+-m[0-9]+|placement-3-4|places_[0-9]+_[0-9]+_r[0-9]+_m[0-9]+)$'
              and exists(select 1 from event_draws d where d.format='group_knockout' and d.id::text=split_part(a.key,':',1)))
        );
  $$;

  create function private.tm_save_event_availability(p_event bigint,p_expected integer,p_settings jsonb,p_days jsonb,p_host_scoped boolean)
  returns integer
  language plpgsql set search_path = '' as $$
  declare
      workspace public.tournament_workspace;
      revision integer;
      day record;
      dates date[]:='{}';
      duration integer:=(p_settings->>'duration')::integer;
      rest integer:=(p_settings->>'rest')::integer;
  begin
      perform private.tm_lock_event_schedule(p_event);
      select * into workspace from public.tournament_workspace where event_id=p_event for update;
      if coalesce(workspace.revision,0) is distinct from p_expected then
          raise exception 'Court availability changed elsewhere. Reload before saving' using errcode='40001';
      end if;
      if duration is null or duration not between 1 and 1440 or rest is null or rest not between 0 and 1440
          or jsonb_typeof(p_settings) is distinct from 'object' or jsonb_typeof(p_days) is distinct from 'array' then
          raise exception 'Choose match duration, rest and playing days';
      end if;
      for day in select * from jsonb_to_recordset(p_days)
          day(event_id bigint,play_date date,start_time time,end_time time,courts_count integer,is_active boolean)
      loop
          if (day.event_id is not null and day.event_id<>p_event) or day.play_date is null
              or day.start_time is null or day.end_time is null or day.end_time<=day.start_time
              or day.courts_count is null or day.courts_count not between 1 and 9999
              or day.play_date=any(dates) then raise exception 'Check the playing date, opening hours and court count'; end if;
          dates:=array_append(dates,day.play_date);
          insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes,is_active)
          values(p_event,day.play_date,day.start_time,day.end_time,day.courts_count,duration,rest,coalesce(day.is_active,true))
          on conflict(event_id,play_date) do update set start_time=excluded.start_time,end_time=excluded.end_time,
              courts_count=excluded.courts_count,match_duration_minutes=excluded.match_duration_minutes,
              minimum_break_minutes=excluded.minimum_break_minutes,is_active=excluded.is_active,
              is_removed=case when excluded.is_active then false else event_play_days.is_removed end;
      end loop;
      if exists (
          with bookings as (
              select m.court_name,m.scheduled_start,m.scheduled_end from public.draw_matches m join public.draws d on d.id=m.draw_id
              where d.event_id=p_event and d.status in ('published','in_progress','completed') and m.status<>'cancelled'
              union all
              select a.value->>'court_name',(a.value->>'scheduled_start')::timestamptz,(a.value->>'scheduled_end')::timestamptz
              from public.tournament_schedules s cross join lateral
                  jsonb_each(private.tm_host_schedule_assignments(p_event,s.published_assignments)) a
              where s.event_id=p_event and position(':future:' in a.key)>0
          )
          select 1 from bookings m join public.event_play_days p on p.event_id=p_event
              and p.play_date=(m.scheduled_start at time zone 'Africa/Johannesburg')::date
          where p.play_date=any(dates) and (not p.is_active or coalesce(p.is_removed,false)
              or m.scheduled_start<(p.play_date+p.start_time) at time zone 'Africa/Johannesburg'
              or coalesce(m.scheduled_end,m.scheduled_start)>(p.play_date+p.end_time) at time zone 'Africa/Johannesburg'
              or substring(m.court_name from '^Court ([0-9]{1,4})$')::integer>p.courts_count)
      ) then raise exception 'A published match needs the existing court hours'; end if;
      insert into public.tournament_workspace(event_id,settings,revision) values(p_event,p_settings,1)
      on conflict(event_id) do update
          set settings=case when p_host_scoped then tournament_workspace.settings||excluded.settings else excluded.settings end,
              revision=tournament_workspace.revision+1,updated_at=clock_timestamp()
          returning tournament_workspace.revision into revision;
      perform public.tm_log(p_event,case when p_host_scoped then 'settings.court_availability_saved' else 'settings.saved' end);
      return revision;
  end;
  $$;

  -- Platform availability retains its full settings payload and settings capability.
  create function public.tm_save_settings(p_event bigint,p_settings jsonb,p_days jsonb,p_expected integer)
  returns void language plpgsql security definer set search_path = '' as $definition$
  begin
      perform public.tm_require(p_event,'settings');
      perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
      perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
      perform private.tm_prepare_event(p_event,null::uuid,true);
      perform private.tm_save_event_availability(p_event,p_expected,p_settings,p_days,false);
  end;
  $definition$;

  create function public.tm_host_schedule(p_organisation uuid,p_event bigint,p_action text,p_payload jsonb default '{}')
  returns jsonb language plpgsql security definer set search_path = '' as $$
  declare
      event public.calendar;
      timetable public.tournament_schedules;
      reviewed jsonb;
      settings jsonb;
      assignments jsonb;
      fixtures jsonb;
      expected integer;
      revision integer;
      response_status text;
  begin
      if p_organisation is null or private.permission_actor_active() is distinct from true
          or p_action is null or p_action not in ('snapshot','save_availability','save_schedule','publish_schedule') then
          raise exception 'Event-wide court planning requires an active organisation administrator' using errcode='42501';
      end if;
      if p_action<>'snapshot' then
          perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
          perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
      end if;
      event:=private.tm_prepare_event(p_event,p_organisation,p_action<>'snapshot');

      if p_action='snapshot' then
          reviewed:=public.tm_host_draw_preparation(p_organisation,p_event,'snapshot','{}');
          select * into timetable from public.tournament_schedules where event_id=p_event;
          select private.tm_host_schedule_settings(p_event,w.settings) into settings
              from public.tournament_workspace w where w.event_id=p_event;
          return reviewed||jsonb_build_object(
              'hostSchedule',true,'event',(reviewed->'event')||jsonb_build_object('is_visible',event.is_visible),
              'capabilities',(reviewed->'capabilities')||'["schedule","host_schedule_settings"]'::jsonb,
              'privateSchedulePlanning',true,'privateScheduleBlockers',private.tm_private_schedule_blockers(p_event),
              'automaticPlacementRoutes',private.tm_automatic_placement_routes(p_event),
              'sourceFingerprint',public.tm_source_fingerprint(p_event),'settings',coalesce(settings,'{}')||(reviewed->'settings'),
              'playDays',coalesce((select jsonb_agg(jsonb_build_object('event_id',p_event,'play_date',p.play_date,
                  'start_time',p.start_time,'end_time',p.end_time,'courts_count',p.courts_count,'is_active',p.is_active,
                  'match_duration_minutes',p.match_duration_minutes,'minimum_break_minutes',p.minimum_break_minutes) order by p.play_date)
                  from public.event_play_days p where p.event_id=p_event and not coalesce(p.is_removed,false)),'[]'),
              'schedule',case when timetable.event_id is not null then jsonb_build_object(
                  'revision',timetable.revision,'status',timetable.status,'source_fingerprint',timetable.source_fingerprint,
                  'assignments',private.tm_host_schedule_assignments(p_event,timetable.assignments),
                  'settings',private.tm_host_schedule_settings(p_event,timetable.settings),
                  'published_revision',timetable.published_revision,
                  'published_assignments',private.tm_host_schedule_assignments(p_event,timetable.published_assignments)) end
          );
      end if;

      expected:=(p_payload->>'p_expected')::integer;
      if expected is null or p_payload->>'p_source' is distinct from public.tm_source_fingerprint(p_event) then
          raise exception 'The tournament changed. Reload and review the schedule' using errcode='40001';
      end if;
      if p_action in ('save_availability','save_schedule') then
          settings:=private.tm_host_schedule_settings(p_event,p_payload->'p_settings');
          if settings is distinct from p_payload->'p_settings' then raise exception 'Check the event court settings'; end if;
      end if;

      if p_action='save_availability' then
          revision:=private.tm_save_event_availability(p_event,expected,settings,p_payload->'p_days',true);
          response_status:='saved';
      elsif p_action='save_schedule' then
          assignments:=private.tm_host_schedule_assignments(p_event,p_payload->'p_assignments');
          if jsonb_typeof(p_payload->'p_assignments') is distinct from 'object' or jsonb_typeof(p_payload->'p_fixtures') is distinct from 'array'
              or exists(select 1 from jsonb_object_keys(p_payload->'p_assignments') a(key) where not assignments ? a.key) then
              raise exception 'Use only the reviewed courts and fixtures for this active event';
          end if;
          select coalesce(jsonb_agg(jsonb_build_object('id',f.item->>'id','draw_id',d.id) order by f.ordinality),'[]') into fixtures
          from jsonb_array_elements(p_payload->'p_fixtures') with ordinality f(item,ordinality)
          join public.draws d on d.id::text=f.item->>'draw_id' and d.event_id=p_event
          where assignments ? (f.item->>'id') and (
              starts_with(f.item->>'id',d.id::text||':future:')
              or exists(select 1 from public.draw_matches m where m.id::text=f.item->>'id' and m.draw_id=d.id)
          );
          reviewed:=private.tm_save_event_schedule(p_event,expected,p_payload->>'p_source',assignments,fixtures,settings,true,false);
          revision:=(reviewed->>'revision')::integer;
          response_status:='draft';
      else
          select * into timetable from public.tournament_schedules where event_id=p_event for update;
          if timetable.status is distinct from 'draft' or timetable.revision is distinct from expected then
              raise exception 'Open the current private schedule before publishing' using errcode='40001';
          end if;
          assignments:=private.tm_host_schedule_assignments(p_event,timetable.assignments);
          if exists(select 1 from jsonb_object_keys(timetable.assignments) a(key) where not assignments ? a.key) then
              raise exception 'Review the schedule for active event fixtures before publishing';
          end if;
          perform private.tm_publish_event_schedule(p_event,expected,true);
          revision:=expected;
          response_status:='published';
      end if;
      return jsonb_build_object('organisationId',p_organisation,'eventId',p_event,'action',p_action,
          'revision',revision,'status',response_status);
  end;
  $$;

  revoke all on function private.tm_lock_event_schedule(bigint),
    private.tm_group_elimination_plan(integer,jsonb,text),private.tm_future_group_elimination(uuid,jsonb,integer,integer),
    private.tm_validate_schedule(bigint,jsonb,jsonb,jsonb,boolean),public.tm_validate_schedule(bigint,jsonb,jsonb,jsonb),
    private.tm_save_event_schedule(bigint,integer,text,jsonb,jsonb,jsonb,boolean,boolean),
    private.tm_publish_event_schedule(bigint,integer,boolean),
    private.tm_host_schedule_settings(bigint,jsonb),private.tm_host_schedule_assignments(bigint,jsonb),
    private.tm_save_event_availability(bigint,integer,jsonb,jsonb,boolean)
    from public,anon,authenticated,service_role;

  revoke all on function public.tm_save_settings(bigint,jsonb,jsonb,integer),
    public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb),public.tm_publish_schedule(bigint,integer),
    public.tm_host_schedule(uuid,bigint,text,jsonb)
    from public,anon,authenticated,service_role;
  grant execute on function public.tm_save_settings(bigint,jsonb,jsonb,integer),
    public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb),public.tm_publish_schedule(bigint,integer),
    public.tm_host_schedule(uuid,bigint,text,jsonb)
    to authenticated;
  notify pgrst, 'reload schema';
end;
$event_scheduling$;
