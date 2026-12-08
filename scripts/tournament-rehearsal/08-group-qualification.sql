-- Controlled staging release after reviewed match results. Set
-- fourm.rehearsal_target to 'isolated-staging' in the release transaction.
do $group_qualification$
declare
  mismatch text;
  patch record;
  definition text;
  before_filter text;
begin
  if current_setting('fourm.rehearsal_target', true) is distinct from 'isolated-staging' then
    raise exception 'Group qualification requires an explicit isolated staging target' using errcode = '55000';
  end if;
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role')) <> 3
    or not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or not has_schema_privilege(current_user,'public','CREATE')
    or not has_schema_privilege(current_user,'private','CREATE') then
    raise exception 'Group qualification requires the reviewed Supabase roles and database operator' using errcode = '55000';
  end if;

  select string_agg(v.signature, ', ' order by v.signature) into mismatch
  from (values
    ('private.permission_actor_active()', 'boolean'),
    ('private.tm_require_match_event(bigint,uuid,boolean)', 'void'),
    ('private.tm_require_match_capability(bigint,text)', 'void'),
    ('private.tm_lock_reviewed_draw(bigint,uuid,timestamptz,boolean)', 'public.draws'),
    ('private.tm_check_result_routes(uuid)', 'void'),
    ('private.tm_group_booking_review(bigint,uuid)', 'jsonb'),
    ('private.tm_group_elimination_plan(integer,jsonb,text)', 'jsonb'),
    ('public.tm_match_players(uuid)', 'text[]'),
    ('public.tm_source_fingerprint(bigint)', 'text'),
    ('public.tm_refresh_standings(uuid)', 'void'),
    ('public.tm_resolve_routes(uuid)', 'void'),
    ('public.tm_log(bigint,text,jsonb)', 'void')
  ) v(signature,result_type)
  left join pg_proc p on p.oid = to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.result_type) or p.prokind <> 'f' or p.proretset
    or not has_function_privilege(current_user,p.oid,'EXECUTE');
  if mismatch is not null then
    raise exception 'Missing or incompatible group qualification routines: %', mismatch using errcode = '55000';
  end if;

  if exists (
    select from pg_proc p
    where (p.pronamespace = 'public'::regnamespace and p.proname in ('tm_qualify','tm_qualify_reviewed','tm_host_group_qualification'))
      or (p.pronamespace = 'private'::regnamespace and p.proname in (
        'tm_validate_group_qualification_config','tm_apply_group_qualification','tm_validate_host_elimination',
        'tm_qualification_lot','tm_rank_group_qualifiers','tm_remap_qualification_fixtures','tm_validate_group_placement',
        'tm_validate_materialising_group_bookings','tm_write_ranked_elimination','tm_lock_group_qualification',
        'tm_review_group_inputs','tm_reviewed_group_qualification'
      ))
  ) then
    raise exception 'The group qualification release overlaps installed objects' using errcode = '55000';
  end if;

  -- Preserve other behaviour in the exact Stage 03, 04 and 07 predecessors.
  -- Decline to replace a body or grants from another release lineage.
  if exists (
    select from (values
      ('private.tm_review_snapshot(bigint,uuid)','2e27dc72432526337620d43755a437c3',false,true,'s'),
      ('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)','b807360a35e0ca1bdfc7e404220b1dcf',true,true,'v'),
      ('private.tm_review_confirm(bigint,uuid,text,jsonb,integer,uuid)','78f82c87c6b6c4cbc153cc39ba523fc6',false,true,'v'),
      ('private.tm_validate_host_fixed_draw(uuid,text,integer)','be8852824bf824ba67f6937c09b5c6d2',false,false,'s'),
      ('public.tm_snapshot(bigint)','7e34e539a3b53be8c6ab41da8db53ea2',true,true,'s')
    ) v(signature,body_hash,staff,definer,volatility)
    left join pg_proc p on p.oid = to_regprocedure(v.signature)
    where p.oid is null or md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) is distinct from v.body_hash
      or p.prosecdef is distinct from v.definer or p.provolatile::text is distinct from v.volatility
      or p.proconfig is distinct from array['search_path=""']
      or has_function_privilege('authenticated',p.oid,'EXECUTE') is distinct from v.staff
      or has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('service_role',p.oid,'EXECUTE')
  ) then
    raise exception 'Group qualification requires the exact staff reads and draw preparation predecessors' using errcode = '55000';
  end if;

  create function private.tm_validate_group_qualification_config(p_config jsonb) returns void
  language plpgsql immutable set search_path = '' as $body$
  declare
    qualification jsonb:=p_config->'qualification';
    mode text:=coalesce(qualification->>'mode','fixed');
    rules jsonb:=qualification->'rules';
  begin
    if p_config->>'format' is distinct from 'group_knockout' or qualification is null then return; end if;
    if jsonb_typeof(qualification) is distinct from 'object'
      or mode not in ('fixed','all','best_placed')
      or (mode='best_placed' and coalesce(qualification->>'extras','') !~ '^[1-9][0-9]{0,2}$') then
      raise exception 'Review the saved group qualification settings';
    end if;
    if rules is null then return; end if;
    if jsonb_typeof(rules) is distinct from 'array' then
      raise exception 'Review the ranking criteria for group qualification';
    end if;
    if exists (select 1 from jsonb_array_elements_text(rules) r(rule)
      where r.rule not in ('won','set_difference','game_difference','games_for','draw') or r.rule is null)
      or (select count(distinct rule) from jsonb_array_elements_text(rules) r(rule)) <> jsonb_array_length(rules) then
      raise exception 'Review the ranking criteria for group qualification';
    end if;
  end;
  $body$;

  revoke all on function private.tm_validate_group_qualification_config(jsonb) from public,anon,authenticated,service_role;

  -- Extend the scoped snapshot projections to ordinary knockout reservations
  -- as well as placements while keeping the Stage 07 score visibility marker.
  for patch in select * from (values
    ('private.tm_review_snapshot(bigint,uuid)',
      $old$AND (coalesce(d.scoring_rules->'plate_mode','"none"'::jsonb) NOT IN ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
             OR coalesce(d.scoring_rules->>'playoff_mode','none')<>'none')$old$,
      $new$AND c.cancelled_at IS NULL AND v.cancelled_at IS NULL
         AND NOT EXISTS(SELECT 1 FROM public.draw_matches m WHERE m.draw_id=d.id AND m.stage<>'group')$new$),
    ('public.tm_snapshot(bigint)',
      $old$and (coalesce(d.scoring_rules->'plate_mode','"none"'::jsonb) not in ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
                      or coalesce(d.scoring_rules->>'playoff_mode','none')<>'none')$old$,
      $new$and c.cancelled_at is null and v.cancelled_at is null$new$),
    ('public.tm_snapshot(bigint)',
      $old$snapshot->'capabilities' ? 'draws' and coalesce(public.account_is_active(),false)$old$,
      $new$snapshot->'capabilities' ? 'draws' and private.permission_actor_active()$new$),
    ('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)',
      $old$'match_tiebreak','seeded_team_count','plate_mode','playoff_mode'$old$,
      $new$'match_tiebreak','seeded_team_count','plate_mode','playoff_mode','qualification'$new$),
    ('private.tm_review_confirm(bigint,uuid,text,jsonb,integer,uuid)',
      $old$(cfg->>'format'='group_knockout' AND COALESCE((cfg->>'groups')::integer,0)*COALESCE((cfg->>'advancers')::integer,0)<2) THEN RAISE EXCEPTION 'Check format settings'; END IF;$old$,
      $new$(cfg->>'format'='group_knockout' AND coalesce(cfg->'qualification'->>'mode','fixed')='fixed'
      AND COALESCE((cfg->>'groups')::integer,0)*COALESCE((cfg->>'advancers')::integer,0)<2) THEN RAISE EXCEPTION 'Check format settings'; END IF;
    PERFORM private.tm_validate_group_qualification_config(cfg);$new$),
    ('private.tm_validate_host_fixed_draw(uuid,text,integer)',
      $old$teams.n < 2 or fixtures.n <> teams.n * (teams.n - 1) / 2$old$,
      $new$teams.n < (case when p_format='group_knockout' and exists (
                      select 1 from public.draws d where d.id=p_draw and d.scoring_rules->'qualification'->>'mode'='all'
                  ) then 1 else 2 end) or fixtures.n <> teams.n * (teams.n - 1) / 2$new$)
  ) as changes(signature,old_text,new_text) loop
    select pg_get_functiondef(to_regprocedure(patch.signature)) into definition;
    before_filter:=replace(definition,patch.old_text,'');
    if length(definition)-length(before_filter) is distinct from length(patch.old_text) then
      raise exception 'Cannot safely extend the reviewed definition of %',patch.signature using errcode='55000';
    end if;
    execute replace(definition,patch.old_text,patch.new_text);
  end loop;

  create function private.tm_validate_host_elimination(p_matches jsonb,p_qualifiers uuid[]) returns void
  language plpgsql stable set search_path = ''
  as $$
  declare
      bracket integer:=2;
      round_count integer:=1;
  begin
      if cardinality(p_qualifiers) not between 2 and 512 or jsonb_typeof(p_matches) is distinct from 'array' then
          raise exception 'Select a complete fixed elimination bracket';
      end if;
      while bracket<cardinality(p_qualifiers) loop
          bracket:=bracket*2;
          round_count:=round_count+1;
      end loop;
      if jsonb_array_length(p_matches) <> bracket-1 then raise exception 'The elimination bracket is incomplete'; end if;
      if exists (
          with fixtures as (
              select * from jsonb_to_recordset(p_matches) f(
                  id uuid,key text,stage text,round_number integer,bracket_position integer,entry_one_id uuid,
                  entry_two_id uuid,winner_entry_id uuid,result_type text,winner_to_match_id uuid,winner_to_slot integer,
                  loser_to_match_id uuid,loser_to_slot integer,group_id uuid)
          )
          select 1 from fixtures f
          left join fixtures next on next.round_number=f.round_number+1 and next.bracket_position=(f.bracket_position+1)/2
          left join fixtures first on first.winner_to_match_id=f.id and first.winner_to_slot=1
          left join fixtures second on second.winner_to_match_id=f.id and second.winner_to_slot=2
          where f.id is null or f.stage is distinct from 'knockout' or f.group_id is not null
              or f.round_number is null or f.round_number not between 1 and round_count
              or f.bracket_position is null or f.bracket_position not between 1 and (bracket >> f.round_number)
              or f.key is distinct from 'r'||f.round_number||'-m'||f.bracket_position
              or f.loser_to_match_id is not null or f.loser_to_slot is not null
              or f.winner_to_match_id is distinct from next.id
              or f.winner_to_slot is distinct from case when next.id is not null then (f.bracket_position-1)%2+1 end
              or (f.round_number=1 and (
                  (f.entry_one_id is null and f.entry_two_id is null)
                  or (f.entry_one_id is not null and not f.entry_one_id=any(p_qualifiers))
                  or (f.entry_two_id is not null and not f.entry_two_id=any(p_qualifiers))
                  or f.result_type is distinct from case when (f.entry_one_id is null)<>(f.entry_two_id is null) then 'walkover' end
                  or f.winner_entry_id is distinct from case when f.result_type='walkover' then coalesce(f.entry_one_id,f.entry_two_id) end
              ))
              or (f.round_number>1 and (
                  first.id is null or second.id is null or f.winner_entry_id is not null or f.result_type is not null
                  or f.entry_one_id is distinct from first.winner_entry_id
                  or f.entry_two_id is distinct from second.winner_entry_id
              ))
      ) or exists (
          select 1 from jsonb_to_recordset(p_matches) f(id uuid,key text)
          group by f.id having count(*)>1
      ) or exists (
          select 1 from jsonb_to_recordset(p_matches) f(key text)
          group by f.key having count(*)>1
      ) or (
          select count(entrant.id) <> cardinality(p_qualifiers) or count(distinct entrant.id) <> cardinality(p_qualifiers)
          from jsonb_to_recordset(p_matches) f(round_number integer,entry_one_id uuid,entry_two_id uuid)
          cross join lateral unnest(array[f.entry_one_id,f.entry_two_id]) entrant(id)
          where f.round_number=1
      ) then
          raise exception 'Every qualified team must have one opening slot and every later slot must follow its exact feeder';
      end if;
  end;
  $$;

  -- Follow the native ranked qualifier rules on the locked, reviewed results.
  -- The native lot function seeds its unsigned FNV-1a hash with the draw ID.
  create function private.tm_qualification_lot(p_key text) returns bigint
  language plpgsql immutable strict set search_path = '' as $$
  declare hash bigint:=2166136261; i integer;
  begin
      for i in 1..length(p_key) loop
          hash:=((hash # ascii(substr(p_key,i,1))) * 16777619) % 4294967296;
      end loop;
      return hash;
  end;
  $$;

  create function private.tm_rank_group_qualifiers(
      p_draw uuid,p_mode text,p_places integer,p_extras integer,p_rules jsonb
  ) returns uuid[] language sql stable set search_path = '' as $$
  with matches as (
      select m.id,m.group_id,m.entry_one_id,m.entry_two_id,m.winner_entry_id,
          coalesce(m.result_summary[1],scores.one_wins,0) one_wins,
          coalesce(m.result_summary[2],scores.two_wins,0) two_wins,
          coalesce(scores.one_games,0) one_games,coalesce(scores.two_games,0) two_games
      from public.draw_matches m
      cross join lateral (
          select count(*) filter(where s.entry_one_games>s.entry_two_games)::integer one_wins,
              count(*) filter(where s.entry_two_games>s.entry_one_games)::integer two_wins,
              sum(s.entry_one_games) one_games,sum(s.entry_two_games) two_games
          from public.draw_match_sets s where s.match_id=m.id
      ) scores
      where m.draw_id=p_draw and m.stage='group' and m.status in ('completed','walkover','retired')
          and m.entry_one_id is not null and m.entry_two_id is not null and m.winner_entry_id is not null
  ), sides as (
      select m.group_id,side.* from matches m cross join lateral (values
          (m.entry_one_id,m.entry_two_id,(m.winner_entry_id=m.entry_one_id)::integer,m.one_wins-m.two_wins,m.one_games-m.two_games,m.one_games),
          (m.entry_two_id,m.entry_one_id,(m.winner_entry_id=m.entry_two_id)::integer,m.two_wins-m.one_wins,m.two_games-m.one_games,m.two_games)
      ) side(entry_id,opponent,won,set_difference,game_difference,games_for)
  ), totals as (
      select e.id,e.group_id,coalesce(nullif(e.seed_number,0),9999) seed,
          coalesce(sum(s.won),0) won,coalesce(sum(s.set_difference),0) set_difference,
          coalesce(sum(s.game_difference),0) game_difference,coalesce(sum(s.games_for),0) games_for
      from public.draw_entries e left join sides s on s.entry_id=e.id and s.group_id=e.group_id
      where e.draw_id=p_draw group by e.id
  ), tied as (
      select t.*,count(*) over(partition by t.group_id,t.won) wins_count,
          count(*) over(partition by t.group_id) group_size from totals t
  ), with_head_to_head as (
      select t.*,case when t.wins_count=2 then coalesce(head.won*2-1,0) else 0 end head_to_head
      from tied t left join lateral (
          select sides.won from sides join tied opponent on opponent.id=sides.opponent and opponent.won=t.won
          where sides.entry_id=t.id and sides.group_id=t.group_id and t.wins_count=2
      ) head on true
  ), full_standings as (
      select t.*,row_number() over(partition by group_id order by won desc,head_to_head desc,set_difference desc,
          game_difference desc,games_for desc,seed,id) position from with_head_to_head t
  ), cutoffs as (
      select position,min(group_size) eligible_size from full_standings group by position
  ), adjusted as (
      select t.id,t.position,coalesce(scores.won,0) won,coalesce(scores.set_difference,0) set_difference,
          coalesce(scores.game_difference,0) game_difference,coalesce(scores.games_for,0) games_for,
          private.tm_qualification_lot(p_draw::text||':'||t.id::text) lot
      from full_standings t join cutoffs c on c.position=t.position
      cross join lateral (
          select sum(s.won) won,sum(s.set_difference) set_difference,sum(s.game_difference) game_difference,sum(s.games_for) games_for
          from sides s join full_standings o on o.id=s.opponent and o.position<=c.eligible_size
          where s.entry_id=t.id and s.group_id=t.group_id
      ) scores
      where p_mode='all' or t.position<=p_places+1
  ), comparison_rules as (
      select metric,min(priority) priority from jsonb_array_elements_text(
          case when jsonb_typeof(p_rules)='array' then p_rules else '["won","set_difference","game_difference","games_for"]'::jsonb end
      ) with ordinality rule(metric,priority)
      where metric in ('won','set_difference','game_difference','games_for')
      group by metric
      union all select 'draw',9223372036854775807::bigint
  ), ranked as (
      select a.id,a.position,row_number() over(partition by a.position order by metric.sort_key,a.id) rank_across_groups
      from adjusted a cross join lateral (
          select array_agg(case metric when 'won' then -a.won when 'set_difference' then -a.set_difference
              when 'game_difference' then -a.game_difference when 'games_for' then -a.games_for when 'draw' then a.lot end
              order by priority) sort_key from comparison_rules
      ) metric
  )
  select array_agg(id order by position,rank_across_groups) from ranked
  where p_mode='all' or position<=p_places or (position=p_places+1 and rank_across_groups<=p_extras)
  $$;

  -- Replace complete JSON string values, so r1-m1 cannot overwrite r1-m10,
  -- dependencies can be remapped, and unrelated fields and matches stay intact.
  create function private.tm_remap_qualification_fixtures(p_value jsonb,p_mapping jsonb) returns jsonb
  language plpgsql immutable strict set search_path = '' as $$
  begin
      case jsonb_typeof(p_value)
          when 'array' then return (select coalesce(jsonb_agg(private.tm_remap_qualification_fixtures(item,p_mapping) order by ord),'[]'::jsonb)
              from jsonb_array_elements(p_value) with ordinality a(item,ord));
          when 'object' then return (select coalesce(jsonb_object_agg(key,private.tm_remap_qualification_fixtures(value,p_mapping)),'{}'::jsonb)
              from jsonb_each(p_value));
          when 'string' then return coalesce(p_mapping->(p_value#>>'{}'),p_value);
          else return p_value;
      end case;
  end;
  $$;

  create function private.tm_validate_group_placement(p_matches jsonb,p_qualifiers uuid[],p_plan jsonb)
  returns void language plpgsql immutable set search_path = '' as $$
  begin
      if jsonb_typeof(p_matches) is distinct from 'array' then
          raise exception 'Review the complete placement bracket before continuing';
      end if;
      if jsonb_array_length(p_matches)<>(select count(*) from jsonb_object_keys(p_plan))
          or exists (
              with rows as (
                  select * from jsonb_to_recordset(p_matches) m(
                      id uuid,key text,stage text,round_number integer,bracket_position integer,round_code text,round_label text,
                      group_id uuid,entry_one_id uuid,entry_two_id uuid,winner_entry_id uuid,result_type text,
                      winner_to_match_id uuid,winner_to_slot integer,loser_to_match_id uuid,loser_to_slot integer)
              )
              select 1 from rows m
              left join rows winner on winner.key=p_plan->m.key->>'winner_target'
              left join rows loser on loser.key=p_plan->m.key->>'loser_target'
              left join rows first on first.key=p_plan->m.key->>'one_source'
              left join rows second on second.key=p_plan->m.key->>'two_source'
              where m.id is null or m.group_id is not null or not coalesce(p_plan ? m.key,false)
                  or (m.stage,m.round_number,m.bracket_position,m.round_code,m.round_label)
                      is distinct from (p_plan->m.key->>'stage',(p_plan->m.key->>'round_number')::integer,
                          (p_plan->m.key->>'bracket_position')::integer,p_plan->m.key->>'round_code',p_plan->m.key->>'round_label')
                  or (m.winner_to_match_id,m.winner_to_slot,m.loser_to_match_id,m.loser_to_slot)
                      is distinct from (winner.id,(p_plan->m.key->>'winner_slot')::integer,loser.id,(p_plan->m.key->>'loser_slot')::integer)
                  or (case when m.round_number=1 and m.stage='knockout' then
                          (m.entry_one_id is not null,m.entry_two_id is not null)
                              is distinct from ((p_plan->m.key->>'opening_one')::boolean,(p_plan->m.key->>'opening_two')::boolean)
                          or coalesce(m.entry_one_id<>all(p_qualifiers),false) or coalesce(m.entry_two_id<>all(p_qualifiers),false)
                          or m.result_type is distinct from case when (p_plan->m.key->>'entry_count')::integer=1 then 'walkover' end
                          or m.winner_entry_id is distinct from case when m.result_type='walkover' then coalesce(m.entry_one_id,m.entry_two_id) end
                      else m.result_type is not null or m.winner_entry_id is not null
                          or m.entry_one_id is distinct from case when first.winner_to_match_id=m.id then first.winner_entry_id end
                          or m.entry_two_id is distinct from case when second.winner_to_match_id=m.id then second.winner_entry_id end end)
          ) or (
              select count(distinct m.id)*2<>count(*) or count(distinct m.key)*2<>count(*)
                  or count(distinct entrant.id) filter(where m.round_number=1 and m.stage='knockout')<>cardinality(p_qualifiers)
              from jsonb_to_recordset(p_matches) m(id uuid,key text,stage text,round_number integer,entry_one_id uuid,entry_two_id uuid)
              cross join lateral unnest(array[m.entry_one_id,m.entry_two_id]) entrant(id)
          ) then
          raise exception 'Every qualifier and finishing-place route must match the reviewed bracket';
      end if;
  end;
  $$;

  -- Recheck occupied courts and current play days before virtual bookings become matches.
  create function private.tm_validate_materialising_group_bookings(
      p_event bigint,p_draw uuid,p_division uuid,p_qualifiers uuid[],p_matches jsonb
  )
  returns void language plpgsql set search_path='' as $$
  declare
      plan public.tournament_schedules;
      booking record;
      day public.event_play_days;
      rest interval;
      court_number integer;
      player_keys text[];
  begin
      perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
      select s.* into plan from public.tournament_schedules s where s.event_id=p_event for update;
      if plan.event_id is null or plan.published_assignments='{}'::jsonb then return; end if;
      perform 1 from public.event_play_days p where p.event_id=p_event order by p.play_date for share;
      rest:=make_interval(mins=>greatest(coalesce((plan.settings->>'rest')::integer,10),coalesce((
          select max(p.minimum_break_minutes) from public.event_play_days p
          where p.event_id=p_event and p.is_active and not coalesce(p.is_removed,false)
      ),0)));

      select coalesce(array_agg(distinct key) filter(where key is not null),'{}') into player_keys
      from public.draw_entries e
      cross join lateral unnest(array[
          'player:'||e.player_one_id, 'player:'||e.player_two_id,
          'email:'||lower(nullif(e.snapshot->>'registration_email','')), 'email:'||lower(nullif(e.snapshot->>'partner_email','')),
          case when e.player_one_id is null and nullif(e.snapshot->>'registration_email','') is null
              then 'name:'||lower(btrim(e.player_one_name)) end,
          case when e.player_two_id is null and nullif(e.snapshot->>'partner_email','') is null
              then 'name:'||lower(btrim(e.player_two_name)) end
      ]) player(key)
      where e.draw_id=p_draw and e.id=any(p_qualifiers);

      for booking in select a.value->>'court_name' court_name,
          (a.value->>'scheduled_start')::timestamptz starts_at,(a.value->>'scheduled_end')::timestamptz ends_at
          from jsonb_each(plan.published_assignments) a
          join jsonb_array_elements(p_matches) f on a.key=p_draw::text||':future:'||(f->>'key')
          where f->>'result_type' is distinct from 'walkover'
      loop
          select p.* into day from public.event_play_days p where p.event_id=p_event and p.is_active
              and not coalesce(p.is_removed,false) and p.play_date=(booking.starts_at at time zone 'Africa/Johannesburg')::date;
          court_number:=substring(booking.court_name from '^Court ([1-9][0-9]{0,3})$')::integer;
          if day.id is null or court_number is null or court_number>day.courts_count
              or booking.starts_at is null or booking.ends_at is null or booking.ends_at<=booking.starts_at
              or booking.starts_at < ((day.play_date+day.start_time) at time zone 'Africa/Johannesburg')
              or booking.ends_at > ((day.play_date+day.end_time) at time zone 'Africa/Johannesburg')
              or (jsonb_array_length(coalesce(plan.settings->'divisionDays'->p_division::text,'[]'::jsonb))>0
                  and not ((plan.settings->'divisionDays'->p_division::text) ? day.play_date::text)) then
              raise exception 'A reserved knockout or placement booking is outside current court availability';
          end if;
          if exists(
              select 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
              where d.event_id=p_event and d.status<>'archived' and m.status not in ('cancelled','walkover','bye')
                  and lower(btrim(m.court_name))=lower(btrim(booking.court_name))
                  and m.scheduled_start<booking.ends_at
                  and coalesce(m.scheduled_end,m.scheduled_start+interval '30 minutes')>booking.starts_at
          ) then
              raise exception 'A reserved knockout or placement court overlaps an existing match';
          end if;
          if exists(
              select 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
              where d.event_id=p_event and d.status<>'archived' and m.status not in ('cancelled','walkover','bye')
                  and m.scheduled_start<booking.ends_at+rest
                  and coalesce(m.scheduled_end,m.scheduled_start+interval '30 minutes')+rest>booking.starts_at
                  and player_keys && public.tm_match_players(m.id)
          ) then
              raise exception 'A reserved knockout or placement booking causes a player clash or insufficient rest';
          end if;
      end loop;
  end $$;
  revoke all on function private.tm_validate_materialising_group_bookings(bigint,uuid,uuid,uuid[],jsonb)
      from public,anon,authenticated,service_role;


  -- Materialise reviewed matches and remap exact IDs. Host timetables save
  -- fixture metadata for booked courts only, so a bye need not have a row.
  create function private.tm_write_ranked_elimination(p_event bigint,p_draw uuid,p_matches jsonb) returns void
  language plpgsql set search_path = '' as $write_bracket$
  declare
    plan public.tournament_schedules;
    prefix text:=p_draw::text||':future:';
    mapping jsonb;
    has_reservations boolean;
    graph jsonb;
    booked_keys jsonb;
    rest interval;
  begin
    perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
    select s.* into plan from public.tournament_schedules s where s.event_id=p_event for update;
    select jsonb_object_agg(prefix||(item->>'key'),item->>'id') into mapping
      from jsonb_array_elements(p_matches) fixture(item);
    if plan.event_id is not null and exists (
      select from jsonb_each_text(mapping) proposed(old_key,new_id)
      where plan.assignments ? proposed.new_id or plan.published_assignments ? proposed.new_id
        or exists(select from jsonb_array_elements(plan.fixtures) f where f->>'id'=proposed.new_id)
    ) then
      raise exception 'A new match conflicts with an existing court reservation';
    end if;
    has_reservations:=plan.event_id is not null and exists (
      select from jsonb_array_elements(plan.fixtures) f
      where starts_with(f->>'id',prefix) or (f->>'draw_id'=p_draw::text and f->>'virtual'='true')
      union all
      select from jsonb_object_keys(plan.assignments||plan.published_assignments) k where starts_with(k,prefix)
    );
    if has_reservations then
      select private.tm_future_group_elimination(d.id,d.scoring_rules,d.group_count,d.advancers_per_group)
        into strict graph from public.draws d where d.id=p_draw and d.event_id=p_event;
      select coalesce(jsonb_object_agg(prefix||f.key,true),'{}'::jsonb) into booked_keys
        from jsonb_each(graph) f where (f.value->>'entry_count')::integer=2;

      if exists (
        select from jsonb_array_elements(p_matches) f
        where not (graph ? (f->>'key')) or (f->>'result_type'='walkover' and booked_keys ? (prefix||(f->>'key')))
      ) or (select count(*) from jsonb_object_keys(graph))<>jsonb_array_length(p_matches) then
        raise exception 'The reserved courts use a different bracket. Review the timetable before qualifying';
      end if;

      if exists (
        select from jsonb_array_elements(plan.fixtures) f
        where (starts_with(f->>'id',prefix) or (f->>'draw_id'=p_draw::text and f->>'virtual'='true'))
          and (f->>'draw_id' is distinct from p_draw::text or not coalesce(mapping ? (f->>'id'),false))
      ) or exists (
        select from jsonb_array_elements(plan.fixtures) f
        where starts_with(f->>'id',prefix) group by f->>'id' having count(*)>1
      ) or exists (
        select from jsonb_each(plan.assignments||plan.published_assignments) b
        where starts_with(b.key,prefix) and (not booked_keys ? b.key
          or not exists (select from jsonb_array_elements(plan.fixtures) f where f->>'id'=b.key))
      ) then
        raise exception 'The reserved courts use a different bracket. Review the timetable before qualifying';
      end if;

      rest:=make_interval(mins=>greatest(coalesce((plan.settings->>'rest')::integer,10),coalesce((
        select max(p.minimum_break_minutes) from public.event_play_days p
        where p.event_id=p_event and p.is_active and not coalesce(p.is_removed,false)
      ),0)));
      -- Each saved version carries its own time. Never mix its draft places
      -- with the earlier public revision when checking or projecting matches.
      if exists (
        with bookings as (
          select b.key,b.value,version.is_public
          from (values (plan.assignments,false),(plan.published_assignments,true)) version(assignments,is_public)
          cross join lateral jsonb_each(version.assignments) b where starts_with(b.key,prefix)
        )
        select from bookings b
        where jsonb_typeof(b.value) is distinct from 'object' or nullif(btrim(b.value->>'court_name'),'') is null
          or b.value->>'scheduled_start' is null or b.value->>'scheduled_end' is null
          or (b.value->>'scheduled_end')::timestamptz<=(b.value->>'scheduled_start')::timestamptz
          or exists (
            select from jsonb_array_elements_text(graph->substring(b.key from length(prefix)+1)->'predecessors') prior(key)
            left join bookings upstream on upstream.key=prefix||prior.key and upstream.is_public=b.is_public
            where upstream.key is null or (upstream.value->>'scheduled_end')::timestamptz+rest>(b.value->>'scheduled_start')::timestamptz
          )
      ) or exists (
        select from (values (plan.assignments),(plan.published_assignments)) saved(assignments)
        where exists (select from jsonb_object_keys(saved.assignments) k where starts_with(k,prefix))
          and not (saved.assignments ?& array(select jsonb_object_keys(booked_keys)))
      ) then
        raise exception 'The reserved courts use a different bracket or leave insufficient rest. Review the timetable before qualifying';
      end if;
    end if;

    insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
      entry_one_id,entry_two_id,winner_entry_id,status,result_type,court_name,scheduled_start,scheduled_end)
    select f.id,p_draw,f.stage,f.round_code,f.round_label,f.round_number,f.bracket_position,
      f.entry_one_id,f.entry_two_id,f.winner_entry_id,
      case when f.result_type='walkover' then 'walkover' when booking.value is not null then 'scheduled' else 'pending' end,
      f.result_type,booking.value->>'court_name',(booking.value->>'scheduled_start')::timestamptz,(booking.value->>'scheduled_end')::timestamptz
    from jsonb_to_recordset(p_matches) f(id uuid,key text,round_code text,round_label text,round_number integer,bracket_position integer,
      entry_one_id uuid,entry_two_id uuid,winner_entry_id uuid,result_type text,stage text)
    left join lateral (select plan.published_assignments->(prefix||f.key) value where has_reservations) booking on true;
    update public.draw_matches m set winner_to_match_id=f.winner_to_match_id,winner_to_slot=f.winner_to_slot,
      loser_to_match_id=f.loser_to_match_id,loser_to_slot=f.loser_to_slot
    from jsonb_to_recordset(p_matches) f(id uuid,winner_to_match_id uuid,winner_to_slot integer,loser_to_match_id uuid,loser_to_slot integer)
    where m.id=f.id and m.draw_id=p_draw;
    update public.draws set updated_at=clock_timestamp() where id=p_draw and event_id=p_event;
    perform public.tm_resolve_routes(p_draw);
    if has_reservations then
      update public.tournament_schedules set
        assignments=(select coalesce(jsonb_object_agg(coalesce(mapping->>key,key),value),'{}'::jsonb) from jsonb_each(plan.assignments)),
        published_assignments=(select coalesce(jsonb_object_agg(coalesce(mapping->>key,key),value),'{}'::jsonb) from jsonb_each(plan.published_assignments)),
        fixtures=private.tm_remap_qualification_fixtures(plan.fixtures,mapping),
        revision=revision+1,source_fingerprint=public.tm_source_fingerprint(p_event),updated_at=clock_timestamp()
      where event_id=p_event;
    end if;
  end;
  $write_bracket$;

  -- Older fixed draws use the same server-validated bracket and court writer.
  -- The calling wrapper has already locked and checked the exact fixed draw.
  create function private.tm_apply_group_qualification(
    p_event bigint,p_draw uuid,p_expected timestamptz,p_matches jsonb,p_host_organisation uuid
  ) returns void language plpgsql set search_path = '' as $apply_fixed$
  declare
    d public.draws;
    qualifiers uuid[];
  begin
    select x.* into strict d from public.draws x where x.id=p_draw and x.event_id=p_event and x.updated_at=p_expected;
    perform public.tm_refresh_standings(p_draw);
    select array_agg(s.entry_id order by s.group_id,s.position) into qualifiers
      from public.draw_standings s join public.draw_groups g on g.id=s.group_id and g.draw_id=p_draw
      where s.draw_id=p_draw and s.position<=d.advancers_per_group;
    if cardinality(qualifiers) is distinct from d.group_count*d.advancers_per_group
      or coalesce(cardinality(qualifiers),0)<2
      or exists (select from public.draw_standings s where s.draw_id=p_draw and s.requires_manual_resolution) then
      raise exception 'Resolve the group standings and any ties before reviewing qualifiers';
    end if;
    perform private.tm_validate_host_elimination(p_matches,qualifiers);
    perform private.tm_validate_materialising_group_bookings(p_event,p_draw,d.division_id,qualifiers,p_matches);
    perform private.tm_write_ranked_elimination(p_event,p_draw,p_matches);
    perform public.tm_log(p_event,'groups.qualified',jsonb_build_object('draw_id',p_draw,'mode','fixed','organisation_id',p_host_organisation));
  end;
  $apply_fixed$;

  revoke all on function private.tm_validate_host_elimination(jsonb,uuid[]),
    private.tm_qualification_lot(text),private.tm_rank_group_qualifiers(uuid,text,integer,integer,jsonb),
    private.tm_remap_qualification_fixtures(jsonb,jsonb),private.tm_validate_group_placement(jsonb,uuid[],jsonb),
    private.tm_write_ranked_elimination(bigint,uuid,jsonb),private.tm_apply_group_qualification(bigint,uuid,timestamptz,jsonb,uuid)
    from public,anon,authenticated,service_role;

  -- Both qualification entry points lock the reviewed event, division and draw
  -- in the same order as scoring and timetable publication.
  create function private.tm_lock_group_qualification(
    p_event bigint,p_organisation uuid,p_draw uuid,p_expected timestamptz
  ) returns public.draws language plpgsql set search_path='' as $scope$
  declare
    reviewed public.draws;
  begin
    if p_organisation is null then
      perform public.tm_require(p_event,'draws');
    end if;
    perform private.tm_require_match_event(p_event,p_organisation,p_organisation is not null);
    if p_organisation is null then
      perform private.tm_require_match_capability(p_event,'draws');
    end if;
    reviewed:=private.tm_lock_reviewed_draw(p_event,p_draw,p_expected,false);
    if reviewed.draw_kind<>'main' or reviewed.format<>'group_knockout' then
      raise exception 'Choose the published main group-and-knockout draw' using errcode='42501';
    end if;
    return reviewed;
  end;
  $scope$;

  -- Lock the exact group packet before refreshing standings or touching booking
  -- keys. Legacy fixed mode still validates the complete persisted group state.
  create function private.tm_review_group_inputs(
    p_draw public.draws,p_mode text,p_payload jsonb,p_reviewed boolean
  ) returns void language plpgsql set search_path='' as $group_input$
  declare
    reviewed_versions jsonb:=p_payload->'p_group_versions';
    match_count bigint;
  begin
    perform 1 from public.draw_groups g where g.draw_id=p_draw.id order by g.id for share nowait;
    perform 1 from public.draw_entries e where e.draw_id=p_draw.id order by e.id for share nowait;
    perform 1 from public.draw_matches m where m.draw_id=p_draw.id order by m.id for update nowait;
    perform 1 from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
      where m.draw_id=p_draw.id and m.stage='group' order by s.id for share of s nowait;
    perform 1 from public.draw_standings s where s.draw_id=p_draw.id
      order by s.group_id,s.entry_id for update nowait;
    perform private.tm_check_result_routes(p_draw.id);

    if exists (select from public.draw_matches m where m.draw_id=p_draw.id and m.stage<>'group') then
      raise exception 'The draw changed or elimination already exists' using errcode='40001';
    end if;
    select count(*) into match_count from public.draw_matches m where m.draw_id=p_draw.id and m.stage='group';
    if (p_mode<>'all' and match_count=0) or exists (
      select from public.draw_matches m
      left join public.draw_groups g on g.id=m.group_id and g.draw_id=p_draw.id
      left join public.draw_entries one on one.id=m.entry_one_id and one.draw_id=p_draw.id and one.group_id=m.group_id
      left join public.draw_entries two on two.id=m.entry_two_id and two.draw_id=p_draw.id and two.group_id=m.group_id
      where m.draw_id=p_draw.id and (
        m.status not in ('completed','walkover','retired') or g.id is null or one.id is null or two.id is null or one.id=two.id
        or m.winner_entry_id is null or m.winner_entry_id not in (one.id,two.id)
        or (m.loser_entry_id is not null and (m.loser_entry_id=m.winner_entry_id or m.loser_entry_id not in (one.id,two.id)))
      )
    ) then
      raise exception 'Finish and review every group result before creating elimination';
    end if;
    if (select count(*) from public.draw_groups g where g.draw_id=p_draw.id) is distinct from p_draw.group_count::bigint
      or exists (
        select from public.draw_entries e left join public.draw_groups g on g.id=e.group_id and g.draw_id=p_draw.id
        where e.draw_id=p_draw.id and g.id is null
      ) or exists (
        select from public.draw_groups g
        cross join lateral (select count(*) n from public.draw_entries e where e.draw_id=p_draw.id and e.group_id=g.id) teams
        cross join lateral (select count(*) n from public.draw_matches m where m.draw_id=p_draw.id and m.group_id=g.id) fixtures
        where g.draw_id=p_draw.id and (teams.n<(case when p_mode='all' then 1 else 2 end)
          or fixtures.n<>teams.n*(teams.n-1)/2)
      ) or exists (
        select from public.draw_matches m where m.draw_id=p_draw.id
        group by m.group_id,least(m.entry_one_id,m.entry_two_id),greatest(m.entry_one_id,m.entry_two_id) having count(*)>1
      ) then
      raise exception 'Each group must have every scheduled pairing before qualifying';
    end if;

    if not p_reviewed then return; end if;
    if p_payload->'p_group_sets' is distinct from (
      select coalesce(jsonb_object_agg(m.id::text||':'||s.set_number,
        jsonb_build_array(s.entry_one_games,s.entry_two_games,s.is_match_tiebreak)),'{}'::jsonb)
      from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
      where m.draw_id=p_draw.id and m.stage='group'
    ) then
      raise exception 'The reviewed group scores changed. Refresh the standings' using errcode='40001';
    end if;
    if jsonb_typeof(reviewed_versions) is distinct from 'object' then
      raise exception 'Finish and review every group result before creating elimination' using errcode='40001';
    end if;
    if (select count(*) from jsonb_object_keys(reviewed_versions))<>match_count or exists (
      select from public.draw_matches m where m.draw_id=p_draw.id and m.stage='group'
        and m.updated_at is distinct from (reviewed_versions->>m.id::text)::timestamptz
    ) then
      raise exception 'Finish and review every group result before creating elimination' using errcode='40001';
    end if;
    if (p_mode<>'fixed' or p_payload ? 'p_group_results') and p_payload->'p_group_results' is distinct from (
      select coalesce(jsonb_object_agg(m.id::text,
        jsonb_build_array(m.group_id,m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.status,m.result_summary)),'{}'::jsonb)
      from public.draw_matches m where m.draw_id=p_draw.id and m.stage='group'
    ) then
      raise exception 'The reviewed group results changed. Refresh the qualifiers' using errcode='40001';
    end if;
  end;
  $group_input$;

  -- Use the same reviewed standings, bracket validation and reservation updates for both organiser routes.
  create function private.tm_reviewed_group_qualification(p_organisation uuid,p_event bigint,p_action text,p_payload jsonb)
  returns jsonb language plpgsql set search_path = ''
  as $$
  declare
      d public.draws;
      reviewed_matches jsonb:=p_payload->'p_matches';
      qualifiers uuid[];
      reviewed_override jsonb:=p_payload->'p_ranked_override';
      override_reason text;
      override_candidates uuid[];
      override_selection uuid[];
      default_selection uuid[];
      ranked_candidates uuid[];
      automatic_count integer;
      mode text;
      places integer;
      extras integer;
      expected_count integer;
      eligible_groups integer;
      expected timestamptz;
      has_placement boolean;
      bracket_plan jsonb;
      reservations jsonb;
  begin
      if private.permission_actor_active() is distinct from true or p_action is distinct from 'qualify' then
          raise exception 'An active account and a reviewed group qualification are required' using errcode='42501';
      end if;
      if p_organisation is null then perform public.tm_require(p_event,'draws'); end if;
      if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(reviewed_matches) is distinct from 'array' then
          raise exception 'Review the exact group draws and elimination fixtures' using errcode='22023';
      end if;
      expected:=(p_payload->>'p_expected')::timestamptz;
      d:=private.tm_lock_group_qualification(p_event,p_organisation,(p_payload->>'p_draw')::uuid,expected);
      mode:=coalesce(d.scoring_rules->'qualification'->>'mode','fixed');
      has_placement:=coalesce(d.scoring_rules->'plate_mode','"none"'::jsonb) not in ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
          or coalesce(d.scoring_rules->>'playoff_mode','none') <> 'none';
      if mode not in ('fixed','all','best_placed') then
          raise exception 'This draw has unsupported qualification settings';
      end if;

      if reviewed_override='null'::jsonb then reviewed_override:=null; end if;
      if reviewed_override is not null and mode<>'best_placed' then
          raise exception 'Only best-placed teams can be overridden';
      end if;

      perform private.tm_review_group_inputs(d,mode,p_payload,true);
      perform 1 from public.tournament_schedules s where s.event_id=p_event for update nowait;
      reservations:=private.tm_group_booking_review(p_event,d.id);
      if (has_placement or reservations->'fixtures'<>'{}'::jsonb or p_payload->>'p_group_booking_token' is not null)
        and p_payload->'p_group_booking_token' is distinct from reservations->'token' then
          raise exception 'The reserved court times changed. Reload and review the placement bracket' using errcode='40001';
      end if;
      if mode='fixed' then
          perform public.tm_refresh_standings(d.id);
          select array_agg(s.entry_id order by s.group_id,s.position) into qualifiers from public.draw_standings s
              join public.draw_groups g on g.id=s.group_id and g.draw_id=d.id
              where s.draw_id=d.id and s.position<=d.advancers_per_group;
          if d.group_count is null or d.advancers_per_group is null or d.group_count*d.advancers_per_group<2
              or cardinality(qualifiers) is distinct from d.group_count*d.advancers_per_group
              or exists(select 1 from public.draw_standings where draw_id=d.id and requires_manual_resolution) then
              raise exception 'Resolve the group standings and any ties before reviewing qualifiers';
          end if;
      else
          places:=d.advancers_per_group;
          extras:=coalesce((d.scoring_rules->'qualification'->>'extras')::integer,0);
          if mode='all' then
              select count(*) into expected_count from public.draw_entries where draw_id=d.id;
          else
              select sum(least(group_size,places))+extras,count(*) filter(where group_size>places)
                  into expected_count,eligible_groups
              from (select count(*) group_size from public.draw_entries where draw_id=d.id group by group_id) groups;
              if places is null or places<1 or extras<1 or extras>eligible_groups then
                  raise exception 'The saved best-placed qualification settings have no valid extra places';
              end if;
          end if;
          qualifiers:=private.tm_rank_group_qualifiers(d.id,mode,places,extras,d.scoring_rules->'qualification'->'rules');
          if cardinality(qualifiers) is distinct from expected_count or expected_count not between 2 and 512 then
              raise exception 'The ranked qualifiers changed. Refresh and review the group comparisons' using errcode='40001';
          end if;
          if reviewed_override is not null then
              if jsonb_typeof(reviewed_override) is distinct from 'object'
                  or jsonb_typeof(reviewed_override->'entry_ids') is distinct from 'array'
                  or jsonb_typeof(reviewed_override->'reason') is distinct from 'string' then
                  raise exception 'Review the eligible next-place teams and enter an override reason';
              end if;
              override_reason:=regexp_replace(reviewed_override->>'reason','^[[:space:]]+|[[:space:]]+$','','g');
              if char_length(override_reason) not between 1 and 500 then
                  raise exception 'Enter an override reason of 1 to 500 characters';
              end if;
              automatic_count:=expected_count-extras;
              default_selection:=qualifiers[automatic_count+1:expected_count];
              -- Rank all eligible next-place teams by asking the same calculator
              -- for one extra per eligible group. Keep automatic places intact.
              ranked_candidates:=private.tm_rank_group_qualifiers(d.id,mode,places,eligible_groups,d.scoring_rules->'qualification'->'rules');
              override_candidates:=ranked_candidates[automatic_count+1:cardinality(ranked_candidates)];
              if cardinality(override_candidates) is distinct from eligible_groups
                  or reviewed_override->'candidate_ids' is distinct from to_jsonb(override_candidates) then
                  raise exception 'The eligible next-place teams changed. Refresh and review the candidates' using errcode='40001';
              end if;
              if jsonb_array_length(reviewed_override->'entry_ids')<>extras then
                  raise exception 'Choose exactly the saved number of eligible next-place teams';
              end if;
              select array_agg(entry_id order by rank) into override_selection
              from unnest(override_candidates) with ordinality candidate(entry_id,rank)
              where (reviewed_override->'entry_ids') ? entry_id::text;
              if cardinality(override_selection) is distinct from extras then
                  raise exception 'Choose exactly the saved number of eligible next-place teams';
              end if;
              if override_selection=default_selection then
                  raise exception 'Use the automatic selection when the advancing teams have not changed';
              end if;
              qualifiers:=qualifiers[1:automatic_count]||override_selection;
          end if;
          if p_payload->'p_ranked_qualifiers' is distinct from to_jsonb(qualifiers) then
              raise exception 'The ranked qualifiers changed. Refresh and review the group comparisons' using errcode='40001';
          end if;
      end if;
      if has_placement then
          bracket_plan:=private.tm_group_elimination_plan(cardinality(qualifiers),d.scoring_rules->'plate_mode',d.scoring_rules->>'playoff_mode');
          perform private.tm_validate_group_placement(reviewed_matches,qualifiers,bracket_plan);
      else
          perform private.tm_validate_host_elimination(reviewed_matches,qualifiers);
      end if;
      perform private.tm_validate_materialising_group_bookings(p_event,d.id,d.division_id,qualifiers,reviewed_matches);
      perform private.tm_write_ranked_elimination(p_event,d.id,reviewed_matches);
      perform public.tm_log(p_event,'groups.qualified',
          jsonb_build_object('draw_id',d.id,'mode',mode,'ranked_qualifiers',qualifiers)
          || case when not has_placement then '{}'::jsonb else jsonb_build_object(
              'plate_mode',d.scoring_rules->'plate_mode','playoff_mode',d.scoring_rules->>'playoff_mode') end
          || case when override_reason is null then '{}'::jsonb else jsonb_build_object(
              'override_reason',override_reason,'override_entry_ids',override_selection,'automatic_entry_ids',default_selection,
              'eligible_entry_ids',override_candidates,'organisation_id',p_organisation) end);

      return jsonb_build_object('organisationId',p_organisation,'eventId',p_event,'action',p_action,
          'divisionId',d.division_id,'drawId',d.id);
  end;
  $$;

  -- Preserve the existing organisation contract, including its exact organisation requirement.
  create function public.tm_host_group_qualification(p_organisation uuid,p_event bigint,p_action text,p_payload jsonb)
  returns jsonb language plpgsql security definer set search_path='' as $$
  begin
      if p_organisation is null then
          raise exception 'Choose the exact host organisation' using errcode='42501';
      end if;
      return private.tm_reviewed_group_qualification(p_organisation,p_event,p_action,p_payload);
  end $$;

  create function public.tm_qualify_reviewed(p_event bigint,p_payload jsonb)
  returns jsonb language sql security definer set search_path='' as $$
      select private.tm_reviewed_group_qualification(null::uuid,p_event,'qualify',p_payload);
  $$;

  -- Legacy clients qualify only ordinary fixed-mode brackets. The current
  -- locked score evidence is checked even though the old payload has no receipt.
  create function public.tm_qualify(p_event bigint,p_draw uuid,p_expected timestamptz,p_matches jsonb)
  returns void language plpgsql security definer set search_path='' as $legacy$
  declare
    reviewed public.draws;
  begin
    reviewed:=private.tm_lock_group_qualification(p_event,null::uuid,p_draw,p_expected);
    if coalesce(reviewed.scoring_rules->'qualification'->>'mode','fixed')<>'fixed'
      or coalesce(reviewed.scoring_rules->'plate_mode','"none"'::jsonb) not in ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
      or coalesce(reviewed.scoring_rules->>'playoff_mode','none')<>'none' then
      raise exception 'Review the group qualifiers and placement routes before creating elimination';
    end if;
    if jsonb_typeof(p_matches) is distinct from 'array' then
      raise exception 'Review the complete elimination fixtures' using errcode='22023';
    end if;
    perform private.tm_review_group_inputs(reviewed,'fixed',null::jsonb,false);
    perform private.tm_apply_group_qualification(p_event,p_draw,p_expected,p_matches,null::uuid);
  end;
  $legacy$;

  revoke all on function private.tm_lock_group_qualification(bigint,uuid,uuid,timestamptz),
    private.tm_review_group_inputs(public.draws,text,jsonb,boolean),
    private.tm_reviewed_group_qualification(uuid,bigint,text,jsonb)
    from public,anon,authenticated,service_role;
  revoke all on function public.tm_host_group_qualification(uuid,bigint,text,jsonb),
    public.tm_qualify_reviewed(bigint,jsonb),public.tm_qualify(bigint,uuid,timestamptz,jsonb)
    from public,anon,authenticated,service_role;
  grant execute on function public.tm_host_group_qualification(uuid,bigint,text,jsonb),
    public.tm_qualify_reviewed(bigint,jsonb),public.tm_qualify(bigint,uuid,timestamptz,jsonb)
    to authenticated;

  notify pgrst, 'reload schema';
end;
$group_qualification$;
