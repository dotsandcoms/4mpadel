-- Add the reviewed organiser path without replacing installed platform and
-- mobile qualification functions or affecting already published events.
do $prerequisites$
begin
    if to_regprocedure('private.tm_fixed_draw_scope(bigint,uuid,boolean)') is null
        or to_regprocedure('private.tm_fixed_schedule_lock_event(bigint)') is null
        or to_regprocedure('private.tm_fixed_schedule_lock_inputs(bigint)') is null
        or to_regprocedure('private.tm_fixed_schedule_elimination_plan(integer,jsonb,text)') is null
        or to_regprocedure('private.tm_fixed_schedule_assignments(bigint,jsonb)') is null
        or to_regprocedure('private.tm_fixed_schedule_validate(bigint,jsonb,jsonb,boolean)') is null
        or to_regprocedure('private.tm_group_booking_review(bigint,uuid)') is null
        or to_regprocedure('private.tm_score_check_routes(uuid)') is null
        or to_regprocedure('private.tm_score_refresh_standings(uuid)') is null
        or to_regprocedure('private.tm_score_resolve_routes(uuid)') is null then
        raise exception 'Install the scoped fixed-pair draws, timetable and scoring prerequisites first'
            using errcode='55000';
    end if;
end;
$prerequisites$;

-- The ranking metrics and graph checks follow the existing group review flow.
create function private.tm_host_group_lot(p_key text) returns bigint
language plpgsql immutable strict set search_path = '' as $$
declare hash bigint:=2166136261; i integer;
begin
    for i in 1..length(p_key) loop
        hash:=((hash # ascii(substr(p_key,i,1))) * 16777619) % 4294967296;
    end loop;
    return hash;
end;
$$;

create function private.tm_host_group_rank(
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
        private.tm_host_group_lot(p_draw::text||':'||t.id::text) lot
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
create function private.tm_host_group_remap_fixture_values(p_value jsonb,p_mapping jsonb) returns jsonb
language plpgsql immutable strict set search_path = '' as $$
begin
    case jsonb_typeof(p_value)
        when 'array' then return (select coalesce(jsonb_agg(private.tm_host_group_remap_fixture_values(item,p_mapping) order by ord),'[]'::jsonb)
            from jsonb_array_elements(p_value) with ordinality a(item,ord));
        when 'object' then return (select coalesce(jsonb_object_agg(key,private.tm_host_group_remap_fixture_values(value,p_mapping)),'{}'::jsonb)
            from jsonb_each(p_value));
        when 'string' then return coalesce(p_mapping->(p_value#>>'{}'),p_value);
        else return p_value;
    end case;
end;
$$;

create function private.tm_host_group_validate_bracket(p_matches jsonb,p_qualifiers uuid[],p_plan jsonb)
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
    -- The browser keeps every bye recipient and higher seed fixed while
    -- moving lower seeds to reduce opening-round group rematches.
    if exists (
        with recursive slots(size,seeds) as (
            values(2,array[1,2])
            union all
            select slots.size*2,array(
                select pair.seed from unnest(slots.seeds) with ordinality s(seed,pos)
                cross join lateral unnest(case when s.pos%2=1 then array[s.seed,slots.size*2+1-s.seed]
                     else array[slots.size*2+1-s.seed,s.seed] end) with ordinality pair(seed,pos)
                order by s.pos,pair.pos)
            from slots where slots.size<cardinality(p_qualifiers)
        )
        select from jsonb_to_recordset(p_matches) f(stage text,round_number integer,bracket_position integer,
            entry_one_id uuid,entry_two_id uuid)
        cross join slots
        cross join lateral (select seeds[f.bracket_position*2-1] as first_seed, seeds[f.bracket_position*2] as second_seed) seed
        where slots.size>=cardinality(p_qualifiers) and f.stage='knockout' and f.round_number=1 and (
            case when seed.first_seed<seed.second_seed then f.entry_one_id is distinct from p_qualifiers[seed.first_seed]
                 else f.entry_two_id is distinct from p_qualifiers[seed.second_seed] end
            or (greatest(seed.first_seed,seed.second_seed)<=cardinality(p_qualifiers)
                and (case when seed.first_seed>seed.second_seed then f.entry_one_id else f.entry_two_id end) not in (
                    select p_qualifiers[greatest(seeds[pos-1],seeds[pos])]
                    from generate_series(2,slots.size,2) pos
                    where greatest(seeds[pos-1],seeds[pos])<=cardinality(p_qualifiers)
                ))
        )
    ) then
        raise exception 'The seeded opening positions no longer match the reviewed qualifiers';
    end if;
end;
$$;


create function private.tm_host_group_review_scores(
  p_draw public.draws,p_mode text,p_payload jsonb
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
  perform private.tm_score_check_routes(p_draw.id);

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
  if p_payload->'p_group_results' is distinct from (
    select coalesce(jsonb_object_agg(m.id::text,
      jsonb_build_array(m.group_id,m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.status,m.result_summary)),'{}'::jsonb)
    from public.draw_matches m where m.draw_id=p_draw.id and m.stage='group'
  ) then
    raise exception 'The reviewed group results changed. Refresh the qualifiers' using errcode='40001';
  end if;
end;
$group_input$;

-- A physical knockout slot may inherit only the published version of its
-- reservation. Recheck current court availability and actual match completion
-- against those exact times before the new matches are visible.
create function private.tm_host_group_check_published(
    p_draw public.draws,p_published jsonb,p_prior jsonb,p_qualifiers uuid[],p_rest interval,p_settings jsonb
)
returns void language plpgsql set search_path = '' as $$
declare
    workspace_settings jsonb;
    court_overlap boolean;
    player_overlap boolean;
    entrant_keys text[];
begin
    if p_published='{}'::jsonb then return; end if;
    select w.settings into workspace_settings from public.tournament_workspace w where w.event_id=p_draw.event_id;
    if exists (
        select from jsonb_each(p_published) r
        cross join lateral (select (r.value->>'scheduled_start')::timestamptz starts,
            (r.value->>'scheduled_end')::timestamptz finishes,
            substring(r.value->>'court_name' from '^Court ([1-9][0-9]{0,3})$')::integer court) b
        left join public.event_play_days day on day.event_id=p_draw.event_id and day.is_active
            and not coalesce(day.is_removed,false) and day.play_date=(b.starts at time zone 'Africa/Johannesburg')::date
        where day.id is null or b.starts is null or b.finishes is null or b.finishes<=b.starts
          or b.court is null or b.court>day.courts_count
          or b.starts<((day.play_date+day.start_time) at time zone 'Africa/Johannesburg')
          or b.finishes>((day.play_date+day.end_time) at time zone 'Africa/Johannesburg')
          or exists (
              select from (values (p_settings->'divisionDays'->p_draw.division_id::text),
                                  (workspace_settings->'divisionDays'->p_draw.division_id::text)) permitted(days)
              where case when jsonb_typeof(permitted.days)='array'
                then jsonb_array_length(permitted.days)>0 and not permitted.days ? day.play_date::text end
          )
    ) then
        raise exception 'A reserved knockout or placement booking is outside current court availability';
    end if;
    if exists (
        select from public.draw_matches m
        where m.draw_id=p_draw.id and m.stage='group' and m.status in ('completed','retired')
          and coalesce(m.actual_finish,m.scheduled_end)+p_rest > (
              select min((r.value->>'scheduled_start')::timestamptz) from jsonb_each(p_published) r
          )
    ) then
        raise exception 'A group match finished too late to keep the reserved knockout times';
    end if;

    select coalesce(array_agg(distinct player.key) filter(where player.key is not null),'{}')
    into entrant_keys
    from public.draw_entries e cross join lateral unnest(array[
        'player:'||e.player_one_id,'player:'||e.player_two_id,
        'email:'||lower(btrim(nullif(e.snapshot->>'registration_email',''))),
        'email:'||lower(btrim(nullif(e.snapshot->>'partner_email',''))),
        case when e.player_one_id is null and nullif(e.snapshot->>'registration_email','') is null
            then 'name:'||lower(btrim(e.player_one_name)) end,
        case when e.player_two_id is null and nullif(e.snapshot->>'partner_email','') is null
            then 'name:'||lower(btrim(e.player_two_name)) end
    ]) player(key)
    where e.draw_id=p_draw.id and e.id=any(p_qualifiers);

    with reserved as materialized (
        select r.key,r.value->>'court_name' court,(r.value->>'scheduled_start')::timestamptz starts,
            (r.value->>'scheduled_end')::timestamptz finishes,entrant_keys players
        from jsonb_each(p_published) r
    ), occupied as materialized (
        select m.id::text key,m.court_name court,least(m.scheduled_start,m.actual_start) starts,
            greatest(coalesce(m.scheduled_end,m.scheduled_start+interval '30 minutes'),m.actual_finish) finishes,
            public.tm_match_players(m.id) players
        from public.draw_matches m join public.draws d on d.id=m.draw_id
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
        where d.event_id=p_draw.event_id and d.status in ('published','in_progress','completed')
          and v.is_active is distinct from false and v.cancelled_at is null
          and m.scheduled_start is not null and m.status not in ('cancelled','walkover','bye')
        union all
        select r.key,r.value->>'court_name',(r.value->>'scheduled_start')::timestamptz,
            (r.value->>'scheduled_end')::timestamptz,coalesce(players.keys,'{}')
        from jsonb_each(private.tm_fixed_schedule_assignments(p_draw.event_id,p_prior)) r
        join public.draws d on d.id::text=split_part(r.key,':',1) and d.event_id=p_draw.event_id
        cross join lateral (select array_agg(distinct k) keys from public.draw_matches m
            cross join lateral unnest(public.tm_match_players(m.id)) k where m.draw_id=d.id) players
        where position(':future:' in r.key)>0 and not starts_with(r.key,p_draw.id::text||':future:')
          and d.status in ('published','in_progress')
    ), competing as (
        select lower(btrim(a.court))=lower(btrim(a2.court)) and a.starts<a2.finishes and a.finishes>a2.starts court_overlap,
            a.players && a2.players player_overlap
        from reserved a join occupied a2 on a.starts<a2.finishes+p_rest and a.finishes+p_rest>a2.starts
        union all
        select a.court=a2.court and a.starts<a2.finishes and a.finishes>a2.starts,true
        from reserved a join reserved a2 on a.key<a2.key and a.starts<a2.finishes+p_rest and a.finishes+p_rest>a2.starts
    )
    select bool_or(c.court_overlap),bool_or(c.player_overlap) into court_overlap,player_overlap from competing c;
    if court_overlap then raise exception 'A reserved knockout or placement court overlaps an existing match'; end if;
    if player_overlap then raise exception 'A reserved knockout or placement booking causes a player clash or insufficient rest'; end if;
end;
$$;

create function private.tm_host_group_write(
    p_draw public.draws,p_timetable public.tournament_schedules,p_matches jsonb,p_qualifiers uuid[],p_graph jsonb
)
returns void language plpgsql set search_path = '' as $$
declare
    prefix text:=p_draw.id::text||':future:';
    mapping jsonb;
    playable_keys text[];
    draft_slots jsonb;
    published_slots jsonb;
    new_draft jsonb;
    new_public jsonb;
    new_fixtures jsonb;
    rebased_source text;
    rest interval;
    has_reservations boolean;
begin
    if exists (
        select from jsonb_to_recordset(p_matches) f(id uuid) join public.draw_matches existing on existing.id=f.id
    ) then
        raise exception 'A new elimination match already belongs to a draw' using errcode='40001';
    end if;
    select jsonb_object_agg(prefix||(f.item->>'key'),f.item->>'id') into mapping
    from jsonb_array_elements(p_matches) f(item);
    if p_timetable.event_id is not null then
        if jsonb_typeof(p_timetable.assignments) is distinct from 'object'
            or jsonb_typeof(p_timetable.published_assignments) is distinct from 'object'
            or jsonb_typeof(p_timetable.fixtures) is distinct from 'array' then
            raise exception 'Review the saved timetable before qualifying';
        end if;
        if exists (
            select from jsonb_each_text(mapping) proposed(old_key,new_id)
            where p_timetable.assignments ? proposed.new_id or p_timetable.published_assignments ? proposed.new_id
              or exists (select from jsonb_array_elements(p_timetable.fixtures) f where f->>'id'=proposed.new_id)
        ) then
            raise exception 'A new match conflicts with an existing court reservation';
        end if;
    end if;

    select coalesce(jsonb_object_agg(a.key,a.value),'{}') into draft_slots
    from jsonb_each(p_timetable.assignments) a where starts_with(a.key,prefix);
    select coalesce(jsonb_object_agg(a.key,a.value),'{}') into published_slots
    from jsonb_each(p_timetable.published_assignments) a where starts_with(a.key,prefix);
    has_reservations:=draft_slots<>'{}'::jsonb or published_slots<>'{}'::jsonb or exists (
        select from jsonb_array_elements(p_timetable.fixtures) f
        where starts_with(f->>'id',prefix) or (f->>'draw_id'=p_draw.id::text and f->>'virtual'='true')
    );
    if has_reservations then
        if published_slots<>'{}'::jsonb and p_timetable.published_revision is null then
            raise exception 'Review publication of the reserved court times before qualifying';
        end if;
        select array_agg(prefix||f.key) into playable_keys
        from jsonb_each(p_graph) f where (f.value->>'entry_count')::integer=2;
        if exists (
            select from (values (draft_slots),(published_slots)) saved(assignments)
            where saved.assignments<>'{}'::jsonb
                and (not saved.assignments ?& playable_keys
                     or exists (select from jsonb_object_keys(saved.assignments) a(key)
                       where not a.key=any(playable_keys))
                     or private.tm_fixed_schedule_assignments(p_draw.event_id,saved.assignments) is distinct from saved.assignments)
        ) or exists (
            select from jsonb_array_elements(p_timetable.fixtures) f
            where (starts_with(f->>'id',prefix) or (f->>'draw_id'=p_draw.id::text and f->>'virtual'='true'))
              and (f->>'draw_id' is distinct from p_draw.id::text
                   or not coalesce(mapping ? (f->>'id'),false))
        ) or exists (
            select from jsonb_array_elements(p_timetable.fixtures) f
            where starts_with(f->>'id',prefix) group by f->>'id' having count(*)>1
        ) or exists (
            select from jsonb_object_keys(draft_slots||published_slots) r(key)
            where not exists (select from jsonb_array_elements(p_timetable.fixtures) f where f->>'id'=r.key)
        ) then
            raise exception 'The reserved courts use a different bracket. Review the timetable before qualifying';
        end if;
        rest:=make_interval(mins=>greatest(
            case when p_timetable.settings->>'rest' ~ '^[0-9]{1,4}$' then (p_timetable.settings->>'rest')::integer else 10 end,
            (select (w.settings->>'rest')::integer from public.tournament_workspace w
             where w.event_id=p_draw.event_id and w.settings->>'rest' ~ '^[0-9]{1,4}$'),
            (select max(day.minimum_break_minutes) from public.event_play_days day
             where day.event_id=p_draw.event_id and day.is_active and not coalesce(day.is_removed,false))
        ));
        if exists (
            select from jsonb_each(published_slots) b
            cross join lateral jsonb_array_elements_text(p_graph->substring(b.key from length(prefix)+1)->'predecessors') prior(key)
            where not published_slots ? (prefix||prior.key)
               or (published_slots->(prefix||prior.key)->>'scheduled_end')::timestamptz+rest
                     >(b.value->>'scheduled_start')::timestamptz
        ) then
            raise exception 'The reserved courts leave insufficient rest. Review the timetable before qualifying';
        end if;
        perform private.tm_host_group_check_published(p_draw,published_slots,p_timetable.published_assignments,
            p_qualifiers,rest,p_timetable.settings);
    end if;

    -- Write all the match rows before wiring their validated self-references.
    insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
        entry_one_id,entry_two_id,winner_entry_id,status,result_type,court_name,scheduled_start,scheduled_end)
    select f.id,p_draw.id,f.stage,f.round_code,f.round_label,f.round_number,f.bracket_position,
        f.entry_one_id,f.entry_two_id,f.winner_entry_id,
        case when f.result_type='walkover' then 'walkover' when booking.value is not null then 'scheduled' else 'pending' end,
        f.result_type,booking.value->>'court_name',(booking.value->>'scheduled_start')::timestamptz,
        (booking.value->>'scheduled_end')::timestamptz
    from jsonb_to_recordset(p_matches) f(id uuid,key text,stage text,round_code text,round_label text,
        round_number integer,bracket_position integer,entry_one_id uuid,entry_two_id uuid,winner_entry_id uuid,result_type text)
    left join lateral (select published_slots->(prefix||f.key) value) booking on true;
    update public.draw_matches m set winner_to_match_id=f.winner_to_match_id,winner_to_slot=f.winner_to_slot,
        loser_to_match_id=f.loser_to_match_id,loser_to_slot=f.loser_to_slot
    from jsonb_to_recordset(p_matches) f(id uuid,winner_to_match_id uuid,winner_to_slot integer,
        loser_to_match_id uuid,loser_to_slot integer)
    where m.id=f.id and m.draw_id=p_draw.id;
    update public.draws d set updated_at=clock_timestamp() where d.id=p_draw.id and d.event_id=p_draw.event_id;
    perform private.tm_score_resolve_routes(p_draw.id);

    if has_reservations then
        select coalesce(jsonb_object_agg(coalesce(mapping->>a.key,a.key),a.value),'{}') into new_draft
        from jsonb_each(p_timetable.assignments) a;
        select coalesce(jsonb_object_agg(coalesce(mapping->>a.key,a.key),a.value),'{}') into new_public
        from jsonb_each(p_timetable.published_assignments) a;
        new_fixtures:=private.tm_host_group_remap_fixture_values(p_timetable.fixtures,mapping);
        -- The new scheduler stores only identity rows, sorted by match ID.
        -- Preserve older rich fixture shapes and ordering for their readers.
        if not exists (select from jsonb_array_elements(new_fixtures) f
            where jsonb_typeof(f) is distinct from 'object' or f-array['id','draw_id']<>'{}'::jsonb) then
            select coalesce(jsonb_agg(f order by f->>'id'),'[]') into new_fixtures from jsonb_array_elements(new_fixtures) f;
        end if;
        -- Keep a stale private plan stale if newer court settings or unrelated
        -- matches invalidate it. Materialising known public reservations must
        -- not implicitly grant a new private plan the right to publish.
        rebased_source:=p_timetable.source_fingerprint;
        begin
            perform private.tm_fixed_schedule_validate(p_draw.event_id,new_draft,p_timetable.settings,
                p_timetable.status='draft');
            rebased_source:=public.tm_source_fingerprint(p_draw.event_id);
        exception when raise_exception or invalid_parameter_value or invalid_text_representation
                   or invalid_datetime_format or datetime_field_overflow then
            null;
        end;
        update public.tournament_schedules s set assignments=new_draft,published_assignments=new_public,
            fixtures=new_fixtures,revision=s.revision+1,source_fingerprint=rebased_source,
            updated_at=clock_timestamp(),updated_by=auth.uid()
        where s.event_id=p_draw.event_id;
    end if;
end;
$$;
create function public.tm_host_group_qualification(p_organisation uuid,p_event bigint,p_action text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    event public.calendar;
    d public.draws;
    timetable public.tournament_schedules;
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
    reviewed_draw uuid;
    expected timestamptz;
    has_placement boolean;
    bracket_plan jsonb;
    reservations jsonb;
begin
    if p_action is distinct from 'qualify' or p_organisation is null then
        raise exception 'Choose the exact host group qualification' using errcode='42501';
    end if;
    if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(reviewed_matches) is distinct from 'array'
        or exists (select from jsonb_object_keys(case when jsonb_typeof(p_payload)='object' then p_payload else '{}' end) field
            where field not in ('p_draw','p_expected','p_matches','p_group_versions','p_group_sets','p_group_results',
                                'p_ranked_qualifiers','p_ranked_override','p_group_booking_token')) then
        raise exception 'Review the exact group draws and elimination fixtures' using errcode='22023';
    end if;
    perform private.tm_fixed_draw_scope(p_event,p_organisation,false);
    perform private.tm_fixed_schedule_lock_event(p_event);
    event:=private.tm_fixed_draw_scope(p_event,p_organisation,true);
    if event.is_visible is distinct from true or event.cancelled_at is not null
        or lower(coalesce(event.event_status,'')) in ('draft','pending','private','withdrawn','cancelled','canceled','archived')
        or coalesce(nullif(event.registration_access,''),'public')<>'public'
        or coalesce(nullif(event.sanction_status,''),'approved')<>'approved' then
        raise exception 'Choose a public, approved native tournament' using errcode='42501';
    end if;
    perform private.tm_fixed_schedule_lock_inputs(p_event);
    reviewed_draw:=(p_payload->>'p_draw')::uuid;
    expected:=(p_payload->>'p_expected')::timestamptz;
    select found_draw.* into d from public.draws found_draw
    join public.tournament_divisions v on v.id=found_draw.division_id and v.event_id=found_draw.event_id
    where found_draw.id=reviewed_draw and found_draw.event_id=p_event and v.is_active is distinct from false
      and v.cancelled_at is null and found_draw.draw_kind='main' and found_draw.format='group_knockout'
      and found_draw.status in ('published','in_progress');
    if not found then raise exception 'Choose the published main group-and-knockout draw' using errcode='42501'; end if;
    if expected is null or d.updated_at is distinct from expected then
        raise exception 'The reviewed draw changed. Refresh the qualifiers' using errcode='40001';
    end if;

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

    perform private.tm_host_group_review_scores(d,mode,p_payload);
    select s.* into timetable from public.tournament_schedules s where s.event_id=p_event for update nowait;
    reservations:=private.tm_group_booking_review(p_event,d.id);
    if jsonb_typeof(reservations->'token') is distinct from 'string'
        or p_payload->'p_group_booking_token' is distinct from reservations->'token' then
        raise exception 'The reserved court times changed. Reload and review the bracket' using errcode='40001';
    end if;
    if mode='fixed' then
        if p_payload ? 'p_ranked_qualifiers' then
            raise exception 'Review the fixed group positions for this draw' using errcode='22023';
        end if;
        perform private.tm_score_refresh_standings(d.id);
        select array_agg(s.entry_id order by s.position,s.group_id) into qualifiers from public.draw_standings s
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
        qualifiers:=private.tm_host_group_rank(d.id,mode,places,extras,d.scoring_rules->'qualification'->'rules');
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
            ranked_candidates:=private.tm_host_group_rank(d.id,mode,places,eligible_groups,d.scoring_rules->'qualification'->'rules');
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
    bracket_plan:=private.tm_fixed_schedule_elimination_plan(cardinality(qualifiers),
        d.scoring_rules->'plate_mode',d.scoring_rules->>'playoff_mode');
    perform private.tm_host_group_validate_bracket(reviewed_matches,qualifiers,bracket_plan);
    perform private.tm_host_group_write(d,timetable,reviewed_matches,qualifiers,bracket_plan);
    perform public.tm_log(p_event,'groups.qualified',
        jsonb_build_object('draw_id',d.id,'mode',mode,'ranked_qualifiers',qualifiers,'organisation_id',p_organisation)
        || case when not has_placement then '{}'::jsonb else jsonb_build_object(
            'plate_mode',d.scoring_rules->'plate_mode','playoff_mode',d.scoring_rules->>'playoff_mode') end
        || case when override_reason is null then '{}'::jsonb else jsonb_build_object(
            'override_reason',override_reason,'override_entry_ids',override_selection,'automatic_entry_ids',default_selection,
            'eligible_entry_ids',override_candidates) end);

    return jsonb_build_object('organisationId',p_organisation,'eventId',p_event,'action',p_action,
        'divisionId',d.division_id,'drawId',d.id);
exception when lock_not_available then
    raise exception 'The tournament changed. Refresh and review the group qualification' using errcode='40001';
end;
$$;

revoke all on function private.tm_host_group_lot(text),private.tm_host_group_rank(uuid,text,integer,integer,jsonb),
    private.tm_host_group_remap_fixture_values(jsonb,jsonb),private.tm_host_group_validate_bracket(jsonb,uuid[],jsonb),
    private.tm_host_group_review_scores(public.draws,text,jsonb),
    private.tm_host_group_check_published(public.draws,jsonb,jsonb,uuid[],interval,jsonb),
    private.tm_host_group_write(public.draws,public.tournament_schedules,jsonb,uuid[],jsonb),
    public.tm_host_group_qualification(uuid,bigint,text,jsonb)
from public,anon,authenticated,service_role;
grant execute on function public.tm_host_group_qualification(uuid,bigint,text,jsonb) to authenticated;
notify pgrst,'reload schema';
