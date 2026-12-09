-- Enable scoped court planning after the reviewed host draw preparation
-- gateway. Existing scheduling RPCs, grants and stored event rows stay intact.
do $host_schedule_preflight$
begin
    if to_regprocedure('private.tm_fixed_draw_scope(bigint,uuid,boolean)') is null
        or to_regprocedure('private.tm_fixed_draw_snapshot(public.calendar,uuid)') is null
        or to_regprocedure('private.tm_fixed_draw_lock_division(bigint,uuid)') is null
        or to_regprocedure('private.tm_fixed_draw_licences(bigint,uuid)') is null then
        raise exception 'Organiser court scheduling requires the reviewed fixed-pair draw preparation migration' using errcode = '55000';
    end if;
end;
$host_schedule_preflight$;
-- Review the scheduling fields used by New Admin while retaining the other
-- persisted Tournament Manager settings for the current tools.
create function private.tm_fixed_schedule_settings(p_event bigint, p_settings jsonb)
returns jsonb language sql stable set search_path = '' as $definition$
    with input as (
        select * from jsonb_each(case when jsonb_typeof(p_settings) = 'object' then p_settings else '{}'::jsonb end)
    ), scalars as (
        select key, value from input where case key
            when 'duration' then case when value#>>'{}' ~ '^[0-9]{1,4}$'
                then (value#>>'{}')::integer between 1 and 1440 end
            when 'rest' then case when value#>>'{}' ~ '^[0-9]{1,4}$'
                then (value#>>'{}')::integer between 0 and 1440 end
            when 'centreCourt' then value#>>'{}' ~ '^Court [1-9][0-9]{0,3}$'
            when 'finalsTime' then value#>>'{}' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        end
    ), division_options as (
        select i.key, coalesce(jsonb_object_agg(option.key, option.value) filter(where v.id is not null and case i.key
            when 'divisionRoles' then option.value#>>'{}' in ('ladies_open','mens_advanced','mens_open','other')
            when 'divisionFinalTimes' then option.value#>>'{}' ~ '^$|^([01][0-9]|2[0-3]):[0-5][0-9]$'
            when 'divisionDurations' then case when option.value#>>'{}' ~ '^[0-9]{1,4}$'
                then (option.value#>>'{}')::integer between 1 and 1440 end
            when 'divisionDays' then jsonb_typeof(option.value) = 'array' and not exists (
                select from jsonb_array_elements_text(case when jsonb_typeof(option.value) = 'array'
                    then option.value else '[]'::jsonb end) day
                where day is null or day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                   or not pg_catalog.pg_input_is_valid(day,'date'))
        end), '{}'::jsonb) value
        from input i left join lateral jsonb_each(case when jsonb_typeof(i.value) = 'object'
            then i.value else '{}'::jsonb end) option on true
        left join public.tournament_divisions v on v.id::text = option.key and v.event_id = p_event
            and v.is_active is distinct from false and v.cancelled_at is null
        where i.key in ('divisionRoles','divisionFinalTimes','divisionDurations','divisionDays')
            and jsonb_typeof(i.value) = 'object'
        group by i.key
    )
    select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    from (select * from scalars union all select * from division_options) options
$definition$;

revoke all on function private.tm_fixed_schedule_settings(bigint,jsonb) from public,anon,authenticated,service_role;
-- Validated court planning and publication for exact fixed-pair host workspaces.
-- Installed platform and native scheduling functions are preserved.

create function private.tm_fixed_schedule_lock_event(p_event bigint)
returns void language plpgsql set search_path = '' as $$
begin
    if p_event is null or not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
        or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
        raise exception 'The tournament is being updated. Reload and try again' using errcode='40001';
    end if;
end;
$$;

create function private.tm_fixed_schedule_lock_inputs(p_event bigint)
returns void language plpgsql set search_path = '' as $$
declare
    division_id uuid;
begin
    if exists (
        select from public.draws d left join public.tournament_divisions v on v.id=d.division_id
        where d.event_id=p_event and v.event_id is distinct from p_event
    ) then
        raise exception 'An event draw belongs to a different division' using errcode='42501';
    end if;

    -- The draw gateway takes these locks in the same order and uses the same
    -- event lock. Pin registration and licence evidence for private drafts.
    perform 1 from public.tournament_divisions v where v.event_id=p_event order by v.id for update nowait;
    for division_id in select v.id from public.tournament_divisions v
        where v.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null
          and exists (select from public.draws d where d.division_id=v.id and d.event_id=p_event and d.status='draft')
        order by v.id loop
        perform private.tm_fixed_draw_lock_division(p_event,division_id);
    end loop;
    perform 1 from public.draws d where d.event_id=p_event order by d.id for update nowait;
    perform 1 from public.draw_groups g join public.draws d on d.id=g.draw_id
        where d.event_id=p_event order by g.id for share of g nowait;
    perform 1 from public.draw_entries e join public.draws d on d.id=e.draw_id
        where d.event_id=p_event order by e.id for share of e nowait;
    perform 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
        where d.event_id=p_event order by m.id for update of m nowait;
    perform 1 from public.event_play_days day where day.event_id=p_event
        order by day.play_date for update nowait;
    perform 1 from public.tournament_workspace w where w.event_id=p_event for update nowait;
exception when lock_not_available then
    raise exception 'The tournament is being updated. Reload and try again' using errcode='40001';
end;
$$;

create function private.tm_fixed_schedule_blockers(p_event bigint)
returns jsonb language sql stable set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('divisionId',v.id,'reason',blocked.reason) order by v.sort_order,v.id)
        filter (where blocked.reason is not null),'[]')
    from public.tournament_divisions v
    left join public.draws d on d.event_id=v.event_id and d.division_id=v.id and d.draw_kind='main'
        and d.status in ('draft','published','in_progress','completed')
    left join public.tournament_confirmations c on c.event_id=v.event_id and c.division_id=v.id
    cross join lateral (select case
        when d.id is null then 'missing-draw'
        when exists (select from public.draws other where other.event_id=v.event_id and other.division_id=v.id
            and other.status<>'archived' and other.format not in ('knockout','group_only','group_knockout'))
            then 'refresh-draft'
        when exists (select from public.draws other where other.event_id=v.event_id and other.division_id=v.id
            and other.id<>d.id and other.status='draft') then 'publish-other-draw'
        when d.status<>'draft' then null
        when c.players_confirmed_at is null or c.format_confirmed_at is null or c.seeds_confirmed_at is null
            or c.players_fingerprint is distinct from public.tm_player_fingerprint(v.id)
            or c.review->>'_host_licences' is distinct from private.tm_fixed_draw_licences(p_event,v.id)
            or d.scoring_rules->>'preparation_revision' is distinct from c.revision::text
            or d.format is distinct from c.configuration->>'format'
            or not exists (select from public.draw_matches m where m.draw_id=d.id) then 'refresh-draft'
    end reason) blocked
    where v.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null;
$$;

-- Derive court-free placement paths from the stored bracket. Missing or
-- ambiguous feeds leave their fixtures subject to normal schedule validation.
create function private.tm_fixed_schedule_automatic_routes(p_event bigint) returns jsonb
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
            join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id and v.is_active is distinct from false and v.cancelled_at is null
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


-- Group reservations from 20261120085850.
-- Build the same future bracket keys and feeds as nativeDrawGenerator and
-- drawBackplates. Inputs come from the saved division rules and qualifier count.
create function private.tm_fixed_schedule_elimination_plan(p_teams integer,p_plate jsonb,p_playoff text)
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
create function private.tm_fixed_schedule_future_groups(p_draw uuid,p_rules jsonb,p_groups integer,p_places integer)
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
    return private.tm_fixed_schedule_elimination_plan(teams,p_rules->'plate_mode',p_rules->>'playoff_mode');
end;
$$;

create function private.tm_fixed_schedule_assignments(p_event bigint,p_assignments jsonb) returns jsonb
language sql stable set search_path = '' as $$
    with event_draws as materialized (
        select d.id,d.format from public.draws d
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id and v.is_active is distinct from false and v.cancelled_at is null
        where d.event_id=p_event and d.format in ('knockout','group_only','group_knockout')
        and d.status in ('draft','published','in_progress','completed')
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

-- Store only fixture identities derived from the event's actual match rows and
-- valid future reservation IDs. Client labels, player details and routes are
-- never stored in the schedule.
create function private.tm_fixed_schedule_fixtures(p_event bigint,p_assignments jsonb,p_fixtures jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
    fixtures jsonb;
begin
    if jsonb_typeof(p_fixtures) is distinct from 'array' then
        raise exception 'Review the current tournament fixtures' using errcode='22023';
    end if;
    if exists (
        select from jsonb_object_keys(p_assignments) a(key)
        where position(':future:' in a.key)>0 and (
            select count(*) from jsonb_array_elements(p_fixtures) input(fixture)
            where input.fixture->>'id'=a.key
              and input.fixture->>'draw_id'=split_part(a.key,':',1)
        )<>1
    ) then
        raise exception 'Reserve the exact elimination and placement rounds before publication' using errcode='22023';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id',a.key,'draw_id',
        coalesce(m.draw_id::text,split_part(a.key,':',1))) order by a.key),'[]') into fixtures
    from jsonb_object_keys(p_assignments) a(key)
    left join public.draw_matches m on m.id=case when position(':future:' in a.key)=0 then a.key::uuid end
    left join public.draws d on d.id=m.draw_id and d.event_id=p_event
    where d.id is not null or position(':future:' in a.key)>0;
    return fixtures;
end;
$$;

create function private.tm_fixed_schedule_validate(
    p_event bigint,p_assignments jsonb,p_settings jsonb,p_allow_drafts boolean
)
returns void language plpgsql set search_path = '' as $$
declare
    assignment record;
    match_row public.draw_matches;
    draw_row public.draws;
    day public.event_play_days;
    starts timestamptz;
    finishes timestamptz;
    court integer;
    rest interval;
    player_keys text[];
    fixture jsonb;
    graph jsonb;
    planned jsonb := '{}';
    prefix text;
    automatic_slots jsonb;
    bookings jsonb := '{}';
    court_overlap boolean;
    player_overlap boolean;
    event_settings jsonb;
begin
    if jsonb_typeof(p_assignments) is distinct from 'object'
        or jsonb_typeof(p_settings) is distinct from 'object'
        or (p_settings ? 'rest' and coalesce(p_settings->>'rest','') !~ '^[0-9]{1,4}$')
        or private.tm_fixed_schedule_assignments(p_event,p_assignments) is distinct from p_assignments then
        raise exception 'Use only the reviewed courts and fixtures for this active event' using errcode='22023';
    end if;
    if not exists (select from public.tournament_divisions v
        where v.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null) then
        raise exception 'Add active divisions first';
    end if;
    if not p_allow_drafts and exists (
        select from public.draws d
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
        where d.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null and d.status='draft'
    ) then
        raise exception 'Publish every active division draw before publishing the court schedule';
    end if;
    if private.tm_fixed_schedule_blockers(p_event)<>'[]' then
        raise exception 'Save a current fixed-pair draw for every active division before planning courts';
    end if;
    select w.settings into event_settings from public.tournament_workspace w where w.event_id=p_event;
    rest:=make_interval(mins=>greatest(coalesce((p_settings->>'rest')::integer,10),
        case when event_settings->>'rest' ~ '^[0-9]{1,4}$' then (event_settings->>'rest')::integer end,
        (select max(p.minimum_break_minutes) from public.event_play_days p
         where p.event_id=p_event and p.is_active and not coalesce(p.is_removed,false))));
    automatic_slots:=private.tm_fixed_schedule_automatic_routes(p_event);

    if exists (
        select from public.draw_matches m join public.draws d on d.id=m.draw_id
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
        where d.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null
          and d.status in ('draft','published','in_progress') and m.status in ('pending','scheduled','in_progress')
          and not p_assignments ? m.id::text and not automatic_slots ? m.id::text
          and not (m.status='in_progress' and m.scheduled_start is not null and m.scheduled_end is not null and m.court_name is not null)
    ) then
        raise exception 'Every active match needs a court and time';
    end if;

    -- Future reservations use the persisted group sizes and exact bracket keys.
    for draw_row in
        select d.* from public.draws d
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
        where d.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null and d.format='group_knockout'
          and d.status in ('draft','published','in_progress')
          and not exists (select from public.draw_matches m where m.draw_id=d.id and m.stage='knockout')
    loop
        graph:=private.tm_fixed_schedule_future_groups(draw_row.id,draw_row.scoring_rules,
            draw_row.group_count,draw_row.advancers_per_group);
        prefix:=draw_row.id::text||':future:';
        if exists (select from jsonb_each(graph) f where (f.value->>'entry_count')::integer=2
            and not p_assignments ? (prefix||f.key)) then
            raise exception 'Reserve the exact elimination and placement rounds before publication';
        end if;
        select planned||coalesce(jsonb_object_agg(prefix||f.key,f.value),'{}') into planned
        from jsonb_each(graph) f where (f.value->>'entry_count')::integer=2;
    end loop;

    for assignment in select * from jsonb_each(p_assignments) loop
        starts:=(assignment.value->>'scheduled_start')::timestamptz;
        finishes:=(assignment.value->>'scheduled_end')::timestamptz;
        if not isfinite(starts) or not isfinite(finishes) or finishes<=starts then
            raise exception 'Invalid match times';
        end if;
        if position(':future:' in assignment.key)>0 then
            select d.* into draw_row from public.draws d
            where d.id::text=split_part(assignment.key,':',1) and d.event_id=p_event
              and d.format='group_knockout';
            fixture:=planned->assignment.key;
            if draw_row.id is null or fixture is null then
                raise exception 'Unknown or unplayable provisional fixture';
            end if;
            prefix:=draw_row.id::text||':future:';
            if exists (
                select from jsonb_array_elements_text(fixture->'predecessors') f(key)
                where (p_assignments->(prefix||f.key)->>'scheduled_end')::timestamptz+rest>starts
            ) or exists (
                select from public.draw_matches m where m.draw_id=draw_row.id and m.stage='group'
                and (case when m.status in ('completed','walkover','retired','cancelled')
                     then m.actual_finish+rest>starts
                     else coalesce((p_assignments->m.id::text->>'scheduled_end')::timestamptz,
                         case when m.status='in_progress' then m.scheduled_end end,
                         'infinity'::timestamptz)+rest>starts end)
            ) then
                raise exception 'A predecessor must finish and leave enough rest';
            end if;
            select coalesce(array_agg(distinct k),'{}') into player_keys
            from public.draw_matches m cross join lateral unnest(public.tm_match_players(m.id)) k
            where m.draw_id=draw_row.id;
        else
            select m.* into match_row from public.draw_matches m join public.draws d on d.id=m.draw_id
            join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
            where m.id=assignment.key::uuid and d.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null
              and d.status in ('draft','published','in_progress','completed')
              and d.format in ('knockout','group_only','group_knockout');
            if not found then raise exception 'Unknown match'; end if;
            select d.* into draw_row from public.draws d where d.id=match_row.draw_id;
            if match_row.status not in ('pending','scheduled') or draw_row.status='completed'
               or match_row.actual_start is not null or match_row.actual_finish is not null then
                if match_row.scheduled_start is distinct from starts or match_row.scheduled_end is distinct from finishes
                    or match_row.court_name is distinct from assignment.value->>'court_name' then
                    raise exception 'Started or resolved matches cannot be moved';
                end if;
                -- An unchanged historical booking remains on the court even if
                -- current settings cannot accommodate it. It is checked below
                -- as an immutable obstacle when scheduling movable bookings.
                continue;
            end if;
            if match_row.match_duration_minutes is not null
                and finishes-starts<make_interval(mins=>match_row.match_duration_minutes) then
                raise exception 'Match duration is too short';
            end if;
            if match_row.not_before is not null and starts<match_row.not_before then
                raise exception 'Match scheduled before its earliest start';
            end if;
            if exists (
                select from public.draw_matches f
                cross join lateral jsonb_array_elements_text(coalesce(automatic_slots->f.id::text,jsonb_build_array(f.id))) predecessor(id)
                join public.draw_matches prior on prior.id=predecessor.id::uuid and prior.draw_id=match_row.draw_id
                where f.draw_id=match_row.draw_id
                  and (f.winner_to_match_id=match_row.id or f.loser_to_match_id=match_row.id)
                  and (case when prior.status in ('completed','walkover','retired','cancelled')
                       then prior.actual_finish+rest>starts
                       else coalesce((p_assignments->prior.id::text->>'scheduled_end')::timestamptz,
                            case when prior.status='in_progress' then prior.scheduled_end end,
                            'infinity'::timestamptz)+rest>starts
                       end)
            ) then
                raise exception 'A predecessor must finish and leave enough rest';
            end if;
            player_keys:=public.tm_match_players(match_row.id);
        end if;
        select p.* into day from public.event_play_days p
        where p.event_id=p_event and p.is_active and not coalesce(p.is_removed,false)
            and p.play_date=(starts at time zone 'Africa/Johannesburg')::date;
        court:=substring(assignment.value->>'court_name' from '^Court ([0-9]+)$')::integer;
        if day.id is null or court is null or court not between 1 and day.courts_count
            or starts<((day.play_date+day.start_time) at time zone 'Africa/Johannesburg')
            or finishes>((day.play_date+day.end_time) at time zone 'Africa/Johannesburg') then
            raise exception 'A booking is outside court availability';
        end if;
        if exists (
            select from (values (p_settings->'divisionDays'->draw_row.division_id::text),
                                 (event_settings->'divisionDays'->draw_row.division_id::text)) division(days)
            where case when jsonb_typeof(division.days)='array'
              then jsonb_array_length(division.days)>0 and not division.days ? day.play_date::text end
        ) then
            raise exception 'Division cannot play on this day';
        end if;
        bookings:=bookings||jsonb_build_object(assignment.key,jsonb_build_object(
            'court',assignment.value->>'court_name','starts',starts,'finishes',finishes,'players',player_keys));
    end loop;

    with slots as materialized (
        select a.key,a.value->>'court' court,(a.value->>'starts')::timestamptz starts,
            (a.value->>'finishes')::timestamptz finishes,
            array(select jsonb_array_elements_text(a.value->'players')) players,false fixed
        from jsonb_each(bookings) a
        union all
        select m.id::text,m.court_name,least(m.scheduled_start,m.actual_start),
            greatest(m.scheduled_end,m.actual_finish),public.tm_match_players(m.id),true
        from public.draw_matches m join public.draws d on d.id=m.draw_id
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
        where d.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null
          and d.status in ('published','in_progress','completed') and m.status<>'cancelled'
          and (m.status not in ('pending','scheduled') or d.status='completed'
              or m.actual_start is not null or m.actual_finish is not null)
          and m.scheduled_start is not null and m.scheduled_end is not null and m.court_name is not null
    )
    select bool_or(a.court=b.court and a.starts<b.finishes and a.finishes>b.starts),
        bool_or(a.players && b.players)
    into court_overlap,player_overlap
    from slots a join slots b on a.key<b.key and not (a.fixed and b.fixed)
      and a.starts<b.finishes+rest and a.finishes+rest>b.starts;

    if court_overlap then raise exception 'Court overlap'; end if;
    if player_overlap then raise exception 'Player clash or insufficient rest'; end if;
end;
$$;

create function private.tm_fixed_schedule_save(
    p_event bigint,p_expected integer,p_source text,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb
)
returns integer language plpgsql set search_path = '' as $$
declare
    timetable public.tournament_schedules;
    fixtures jsonb;
begin
    perform private.tm_fixed_schedule_lock_event(p_event);
    perform private.tm_fixed_schedule_lock_inputs(p_event);
    select s.* into timetable from public.tournament_schedules s where s.event_id=p_event for update nowait;
    if coalesce(timetable.revision,0) is distinct from p_expected
        or p_source is distinct from public.tm_source_fingerprint(p_event) then
        raise exception 'The tournament changed. Reload and review the schedule' using errcode='40001';
    end if;
    perform private.tm_fixed_schedule_validate(p_event,p_assignments,p_settings,true);
    fixtures:=private.tm_fixed_schedule_fixtures(p_event,p_assignments,p_fixtures);
    insert into public.tournament_schedules as s (event_id,source_fingerprint,assignments,fixtures,settings,updated_by)
    values (p_event,p_source,p_assignments,fixtures,p_settings,auth.uid())
    on conflict (event_id) do update set source_fingerprint=excluded.source_fingerprint,
        assignments=excluded.assignments,fixtures=excluded.fixtures,settings=excluded.settings,
        status='draft',revision=s.revision+1,updated_at=clock_timestamp(),updated_by=auth.uid()
    returning * into timetable;
    perform public.tm_log(p_event,'schedule.draft_saved',jsonb_build_object('revision',timetable.revision));
    return timetable.revision;
exception when lock_not_available then
    raise exception 'The tournament is being updated. Reload and try again' using errcode='40001';
end;
$$;

create function private.tm_fixed_schedule_publish(p_event bigint,p_expected integer,p_source text)
returns integer language plpgsql set search_path = '' as $$
declare
    timetable public.tournament_schedules;
    event public.calendar;
    retained jsonb;
begin
    perform private.tm_fixed_schedule_lock_event(p_event);
    perform private.tm_fixed_schedule_lock_inputs(p_event);
    select c.* into event from public.calendar c where c.id=p_event;
    if event.is_visible is distinct from true or event.cancelled_at is not null
        or lower(coalesce(event.event_status,'')) in ('draft','pending','private','withdrawn','cancelled','canceled','archived')
        or coalesce(nullif(event.registration_access,''),'public')<>'public' then
        raise exception 'Make the active event public before publishing the court schedule';
    end if;
    if coalesce(nullif(event.sanction_status,''),'approved')<>'approved' then
        raise exception 'Confirm the event sanction before publishing the court schedule';
    end if;
    select s.* into timetable from public.tournament_schedules s where s.event_id=p_event for update nowait;
    if timetable.status is distinct from 'draft' or timetable.revision is distinct from p_expected
        or timetable.source_fingerprint is distinct from p_source
        or p_source is distinct from public.tm_source_fingerprint(p_event) then
        raise exception 'The tournament changed. Reload and review the schedule' using errcode='40001';
    end if;
    perform private.tm_fixed_schedule_validate(p_event,timetable.assignments,timetable.settings,false);
    if private.tm_fixed_schedule_fixtures(p_event,timetable.assignments,timetable.fixtures)
        is distinct from timetable.fixtures then
        raise exception 'Save a current private schedule before publishing';
    end if;

    -- Vacate only changed upcoming bookings so a pair of bookings can swap
    -- courts atomically. Unchanged bookings and resolved results stay intact.
    update public.draw_matches m set scheduled_start=null,scheduled_end=null
    from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id,
      jsonb_each(timetable.assignments) a
    where d.id=m.draw_id and d.event_id=p_event and d.status in ('published','in_progress')
      and v.is_active is distinct from false and v.cancelled_at is null and m.id::text=a.key and m.status in ('pending','scheduled')
      and m.actual_start is null and m.actual_finish is null
      and (m.scheduled_start is distinct from (a.value->>'scheduled_start')::timestamptz
           or m.scheduled_end is distinct from (a.value->>'scheduled_end')::timestamptz
           or m.court_name is distinct from a.value->>'court_name');
    update public.draw_matches m set court_name=a.value->>'court_name',
        scheduled_start=(a.value->>'scheduled_start')::timestamptz,scheduled_end=(a.value->>'scheduled_end')::timestamptz,
        status='scheduled',updated_at=clock_timestamp()
    from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id,
      jsonb_each(timetable.assignments) a
    where d.id=m.draw_id and d.event_id=p_event and d.status in ('published','in_progress')
      and v.is_active is distinct from false and v.cancelled_at is null and m.id::text=a.key and m.status in ('pending','scheduled')
      and m.actual_start is null and m.actual_finish is null
      and (m.status<>'scheduled' or m.scheduled_start is distinct from (a.value->>'scheduled_start')::timestamptz
           or m.scheduled_end is distinct from (a.value->>'scheduled_end')::timestamptz
           or m.court_name is distinct from a.value->>'court_name');

    -- Keep the prior public record of a started or resolved booking even if a
    -- planning client omitted it. Mobile notifications also read this JSON.
    select coalesce(jsonb_object_agg(m.id::text,timetable.published_assignments->m.id::text),'{}')
    into retained
    from public.draw_matches m join public.draws d on d.id=m.draw_id
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null
      and d.status in ('published','in_progress','completed')
      and (m.status not in ('pending','scheduled') or d.status='completed'
           or m.actual_start is not null or m.actual_finish is not null)
      and timetable.published_assignments ? m.id::text;
    update public.tournament_schedules s set status='published',
        published_assignments=s.assignments||retained,published_revision=s.revision,
        source_fingerprint=public.tm_source_fingerprint(p_event),updated_at=clock_timestamp(),updated_by=auth.uid()
    where s.event_id=p_event;
    perform public.tm_log(p_event,'schedule.published',jsonb_build_object('revision',timetable.revision));
    return timetable.revision;
exception when lock_not_available then
    raise exception 'The tournament is being updated. Reload and try again' using errcode='40001';
end;
$$;

revoke all on function private.tm_fixed_schedule_lock_event(bigint),private.tm_fixed_schedule_lock_inputs(bigint),
    private.tm_fixed_schedule_blockers(bigint),private.tm_fixed_schedule_automatic_routes(bigint),
    private.tm_fixed_schedule_elimination_plan(integer,jsonb,text),private.tm_fixed_schedule_future_groups(uuid,jsonb,integer,integer),
    private.tm_fixed_schedule_assignments(bigint,jsonb),private.tm_fixed_schedule_fixtures(bigint,jsonb,jsonb),
    private.tm_fixed_schedule_validate(bigint,jsonb,jsonb,boolean),
    private.tm_fixed_schedule_save(bigint,integer,text,jsonb,jsonb,jsonb),
    private.tm_fixed_schedule_publish(bigint,integer,text)
from public,anon,authenticated,service_role;
-- The organiser gateway holds the tournament and courts advisory locks and
-- exact event scope. Lock saved public bookings and day rows before editing.
create function private.tm_fixed_schedule_save_availability(
    p_event public.calendar, p_expected integer, p_source text, p_settings jsonb, p_days jsonb
) returns integer language plpgsql set search_path = '' as $definition$
declare
    prior_revision integer;
    new_revision integer;
    day record;
    dates date[] := '{}';
    duration integer := (p_settings->>'duration')::integer;
    rest integer := (p_settings->>'rest')::integer;
begin
    if duration is null or duration not between 1 and 1440 or rest is null or rest not between 0 and 1440
        or jsonb_typeof(p_days) is distinct from 'array' then
        raise exception 'Choose a match duration, rest time and playing days' using errcode = '22023';
    end if;

    if exists (select from jsonb_array_elements(p_days) as input(day_json)
        where jsonb_typeof(input.day_json) is distinct from 'object'
            or (input.day_json->>'play_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                and pg_catalog.pg_input_is_valid(input.day_json->>'play_date','date')) is distinct from true) then
        raise exception 'Choose valid playing dates' using errcode = '22023';
    end if;

    perform 1 from public.tournament_divisions v where v.event_id = p_event.id order by v.id for share nowait;
    perform 1 from public.draws d where d.event_id = p_event.id and d.status <> 'archived' order by d.id for share nowait;
    perform 1 from public.draw_matches m join public.draws d on d.id = m.draw_id
    where d.event_id = p_event.id and d.status <> 'archived' order by m.id for share of m nowait;
    perform 1 from public.event_play_days p where p.event_id = p_event.id order by p.play_date for update nowait;
    perform 1 from public.tournament_schedules s where s.event_id = p_event.id for share nowait;
    select w.revision into prior_revision from public.tournament_workspace w where w.event_id = p_event.id for update nowait;

    if coalesce(prior_revision,0) is distinct from p_expected
        or p_source is distinct from public.tm_source_fingerprint(p_event.id) then
        raise exception 'Court availability changed. Refresh the tournament before saving' using errcode = '40001';
    end if;

    for day in select * from jsonb_to_recordset(p_days)
        input(event_id bigint, play_date date, start_time time, end_time time, courts_count integer, is_active boolean)
    loop
        if (day.event_id is not null and day.event_id <> p_event.id) or day.play_date is null
            or day.start_time is null or day.end_time is null or day.end_time <= day.start_time
            or day.courts_count is null or day.courts_count not between 1 and 9999 or day.play_date = any(dates) then
            raise exception 'Check the playing date, opening hours and court count' using errcode = '22023';
        end if;
        dates := array_append(dates, day.play_date);
        insert into public.event_play_days as p(event_id,play_date,start_time,end_time,courts_count,
            match_duration_minutes,minimum_break_minutes,is_active)
        values (p_event.id,day.play_date,day.start_time,day.end_time,day.courts_count,duration,rest,coalesce(day.is_active,true))
        on conflict (event_id,play_date) do update set start_time = excluded.start_time, end_time = excluded.end_time,
            courts_count = excluded.courts_count, match_duration_minutes = excluded.match_duration_minutes,
            minimum_break_minutes = excluded.minimum_break_minutes, is_active = excluded.is_active,
            is_removed = case when excluded.is_active then false else p.is_removed end,
            updated_at = clock_timestamp();
    end loop;

    if exists (
        with bookings as (
            select m.court_name, m.scheduled_start, m.scheduled_end
            from public.draw_matches m join public.draws d on d.id = m.draw_id
            where d.event_id = p_event.id and d.status in ('published','in_progress','completed') and m.status <> 'cancelled'
            union all
            select a.value->>'court_name', (a.value->>'scheduled_start')::timestamptz, (a.value->>'scheduled_end')::timestamptz
            from public.tournament_schedules s cross join lateral
                jsonb_each(private.tm_fixed_schedule_assignments(p_event.id,s.published_assignments)) a
            where s.event_id = p_event.id and s.published_revision is not null and strpos(a.key,':future:') > 0
        )
        select from bookings m join public.event_play_days p on p.event_id = p_event.id
            and p.play_date = (m.scheduled_start at time zone 'Africa/Johannesburg')::date
        where p.play_date = any(dates) and (
            not p.is_active or p.is_removed
            or m.scheduled_start < (p.play_date+p.start_time) at time zone 'Africa/Johannesburg'
            or coalesce(m.scheduled_end,m.scheduled_start) > (p.play_date+p.end_time) at time zone 'Africa/Johannesburg'
            or substring(m.court_name from '^Court ([0-9]{1,4})$')::integer > p.courts_count
        )
    ) then
        raise exception 'A published match needs the existing court hours' using errcode = '22023';
    end if;

    insert into public.tournament_workspace as w(event_id,settings,revision) values (p_event.id,p_settings,1)
    on conflict (event_id) do update set settings = (w.settings - 'finalsTime') || excluded.settings, revision = w.revision + 1,
        updated_at = clock_timestamp()
    where w.revision = p_expected
    returning w.revision into new_revision;
    if new_revision is null then
        raise exception 'Court availability changed. Refresh the tournament before saving' using errcode = '40001';
    end if;
    perform public.tm_log(p_event.id,'settings.court_availability_saved');
    return new_revision;
end;
$definition$;

-- Keep the published reservation visible when an unpublished draft has moved
-- the same fixture. The review token still covers both stored bookings and
-- the shared court availability that made those bookings possible.
create function private.tm_group_booking_review(p_event bigint,p_draw uuid)
returns jsonb language sql stable set search_path = '' as $$
    with timetable as materialized (
        select s.revision,s.published_revision,s.status,s.source_fingerprint,s.settings,
            s.assignments,s.published_assignments
        from public.tournament_schedules s where s.event_id=p_event
    ), bookings as materialized (
        select substring(a.key from length(p_draw::text||':future:')+1) fixture,a.value,a.published
        from timetable s
        cross join lateral (
            select key,value,false published from jsonb_each(
                case when jsonb_typeof(s.assignments)='object' then s.assignments else '{}' end)
            union all
            select key,value,true published from jsonb_each(
                case when jsonb_typeof(s.published_assignments)='object' then s.published_assignments else '{}' end)
        ) a
        where starts_with(a.key,p_draw::text||':future:')
    ), announced as (
        select distinct on (fixture) fixture,value,published from bookings
        where fixture ~ '^(r[0-9]+-m[0-9]+|placement-3-4|places_[0-9]+_[0-9]+_r[0-9]+_m[0-9]+)$'
            and jsonb_typeof(value->'court_name')='string'
            and jsonb_typeof(value->'scheduled_start')='string'
            and jsonb_typeof(value->'scheduled_end')='string'
        order by fixture,published desc
    )
    select jsonb_build_object(
        'token',md5(jsonb_build_array(
            p_event,p_draw,
            (select jsonb_build_array(s.revision,s.published_revision,s.status,s.source_fingerprint,s.settings) from timetable s),
            (select jsonb_build_array(c.start_date,c.end_date) from public.calendar c where c.id=p_event),
            (select jsonb_build_array(w.revision,w.settings) from public.tournament_workspace w where w.event_id=p_event),
            (select jsonb_agg(to_jsonb(p) order by p.play_date) from public.event_play_days p where p.event_id=p_event),
            (select jsonb_agg(to_jsonb(b) order by b.fixture,b.published) from bookings b)
        )::text),
        'fixtures',coalesce(jsonb_object_agg(fixture,jsonb_build_object(
            'court_name',value->>'court_name','scheduled_start',value->>'scheduled_start',
            'scheduled_end',value->>'scheduled_end','published',published)),'{}'::jsonb)
    )
    from announced;
$$;

revoke all on function private.tm_group_booking_review(bigint,uuid) from public,anon,authenticated,service_role;

create function public.tm_host_schedule(p_organisation uuid, p_event bigint, p_action text, p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $definition$
declare
    event public.calendar;
    timetable public.tournament_schedules;
    workspace public.tournament_workspace;
    reviewed jsonb;
    settings jsonb;
    expected integer;
    revision integer;
    response_status text;
    source text := p_payload->>'p_source';
begin
    if p_action is null or p_action not in ('snapshot','save_availability','save_schedule','publish_schedule')
        or jsonb_typeof(p_payload) is distinct from 'object' then
        raise exception 'Choose the exact tournament scheduling action' using errcode = '22023';
    end if;
    event := private.tm_fixed_draw_scope(p_event,p_organisation,false);

    if p_action = 'snapshot' then
        if p_payload <> '{}'::jsonb then
            raise exception 'The tournament schedule snapshot takes no additional fields' using errcode = '22023';
        end if;
        reviewed := private.tm_fixed_draw_snapshot(event,p_organisation);
        select * into workspace from public.tournament_workspace where event_id = p_event;
        select * into timetable from public.tournament_schedules where event_id = p_event;
        return reviewed || jsonb_build_object(
            'hostSchedule',true,
            'capabilities',(reviewed->'capabilities') || '["schedule","host_schedule_settings"]'::jsonb,
            'privateSchedulePlanning',true,
            'privateScheduleBlockers',private.tm_fixed_schedule_blockers(p_event),
            'automaticPlacementRoutes',private.tm_fixed_schedule_automatic_routes(p_event),
            'groupPlacementReservations',case
                when to_regprocedure('public.tm_host_group_qualification(uuid,bigint,text,jsonb)') is null then '{}'::jsonb
                else coalesce((
                    select jsonb_object_agg(d.id,private.tm_group_booking_review(p_event,d.id))
                    from public.draws d
                    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
                    where d.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null
                        and d.draw_kind='main' and d.format='group_knockout' and d.status in ('published','in_progress')
                        and not exists (select from public.draw_matches m where m.draw_id=d.id and m.stage<>'group')
                ),'{}'::jsonb) end,
            'sourceFingerprint',public.tm_source_fingerprint(p_event),
            'settings',private.tm_fixed_schedule_settings(p_event,workspace.settings) || (reviewed->'settings'),
            'settingsRevision',coalesce(workspace.revision,0),
            'playDays',coalesce((
                select jsonb_agg(jsonb_build_object('event_id',p_event,'play_date',p.play_date,'start_time',p.start_time,
                    'end_time',p.end_time,'courts_count',p.courts_count,'is_active',p.is_active,
                    'match_duration_minutes',p.match_duration_minutes,'minimum_break_minutes',p.minimum_break_minutes)
                    order by p.play_date)
                from public.event_play_days p where p.event_id = p_event and not coalesce(p.is_removed,false)
            ),'[]'::jsonb),
            'finalisations',coalesce((
                select jsonb_agg(jsonb_build_object('division_id',f.division_id,
                    'valid',f.fingerprint = public.tm_result_fingerprint(f.division_id)) order by f.division_id)
                from public.tournament_finalisations f
                join public.tournament_divisions v on v.id = f.division_id and v.event_id = f.event_id
                where f.event_id = p_event and v.is_active is distinct from false and v.cancelled_at is null
            ),'[]'::jsonb),
            'schedule',case when timetable.event_id is not null then jsonb_build_object(
                'revision',timetable.revision,'status',timetable.status,'source_fingerprint',timetable.source_fingerprint,
                'assignments',private.tm_fixed_schedule_assignments(p_event,timetable.assignments),
                'settings',private.tm_fixed_schedule_settings(p_event,timetable.settings),
                'published_revision',timetable.published_revision,
                'published_assignments',private.tm_fixed_schedule_assignments(p_event,timetable.published_assignments)) end
        );
    end if;

    perform private.tm_fixed_schedule_lock_event(p_event);
    event := private.tm_fixed_draw_scope(p_event,p_organisation,true);
    expected := (p_payload->>'p_expected')::integer;
    if expected is null or expected < 0 or source is null or source is distinct from public.tm_source_fingerprint(p_event) then
        raise exception 'The tournament changed. Refresh and review the schedule' using errcode = '40001';
    end if;

    if p_action in ('save_availability','save_schedule') then
        settings := private.tm_fixed_schedule_settings(p_event,p_payload->'p_settings');
        if settings is distinct from p_payload->'p_settings' then
            raise exception 'Check the event court settings' using errcode = '22023';
        end if;
    end if;

    case p_action
        when 'save_availability' then
            revision := private.tm_fixed_schedule_save_availability(event,expected,source,settings,p_payload->'p_days');
            response_status := 'saved';
        when 'save_schedule' then
            revision := private.tm_fixed_schedule_save(p_event,expected,source,p_payload->'p_assignments',
                p_payload->'p_fixtures',settings);
            response_status := 'draft';
        when 'publish_schedule' then
            revision := private.tm_fixed_schedule_publish(p_event,expected,source);
            response_status := 'published';
    end case;

    return jsonb_build_object('organisationId',p_organisation,'eventId',p_event,'action',p_action,
        'revision',revision,'status',response_status);
exception when lock_not_available then
    raise exception 'The tournament changed. Refresh and review the schedule' using errcode = '40001';
end;
$definition$;

revoke all on function private.tm_fixed_schedule_save_availability(public.calendar,integer,text,jsonb,jsonb),
    public.tm_host_schedule(uuid,bigint,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tm_host_schedule(uuid,bigint,text,jsonb) to authenticated;
notify pgrst,'reload schema';
