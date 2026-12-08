-- Controlled staging release after the scoped timetable. Set
-- fourm.rehearsal_target to 'isolated-staging' in the release transaction.
do $match_results$
declare
  mismatch text;
begin
  if current_setting('fourm.rehearsal_target', true) is distinct from 'isolated-staging' then
    raise exception 'Match results require an explicit isolated staging target' using errcode = '55000';
  end if;
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role')) <> 3
    or not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('auth') is null or to_regnamespace('private') is null
    or not has_schema_privilege(current_user,'public','CREATE')
    or not has_schema_privilege(current_user,'private','CREATE') then
    raise exception 'Match results require the reviewed Supabase roles and database operator' using errcode = '55000';
  end if;

  select string_agg(v.signature, ', ' order by v.signature) into mismatch
  from (values
    ('auth.uid()', 'uuid'), ('auth.email()', 'text'), ('public.is_super_admin()', 'boolean'),
    ('public.can_manage_native_draw(bigint)', 'boolean'), ('private.permission_actor_active()', 'boolean'),
    ('public.tm_require(bigint,text)', 'void'), ('public.tm_capabilities(bigint)', 'text[]'),
    ('public.tm_log(bigint,text,jsonb)', 'void'),
    ('private.tm_prepare_event(bigint,uuid,boolean)', 'public.calendar'),
    ('private.tm_prepare_division(bigint,uuid)', 'void'),
    ('public.tm_match_players(uuid)', 'text[]'), ('public.tm_result_fingerprint(uuid)', 'text'),
    ('public.tm_snapshot(bigint)', 'jsonb'), ('public.tm_host_schedule(uuid,bigint,text,jsonb)', 'jsonb'),
    ('public.tm_publish_schedule(bigint,integer)', 'void')
  ) v(signature,result_type)
  left join pg_proc p on p.oid = to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.result_type) or p.prokind <> 'f' or p.proretset
    or not has_function_privilege(current_user,p.oid,'EXECUTE');
  if mismatch is not null then
    raise exception 'Missing or incompatible match results routines: %', mismatch using errcode = '55000';
  end if;

  if exists (
    select from (values ('public.tm_snapshot(bigint)'), ('public.tm_host_schedule(uuid,bigint,text,jsonb)'),
      ('public.tm_publish_schedule(bigint,integer)')) v(signature)
    where not has_function_privilege('authenticated',v.signature,'EXECUTE')
      or has_function_privilege('anon',v.signature,'EXECUTE')
      or has_function_privilege('service_role',v.signature,'EXECUTE')
  ) or exists (
    select from (values ('public.tm_require(bigint,text)'), ('public.tm_capabilities(bigint)'),
      ('public.tm_log(bigint,text,jsonb)'), ('private.tm_prepare_event(bigint,uuid,boolean)'),
      ('private.tm_prepare_division(bigint,uuid)'), ('public.tm_match_players(uuid)'),
      ('public.tm_result_fingerprint(uuid)')) v(signature)
    cross join (values ('authenticated'),('anon'),('service_role')) r(role_name)
    where has_function_privilege(r.role_name,v.signature,'EXECUTE')
  ) then
    raise exception 'Match results require the reviewed staff and scheduling grants' using errcode = '55000';
  end if;

  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into mismatch
  from pg_proc p
  where (p.pronamespace = 'public'::regnamespace and p.proname in (
      'tm_resolve_routes','tm_refresh_standings','tm_record_result','tm_record_live_score','tm_record_reviewed_result',
      'native_record_reviewed_main_result','native_record_reviewed_plate_result','native_manage_organisation_draw',
      'tm_finalise','tm_review_division_finalisation','tm_finalise_reviewed_division'
    )) or (p.pronamespace = 'private'::regnamespace and p.proname in (
      'tm_require_match_event','tm_require_match_capability','tm_lock_reviewed_draw','tm_lock_reviewed_match',
      'tm_check_result_routes','tm_start_reviewed_match','tm_store_reviewed_match_score','tm_write_reviewed_fixed_pair_score',
      'tm_write_native_reviewed_score','tm_valid_rotation_score','tm_store_rotation_score',
      'tm_validate_division_finalisation','tm_write_division_finalisation'
    ));
  if mismatch is not null then
    raise exception 'The match results release overlaps installed objects: %', mismatch using errcode = '55000';
  end if;
  -- Only the exact stage 03 bodies may be extended in this release.
  if not exists (
    select from pg_proc p where p.oid='public.tm_result_fingerprint(uuid)'::regprocedure
      and p.prosecdef and p.provolatile='s'
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='6dcf3602db8336d9e87170991791f7ff'
  ) then
    raise exception 'The installed division fingerprint does not match the staff readback predecessor'
      using errcode = '55000';
  end if;
  if not exists (
    select from pg_proc p where p.oid='public.tm_snapshot(bigint)'::regprocedure
      and p.prosecdef and p.provolatile='s'
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='92b498e01bb9209f167a3d391ae0bd22'
  ) then
    raise exception 'The installed snapshot does not match the reviewed staff readback predecessor'
      using errcode = '55000';
  end if;

  with expected as (
    select relation,field,typ
    from (values
      ('public.calendar','bigint',array['id']),
      ('public.calendar','boolean',array['is_visible']),
      ('public.calendar','text',array['event_status','registration_access','sanction_status']),
      ('public.tournament_access','bigint',array['event_id']),
      ('public.tournament_access','uuid',array['user_id']),
      ('public.tournament_access','text[]',array['capabilities']),
      ('public.tournament_divisions','uuid',array['id']),
      ('public.tournament_divisions','bigint',array['event_id']),
      ('public.tournament_divisions','boolean',array['is_active']),
      ('public.tournament_divisions','timestamptz',array['cancelled_at']),
      ('public.tournament_schedules','bigint',array['event_id']),
      ('public.tournament_schedules','integer',array['published_revision']),
      ('public.tournament_finalisations','uuid',array['division_id','finalised_by']),
      ('public.tournament_finalisations','bigint',array['event_id']),
      ('public.tournament_finalisations','text',array['fingerprint']),
      ('public.tournament_finalisations','timestamptz',array['finalised_at']),
      ('public.draws','uuid',array['id','division_id']),
      ('public.draws','bigint',array['event_id']),
      ('public.draws','text',array['status','format','draw_kind']),
      ('public.draws','jsonb',array['scoring_rules']),
      ('public.draws','timestamptz',array['completed_at','updated_at']),
      ('public.draw_groups','uuid',array['id','draw_id']),
      ('public.draw_entries','uuid',array['id','draw_id','group_id']),
      ('public.draw_entries','smallint',array['seed_number']),
      ('public.draw_matches','uuid',array['id','draw_id','group_id','entry_one_id','entry_two_id',
        'winner_entry_id','loser_entry_id','winner_to_match_id','loser_to_match_id']),
      ('public.draw_matches','smallint',array['round_number','bracket_position','winner_to_slot','loser_to_slot']),
      ('public.draw_matches','smallint[]',array['result_summary']),
      ('public.draw_matches','text',array['stage','status','court_name','result_type','americano_fixture_key']),
      ('public.draw_matches','timestamptz',array['scheduled_start','actual_start','actual_finish','updated_at']),
      ('public.draw_match_sets','uuid',array['id','match_id']),
      ('public.draw_match_sets','smallint',array['set_number','entry_one_games','entry_two_games']),
      ('public.draw_match_sets','boolean',array['is_match_tiebreak']),
      ('public.draw_match_audit','uuid',array['match_id']),
      ('public.draw_match_audit','text',array['action','actor_email']),
      ('public.draw_match_audit','jsonb',array['before_state','after_state']),
      ('public.draw_standings','uuid',array['draw_id','group_id','entry_id']),
      ('public.draw_standings','smallint',array['played','won','lost','sets_for','sets_against',
        'games_for','games_against','standings_points','position']),
      ('public.draw_standings','boolean',array['requires_manual_resolution']),
      ('public.draw_standings','timestamptz',array['updated_at'])
    ) v(relation,typ,fields) cross join lateral unnest(v.fields) f(field)
  )
  select string_agg(e.relation || '.' || e.field, ', ' order by e.relation,e.field) into mismatch
  from expected e
  left join pg_class c on c.oid=to_regclass(e.relation) and c.relkind in ('r','p')
  left join pg_attribute a on a.attrelid=c.oid and a.attname=e.field and a.attnum>0 and not a.attisdropped
  where a.atttypid is distinct from to_regtype(e.typ) or not has_table_privilege(current_user,c.oid,'SELECT');
  if mismatch is not null then
    raise exception 'Missing or incompatible match results columns: %', mismatch using errcode = '55000';
  end if;

  select string_agg(v.relation, ', ' order by v.relation) into mismatch
  from (values
    ('public.draws',array['id']), ('public.draws',array['division_id','draw_kind']),
    ('public.draw_entries',array['id']), ('public.draw_groups',array['id']), ('public.draw_matches',array['id']),
    ('public.draw_match_sets',array['match_id','set_number']), ('public.draw_standings',array['entry_id','group_id']),
    ('public.tournament_finalisations',array['division_id'])
  ) v(relation,key_fields)
  where not exists (
    select from pg_index i
    where i.indrelid=to_regclass(v.relation) and i.indisunique and i.indisvalid and i.indisready
      and i.indimmediate and i.indpred is null and i.indexprs is null
      and (select array_agg(a.attname::text order by a.attname)
        from unnest(i.indkey) with ordinality k(attnum,position)
        join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.attnum
        where k.position<=i.indnkeyatts)=v.key_fields
  );
  if mismatch is not null then
    raise exception 'Missing or incompatible match results keys: %', mismatch using errcode = '55000';
  end if;

  select string_agg(v.relation || '.' || v.field, ', ' order by v.relation,v.field) into mismatch
  from (values
    ('public.draw_matches','is_featured','boolean'),
    ('public.draw_match_sets','entry_one_tiebreak','smallint'),
    ('public.draw_match_sets','entry_two_tiebreak','smallint'),
    ('public.draw_match_sets','duration_minutes','smallint')
  ) v(relation,field,typ)
  join pg_attribute a on a.attrelid=to_regclass(v.relation) and a.attname=v.field and a.attnum>0 and not a.attisdropped
  where a.atttypid is distinct from to_regtype(v.typ) or (a.attnotnull and v.relation='public.draw_match_sets');
  if mismatch is not null then
    raise exception 'Incompatible installed match score metadata: %', mismatch using errcode = '55000';
  end if;

  -- Compatibility fields from 20261019101901, and the existing featured bit.
  -- Installed compatible fields and constraints keep their current definition.
  if (select count(*) from pg_attribute where attrelid='public.draw_match_sets'::regclass
      and attname in ('entry_one_tiebreak','entry_two_tiebreak','duration_minutes') and attnum>0 and not attisdropped)<>3
    and exists (
      select from public.tournament_finalisations f
      join public.draws d on d.division_id=f.division_id and d.event_id=f.event_id
      join public.draw_matches m on m.draw_id=d.id join public.draw_match_sets s on s.match_id=m.id
    ) then
    raise exception 'Install the reviewed score metadata before recording detailed results and finalisations'
      using errcode='55000';
  end if;
  if not exists (select from pg_attribute where attrelid='public.draw_matches'::regclass
      and attname='is_featured' and attnum>0 and not attisdropped) then
    if exists (
      select from public.tournament_schedules s join public.draws d on d.event_id=s.event_id
      join public.draw_matches m on m.draw_id=d.id
    ) then
      raise exception 'Install the reviewed featured-match field before saving timetables with fixtures'
        using errcode='55000';
    end if;
    alter table public.draw_matches add column is_featured boolean default false;
  end if;
  alter table public.draw_match_sets
    add column if not exists entry_one_tiebreak smallint check (entry_one_tiebreak>=0),
    add column if not exists entry_two_tiebreak smallint check (entry_two_tiebreak>=0),
    add column if not exists duration_minutes smallint check (duration_minutes>=0);

  -- The scoring gateways already stage their role before entering the write
  -- transaction. Keep both the current Calendar and court locks until commit.
  create function private.tm_require_match_event(p_event bigint,p_host uuid,p_public boolean) returns void
  language plpgsql set search_path = '' as $definition$
  declare
    event public.calendar;
  begin
    if private.permission_actor_active() is distinct from true then
      raise exception 'A current session is required to score this tournament' using errcode='42501';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
    perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
    event:=private.tm_prepare_event(p_event,p_host,true);
    if p_public and (event.is_visible is distinct from true
      or lower(coalesce(event.event_status,'')) in ('draft','pending','private')
      or coalesce(nullif(event.registration_access,''),'public')<>'public'
      or coalesce(nullif(event.sanction_status,''),'approved')<>'approved') then
      raise exception 'Choose an active public 4M event before changing live play' using errcode='42501';
    end if;
  end;
  $definition$;

  create function private.tm_require_match_capability(p_event bigint,p_capability text) returns void
  language plpgsql set search_path = '' as $definition$
  begin
    perform public.tm_require(p_event,p_capability);
    if not coalesce(public.is_super_admin(),false) then
      perform 1 from public.tournament_access a where a.event_id=p_event and a.user_id=auth.uid()
        and p_capability=any(a.capabilities) for share nowait;
      if not found then
        raise exception 'You no longer have % access for this tournament',p_capability using errcode='42501';
      end if;
    end if;
  end;
  $definition$;

  create function private.tm_lock_reviewed_draw(
    p_event bigint,p_draw uuid,p_expected timestamptz,p_allow_completed boolean
  ) returns public.draws language plpgsql set search_path = '' as $definition$
  declare
    reviewed public.draws;
    division uuid;
  begin
    select d.division_id into division from public.draws d
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.id=p_draw and d.event_id=p_event and v.is_active is true and v.cancelled_at is null;
    if not found then
      raise exception 'Choose the reviewed draw in this active event and division' using errcode='42501';
    end if;
    perform private.tm_prepare_division(p_event,division);
    select * into reviewed from public.draws d where d.id=p_draw and d.event_id=p_event and d.division_id=division
      for update nowait;
    if not found or p_expected is null or reviewed.updated_at is distinct from p_expected then
      raise exception 'The reviewed draw changed. Refresh and review it again' using errcode='40001';
    end if;
    if reviewed.status not in ('published','in_progress') and not (p_allow_completed and reviewed.status='completed') then
      raise exception 'Choose a published draw that is available for scoring' using errcode='42501';
    end if;
    return reviewed;
  end;
  $definition$;

  create function private.tm_lock_reviewed_match(p_draw uuid,p_match uuid,p_expected timestamptz)
  returns public.draw_matches language plpgsql set search_path = '' as $definition$
  declare
    reviewed public.draw_matches;
  begin
    select * into reviewed from public.draw_matches m where m.id=p_match and m.draw_id=p_draw for update nowait;
    if not found or p_expected is null or reviewed.updated_at is distinct from p_expected then
      raise exception 'The reviewed match changed or belongs to another draw' using errcode='40001';
    end if;
    return reviewed;
  end;
  $definition$;

  create function private.tm_check_result_routes(p_draw uuid) returns void
  language plpgsql set search_path = '' as $definition$
  begin
    if exists (
      select from public.draw_matches m
      left join public.draw_matches winner on winner.id=m.winner_to_match_id
      left join public.draw_matches loser on loser.id=m.loser_to_match_id
      where (m.draw_id=p_draw and (
        (m.winner_to_match_id is not null and (winner.draw_id is distinct from p_draw
          or m.winner_to_slot is null or winner.round_number<=m.round_number))
        or (m.loser_to_match_id is not null and (loser.draw_id is distinct from p_draw
          or m.loser_to_slot is null or loser.round_number<=m.round_number))
      )) or (m.draw_id<>p_draw and (winner.draw_id=p_draw or loser.draw_id=p_draw))
    ) or exists (
      select from public.draw_matches m cross join lateral
        (values(m.winner_to_match_id,m.winner_to_slot),(m.loser_to_match_id,m.loser_to_slot)) feed(target,slot)
      where m.draw_id=p_draw and feed.target is not null
      group by feed.target,feed.slot having count(*)>1
    ) or exists (
      select from public.draw_matches m where m.draw_id=p_draw and (
        (m.group_id is not null and not exists (
          select from public.draw_groups g where g.id=m.group_id and g.draw_id=p_draw
        )) or exists (
          select from unnest(array[m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id]) entrant(id)
          where entrant.id is not null and not exists (
            select from public.draw_entries e where e.id=entrant.id and e.draw_id=p_draw
          )
        )
      )
    ) then
      raise exception 'This draw has invalid or cross-draw result routes. Review the bracket before scoring'
        using errcode='42501';
    end if;
  end;
  $definition$;

  create function public.tm_resolve_routes(p_draw_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  #variable_conflict use_column
  DECLARE m record; f record; slot integer; all_known boolean; v uuid; one_id uuid; two_id uuid; changed boolean; pass integer;
  BEGIN
      PERFORM 1 FROM public.draws WHERE id=p_draw_id FOR UPDATE;
      PERFORM private.tm_check_result_routes(p_draw_id);
      FOR pass IN 1..(SELECT count(*) FROM public.draw_matches WHERE draw_id=p_draw_id) LOOP
          changed:=false;
          FOR m IN SELECT * FROM public.draw_matches WHERE draw_id=p_draw_id AND status IN ('pending','scheduled') ORDER BY round_number,bracket_position LOOP
              all_known:=true; one_id:=m.entry_one_id; two_id:=m.entry_two_id;
              FOR slot IN 1..2 LOOP
                  SELECT d.*, CASE WHEN d.winner_to_match_id=m.id AND d.winner_to_slot=slot THEN d.winner_entry_id ELSE d.loser_entry_id END AS outcome INTO f FROM public.draw_matches d
                  WHERE d.draw_id=p_draw_id AND (
                      (d.winner_to_match_id=m.id AND d.winner_to_slot=slot)
                      OR (d.loser_to_match_id=m.id AND d.loser_to_slot=slot)
                  );
                  IF FOUND THEN
                      IF f.status IN ('completed','walkover','retired','cancelled') THEN
                          v:=f.outcome; IF slot=1 THEN one_id:=v; ELSE two_id:=v; END IF;
                      ELSE all_known:=false; END IF;
                  ELSIF (slot=1 AND one_id IS NULL) OR (slot=2 AND two_id IS NULL) THEN all_known:=false;
                  END IF;
              END LOOP;
              IF one_id IS DISTINCT FROM m.entry_one_id OR two_id IS DISTINCT FROM m.entry_two_id OR (all_known AND (one_id IS NULL OR two_id IS NULL)) THEN
                  UPDATE public.draw_matches SET entry_one_id=one_id,entry_two_id=two_id,
                      winner_entry_id=CASE WHEN all_known AND (one_id IS NULL OR two_id IS NULL) THEN COALESCE(one_id,two_id) ELSE winner_entry_id END,
                      status=CASE WHEN all_known AND one_id IS NULL AND two_id IS NULL THEN 'cancelled' WHEN all_known AND (one_id IS NULL OR two_id IS NULL) THEN 'walkover' ELSE status END,
                      result_type=CASE WHEN all_known AND one_id IS NULL AND two_id IS NULL THEN 'cancelled' WHEN all_known AND (one_id IS NULL OR two_id IS NULL) THEN 'walkover' ELSE result_type END,
                      updated_at=clock_timestamp() WHERE id=m.id;
                  changed:=true;
              END IF;
          END LOOP;
          EXIT WHEN NOT changed;
      END LOOP;
  END;
  $$;

  -- Keep the existing group ordering. The Tournament Manager may rewrite the
  -- detailed set rows without updating the native writer's summary. Use those
  -- rows when present, and count the last partial set only toward games.
  create function public.tm_refresh_standings(p_draw uuid)
  returns void language plpgsql security definer set search_path = ''
  as $$
  begin
      if exists (
          select from public.draw_standings s
          join public.draw_groups g on g.id=s.group_id join public.draw_entries e on e.id=s.entry_id
          where p_draw in (s.draw_id,g.draw_id,e.draw_id)
            and (s.draw_id is distinct from g.draw_id or s.draw_id is distinct from e.draw_id
              or s.group_id is distinct from e.group_id)
      ) or exists (
          select from public.draw_entries e where e.draw_id=p_draw and e.group_id is not null
            and not exists (select from public.draw_groups g where g.id=e.group_id and g.draw_id=p_draw)
      ) then
          raise exception 'A group standing or entry belongs to another draw' using errcode='42501';
      end if;
      insert into public.draw_standings(draw_id,group_id,entry_id,played,won,lost,sets_for,sets_against,
          games_for,games_against,standings_points,position,requires_manual_resolution,updated_at)
      with results as (
          select m.id,m.group_id,m.entry_one_id,m.entry_two_id,m.winner_entry_id,
              case when m.status='walkover' then 0 when scores.sets=0 then coalesce(m.result_summary[1],0) else scores.one_wins end one_wins,
              case when m.status='walkover' then 0 when scores.sets=0 then coalesce(m.result_summary[2],0) else scores.two_wins end two_wins,
              coalesce(scores.one_games,0) one_games,coalesce(scores.two_games,0) two_games
          from public.draw_matches m
          join public.draws d on d.id=m.draw_id
          cross join lateral (
              select count(*) sets,
                  count(*) filter (where finished.set_finished and s.entry_one_games>s.entry_two_games)::integer one_wins,
                  count(*) filter (where finished.set_finished and s.entry_one_games<s.entry_two_games)::integer two_wins,
                  sum(s.entry_one_games) one_games,sum(s.entry_two_games) two_games
              from public.draw_match_sets s
              cross join lateral (
                  select greatest(s.entry_one_games,s.entry_two_games) hi,least(s.entry_one_games,s.entry_two_games) lo
              ) games
              cross join lateral (
                  select m.status<>'retired' or case
                      when s.is_match_tiebreak or (
                          coalesce((d.scoring_rules->>'match_tiebreak')::boolean,false)
                          and s.set_number=2*coalesce((d.scoring_rules->>'sets_to_win')::integer,2)-1
                      ) then (games.hi=10 and games.lo<=8) or (games.hi>10 and games.hi-games.lo=2)
                      else (games.hi=6 and games.lo<=4) or (games.hi=7 and games.lo in (5,6))
                  end set_finished
              ) finished
              where s.match_id=m.id
          ) scores
          where m.draw_id=p_draw and m.status in ('completed','walkover','retired')
            and m.group_id is not null and m.entry_one_id is not null and m.entry_two_id is not null
      ), totals as (
          select e.id,e.group_id,e.seed_number,
              count(m.id)::integer played,count(m.id) filter (where m.winner_entry_id=e.id)::integer won,
              coalesce(sum(case when e.id=m.entry_one_id then m.one_wins else m.two_wins end),0)::integer sf,
              coalesce(sum(case when e.id=m.entry_one_id then m.two_wins else m.one_wins end),0)::integer sa,
              coalesce(sum(case when e.id=m.entry_one_id then m.one_games else m.two_games end),0)::integer gf,
              coalesce(sum(case when e.id=m.entry_one_id then m.two_games else m.one_games end),0)::integer ga
          from public.draw_entries e
          left join results m on m.group_id=e.group_id and e.id in (m.entry_one_id,m.entry_two_id)
          where e.draw_id=p_draw and e.group_id is not null
          group by e.id,e.group_id,e.seed_number
      ), with_head_to_head as (
          select t.*,case when (select count(*) from totals o where o.group_id=t.group_id and o.won=t.won)=2
              then coalesce((
                  select case when m.winner_entry_id=t.id then 1 else -1 end
                  from public.draw_matches m join totals o on o.group_id=t.group_id and o.won=t.won and o.id<>t.id
                  where m.draw_id=p_draw and m.group_id=t.group_id and m.winner_entry_id is not null
                    and t.id in (m.entry_one_id,m.entry_two_id) and o.id in (m.entry_one_id,m.entry_two_id)
                  limit 1
              ),0) else 0 end h2h
          from totals t
      ), ranked as (
          select *,row_number() over (partition by group_id order by won desc,h2h desc,sf-sa desc,gf-ga desc,gf desc,seed_number nulls last,id) pos,
              count(*) over (partition by group_id,won,h2h,sf-sa,gf-ga,gf)>1 tied
          from with_head_to_head
      )
      select p_draw,group_id,id,played,won,played-won,sf,sa,gf,ga,won*2,pos,tied,clock_timestamp() from ranked
      on conflict(group_id,entry_id) do update set played=excluded.played,won=excluded.won,lost=excluded.lost,
          sets_for=excluded.sets_for,sets_against=excluded.sets_against,games_for=excluded.games_for,games_against=excluded.games_against,
          standings_points=excluded.standings_points,position=excluded.position,requires_manual_resolution=excluded.requires_manual_resolution,
          updated_at=excluded.updated_at;
  end;
  $$;

  -- Protect the linked Silver and Bronze entrants for every native score caller.
  -- The score writer and the reviewed plate generator both lock the source draw.
  create function private.tm_store_reviewed_match_score(p_draw public.draws,p_match public.draw_matches,p_result jsonb)
  returns void language plpgsql set search_path = '' as $$
  DECLARE
   m public.draw_matches:=p_match; d public.draws:=p_draw; s jsonb; n integer:=0; a integer; b integer;
   hi integer; lo integer; tb_a integer; tb_b integer; duration integer;
   wins integer[]:=ARRAY[0,0]; summary smallint[]; winner uuid; loser uuid;
   kind text:=p_result->>'kind'; target integer; complete boolean; match_tb boolean; correction boolean; winner_changed boolean;
  BEGIN
   correction:=m.status IN ('completed','walkover','retired');
   IF m.draw_id IS DISTINCT FROM d.id OR m.status NOT IN ('pending','scheduled','in_progress','completed','walkover','retired')
     OR (d.status='completed' AND NOT correction) THEN
    RAISE EXCEPTION 'Match changed or is locked. Reload the draw.';
   END IF;
   IF jsonb_typeof(p_result) IS DISTINCT FROM 'object' OR kind IS NULL
     OR kind NOT IN ('live','played','walkover','withdrawal','retirement')
     OR p_result - array['kind','winner','sets','summary','reason'] <> '{}'::jsonb
     OR (kind='live' AND p_result->>'winner' IS NOT NULL) THEN
    RAISE EXCEPTION 'Review the intended match score and outcome' USING ERRCODE='22023';
   END IF;
   IF NOT EXISTS (
     SELECT FROM public.draw_entries one CROSS JOIN public.draw_entries two
     WHERE one.id=m.entry_one_id AND two.id=m.entry_two_id AND one.id<>two.id
      AND one.draw_id=d.id AND two.draw_id=d.id AND (
        (d.draw_kind='main' AND d.format IN ('group_only','group_knockout') AND m.stage='group'
         AND one.group_id=m.group_id AND two.group_id=m.group_id AND EXISTS (
           SELECT FROM public.draw_groups g WHERE g.id=m.group_id AND g.draw_id=d.id))
        OR (d.format IN ('knockout','group_knockout') AND m.group_id IS NULL
         AND ((d.draw_kind='main' AND m.stage IN ('knockout','placement'))
          OR (d.draw_kind IN ('silver','bronze') AND d.format='knockout' AND m.stage='knockout')))
      )
   ) THEN RAISE EXCEPTION 'Choose a reviewed fixed-pair match in this draw' USING ERRCODE='42501'; END IF;
   PERFORM private.tm_check_result_routes(d.id);
   IF EXISTS (SELECT 1 FROM public.draw_matches f WHERE f.draw_id=d.id AND (f.winner_to_match_id=m.id OR f.loser_to_match_id=m.id) AND f.status NOT IN ('completed','walkover','retired','cancelled')) THEN RAISE EXCEPTION 'An earlier match is still unresolved'; END IF;
   IF correction THEN
    IF kind='live' THEN RAISE EXCEPTION 'A recorded result cannot become a live score'; END IF;
    IF length(trim(COALESCE(p_result->>'reason','')))=0 THEN RAISE EXCEPTION 'Enter a correction reason'; END IF;
    IF m.stage='group' AND EXISTS(SELECT 1 FROM public.draw_matches WHERE draw_id=d.id AND stage='knockout') THEN RAISE EXCEPTION 'The elimination draw uses these group standings. Reopen qualification before correcting this result.'; END IF;
    IF d.status='completed' AND kind IS DISTINCT FROM
      coalesce(m.result_type,case m.status when 'completed' then 'played' when 'retired' then 'retirement' else m.status end) THEN
     RAISE EXCEPTION 'The draw is complete. Review the recorded outcome before changing its result type.';
    END IF;
   END IF;
   target:=COALESCE((d.scoring_rules->>'sets_to_win')::integer,2);
   IF target NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'Unsupported match format'; END IF;
   IF jsonb_typeof(p_result->'sets') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Supply the set scores'; END IF;
   IF jsonb_array_length(p_result->'sets')>target*2-1 THEN RAISE EXCEPTION 'Too many sets'; END IF;
   IF kind IN ('walkover','withdrawal') AND jsonb_array_length(p_result->'sets')<>0 THEN RAISE EXCEPTION 'An unplayed match cannot have set scores'; END IF;
   FOR s IN SELECT value FROM jsonb_array_elements(p_result->'sets') LOOP
    IF greatest(wins[1],wins[2])>=target THEN RAISE EXCEPTION 'Remove sets after the match was won'; END IF;
    n:=n+1;
    IF jsonb_typeof(s->'games') IS DISTINCT FROM 'array' OR jsonb_array_length(s->'games')<>2 THEN RAISE EXCEPTION 'Enter both game scores'; END IF;
    a:=(s->'games'->>0)::integer; b:=(s->'games'->>1)::integer;
    IF a IS NULL OR b IS NULL OR a NOT BETWEEN 0 AND 32767 OR b NOT BETWEEN 0 AND 32767 OR (s->'games'->>0)::numeric<>a OR (s->'games'->>1)::numeric<>b THEN RAISE EXCEPTION 'Enter whole non-negative game scores'; END IF;
    hi:=greatest(a,b); lo:=least(a,b);
    match_tb:=COALESCE((d.scoring_rules->>'match_tiebreak')::boolean,false) AND n=target*2-1;
    complete:=CASE WHEN match_tb THEN (hi=10 AND lo<=8) OR (hi>10 AND hi-lo=2) ELSE (hi=6 AND lo<=4) OR (hi=7 AND lo IN (5,6)) END;
    IF NOT complete AND NOT (kind IN ('live','retirement') AND n=jsonb_array_length(p_result->'sets') AND CASE WHEN match_tb THEN hi<10 OR hi-lo<2 ELSE hi<=6 END) THEN RAISE EXCEPTION 'Enter a valid set score'; END IF;
    IF complete THEN IF a>b THEN wins[1]:=wins[1]+1; ELSE wins[2]:=wins[2]+1; END IF; END IF;
    IF s->'tiebreak' IS NOT NULL AND s->'tiebreak'<>'null'::jsonb THEN
     tb_a:=(s->'tiebreak'->>0)::integer; tb_b:=(s->'tiebreak'->>1)::integer;
     IF jsonb_array_length(s->'tiebreak')<>2 OR tb_a IS NULL OR tb_b IS NULL OR tb_a NOT BETWEEN 0 AND 32767 OR tb_b NOT BETWEEN 0 AND 32767 OR (s->'tiebreak'->>0)::numeric<>tb_a OR (s->'tiebreak'->>1)::numeric<>tb_b OR match_tb OR hi<>7 OR lo<>6 OR (a>b)<>(tb_a>tb_b) OR NOT ((greatest(tb_a,tb_b)=7 AND least(tb_a,tb_b)<=5) OR (greatest(tb_a,tb_b)>7 AND abs(tb_a-tb_b)=2)) THEN RAISE EXCEPTION 'Tiebreak does not agree with the game score'; END IF;
    END IF;
    IF s->>'duration' IS NOT NULL THEN
     duration:=(s->>'duration')::integer;
     IF duration NOT BETWEEN 0 AND 32767 OR (s->>'duration')::numeric<>duration THEN RAISE EXCEPTION 'Enter whole non-negative minutes'; END IF;
    END IF;
   END LOOP;
   IF n>0 THEN summary:=wins::smallint[];
   ELSIF p_result->'summary' IS NOT NULL AND p_result->'summary'<>'null'::jsonb THEN
    IF jsonb_typeof(p_result->'summary') IS DISTINCT FROM 'array' OR jsonb_array_length(p_result->'summary')<>2 THEN RAISE EXCEPTION 'Enter both set totals'; END IF;
    a:=(p_result->'summary'->>0)::integer; b:=(p_result->'summary'->>1)::integer;
    IF a IS NULL OR b IS NULL OR a<0 OR b<0 OR a>target OR b>target OR (p_result->'summary'->>0)::numeric<>a OR (p_result->'summary'->>1)::numeric<>b THEN RAISE EXCEPTION 'Enter valid set totals'; END IF;
    summary:=ARRAY[a,b]::smallint[];
   ELSIF kind='live' THEN summary:=ARRAY[0,0]::smallint[];
   END IF;
   IF kind='played' THEN
    IF summary IS NULL OR greatest(summary[1],summary[2])<>target OR least(summary[1],summary[2])>=target THEN RAISE EXCEPTION 'The winner must win % sets',target; END IF;
    winner:=CASE WHEN summary[1]>summary[2] THEN m.entry_one_id ELSE m.entry_two_id END;
    IF p_result->>'winner' IS NOT NULL AND (p_result->>'winner')::uuid<>winner THEN RAISE EXCEPTION 'Winner does not agree with the score'; END IF;
   ELSIF kind='live' THEN
    IF greatest(summary[1],summary[2])>=target THEN RAISE EXCEPTION 'The match has been won. Save the final result.'; END IF;
   ELSE
    winner:=(p_result->>'winner')::uuid;
    IF winner IS NULL OR winner NOT IN (m.entry_one_id,m.entry_two_id) THEN RAISE EXCEPTION 'Choose a participating winner'; END IF;
   END IF;
   winner_changed:=correction AND m.winner_entry_id IS DISTINCT FROM winner;
   IF winner_changed THEN
    IF d.status='completed' THEN RAISE EXCEPTION 'The draw is complete. Changing the winner requires reopening placements and reviewing awarded points. Score-only corrections can keep the same winner.'; END IF;
    -- Draw kind is unique per division. Older plate records can omit the parent
    -- metadata or inherit the main draw ID when Current Admin creates Bronze.
    IF m.stage='knockout'
       AND ((d.draw_kind='main' AND d.format IN ('knockout','group_knockout')) OR (d.draw_kind='silver' AND d.format='knockout'))
       AND m.round_number=(SELECT min(opening.round_number) FROM public.draw_matches opening WHERE opening.draw_id=d.id AND opening.stage='knockout')
       AND EXISTS (SELECT 1 FROM public.draws plate WHERE plate.event_id=d.event_id AND plate.division_id=d.division_id
         AND plate.draw_kind=CASE d.draw_kind WHEN 'main' THEN 'silver' ELSE 'bronze' END)
    THEN RAISE EXCEPTION 'The % plate uses this result. Correct the score with the original winner',
      CASE d.draw_kind WHEN 'main' THEN 'Silver' ELSE 'Bronze' END; END IF;
    IF EXISTS (
     WITH RECURSIVE downstream AS (
      SELECT id,winner_to_match_id,loser_to_match_id,status,actual_start,actual_finish
      FROM public.draw_matches WHERE draw_id=d.id AND id IN (m.winner_to_match_id,m.loser_to_match_id)
      UNION
      SELECT child.id,child.winner_to_match_id,child.loser_to_match_id,child.status,child.actual_start,child.actual_finish
      FROM public.draw_matches child JOIN downstream parent ON child.id IN(parent.winner_to_match_id,parent.loser_to_match_id)
      WHERE child.draw_id=d.id
     )
     SELECT FROM downstream WHERE status NOT IN ('pending','scheduled') OR actual_start IS NOT NULL OR actual_finish IS NOT NULL
    ) THEN
     RAISE EXCEPTION 'A dependent match has already started or finished. Reopen its result before changing this winner.';
    END IF;
   END IF;
   loser:=CASE WHEN winner=m.entry_one_id THEN m.entry_two_id WHEN winner=m.entry_two_id THEN m.entry_one_id END;
   DELETE FROM public.draw_match_sets WHERE match_id=m.id;
   INSERT INTO public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games,is_match_tiebreak,entry_one_tiebreak,entry_two_tiebreak,duration_minutes)
   SELECT m.id,ord,(v->'games'->>0)::smallint,(v->'games'->>1)::smallint,COALESCE((d.scoring_rules->>'match_tiebreak')::boolean,false) AND ord=target*2-1,(v->'tiebreak'->>0)::smallint,(v->'tiebreak'->>1)::smallint,(v->>'duration')::smallint FROM jsonb_array_elements(p_result->'sets') WITH ORDINALITY x(v,ord);
   UPDATE public.draw_matches SET result_summary=summary,winner_entry_id=winner,loser_entry_id=loser,
    status=CASE kind WHEN 'live' THEN 'in_progress' WHEN 'walkover' THEN 'walkover' WHEN 'withdrawal' THEN 'walkover' WHEN 'retirement' THEN 'retired' ELSE 'completed' END,
    result_type=CASE WHEN kind='live' THEN NULL ELSE kind END,
    actual_finish=CASE WHEN kind='live' THEN actual_finish ELSE coalesce(actual_finish,clock_timestamp()) END,
    updated_at=clock_timestamp() WHERE id=m.id AND draw_id=d.id;
   IF kind<>'live' AND (NOT correction OR winner_changed) THEN
    UPDATE public.draw_matches SET entry_one_id=CASE WHEN id=m.winner_to_match_id AND m.winner_to_slot=1 THEN winner WHEN id=m.loser_to_match_id AND m.loser_to_slot=1 THEN loser ELSE entry_one_id END,entry_two_id=CASE WHEN id=m.winner_to_match_id AND m.winner_to_slot=2 THEN winner WHEN id=m.loser_to_match_id AND m.loser_to_slot=2 THEN loser ELSE entry_two_id END,updated_at=clock_timestamp() WHERE draw_id=d.id AND id IN (m.winner_to_match_id,m.loser_to_match_id);
    PERFORM public.tm_resolve_routes(d.id);
   END IF;
   IF kind<>'live' AND m.stage='group' THEN PERFORM public.tm_refresh_standings(d.id); END IF;
   INSERT INTO public.draw_match_audit(match_id,action,before_state,after_state,actor_email)
   VALUES(m.id,CASE WHEN correction THEN 'score_corrected' WHEN kind='live' THEN 'status_changed' ELSE 'score_recorded' END,
    to_jsonb(m),
    p_result || CASE WHEN kind<>'live' AND summary IS NOT NULL AND jsonb_array_length(p_result->'sets')=0
      THEN '{"_fourm_reviewed_summary":true}'::jsonb ELSE '{}'::jsonb END,
    auth.email());
  END;
  $$;

  create function private.tm_valid_rotation_score(p_score jsonb,p_points integer,p_allow_strings boolean default false)
  returns boolean language plpgsql immutable set search_path = ''
  as $$
  declare
      val jsonb;
      points numeric;
      sum_points numeric:=0;
  begin
      if p_points is null or p_points<1 or jsonb_typeof(p_score) is distinct from 'array' then return false; end if;
      if jsonb_array_length(p_score)<>2 then return false; end if;
      for val in select value from jsonb_array_elements(p_score) loop
          if jsonb_typeof(val)='number' or (p_allow_strings and jsonb_typeof(val)='string' and (val#>>'{}') ~ '^[0-9]+([.]0+)?$') then
              points:=(val#>>'{}')::numeric;
              if points<0 or points>p_points or points<>trunc(points) then return false; end if;
              sum_points:=sum_points+points;
          else return false;
          end if;
      end loop;
      return sum_points=p_points;
  end;
  $$;

  create function private.tm_store_rotation_score(p_draw uuid,p_match uuid,p_score jsonb)
  returns void language plpgsql set search_path = ''
  as $$
  declare
      total integer;
      fixture_key text;
      rotation jsonb;
      score jsonb;
  begin
      select d.scoring_rules->'americano',m.americano_fixture_key into rotation,fixture_key
      from public.draws d join public.draw_matches m on m.draw_id=d.id
      where d.id=p_draw and d.format='americano' and m.id=p_match;
      total:=(rotation->>'points')::integer;
      if not private.tm_valid_rotation_score(p_score,total,true) then
          raise exception 'Both scores must add up to %',total;
      end if;
      if jsonb_typeof(rotation->'fixtures') is distinct from 'array'
          or (select count(*) from jsonb_array_elements(rotation->'fixtures') f where f->>'id'=fixture_key)<>1 then
          raise exception 'Unknown rotation match';
      end if;
      score:=jsonb_build_array((p_score->>0)::numeric::integer,(p_score->>1)::numeric::integer);
      update public.draws d set scoring_rules=jsonb_set(d.scoring_rules,'{americano,fixtures}',(
          select jsonb_agg(case when f->>'id'=fixture_key then jsonb_set(f,'{score}',score) else f end order by ord)
          from jsonb_array_elements(rotation->'fixtures') with ordinality x(f,ord)
      )),updated_at=clock_timestamp() where d.id=p_draw;
      update public.draw_matches m set status='completed',result_type='played',actual_finish=now(),updated_at=clock_timestamp()
      where m.id=p_match and m.draw_id=p_draw;
  end;
  $$;

  -- Leave the previous digest intact for untouched results. The server adds
  -- an audit marker when a reviewed summary-only score is written, so that
  -- match's persisted score contributes to every subsequent finalisation.
  create or replace function public.tm_result_fingerprint(p_division uuid) returns text
  language sql stable security definer set search_path = '' as $fingerprint$
    with history as (
      select jsonb_build_array(
        (select jsonb_agg(jsonb_build_array(m.id,m.status,m.winner_entry_id,m.loser_entry_id) order by m.id)
          from public.draw_matches m join public.draws d on d.id=m.draw_id where d.division_id=p_division),
        (select jsonb_agg(to_jsonb(s) order by s.id)
          from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
          join public.draws d on d.id=m.draw_id where d.division_id=p_division),
        (select jsonb_agg(d.scoring_rules->'americano' order by d.id)
          from public.draws d where d.division_id=p_division)
      ) evidence
    ), summaries as (
      select jsonb_agg(jsonb_build_array(m.id,m.result_summary) order by m.id) evidence
      from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.division_id=p_division and m.result_summary is not null
        and m.status in ('completed','walkover','retired')
        and not exists (select from public.draw_match_sets s where s.match_id=m.id)
        and exists (select from public.draw_match_audit a where a.match_id=m.id
          and a.action in ('score_recorded','score_corrected')
          and a.after_state @> '{"_fourm_reviewed_summary":true}'::jsonb)
    )
    select md5((case when summaries.evidence is null then history.evidence
      else history.evidence || jsonb_build_array(summaries.evidence) end)::text)
    from history cross join summaries
  $fingerprint$;

  -- Start is shared by the historical Tournament Manager action and the
  -- organisation lifecycle. Native draws may also have legacy court bookings.
  create function private.tm_start_reviewed_match(
    p_event bigint,p_draw public.draws,p_match public.draw_matches,p_require_timetable boolean
  ) returns void language plpgsql set search_path = '' as $definition$
  begin
    if p_match.draw_id is distinct from p_draw.id or p_match.status not in ('pending','scheduled')
      or (p_draw.format<>'americano' and not exists (
        select from public.draw_entries one cross join public.draw_entries two
        where one.id=p_match.entry_one_id and two.id=p_match.entry_two_id and one.id<>two.id
          and one.draw_id=p_draw.id and two.draw_id=p_draw.id
      ))
      or (p_draw.format='americano' and p_match.americano_fixture_key is null) then
      raise exception 'This match cannot start';
    end if;
    if p_require_timetable and not exists (
      select from public.tournament_schedules where event_id=p_event and published_revision is not null
    ) then
      raise exception 'Publish the tournament schedule before starting play';
    end if;
    perform private.tm_check_result_routes(p_draw.id);
    if exists (
      select from public.draw_matches feeder where feeder.draw_id=p_draw.id
        and p_match.id in (feeder.winner_to_match_id,feeder.loser_to_match_id)
        and feeder.status not in ('completed','walkover','retired','cancelled')
    ) then
      raise exception 'An earlier match is still unresolved';
    end if;
    if exists (
      select from public.draw_matches other join public.draws d on d.id=other.draw_id
      where d.event_id=p_event and other.id<>p_match.id and other.status='in_progress'
        and (other.court_name=p_match.court_name
          or public.tm_match_players(other.id) && public.tm_match_players(p_match.id))
    ) then
      raise exception 'A court or player is already in a live match';
    end if;
    update public.draw_matches set status='in_progress',actual_start=coalesce(actual_start,clock_timestamp()),
      updated_at=clock_timestamp() where id=p_match.id and draw_id=p_draw.id;
    insert into public.draw_match_audit(match_id,action,before_state,after_state,actor_email)
    values(p_match.id,'status_changed',to_jsonb(p_match),'{"kind":"live"}',auth.email());
    perform public.tm_log(p_event,'match.started',jsonb_build_object('draw_id',p_draw.id,'match_id',p_match.id));
  end;
  $definition$;

  -- Exact delegated scoring contracts from 20261207080309. The proof for the
  -- final score includes the outcome. Live scores never carry a winner.
  create function private.tm_write_reviewed_fixed_pair_score(
    p_event bigint,p_draw uuid,p_match uuid,p_expected_draw timestamptz,p_expected_match timestamptz,
    p_result jsonb,p_live boolean
  ) returns jsonb language plpgsql set search_path = '' as $definition$
  declare
    reviewed_draw public.draws;
    reviewed_match public.draw_matches;
    saved public.draw_matches;
    kind text:=p_result->>'kind';
    capability text;
  begin
    if p_live then
      perform public.tm_require(p_event,'results');
      if kind is distinct from 'live' or p_result->>'winner' is not null or p_result ? 'reason' then
        raise exception 'Review a live score without a final winner' using errcode='22023';
      end if;
    else
      if not (public.tm_capabilities(p_event) && array['results','corrections']) then
        raise exception 'Results or corrections access is required for this tournament' using errcode='42501';
      end if;
      if kind is null or kind not in ('played','walkover','withdrawal','retirement') or p_result->>'winner' is null then
        raise exception 'Review the match outcome and winner before saving' using errcode='22023';
      end if;
    end if;

    perform private.tm_require_match_event(p_event,null::uuid,p_live);
    reviewed_draw:=private.tm_lock_reviewed_draw(p_event,p_draw,p_expected_draw,not p_live);
    reviewed_match:=private.tm_lock_reviewed_match(reviewed_draw.id,p_match,p_expected_match);
    if p_live and (reviewed_match.status<>'in_progress' or reviewed_match.result_type is not null
      or reviewed_match.winner_entry_id is not null or reviewed_match.loser_entry_id is not null) then
      raise exception 'The live match changed. Refresh and review the score again' using errcode='40001';
    end if;
    capability:=case when reviewed_match.status in ('completed','walkover','retired')
      then 'corrections' else 'results' end;
    perform private.tm_require_match_capability(p_event,capability);
    perform private.tm_store_reviewed_match_score(reviewed_draw,reviewed_match,p_result);
    select * into strict saved from public.draw_matches m where m.id=reviewed_match.id and m.draw_id=reviewed_draw.id;
    perform public.tm_log(p_event,case when p_live then 'match.live_score'
      when capability='corrections' then 'result.corrected' else 'result.recorded' end,
      jsonb_build_object('draw_id',reviewed_draw.id,'match_id',saved.id,'reason',p_result->>'reason'));
    return jsonb_build_object('eventId',p_event::text,'drawId',reviewed_draw.id,'matchId',saved.id,
      'status',saved.status,'updatedAt',saved.updated_at)
      || case when p_live then '{}'::jsonb else jsonb_build_object('winnerEntryId',saved.winner_entry_id) end;
  end;
  $definition$;

  create function public.tm_record_live_score(
    p_event bigint,p_draw uuid,p_match uuid,p_expected_draw timestamptz,p_expected_match timestamptz,p_result jsonb
  ) returns jsonb language sql security definer set search_path = '' as $definition$
    select private.tm_write_reviewed_fixed_pair_score(p_event,p_draw,p_match,p_expected_draw,p_expected_match,p_result,true);
  $definition$;

  create function public.tm_record_reviewed_result(
    p_event bigint,p_draw uuid,p_match uuid,p_expected_draw timestamptz,p_expected_match timestamptz,p_result jsonb
  ) returns jsonb language sql security definer set search_path = '' as $definition$
    select private.tm_write_reviewed_fixed_pair_score(p_event,p_draw,p_match,p_expected_draw,p_expected_match,p_result,false);
  $definition$;

  -- Established client path for Start, and for installed clients which send
  -- positional set arrays or Americano rally points. It retains a void receipt.
  create function public.tm_record_result(p_event bigint,p_match uuid,p_expected timestamptz,p_result jsonb)
  returns void language plpgsql security definer set search_path = '' as $definition$
  declare
    reviewed_draw public.draws;
    reviewed_match public.draw_matches;
    kind text:=p_result->>'kind';
    capability text;
    sets jsonb;
  begin
    if not (public.tm_capabilities(p_event) && array['results','corrections']) then
      raise exception 'Results or corrections access is required for this tournament' using errcode='42501';
    end if;
    perform private.tm_require_match_event(p_event,null::uuid,kind='live');
    select d.* into reviewed_draw from public.draws d join public.draw_matches m on m.draw_id=d.id
    where m.id=p_match and d.event_id=p_event;
    if not found then
      raise exception 'The reviewed match changed or belongs to another event' using errcode='40001';
    end if;
    reviewed_draw:=private.tm_lock_reviewed_draw(p_event,reviewed_draw.id,reviewed_draw.updated_at,false);
    reviewed_match:=private.tm_lock_reviewed_match(reviewed_draw.id,p_match,p_expected);
    capability:=case when reviewed_match.status in ('completed','walkover','retired')
      then 'corrections' else 'results' end;
    perform private.tm_require_match_capability(p_event,case when kind='live' then 'results' else capability end);

    if kind='live' then
      perform private.tm_start_reviewed_match(p_event,reviewed_draw,reviewed_match,true);
      return;
    end if;
    if reviewed_match.status not in ('pending','scheduled','in_progress','completed','walkover','retired') then
      raise exception 'This match is not ready for a result';
    end if;
    if capability='corrections' and length(btrim(coalesce(p_result->>'reason','')))=0 then
      raise exception 'Enter a correction reason';
    end if;
    if reviewed_draw.format='americano' then
      if kind is distinct from 'played' then raise exception 'Americano requires the rally-point result'; end if;
      perform private.tm_store_rotation_score(reviewed_draw.id,reviewed_match.id,p_result->'score');
      insert into public.draw_match_audit(match_id,action,before_state,after_state,actor_email)
      values(reviewed_match.id,case when capability='corrections' then 'score_corrected' else 'score_recorded' end,
        to_jsonb(reviewed_match),p_result,auth.email());
    else
      sets:=p_result->'sets';
      if kind in ('walkover','withdrawal') and sets is null then sets:='[]'; end if;
      if jsonb_typeof(sets)='array' then
        select coalesce(jsonb_agg(case when jsonb_typeof(s.value)='array'
          then jsonb_build_object('games',s.value) else s.value end order by s.ordinal),'[]')
        into sets from jsonb_array_elements(sets) with ordinality s(value,ordinal);
      end if;
      perform private.tm_store_reviewed_match_score(reviewed_draw,reviewed_match,
        p_result || jsonb_build_object('sets',sets));
    end if;
    perform public.tm_log(p_event,case when capability='corrections' then 'result.corrected' else 'result.recorded' end,
      jsonb_build_object('draw_id',reviewed_draw.id,'match_id',reviewed_match.id,'reason',p_result->>'reason'));
  end;
  $definition$;

  -- Native main and plate review receipts from 20261120121030 and 20261120120930.
  -- Keep the original direct native invoker and its grants outside this release.
  create function private.tm_write_native_reviewed_score(
    p_host uuid,p_event bigint,p_draw uuid,p_expected_draw timestamptz,p_match uuid,p_expected_match timestamptz,
    p_result jsonb,p_plate boolean
  ) returns jsonb language plpgsql set search_path = '' as $definition$
  declare
    reviewed_draw public.draws;
    reviewed_match public.draw_matches;
    saved public.draw_matches;
    kind text:=p_result->>'kind';
  begin
    if p_host is null and (private.permission_actor_active() is distinct from true
      or not coalesce(public.is_super_admin(),false) or not coalesce(public.can_manage_native_draw(p_event),false)) then
      raise exception 'An active platform administrator is required' using errcode='42501';
    end if;
    perform private.tm_require_match_event(p_event,p_host,p_host is not null or kind='live');
    reviewed_draw:=private.tm_lock_reviewed_draw(p_event,p_draw,p_expected_draw,true);
    if (not p_plate and reviewed_draw.draw_kind<>'main')
      or (p_plate and (reviewed_draw.draw_kind not in ('silver','bronze') or reviewed_draw.format<>'knockout'
        or not exists (
          select from public.draws d where d.event_id=p_event and d.division_id=reviewed_draw.division_id
            and d.draw_kind=case reviewed_draw.draw_kind when 'silver' then 'main' else 'silver' end
        ))) then
      raise exception 'Choose the reviewed main draw or linked plate in this event' using errcode='42501';
    end if;
    reviewed_match:=private.tm_lock_reviewed_match(reviewed_draw.id,p_match,p_expected_match);
    if kind='live' and reviewed_draw.status<>'completed' and reviewed_match.status in ('pending','scheduled') then
      perform private.tm_start_reviewed_match(p_event,reviewed_draw,reviewed_match,false);
      select * into strict reviewed_match from public.draw_matches where id=p_match and draw_id=p_draw;
    end if;
    perform private.tm_store_reviewed_match_score(reviewed_draw,reviewed_match,p_result);
    select * into strict saved from public.draw_matches where id=p_match and draw_id=p_draw;
    return jsonb_build_object('organisation_id',p_host,'event_id',p_event,'draw_id',reviewed_draw.id,
      'match_id',saved.id,'status',saved.status,'winner_entry_id',saved.winner_entry_id,'updated_at',saved.updated_at);
  end;
  $definition$;

  create function public.native_record_reviewed_main_result(
    p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
    p_match_id uuid,p_expected_match timestamptz,p_result jsonb
  ) returns jsonb language sql security definer set search_path = '' as $definition$
    select private.tm_write_native_reviewed_score(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,
      p_match_id,p_expected_match,p_result,false);
  $definition$;

  create function public.native_record_reviewed_plate_result(
    p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
    p_match_id uuid,p_expected_match timestamptz,p_result jsonb
  ) returns jsonb language sql security definer set search_path = '' as $definition$
    select private.tm_write_native_reviewed_score(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,
      p_match_id,p_expected_match,p_result,true);
  $definition$;

  -- Exact organisation live, feature and draw-completion receipt from 20261120070002.
  create function public.native_manage_organisation_draw(
    p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,p_action text,
    p_match_id uuid default null,p_expected_match timestamptz default null,p_matches jsonb default null
  ) returns jsonb language plpgsql security definer set search_path = '' as $definition$
  declare
    reviewed_draw public.draws;
    reviewed_match public.draw_matches;
    next_status text;
    featured boolean;
  begin
    if p_organisation_id is null or p_action is null or p_action not in ('live','feature','complete') then
      raise exception 'Choose an organisation and an authorised draw action' using errcode='42501';
    end if;
    perform private.tm_require_match_event(p_event_id,p_organisation_id,true);
    reviewed_draw:=private.tm_lock_reviewed_draw(p_event_id,p_draw_id,p_expected_draw,false);
    perform 1 from public.draw_matches m where m.draw_id=reviewed_draw.id order by m.id for update nowait;
    perform private.tm_check_result_routes(reviewed_draw.id);

    if p_action in ('live','feature') then
      reviewed_match:=private.tm_lock_reviewed_match(reviewed_draw.id,p_match_id,p_expected_match);
      if p_action='live' then
        if reviewed_draw.format='americano' or reviewed_match.status not in ('pending','scheduled','in_progress')
          or reviewed_match.result_type is not null or reviewed_match.winner_entry_id is not null
          or not exists (
            select from public.draw_entries one cross join public.draw_entries two
            where one.id=reviewed_match.entry_one_id and two.id=reviewed_match.entry_two_id and one.id<>two.id
              and one.draw_id=reviewed_draw.id and two.draw_id=reviewed_draw.id
          ) then raise exception 'This match cannot change live status'; end if;
        if reviewed_match.status='in_progress' then
          next_status:=case when reviewed_match.scheduled_start is not null then 'scheduled' else 'pending' end;
          update public.draw_matches set status=next_status,updated_at=clock_timestamp()
          where id=reviewed_match.id and draw_id=reviewed_draw.id;
          perform public.tm_log(p_event_id,'match.live_cleared',
            jsonb_build_object('draw_id',reviewed_draw.id,'match_id',reviewed_match.id));
        else
          perform private.tm_start_reviewed_match(p_event_id,reviewed_draw,reviewed_match,false);
          next_status:='in_progress';
        end if;
      else
        featured:=not coalesce(reviewed_match.is_featured,false);
        if featured and (select count(*) from public.draw_matches where draw_id=reviewed_draw.id and is_featured)>=4 then
          raise exception 'Remove a featured match before adding another';
        end if;
        update public.draw_matches set is_featured=featured,updated_at=clock_timestamp()
        where id=reviewed_match.id and draw_id=reviewed_draw.id;
      end if;
    else
      if reviewed_draw.format='americano' or jsonb_typeof(p_matches) is distinct from 'object' then
        raise exception 'Review every fixed-pair match before completing this draw';
      end if;
      if (select count(*) from jsonb_object_keys(p_matches))
          <> (select count(*) from public.draw_matches where draw_id=reviewed_draw.id)
        or exists (
          select from public.draw_matches m where m.draw_id=reviewed_draw.id and (
            jsonb_typeof(p_matches->m.id::text) is distinct from 'array'
            or (p_matches->m.id::text->>0) is distinct from m.status
            or (p_matches->m.id::text->>1)::timestamptz is distinct from m.updated_at
          )
        ) then
        raise exception 'The reviewed results changed. Refresh and review the draw again' using errcode='40001';
      end if;
      if not exists (
          select from public.draw_matches m join public.draw_entries one on one.id=m.entry_one_id and one.draw_id=m.draw_id
          join public.draw_entries two on two.id=m.entry_two_id and two.draw_id=m.draw_id
          where m.draw_id=reviewed_draw.id and one.id<>two.id
        ) or exists (
          select from public.draw_matches m where m.draw_id=reviewed_draw.id
            and m.status not in ('completed','walkover','retired','cancelled')
        ) or (reviewed_draw.format='group_knockout' and not exists (
          select from public.draw_matches m where m.draw_id=reviewed_draw.id and m.stage='knockout'
        )) then
        raise exception 'Resolve every match, including placement and elimination rounds, first';
      end if;
      if exists (
        select from public.draw_standings s where s.draw_id=reviewed_draw.id and s.requires_manual_resolution
      ) then raise exception 'Resolve tied group standings before completing this draw'; end if;
      next_status:='completed';
      update public.draws set status=next_status,completed_at=clock_timestamp(),updated_at=clock_timestamp()
      where id=reviewed_draw.id and event_id=p_event_id;
      perform public.tm_log(p_event_id,'draw.completed',jsonb_build_object('draw_id',reviewed_draw.id,
        'division_id',reviewed_draw.division_id));
    end if;

    return jsonb_build_object('organisation_id',p_organisation_id,'event_id',p_event_id,'draw_id',p_draw_id,
      'match_id',reviewed_match.id,'action',p_action,'status',next_status,'featured',featured);
  end;
  $definition$;

  -- Scope and evidence checks for the legacy and reviewed finalisation APIs.
  create function private.tm_validate_division_finalisation(p_event bigint,p_division uuid) returns text
  language plpgsql set search_path = '' as $definition$
  declare
    reviewed_draw uuid;
  begin
    perform public.tm_require(p_event,'corrections');
    perform private.tm_require_match_event(p_event,null::uuid,false);
    perform private.tm_require_match_capability(p_event,'corrections');
    perform private.tm_prepare_division(p_event,p_division);
    if not exists (
      select from public.tournament_divisions v where v.id=p_division and v.event_id=p_event and v.is_active is true
    ) then raise exception 'Choose an active division in the reviewed event' using errcode='42501'; end if;
    perform 1 from public.tournament_finalisations f where f.division_id=p_division for update nowait;
    if exists (
      select from public.tournament_finalisations f where f.division_id=p_division and f.event_id is distinct from p_event
    ) then raise exception 'The existing division finalisation belongs to another event' using errcode='42501'; end if;

    perform 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id=p_event and d.division_id=p_division order by m.id for update of m nowait;
    perform 1 from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
    join public.draws d on d.id=m.draw_id
    where d.event_id=p_event and d.division_id=p_division order by s.id for share of s nowait;
    perform 1 from public.draw_standings s join public.draws d on d.id=s.draw_id
    where d.event_id=p_event and d.division_id=p_division for share of s nowait;

    if not exists (
      select from public.draws d where d.event_id=p_event and d.division_id=p_division and d.draw_kind='main'
    ) or exists (
      select from public.draws d where d.event_id=p_event and d.division_id=p_division and (
        d.status not in ('published','in_progress','completed')
        or (d.format='group_knockout' and not exists (
          select from public.draw_matches m where m.draw_id=d.id and m.stage='knockout'
        ))
        or not exists (
          select from public.draw_matches m where m.draw_id=d.id and (
            (d.format='americano' and m.americano_fixture_key is not null)
            or exists (
              select from public.draw_entries one cross join public.draw_entries two
              where one.id=m.entry_one_id and two.id=m.entry_two_id and one.id<>two.id
                and one.draw_id=d.id and two.draw_id=d.id
            )
          )
        )
      )
    ) or exists (
      select from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.event_id=p_event and d.division_id=p_division and m.status not in ('completed','walkover','retired','cancelled')
    ) then raise exception 'Resolve every match, including placement and elimination rounds, first'; end if;
    if exists (
      select from public.draw_standings s join public.draws d on d.id=s.draw_id
      where d.event_id=p_event and d.division_id=p_division and s.requires_manual_resolution
    ) then raise exception 'Resolve tied group standings before finalising'; end if;
    for reviewed_draw in select d.id from public.draws d where d.event_id=p_event and d.division_id=p_division loop
      perform private.tm_check_result_routes(reviewed_draw);
    end loop;
    return public.tm_result_fingerprint(p_division);
  end;
  $definition$;

  create function private.tm_write_division_finalisation(p_event bigint,p_division uuid,p_expected text) returns text
  language plpgsql set search_path = '' as $definition$
  declare
    reviewed text:=private.tm_validate_division_finalisation(p_event,p_division);
  begin
    if p_expected is not null and p_expected is distinct from reviewed then
      raise exception 'The reviewed division results changed. Review them again before finalising' using errcode='40001';
    end if;
    if exists (
      select from public.tournament_finalisations f
      where f.division_id=p_division and f.event_id=p_event and f.fingerprint=reviewed
    ) and not exists (
      select from public.draws d where d.event_id=p_event and d.division_id=p_division
        and (d.status<>'completed' or d.completed_at is null)
    ) then return reviewed; end if;

    update public.draws set status='completed',completed_at=coalesce(completed_at,clock_timestamp()),updated_at=clock_timestamp()
    where event_id=p_event and division_id=p_division and (status<>'completed' or completed_at is null);
    insert into public.tournament_finalisations(division_id,event_id,fingerprint,finalised_by)
    values(p_division,p_event,reviewed,auth.uid())
    on conflict(division_id) do update set fingerprint=excluded.fingerprint,finalised_by=excluded.finalised_by,
      finalised_at=clock_timestamp()
      where tournament_finalisations.event_id=excluded.event_id;
    if not found then raise exception 'The division finalisation changed' using errcode='40001'; end if;
    perform public.tm_log(p_event,'division.finalised',jsonb_build_object('division_id',p_division,'fingerprint',reviewed));
    return reviewed;
  end;
  $definition$;

  create function public.tm_finalise(p_event bigint,p_division uuid) returns void
  language plpgsql security definer set search_path = '' as $definition$
  begin
    perform private.tm_write_division_finalisation(p_event,p_division,null);
  end;
  $definition$;

  create function public.tm_review_division_finalisation(p_event bigint,p_division uuid) returns jsonb
  language sql security definer set search_path = '' as $definition$
    select jsonb_build_object('eventId',p_event::text,'divisionId',p_division,
      'fingerprint',private.tm_validate_division_finalisation(p_event,p_division));
  $definition$;

  create function public.tm_finalise_reviewed_division(p_event bigint,p_division uuid,p_expected text) returns jsonb
  language plpgsql security definer set search_path = '' as $definition$
  begin
    perform public.tm_require(p_event,'corrections');
    if nullif(btrim(p_expected),'') is null then
      raise exception 'Review the exact division results before finalising' using errcode='22023';
    end if;
    return jsonb_build_object('eventId',p_event::text,'divisionId',p_division,
      'fingerprint',private.tm_write_division_finalisation(p_event,p_division,p_expected));
  end;
  $definition$;

  -- Preserve the stage 03 projection and grants. Signal the exact reviewed
  -- activation of completed score-only corrections to assigned staff.
  create or replace function public.tm_snapshot(p_event bigint) returns jsonb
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
      || case when snapshot->'capabilities' ? 'corrections'
          then jsonb_build_object('canCorrectCompletedResults',true) else '{}'::jsonb end
      from score_visibility;
  $$;

  revoke all on function public.tm_resolve_routes(uuid),public.tm_refresh_standings(uuid),public.tm_result_fingerprint(uuid),
    private.tm_require_match_event(bigint,uuid,boolean),private.tm_require_match_capability(bigint,text),
    private.tm_lock_reviewed_draw(bigint,uuid,timestamptz,boolean),private.tm_lock_reviewed_match(uuid,uuid,timestamptz),
    private.tm_check_result_routes(uuid),private.tm_start_reviewed_match(bigint,public.draws,public.draw_matches,boolean),
    private.tm_store_reviewed_match_score(public.draws,public.draw_matches,jsonb),
    private.tm_write_reviewed_fixed_pair_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb,boolean),
    private.tm_write_native_reviewed_score(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean),
    private.tm_valid_rotation_score(jsonb,integer,boolean),private.tm_store_rotation_score(uuid,uuid,jsonb),
    private.tm_validate_division_finalisation(bigint,uuid),private.tm_write_division_finalisation(bigint,uuid,text)
    from public,anon,authenticated,service_role;

  revoke all on function public.tm_record_result(bigint,uuid,timestamptz,jsonb),
    public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb),
    public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb),
    public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb),
    public.native_record_reviewed_plate_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb),
    public.native_manage_organisation_draw(uuid,bigint,uuid,timestamptz,text,uuid,timestamptz,jsonb),
    public.tm_finalise(bigint,uuid),public.tm_review_division_finalisation(bigint,uuid),
    public.tm_finalise_reviewed_division(bigint,uuid,text)
    from public,anon,authenticated,service_role;
  grant execute on function public.tm_record_result(bigint,uuid,timestamptz,jsonb),
    public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb),
    public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb),
    public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb),
    public.native_record_reviewed_plate_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb),
    public.native_manage_organisation_draw(uuid,bigint,uuid,timestamptz,text,uuid,timestamptz,jsonb),
    public.tm_finalise(bigint,uuid),public.tm_review_division_finalisation(bigint,uuid),
    public.tm_finalise_reviewed_division(bigint,uuid,text)
    to authenticated;

  notify pgrst, 'reload schema';
end;
$match_results$;
