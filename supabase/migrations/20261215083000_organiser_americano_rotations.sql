-- Reuse the event, membership, player and licence checks installed with the fixed-pair release.
create function private.tm_rotation_scope(p_event bigint,p_organisation uuid,p_public boolean)
returns void language plpgsql set search_path='' as $$
declare
    event public.calendar;
begin
    perform private.tm_fixed_draw_scope(p_event,p_organisation,false);
    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
    event:=private.tm_fixed_draw_scope(p_event,p_organisation,true);
    if p_public and (event.is_visible is distinct from true
        or lower(coalesce(event.event_status,'')) in ('draft','pending','private')
        or coalesce(nullif(event.registration_access,''),'public')<>'public'
        or coalesce(nullif(event.sanction_status,''),'approved')<>'approved') then
        raise exception 'Make the active event public and confirm its sanction first' using errcode='42501';
    end if;
end;
$$;
revoke all on function private.tm_rotation_scope(bigint,uuid,boolean) from public,anon,authenticated,service_role;

-- Rotation preparation uses the same reviewed event-year entrants and private
-- Tournament Manager persistence as fixed-pair draws. Derive any publicly
-- visible names from that roster, and accept only unscheduled, unscored rounds.
create function private.tm_host_rotation_state(
    p_event bigint, p_division uuid, p_review jsonb, p_configuration jsonb, p_state jsonb
) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
    team_mode boolean := p_configuration->>'format' = 'team_americano';
    rounds integer := (p_state->>'rounds')::integer;
    points integer := (p_configuration->>'points')::integer;
    courts integer := (p_state->>'courts')::integer;
    n integer;
    expected integer;
    valid_players integer;
    unique_people integer;
    players jsonb;
    teams jsonb;
    allowed_ids jsonb;
    allowed_pairs jsonb;
    fixtures jsonb;
    rests jsonb;
begin
    if jsonb_typeof(p_state->'players') is distinct from 'array'
        or jsonb_typeof(p_state->'fixtures') is distinct from 'array'
        or coalesce(p_state->>'variant','individual') <> (case when team_mode then 'team' else 'individual' end) then
        raise exception 'Generate a complete Americano rotation';
    end if;
    n := jsonb_array_length(p_state->'players');
    if n < 4 or n > (case when team_mode then 512 else 64 end)
        or n % (case when team_mode then 2 else 4 end) <> 0
        or rounds is null or rounds not between 1 and n-1
        or rounds is distinct from (case when team_mode then n/2 - 1 + (n/2)%2
            else coalesce((p_configuration->>'rounds')::integer,n-1) end)
        or points is null or points < 1 or points is distinct from (p_state->>'points')::integer
        or courts is null or courts not between 1 and n/4
        or courts is distinct from least(n/4,(p_configuration->>'courts')::integer)
        or jsonb_array_length(p_state->'fixtures') <> rounds * (n/4) then
        raise exception 'Rotation settings changed or the round list is incomplete';
    end if;

    with eligible as (
        select r.* from public.event_registrations r
        where r.event_id = p_event and r.division_id = p_division and lower(r.status) not in ('withdrawn','cancelled','canceled')
            and not coalesce(p_review->'excluded','[]'::jsonb) ? r.id::text
            and (lower(r.payment_status) in ('paid','comped') or nullif(btrim(p_review->'exceptions'->>r.id::text),'') is not null)
    ), roster as (
        select id::text id,full_name name,lower(btrim(email)) email from eligible
        union all
        select id::text||':partner',partner_name,lower(btrim(partner_email)) from eligible where team_mode
    )
    select count(r.id),count(distinct nullif(r.email,'')),
        jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'email',r.email) order by requested.ordinal),
        (select case when team_mode then count(distinct array[least(lower(btrim(e.email)),lower(btrim(e.partner_email))),
            greatest(lower(btrim(e.email)),lower(btrim(e.partner_email)))])*2
            else count(distinct lower(btrim(e.email))) end from eligible e)
    into valid_players,unique_people,players,expected
    from jsonb_array_elements(p_state->'players') with ordinality requested(player,ordinal)
    join roster r on r.id = requested.player->>'id' and nullif(btrim(r.name),'') is not null;
    if valid_players <> n or unique_people <> n or expected <> n then
        raise exception 'Include each reviewed eligible entrant once from this division';
    end if;
    select jsonb_object_agg(person->>'id',true) into allowed_ids from jsonb_array_elements(players) person;
    if team_mode then
        if exists (
            select 1 from jsonb_array_elements(players) with ordinality captain(player,ordinal)
            where captain.ordinal % 2 = 1
                and (players->(captain.ordinal::integer)->>'id') is distinct from (captain.player->>'id')||':partner'
        ) then
            raise exception 'Team Americano needs the two registered partners in every pair';
        end if;
        select jsonb_agg(jsonb_build_object('id','team-'||((captain.ordinal+1)/2),
            'name',(captain.player->>'name')||' / '||(players->(captain.ordinal::integer)->>'name'),
            'players',jsonb_build_array(captain.player->>'id',players->(captain.ordinal::integer)->>'id')) order by captain.ordinal)
        into teams from jsonb_array_elements(players) with ordinality captain(player,ordinal) where captain.ordinal % 2 = 1;
        select jsonb_object_agg((team->'players')::text,true) into allowed_pairs from jsonb_array_elements(teams) team;
    end if;

    if exists (
        select 1 from jsonb_to_recordset(p_state->'fixtures')
            f(id text,round integer,court integer,wave integer,one text[],two text[],score jsonb,scheduled_start text,scheduled_end text)
        where f.id is null or f.id !~ ('^r'||f.round||'-m[1-9][0-9]*$')
            or f.round is null or f.round not between 1 and rounds
            or f.court is null or f.court not between 1 and courts or f.wave is null or f.wave < 1
            or f.id is distinct from 'r'||f.round||'-m'||((f.wave-1)::bigint*courts+f.court)
            or ((f.wave-1)::bigint*courts+f.court) > n/4
            or cardinality(f.one) is distinct from 2 or cardinality(f.two) is distinct from 2
            or f.score is not null or f.scheduled_start is not null or f.scheduled_end is not null
            or exists (select 1 from unnest(f.one||f.two) entrant(id)
                where entrant.id is null or not allowed_ids ? entrant.id)
            or (team_mode and (
                not allowed_pairs ? to_jsonb(f.one)::text or not allowed_pairs ? to_jsonb(f.two)::text
            ))
    ) or exists (
        select 1 from jsonb_to_recordset(p_state->'fixtures') f(id text,round integer,one text[],two text[])
        cross join lateral unnest(f.one||f.two) entrant(id)
        group by f.round,entrant.id having count(*) <> 1
    ) or exists (
        select 1 from jsonb_to_recordset(p_state->'fixtures') f(id text) group by f.id having count(*) <> 1
    ) then
        raise exception 'Rotation contains an invalid or repeated player, round or court slot';
    end if;
    if team_mode and exists (
        select 1 from jsonb_to_recordset(p_state->'fixtures') f(one text[],two text[])
        group by least(f.one[1],f.two[1]),greatest(f.one[1],f.two[1]) having count(*) <> 1
    ) then
        raise exception 'Every fixed team must meet each other team once';
    elsif not team_mode and exists (
        select 1 from jsonb_to_recordset(p_state->'fixtures') f(one text[],two text[])
        cross join lateral (values(f.one[1],f.one[2]),(f.two[1],f.two[2])) pair(a,b)
        group by least(pair.a,pair.b),greatest(pair.a,pair.b) having count(*) <> 1
    ) then
        raise exception 'A rotating pair cannot play together more than once';
    end if;

    select jsonb_agg(jsonb_build_object('id',f.id,'round',f.round,'court',f.court,'wave',f.wave,
        'one',f.one,'two',f.two,'score',null) order by f.round,f.wave,f.court)
    into fixtures from jsonb_to_recordset(p_state->'fixtures') f(id text,round integer,court integer,wave integer,one text[],two text[]);
    if team_mode then
        with occupying as (
            select f.round,side.captain from jsonb_to_recordset(fixtures) f(round integer,one text[],two text[])
            cross join lateral (values(f.one[1]),(f.two[1])) side(captain)
        )
        select coalesce(jsonb_agg(jsonb_build_object('round',r,'team_id',team->>'id') order by r),'[]'::jsonb)
        into rests from generate_series(1,rounds) r cross join jsonb_array_elements(teams) team
        left join occupying used on used.round=r and used.captain=team->'players'->>0
        where used.captain is null;
    end if;
    return jsonb_build_object('players',players,'rounds',rounds,'points',points,'courts',courts,'fixtures',fixtures)
        || case when team_mode then jsonb_build_object('variant','team','teams',teams,'rests',rests) else '{}'::jsonb end;
end;
$$;

-- Existing public and tournament-plan bookings are both reservations. Derive
-- possible players for reserved elimination slots from that draw's entrants.
create function private.tm_rotation_court_occupancy(p_event bigint,p_draw uuid)
returns table(court text,starts timestamptz,finishes timestamptz,players text[])
language sql stable set search_path = '' as $$
with event_matches as (
    select m.id,m.draw_id,m.court_name,m.scheduled_start,m.scheduled_end,m.status
    from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id=p_event and d.id<>p_draw and d.status<>'archived' and m.status<>'cancelled'
), saved as (
    select a.key,a.value,
        coalesce(m.draw_id,(select (f->>'draw_id')::uuid from jsonb_array_elements(s.fixtures) f where f->>'id'=a.key limit 1)) owner_draw,
        m.id match_id
    from public.tournament_schedules s
    cross join lateral (
        select key,value from jsonb_each(s.assignments)
        union select key,value from jsonb_each(s.published_assignments)
    ) a left join event_matches m on m.id::text=a.key
    where s.event_id=p_event
)
select m.court_name,m.scheduled_start,coalesce(m.scheduled_end,m.scheduled_start+interval '30 minutes'),public.tm_match_players(m.id)
from event_matches m where m.scheduled_start is not null
union all
select b.value->>'court_name',(b.value->>'scheduled_start')::timestamptz,(b.value->>'scheduled_end')::timestamptz,
    case when b.match_id is not null then public.tm_match_players(b.match_id)
        when b.owner_draw is not null then (
            select array_agg(distinct key) from event_matches m cross join lateral unnest(public.tm_match_players(m.id)) key
            where m.draw_id=b.owner_draw
        )
    end
from saved b where b.owner_draw is distinct from p_draw
    and b.value->>'scheduled_start' is not null and b.value->>'scheduled_end' is not null
$$;

-- Plan complete waves in stored order, using the first conflict-free SAST
-- window. Existing bookings are anchors and are never rescheduled here.
create function private.tm_plan_host_rotation_courts(
    p_event bigint,p_draw uuid,p_division uuid,p_rotation jsonb,p_minutes integer,p_rest integer
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
    matches jsonb;
    occupied jsonb;
    bookings jsonb:='[]'::jsonb;
    tm_dates jsonb;
    legacy_dates jsonb;
    wave record;
    day record;
    last_round integer;
    last_end timestamptz;
    earliest timestamptz;
    proposed_start timestamptz;
    proposed_end timestamptz;
    conflict_end timestamptz;
    duration interval:=make_interval(mins=>p_minutes);
    rest interval:=make_interval(mins=>p_rest);
begin
    if p_minutes is null or p_minutes not between 1 and 1440 or p_rest is null or p_rest not between 0 and 1440 then
        raise exception 'Use whole match and rest minutes within one day';
    end if;
    if jsonb_typeof(p_rotation->'fixtures') is distinct from 'array' or jsonb_array_length(p_rotation->'fixtures')=0 then
        raise exception 'Choose a rotation with saved fixtures';
    end if;

    select jsonb_agg(jsonb_build_object('id',m.id,'fixture',f.id,'round',f.round,'wave',f.wave,'court',f.court,
        'state',m.status,'expected',m.updated_at,'start',m.scheduled_start,'end',m.scheduled_end,
        'actual_court',m.court_name,'players',public.tm_match_players(m.id)) order by f.round,f.wave,f.court)
    into matches
    from jsonb_to_recordset(p_rotation->'fixtures') f(id text,round integer,wave integer,court integer)
    join public.draw_matches m on m.draw_id=p_draw and m.americano_fixture_key=f.id and m.round_number=f.round and m.stage='group';
    if jsonb_array_length(matches) is distinct from jsonb_array_length(p_rotation->'fixtures')
        or (select count(*) from public.draw_matches where draw_id=p_draw)<>jsonb_array_length(p_rotation->'fixtures')
        or exists (
            select 1 from jsonb_to_recordset(matches) m(id uuid,round integer,wave integer,court integer,state text,
                actual_court text,"start" timestamptz,"end" timestamptz)
            where m.round is null or m.round<1 or m.wave is null or m.wave<1 or m.court is null or m.court<1
                or m.state not in ('pending','scheduled','in_progress','completed')
                or (m."start" is null)<>(m."end" is null)
                or m."start" is not null and (m."end"<=m."start" or m.actual_court is distinct from 'Court '||m.court)
        ) or exists (
            select 1 from jsonb_to_recordset(matches) m(id uuid,round integer,wave integer,court integer)
            group by m.round,m.wave,m.court having count(*)>1
        ) or exists (
            select 1 from jsonb_to_recordset(matches) m(id uuid) group by m.id having count(*)>1
        ) or exists (
            select 1 from jsonb_to_recordset(matches) m(round integer,wave integer,players text[])
            cross join lateral unnest(m.players) player(key) group by m.round,m.wave,player.key having count(*)>1
        ) then
        raise exception 'The saved rotation fixtures or existing courts need review';
    end if;

    select settings->'divisionDays'->p_division::text into tm_dates from public.tournament_workspace where event_id=p_event;
    select state->'workflow'->'play_dates' into legacy_dates from public.draw_player_reviews
        where event_id=p_event and division_id=p_division;
    select coalesce(jsonb_agg(to_jsonb(o)),'[]'::jsonb) into occupied from private.tm_rotation_court_occupancy(p_event,p_draw) o;
    for wave in
        select m.round,m.wave,max(m.court) highest_court,
            count(*) filter(where m."start" is null) unbooked,count(distinct m."start") starts_count,count(distinct m."end") ends_count,
            min(m."start") booked_start,max(m."end") booked_end,
            jsonb_agg(to_jsonb(m) order by m.court) filter(where m."start" is null) new_matches
        from jsonb_to_recordset(matches) m(
            id uuid,fixture text,round integer,wave integer,court integer,state text,expected timestamptz,
            "start" timestamptz,"end" timestamptz,players text[]
        )
        group by m.round,m.wave order by m.round,m.wave
    loop
        if wave.unbooked>0 and exists (
            select 1 from jsonb_to_recordset(matches) m(round integer,wave integer,state text)
            where m.state in ('completed','in_progress') and (m.round,m.wave)>=(wave.round,wave.wave)
        ) then
            raise exception 'Review the missing court times in a played or live wave before assigning the rest';
        end if;
        earliest:=last_end+case when last_round<>wave.round then rest else interval '0' end;
        if wave.starts_count>1 or wave.ends_count>1 or (wave.booked_start is not null and wave.booked_start<earliest) then
            raise exception 'Existing bookings do not leave a complete window for the rotation waves and rest';
        end if;
        proposed_start:=null;
        proposed_end:=null;
        if wave.unbooked=0 then
            proposed_start:=wave.booked_start;
            proposed_end:=wave.booked_end;
        else
            for day in
                select (p.play_date+p.start_time) at time zone 'Africa/Johannesburg' opens,
                    (p.play_date+p.end_time) at time zone 'Africa/Johannesburg' closes
                from public.event_play_days p where p.event_id=p_event and p.is_active and not coalesce(p.is_removed,false)
                    and p.courts_count>=wave.highest_court and p.end_time>p.start_time
                    and (jsonb_typeof(tm_dates) is distinct from 'array' or tm_dates='[]'::jsonb or tm_dates ? p.play_date::text)
                    and (jsonb_typeof(legacy_dates) is distinct from 'array' or legacy_dates ? p.play_date::text)
                order by p.play_date
            loop
                proposed_start:=coalesce(wave.booked_start,greatest(day.opens,earliest));
                proposed_end:=coalesce(wave.booked_end,proposed_start+duration);
                while proposed_start>=day.opens and proposed_end<=day.closes loop
                    select max(o.finishes) into conflict_end
                    from jsonb_to_recordset(occupied) o(court text,starts timestamptz,finishes timestamptz,players text[])
                    cross join jsonb_to_recordset(wave.new_matches) m(court integer,players text[])
                    where o.starts<proposed_end and o.finishes>proposed_start
                        and (o.court='Court '||m.court or o.players is null or o.players && m.players);
                    if conflict_end is null then exit; end if;
                    if wave.booked_start is not null then
                        proposed_start:=null;
                        exit;
                    end if;
                    proposed_start:=conflict_end;
                    proposed_end:=proposed_start+duration;
                end loop;
                if proposed_start>=day.opens and proposed_end<=day.closes then exit; end if;
                proposed_start:=null;
            end loop;
            if proposed_start is null then raise exception 'There is no available playing window for the remaining rotation waves'; end if;
            bookings:=bookings||(
                select jsonb_agg(jsonb_build_object('matchId',m.id,'fixture',m.fixture,'round',m.round,'wave',m.wave,
                    'court','Court '||m.court,'starts',proposed_start,'finishes',proposed_end,'expected',m.expected) order by m.court)
                from jsonb_to_recordset(wave.new_matches) m(id uuid,fixture text,round integer,wave integer,court integer,expected timestamptz)
            );
        end if;
        last_end:=proposed_end;
        last_round:=wave.round;
    end loop;
    return bookings;
end;
$$;

-- Draft court plans are private even when a draw is shared through its old
-- public-preview link. They become reservations only on checked publication.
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

create function private.tm_rotation_owned_by_timetable(p_event bigint,p_draw uuid)
returns boolean language sql stable set search_path = '' as $$
    select exists(
        select 1 from public.tournament_schedules s where s.event_id=p_event and (
            exists(select 1 from jsonb_array_elements(s.fixtures) f where f->>'draw_id'=p_draw::text)
            or exists(select 1 from public.draw_matches m where m.draw_id=p_draw and
                (s.assignments ? m.id::text or s.published_assignments ? m.id::text))
        )
    )
$$;

create function private.tm_project_rotation_courts(p_draw uuid,p_bookings jsonb) returns integer
language plpgsql set search_path = '' as $$
declare
    updated timestamptz:=clock_timestamp();
    changed integer;
begin
    update public.draw_matches m set court_name=b.court,
        scheduled_start=b.starts,scheduled_end=b.finishes,status='scheduled',updated_at=updated
    from jsonb_to_recordset(p_bookings) b("matchId" uuid,court text,starts timestamptz,finishes timestamptz,expected timestamptz)
    where m.id=b."matchId" and m.draw_id=p_draw and m.updated_at=b.expected
        and m.status in ('pending','scheduled') and m.scheduled_start is null and m.scheduled_end is null;
    get diagnostics changed=row_count;
    if changed<>jsonb_array_length(p_bookings) then raise exception 'A reviewed match could not be booked'; end if;

    update public.draws d set scoring_rules=jsonb_set(d.scoring_rules,'{americano,fixtures}',(
        select jsonb_agg(case when b.fixture is null then f.item
            else f.item||jsonb_build_object('scheduled_start',b.starts,'scheduled_end',b.finishes) end order by f.ord)
        from jsonb_array_elements(d.scoring_rules->'americano'->'fixtures') with ordinality f(item,ord)
        left join jsonb_to_recordset(p_bookings) b(fixture text,starts timestamptz,finishes timestamptz) on b.fixture=f.item->>'id'
    )),updated_at=updated where d.id=p_draw;
    return changed;
end;
$$;

-- Confirm the saved selections rather than generating a different plan when a
-- court elsewhere becomes free. Refuse stale players/fixtures and new clashes.
create function private.tm_validate_rotation_draft_schedule(p_event bigint,p_draw uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
    d public.draws;
    plan private.host_rotation_draft_schedules;
    versions jsonb;
    modern_dates jsonb;
    legacy_dates jsonb;
    changed boolean;
begin
    select * into plan from private.host_rotation_draft_schedules where draw_id=p_draw for update;
    if not found then return null; end if;
    select * into d from public.draws where id=p_draw and event_id=p_event;
    perform 1 from public.calendar c join public.organisations o on o.id=c.organisation_id
        where c.id=p_event and c.organisation_id=plan.organisation_id and o.status='approved'
        and c.is_visible is true and c.is_manual is true and c.event_status is distinct from 'cancelled' for share of c,o;
    if not found or d.id is null or d.status<>'draft' or d.format<>'americano' or d.draw_kind<>'main' then
        raise exception 'Choose the private main rotation and make its event public before publishing the court times';
    end if;
    if private.tm_rotation_owned_by_timetable(p_event,p_draw) then
        raise exception 'This rotation belongs to the Tournament Manager schedule. Keep its reserved courts there';
    end if;

    perform 1 from public.draw_matches where draw_id=p_draw order by id for update;
    perform 1 from public.event_play_days where event_id=p_event order by play_date for share;
    perform 1 from public.draw_player_reviews where event_id=p_event and division_id=d.division_id for share;
    select jsonb_object_agg(id::text,updated_at) into versions from public.draw_matches where draw_id=p_draw;
    select settings->'divisionDays'->d.division_id::text into modern_dates from public.tournament_workspace where event_id=p_event;
    select state->'workflow'->'play_dates' into legacy_dates from public.draw_player_reviews
        where event_id=p_event and division_id=d.division_id;

    if plan.match_versions is distinct from versions
        or jsonb_array_length(plan.bookings) is distinct from (select count(*)::integer from public.draw_matches where draw_id=p_draw)
        or (select count(distinct b->>'matchId') from jsonb_array_elements(plan.bookings) b)<>jsonb_array_length(plan.bookings)
        or jsonb_array_length(plan.bookings)=0 then
        raise exception 'The saved draft court plan no longer matches the fixtures. Review the private court times again';
    end if;
    with booked as (
        select b.*,public.tm_match_players(m.id) people
        from jsonb_to_recordset(plan.bookings) b("matchId" uuid,fixture text,round integer,wave integer,court text,
                starts timestamptz,finishes timestamptz,expected timestamptz)
        left join public.draw_matches m on m.id=b."matchId" and m.draw_id=p_draw
    ), occupied as materialized (
        select * from private.tm_rotation_court_occupancy(p_event,p_draw)
    ), waves as (
        select b.round,b.wave,min(b.starts) first_start,max(b.finishes) last_finish,
            count(distinct b.starts) start_count,count(distinct b.finishes) finish_count,
            lag(max(b.finishes)) over(order by b.round,b.wave) previous_finish,
            lag(b.round) over(order by b.round,b.wave) previous_round
        from booked b group by b.round,b.wave
    )
    select exists (
        select 1 from booked b
        left join public.draw_matches m on m.id=b."matchId" and m.draw_id=p_draw
        left join jsonb_to_recordset(d.scoring_rules->'americano'->'fixtures') f(id text,round integer,wave integer,court integer)
            on f.id=m.americano_fixture_key
        where m.id is null or m.updated_at is distinct from b.expected or m.status<>'pending'
            or m.scheduled_start is not null or m.scheduled_end is not null
            or f.id is distinct from b.fixture or f.round is distinct from b.round or f.wave is distinct from b.wave
            or b.court is distinct from 'Court '||f.court
            or b.starts is null or b.finishes is null or b.finishes-b.starts<>make_interval(mins=>plan.match_minutes)
            or not exists (
                select 1 from public.event_play_days day where day.event_id=p_event and day.is_active
                    and not coalesce(day.is_removed,false) and day.courts_count>=f.court and day.end_time>day.start_time
                    and b.starts>=(day.play_date+day.start_time) at time zone 'Africa/Johannesburg'
                    and b.finishes<=(day.play_date+day.end_time) at time zone 'Africa/Johannesburg'
                    and (jsonb_typeof(modern_dates) is distinct from 'array' or modern_dates='[]' or modern_dates ? day.play_date::text)
                    and (jsonb_typeof(legacy_dates) is distinct from 'array' or legacy_dates ? day.play_date::text)
            ) or exists (
                select 1 from occupied o
                where o.starts<b.finishes and o.finishes>b.starts and (o.court=b.court or o.players is null or o.players && b.people)
            )
    ) or exists (
        select 1 from waves w where w.start_count<>1 or w.finish_count<>1
            or w.first_start<w.previous_finish+case when w.previous_round<>w.round then make_interval(mins=>plan.rest_minutes) else interval '0' end
    ) into changed;
    if changed then raise exception 'A saved draft court time is no longer available. Review the private plan again'; end if;
    return plan.bookings;
end;
$$;

-- Alternate legacy writers cannot silently publish a staged plan without its
-- durable projection. They may publish an ordinary unscheduled draft as before.
create function private.tm_guard_rotation_draft_publication() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if exists (
        select 1 from private.host_rotation_draft_schedules plan
        cross join lateral jsonb_to_recordset(plan.bookings) b("matchId" uuid,fixture text,court text,starts timestamptz,finishes timestamptz)
        left join public.draw_matches m on m.id=b."matchId" and m.draw_id=new.id and m.americano_fixture_key=b.fixture
        left join jsonb_to_recordset(new.scoring_rules->'americano'->'fixtures') f(id text,scheduled_start timestamptz,scheduled_end timestamptz)
            on f.id=b.fixture
        where plan.draw_id=new.id and (
            not exists(select 1 from public.calendar c where c.id=new.event_id and c.organisation_id=plan.organisation_id)
            or m.id is null or m.court_name is distinct from b.court
            or m.scheduled_start is distinct from b.starts or m.scheduled_end is distinct from b.finishes
            or f.scheduled_start is distinct from b.starts or f.scheduled_end is distinct from b.finishes
        )
    ) then
        raise exception 'Publish this private court plan from the reviewed Tournament Manager draw';
    end if;
    return new;
end;
$$;
create trigger tm_guard_rotation_draft_publication
before update of status on public.draws for each row
when (old.status='draft' and new.status in ('published','in_progress','completed'))
execute function private.tm_guard_rotation_draft_publication();

create function public.tm_host_rotation_schedule(p_organisation uuid,p_event bigint,p_action text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    d public.draws;
    selected_draw uuid:=(p_payload->>'p_draw')::uuid;
    division uuid;
    p_minutes integer:=(p_payload->>'p_minutes')::integer;
    p_rest integer:=(p_payload->>'p_rest')::integer;
    versions jsonb;
    bookings jsonb;
    reviewed text;
    plan private.host_rotation_draft_schedules;
    changed integer;
begin
    if p_action is null
        or p_action not in ('preview_rotation_schedule','apply_rotation_schedule','read_draft_rotation_schedule','discard_draft_rotation_schedule') then
        raise exception 'Rotation court scheduling requires the reviewed event host' using errcode='42501';
    end if;
    perform private.tm_rotation_scope(p_event,p_organisation,false);

    select x.division_id into division from public.draws x join public.tournament_divisions v on v.id=x.division_id and v.event_id=x.event_id
        where x.id=selected_draw and x.event_id=p_event and x.format='americano' and x.draw_kind='main' and v.cancelled_at is null and v.is_active is distinct from false;
    if division is null then raise exception 'Choose the exact Americano division in this event' using errcode='42501'; end if;
    -- Take the legacy shared division lock before the court lock to avoid
    -- crossing save_americano_draw, which locks the rotation before courts.
    perform pg_advisory_xact_lock(hashtextextended(division::text,0));
    perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
    select x.* into d from public.draws x join public.tournament_divisions v on v.id=x.division_id and v.event_id=x.event_id
        where x.id=selected_draw and x.event_id=p_event and x.division_id=division and x.format='americano'
            and x.draw_kind='main' and v.cancelled_at is null and v.is_active is distinct from false for update of x for share of v;
    if d.id is null or d.status not in ('draft','published','in_progress') or d.updated_at is null
        or d.updated_at is distinct from (p_payload->>'p_expected')::timestamptz then
        raise exception 'The Americano rotation changed. Reload and review the courts';
    end if;
    if d.status<>'draft' then perform private.tm_rotation_scope(p_event,p_organisation,true); end if;
    if d.status<>'draft' and p_action in ('read_draft_rotation_schedule','discard_draft_rotation_schedule') then
        raise exception 'Choose the private draft or the public Americano rotation for this action' using errcode='42501';
    end if;
    perform 1 from public.draw_matches where draw_id=d.id order by id for update;
    perform 1 from public.event_play_days where event_id=p_event order by play_date for share;
    perform 1 from public.draw_player_reviews where event_id=p_event and division_id=d.division_id for share;
    select jsonb_object_agg(id::text,updated_at) into versions from public.draw_matches where draw_id=d.id;
    if p_payload->'p_match_versions' is distinct from versions then
        raise exception 'The rotation fixtures changed. Refresh before planning courts';
    end if;
    select * into plan from private.host_rotation_draft_schedules where draw_id=d.id for update;
    if p_action='discard_draft_rotation_schedule' then
        delete from private.host_rotation_draft_schedules where draw_id=d.id;
        if found then
            update public.draws set updated_at=clock_timestamp() where id=d.id;
            perform public.tm_log(p_event,'rotation.draft_courts_discarded',jsonb_build_object('draw_id',d.id));
        end if;
        return jsonb_build_object('organisationId',p_organisation,'eventId',p_event::text,'drawId',d.id,'divisionId',d.division_id,
            'action',p_action,'bookings','[]'::jsonb,'review','');
    end if;
    if p_action='read_draft_rotation_schedule' then
        return jsonb_build_object('organisationId',p_organisation,'eventId',p_event::text,'drawId',d.id,'divisionId',d.division_id,
            'action',p_action,'bookings',case when plan.organisation_id=p_organisation then plan.bookings else '[]'::jsonb end,'review','',
            'hasPlan',plan.draw_id is not null,'stale',plan.draw_id is not null and
                (plan.organisation_id is distinct from p_organisation or plan.match_versions is distinct from versions),
            'matchMinutes',case when plan.organisation_id=p_organisation then plan.match_minutes end,
            'restMinutes',case when plan.organisation_id=p_organisation then plan.rest_minutes end);
    end if;
    if private.tm_rotation_owned_by_timetable(p_event,d.id) then
        raise exception 'This rotation belongs to the Tournament Manager schedule. Use that schedule to keep its reserved courts';
    end if;
    if d.status='draft' and (exists (
        select 1 from public.draw_matches where draw_id=d.id and
            (scheduled_start is not null or scheduled_end is not null or status<>'pending')
    ) or exists (
        select 1 from jsonb_array_elements(d.scoring_rules->'americano'->'fixtures') f
        where f->>'scheduled_start' is not null or f->>'scheduled_end' is not null
    )) then
        raise exception 'This draft already has legacy court times. Review it in the original draw schedule';
    end if;
    bookings:=private.tm_plan_host_rotation_courts(p_event,d.id,d.division_id,d.scoring_rules->'americano',p_minutes,p_rest);
    reviewed:=md5(jsonb_build_array(d.id,d.updated_at,versions,p_minutes,p_rest,bookings)::text);

    if p_action='apply_rotation_schedule' then
        if (p_payload->>'p_review') is distinct from reviewed then
            raise exception 'The court plan changed. Preview the current times before saving';
        end if;
        if jsonb_array_length(bookings)=0 then raise exception 'Every rotation match already has a court time'; end if;
        if d.status='draft' then
            if jsonb_array_length(bookings) is distinct from (select count(*)::integer from public.draw_matches where draw_id=d.id) then
                raise exception 'Review the complete draft rotation before saving court times';
            end if;
            insert into private.host_rotation_draft_schedules(draw_id,organisation_id,match_versions,bookings,match_minutes,rest_minutes)
            values(d.id,p_organisation,versions,bookings,p_minutes,p_rest)
            on conflict(draw_id) do update set organisation_id=excluded.organisation_id,
                match_versions=excluded.match_versions,bookings=excluded.bookings,
                match_minutes=excluded.match_minutes,rest_minutes=excluded.rest_minutes;
            update public.draws set updated_at=clock_timestamp() where id=d.id;
            perform public.tm_log(p_event,'rotation.draft_courts_saved',jsonb_build_object('draw_id',d.id,'matches',jsonb_array_length(bookings)));
        else
            changed:=private.tm_project_rotation_courts(d.id,bookings);
            perform public.tm_log(p_event,'rotation.courts_saved',jsonb_build_object('draw_id',d.id,'matches',changed));
        end if;
    end if;
    return jsonb_build_object('organisationId',p_organisation,'eventId',p_event::text,'drawId',d.id,'divisionId',d.division_id,
        'action',p_action,'bookings',bookings,'review',reviewed);
end;
$$;

revoke all on function private.tm_rotation_owned_by_timetable(bigint,uuid),
    private.tm_project_rotation_courts(uuid,jsonb),private.tm_validate_rotation_draft_schedule(bigint,uuid),
    private.tm_guard_rotation_draft_publication() from public,anon,authenticated,service_role;

revoke all on function private.tm_rotation_court_occupancy(bigint,uuid),
    private.tm_plan_host_rotation_courts(bigint,uuid,uuid,jsonb,integer,integer),
    public.tm_host_rotation_schedule(uuid,bigint,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tm_host_rotation_schedule(uuid,bigint,text,jsonb) to authenticated;

create function public.tm_host_rotation_preparation(
    p_organisation uuid, p_event bigint, p_action text, p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    c public.tournament_confirmations;
    d public.draws;
    v_division uuid;
    requested_draw uuid;
    v_configuration jsonb;
    stored_rotation jsonb;
    rotation jsonb;
    expected_revision integer;
    bookings jsonb;
    rules jsonb;
begin
    if p_organisation is null or p_event is null or p_action is null
        or p_action not in ('confirm','save_draw','publish_draw') then
        raise exception 'This rotation action requires the event host' using errcode='42501';
    end if;
    if jsonb_typeof(p_payload) is distinct from 'object' then
        raise exception 'Provide the reviewed rotation action details' using errcode='22023';
    end if;
    perform private.tm_rotation_scope(p_event,p_organisation,p_action='publish_draw');

    if p_action='publish_draw' then
        requested_draw := (p_payload->>'p_draw')::uuid;
        select draw.division_id into v_division from public.draws draw
        where draw.id=requested_draw and draw.event_id=p_event and draw.draw_kind='main' and draw.format='americano';
        if not found then
            raise exception 'Choose the reviewed main rotation in this event' using errcode='42501';
        end if;
    else
        v_division := (p_payload->>'p_division')::uuid;
        expected_revision := (p_payload->>'p_expected')::integer;
    end if;
    if p_action <> 'confirm' then
        if not exists (select from public.tournament_divisions division where division.id=v_division and division.event_id=p_event) then
            raise exception 'Choose an active division in the reviewed event' using errcode='42501';
        end if;
        perform pg_advisory_xact_lock(hashtextextended(v_division::text,0));
        perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
    end if;
    perform private.tm_fixed_draw_lock_division(p_event,v_division);
    if exists(select from public.draws x where x.division_id=v_division and x.status in ('published','in_progress','completed'))
        or exists(select from public.tournament_finalisations t where t.division_id=v_division) then
        raise exception 'Published or finalised preparation is locked';
    end if;
    select confirmation.* into c from public.tournament_confirmations confirmation
    where confirmation.event_id=p_event and confirmation.division_id=v_division for update;
    if c.players_confirmed_at is null or c.players_fingerprint is distinct from public.tm_player_fingerprint(v_division)
        or c.review->>'_host_licences' is distinct from private.tm_fixed_draw_licences(p_event,v_division) then
        raise exception 'Confirm the current player list first';
    end if;
    if p_action <> 'publish_draw' and c.revision is distinct from expected_revision then
        raise exception 'Preparation changed elsewhere. Reload.' using errcode='40001';
    end if;

    if p_action='confirm' then
        v_configuration := p_payload->'p_payload';
        if p_payload->>'p_kind' is distinct from 'format' or jsonb_typeof(v_configuration) is distinct from 'object'
            or coalesce(v_configuration->>'format','') not in ('americano','team_americano')
            or coalesce((v_configuration->>'points')::integer,0)<1
            or coalesce((v_configuration->>'courts')::integer,0) not between 1 and 128
            or (v_configuration->>'rounds' is not null and (v_configuration->>'rounds')::integer not between 1 and 63) then
            raise exception 'Check the Americano format, rounds, rally points and courts' using errcode='22023';
        end if;
        select jsonb_object_agg(key,value) into v_configuration from jsonb_each(v_configuration)
        where key in ('format','points','courts','rounds','sets_to_win','ranking_source');
        update public.tournament_confirmations t set configuration=v_configuration,
            review=t.review-'native_seeding',format_confirmed_at=clock_timestamp(),seeds_confirmed_at=null,
            revision=t.revision+1,updated_by=auth.uid()
        where t.event_id=p_event and t.division_id=v_division;
        perform public.tm_log(p_event,'format.confirmed',jsonb_build_object('division_id',v_division));
    else
        -- Bind the action to the reviewed draft, including child fixtures
        -- and the frozen roster used for exact player identity.
        select draw.* into d from public.draws draw
        where draw.event_id=p_event and draw.division_id=v_division and draw.draw_kind='main' for update;
        if d.id is not null then
            perform 1 from public.draw_groups g where g.draw_id=d.id order by g.id for share nowait;
            perform 1 from public.draw_entries e where e.draw_id=d.id order by e.id for share nowait;
            perform 1 from public.draw_matches m where m.draw_id=d.id order by m.id for share nowait;
        end if;
        if private.tm_fixed_draw_token(d.id) is distinct from (p_payload->>'p_draw_token')
            or (d.id is not null and (d.status is distinct from 'draft' or d.published_at is not null or d.completed_at is not null)) then
            raise exception 'The saved draw changed. Reload and review the draft again' using errcode='40001';
        end if;
        if c.format_confirmed_at is null or coalesce(c.configuration->>'format','') not in ('americano','team_americano') then
            raise exception 'Confirm the rotation format before saving';
        end if;

        if p_action='save_draw' then
            if p_payload->'p_draw'->>'format' is distinct from 'americano' then
                raise exception 'Generate a complete Americano rotation' using errcode='22023';
            end if;
            if exists (select from private.host_rotation_draft_schedules plan where plan.draw_id=d.id) then
                raise exception 'Discard the reviewed rotation court plan before replacing the draft' using errcode='40001';
            end if;
            rotation := private.tm_host_rotation_state(p_event,v_division,c.review,c.configuration,p_payload->'p_draw'->'rotation');
            if d.id is not null then
                if d.format<>'americano' then
                    perform private.tm_fixed_draw_lock_draft(p_event,d.id,p_payload->>'p_draw_token',true);
                end if;
                if private.tm_rotation_owned_by_timetable(p_event,d.id) or exists (
                    select from public.draw_matches m where m.draw_id=d.id and (
                        m.status not in ('pending','walkover') or m.scheduled_start is not null or m.scheduled_end is not null
                        or m.actual_start is not null or m.actual_finish is not null or m.result_summary is not null
                        or exists(select from public.draw_match_sets s where s.match_id=m.id))
                ) then raise exception 'Review the existing schedule or results before replacing this draft'; end if;
                delete from public.draw_matches where draw_id=d.id;
                delete from public.draw_entries where draw_id=d.id;
                delete from public.draw_groups where draw_id=d.id;
            end if;
            rules:=jsonb_build_object('americano',rotation,'preparation_revision',c.revision);
            if d.id is null then
                insert into public.draws(event_id,division_id,draw_kind,format,status,seeding_method,scoring_rules,generated_at)
                values(p_event,v_division,'main','americano','draft','random',rules,now()) returning * into d;
            else
                update public.draws set format='americano',seeding_method='random',scoring_rules=rules,
                    group_count=null,advancers_per_group=null,generated_at=now(),updated_at=clock_timestamp()
                where id=d.id returning * into d;
            end if;
            insert into public.draw_matches(draw_id,americano_fixture_key,stage,round_code,round_label,round_number,
                bracket_position,status,court_name)
            select d.id,f.id,'group','americano_r'||f.round,
                case when rotation->>'variant'='team' then 'Team Americano' else 'Americano' end||' · Round '||f.round,
                f.round,f.wave,'pending','Court '||f.court
            from jsonb_to_recordset(rotation->'fixtures') f(id text,round integer,wave integer,court integer);
            perform public.tm_log(p_event,'draw.saved',jsonb_build_object('division_id',v_division,'draw_id',d.id));
        else
            if d.id is distinct from requested_draw or d.format is distinct from 'americano' then
                raise exception 'Choose the reviewed main rotation in this division' using errcode='40001';
            end if;
            stored_rotation := private.draw_rules_with_saved_roster(d.id,d.scoring_rules)->'americano';
            rotation := private.tm_host_rotation_state(p_event,v_division,c.review,c.configuration,stored_rotation);
            if rotation is distinct from stored_rotation
                or exists (select from public.draw_groups g where g.draw_id=d.id)
                or exists (select from public.draw_entries e where e.draw_id=d.id)
                or exists (
                    select from public.draw_matches m
                    left join jsonb_to_recordset(rotation->'fixtures') f(id text,round integer,court integer,wave integer)
                        on f.id=m.americano_fixture_key and f.round=m.round_number and f.wave=m.bracket_position
                           and 'Court '||f.court=m.court_name
                    where m.draw_id=d.id and (
                        f.id is null or m.stage <> 'group' or m.status <> 'pending' or m.group_id is not null
                        or m.entry_one_id is not null or m.entry_two_id is not null
                        or m.winner_entry_id is not null or m.loser_entry_id is not null
                        or m.winner_to_match_id is not null or m.winner_to_slot is not null
                        or m.loser_to_match_id is not null or m.loser_to_slot is not null
                        or m.scheduled_start is not null or m.scheduled_end is not null
                        or m.actual_start is not null or m.actual_finish is not null
                        or m.result_type is not null or m.result_summary is not null
                        or exists(select from public.draw_match_sets s where s.match_id=m.id)
                    )
                ) or exists (
                    select from public.draw_matches m where m.draw_id=d.id
                    having count(*) <> jsonb_array_length(rotation->'fixtures')
                        or count(distinct m.americano_fixture_key) <> jsonb_array_length(rotation->'fixtures')
                ) then
                raise exception 'The stored rotation fixtures changed. Generate a fresh preview' using errcode='40001';
            end if;
            if d.updated_at is distinct from (p_payload->>'p_expected')::timestamptz
                or d.scoring_rules->>'preparation_revision' is distinct from c.revision::text then
                raise exception 'Preparation changed. Generate and save a fresh preview' using errcode='40001';
            end if;
            bookings:=private.tm_validate_rotation_draft_schedule(p_event,d.id);
            if bookings is not null then
                perform private.tm_project_rotation_courts(d.id,bookings);
            end if;
            update public.draws set status='published',published_at=now(),updated_at=clock_timestamp() where id=d.id;
            if bookings is not null then
                delete from private.host_rotation_draft_schedules where draw_id=d.id;
                perform public.tm_log(p_event,'rotation.draft_courts_published',jsonb_build_object('draw_id',d.id,'matches',jsonb_array_length(bookings)));
            end if;
            perform public.tm_log(p_event,'draw.published',jsonb_build_object('division_id',v_division));
        end if;
    end if;
    return jsonb_build_object('organisationId',p_organisation,'eventId',p_event::text,'action',p_action,
        'divisionId',v_division,'drawId',d.id);
exception when lock_not_available then
    raise exception 'The saved draw changed. Reload and review the draft again' using errcode='40001';
end;
$$;

revoke all on function private.tm_host_rotation_state(bigint,uuid,jsonb,jsonb,jsonb),
    public.tm_host_rotation_preparation(uuid,bigint,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tm_host_rotation_preparation(uuid,bigint,text,jsonb) to authenticated;

-- Score exactly one reviewed rotation fixture in the two existing durable
-- representations. Keep the ordinary Tournament Manager permission and the
-- public RPC signature when sharing its rotation writer with the host gateway.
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

create function public.tm_host_rotation_result(
    p_organisation uuid,p_event bigint,p_action text,p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    d public.draws;
    m public.draw_matches;
    proposed_score jsonb:=p_payload->'p_score';
    fixture jsonb;
    rotation jsonb;
    total integer;
    correction boolean;
    verdict text;
    reason text:=nullif(btrim(p_payload->>'p_reason'),'');
    expected timestamptz:=(p_payload->>'p_expected')::timestamptz;
begin
    if p_action is null or p_action not in ('record_rotation_score','complete_rotation') then
        raise exception 'Rotation results require the reviewed event host' using errcode='42501';
    end if;
    perform private.tm_rotation_scope(p_event,p_organisation,true);

    select x.* into d from public.draws x join public.tournament_divisions v on v.id=x.division_id and v.event_id=x.event_id
        where x.id=(p_payload->>'p_draw')::uuid and x.event_id=p_event and x.draw_kind='main'
        and x.format='americano' and v.cancelled_at is null and v.is_active is distinct from false for update of x for share of v;
    if d.id is null then raise exception 'Choose the published Americano draw in this event' using errcode='42501'; end if;
    if expected is null or expected is distinct from d.updated_at or d.status not in ('published','in_progress') then
        raise exception 'The Americano draw changed or is closed. Reload before continuing';
    end if;
    rotation:=d.scoring_rules->'americano';
    total:=(rotation->>'points')::integer;
    if jsonb_typeof(rotation->'fixtures') is distinct from 'array' or total is null or total<1 then
        raise exception 'The published draw has no valid rotation fixtures';
    end if;

    if p_action='record_rotation_score' then
        select * into m from public.draw_matches where id=(p_payload->>'p_match')::uuid
            and draw_id=d.id and stage='group' and americano_fixture_key is not null for update;
        if m.id is null or (p_payload->>'p_expected_match')::timestamptz is null
            or m.updated_at is distinct from (p_payload->>'p_expected_match')::timestamptz
            or m.status not in ('pending','scheduled','in_progress','completed') then
            raise exception 'The reviewed rotation match changed or belongs to another draw';
        end if;
        select f into fixture from jsonb_array_elements(rotation->'fixtures') f where f->>'id'=m.americano_fixture_key;
        if fixture is null or (fixture->>'round')::integer is distinct from m.round_number then
            raise exception 'The reviewed match is not in this rotation';
        end if;
        correction:=m.status='completed';
        if (correction and not private.tm_valid_rotation_score(fixture->'score',total,true))
            or (not correction and fixture->'score' is not null and fixture->'score'<>'null'::jsonb) then
            raise exception 'The stored fixture and score disagree. Ask a Tournament Manager administrator to repair this result';
        end if;
        if correction and (reason is null or length(reason)>500) then
            raise exception 'Record a correction reason of up to 500 characters';
        end if;
        if not private.tm_valid_rotation_score(proposed_score,total) then
            raise exception 'Both scores must add up to %',total;
        end if;
        perform private.tm_store_rotation_score(d.id,m.id,proposed_score);
        -- Starting the rotation only changes its own status. Keep all courts,
        -- play windows, participant identities and ranking settings as stored.
        update public.draws set status='in_progress' where id=d.id and status='published';
        insert into public.draw_match_audit(match_id,action,before_state,after_state,actor_email)
        values(m.id,case when correction then 'score_corrected' else 'score_recorded' end,
            jsonb_build_object('status',m.status,'score',fixture->'score'),
            jsonb_build_object('status','completed','score',proposed_score,'reason',case when correction then reason end),
            auth.email());
        perform public.tm_log(p_event,case when correction then 'result.corrected' else 'result.recorded' end,
            jsonb_build_object('draw_id',d.id,'match_id',m.id,'reason',case when correction then reason end));
        verdict:='in_progress';
    else
        perform 1 from public.draw_matches where draw_id=d.id order by id for update;
        if p_payload->'p_match_versions' is distinct from (
            select coalesce(jsonb_object_agg(x.id::text,x.updated_at),'{}'::jsonb) from public.draw_matches x where x.draw_id=d.id
        ) then
            raise exception 'The reviewed match list changed. Refresh before completing';
        end if;
        if jsonb_array_length(rotation->'fixtures')=0 or exists (
            select 1 from jsonb_array_elements(rotation->'fixtures') f
            left join public.draw_matches x on x.draw_id=d.id and x.americano_fixture_key=f->>'id'
            where x.id is null or x.stage<>'group' or x.status<>'completed'
                or (f->>'round')::integer is distinct from x.round_number
                or not private.tm_valid_rotation_score(f->'score',total,true)
        ) or exists (
            select 1 from public.draw_matches x where x.draw_id=d.id
            having count(*)<>jsonb_array_length(rotation->'fixtures')
                or count(distinct x.americano_fixture_key)<>jsonb_array_length(rotation->'fixtures')
        ) or exists (
            select 1 from jsonb_array_elements(rotation->'fixtures') f group by f->>'id' having count(*)<>1
        ) then
            raise exception 'Score every match in this rotation before completing';
        end if;
        update public.draws set status='completed',completed_at=now(),updated_at=clock_timestamp() where id=d.id;
        perform public.tm_log(p_event,'rotation.completed',jsonb_build_object('draw_id',d.id,'division_id',d.division_id));
        verdict:='completed';
    end if;
    return jsonb_build_object('organisationId',p_organisation,'eventId',p_event::text,'action',p_action,'drawId',d.id,
        'divisionId',d.division_id,'matchId',m.id,'status',verdict);
end;
$$;

revoke all on function private.tm_valid_rotation_score(jsonb,integer,boolean),
    private.tm_store_rotation_score(uuid,uuid,jsonb),public.tm_host_rotation_result(uuid,bigint,text,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function public.tm_host_rotation_result(uuid,bigint,text,jsonb) to authenticated;
