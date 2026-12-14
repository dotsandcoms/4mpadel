-- Store staff decisions separately from public standings and match scores.
create table private.tournament_group_tie_decisions (
    draw_id uuid not null references public.draws(id) on delete cascade,
    group_id uuid not null references public.draw_groups(id) on delete cascade,
    cohort uuid[] not null check (cardinality(cohort) > 1),
    evidence text not null,
    first_place integer not null check (first_place > 0),
    entry_order uuid[] not null check (cardinality(entry_order) = cardinality(cohort)),
    reason text not null check (length(reason) between 1 and 500),
    decided_by uuid not null,
    decided_at timestamptz not null default clock_timestamp(),
    primary key (draw_id, group_id, cohort)
);
alter table private.tournament_group_tie_decisions enable row level security;
revoke all on table private.tournament_group_tie_decisions from public, anon, authenticated, service_role;

-- Reuse the reviewed score calculations for both readback and persistence.
create function private.tm_group_rank_rows(p_draw uuid)
returns table (entry_id uuid, group_id uuid, played integer, won integer,
    sets_for integer, sets_against integer, games_for integer, games_against integer,
    standing_position integer, cohort uuid[])
language sql stable set search_path = '' as $$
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
    )
    select id, group_id, played, won, sf, sa, gf, ga,
        row_number() over (partition by group_id order by won desc,h2h desc,sf-sa desc,gf-ga desc,gf desc,seed_number nulls last,id)::integer,
        array_agg(id) over (partition by group_id,won,h2h,sf-sa,gf-ga,gf order by id
            rows between unbounded preceding and unbounded following)
    from with_head_to_head
$$;

-- Court and timetable changes cannot alter the evidence for an existing decision.
create function private.tm_group_tie_evidence(p_draw uuid, p_group uuid)
returns text language sql stable set search_path = '' as $$
    select encode(sha256(convert_to(jsonb_build_array(
        d.event_id, d.division_id, d.id, g.id, d.format, d.advancers_per_group,
        d.scoring_rules->'qualification', d.scoring_rules->'sets_to_win', d.scoring_rules->'match_tiebreak',
        (select jsonb_agg(jsonb_build_array(e.id,e.seed_number,e.player_one_id,e.player_two_id,
            e.source_registration_id) order by e.id)
         from public.draw_entries e where e.draw_id=d.id and e.group_id=g.id),
        (select jsonb_agg(jsonb_build_array(m.id,m.entry_one_id,m.entry_two_id,m.status,m.result_type,
            m.winner_entry_id,m.loser_entry_id,m.result_summary,
            (select jsonb_agg(jsonb_build_array(s.set_number,s.entry_one_games,s.entry_two_games,
                s.entry_one_tiebreak,s.entry_two_tiebreak,s.is_match_tiebreak) order by s.set_number)
             from public.draw_match_sets s where s.match_id=m.id)) order by m.id)
         from public.draw_matches m where m.draw_id=d.id and m.group_id=g.id and m.stage='group')
    )::text,'UTF8')), 'hex')
    from public.draws d join public.draw_groups g on g.draw_id=d.id
    where d.id=p_draw and g.id=p_group
$$;

-- Existing Admin clients still write standings after saving a score. Keep an
-- exact decision if those clients send the unreviewed positions again.
create function private.tm_keep_reviewed_group_order()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
    reviewed_position integer;
begin
    select d.first_place + array_position(d.entry_order,new.entry_id) - 1 into reviewed_position
    from private.tournament_group_tie_decisions d
    where d.draw_id=new.draw_id and d.group_id=new.group_id and new.entry_id=any(d.cohort)
        and d.evidence=private.tm_group_tie_evidence(d.draw_id,d.group_id);
    if found then
        new.position := reviewed_position;
        new.requires_manual_resolution := false;
    end if;
    return new;
end;
$$;
create trigger draw_standings_keep_reviewed_group_order
before insert or update of position,requires_manual_resolution on public.draw_standings
for each row execute function private.tm_keep_reviewed_group_order();

create function private.tm_group_tie_choices(p_draw uuid)
returns table (group_id uuid, cohort uuid[], first_place integer, evidence text, token text)
language sql stable set search_path = '' as $$
    with teams as (
        select e.group_id,count(*) as size
        from public.draw_entries e where e.draw_id=p_draw and e.group_id is not null group by e.group_id
    ), finished_groups as (
        select teams.group_id from teams
        join public.draw_groups g on g.id=teams.group_id and g.draw_id=p_draw
        join public.draw_matches m on m.draw_id=p_draw and m.group_id=g.id and m.stage='group'
        left join public.draw_entries a on a.id=m.entry_one_id and a.draw_id=p_draw and a.group_id=g.id
        left join public.draw_entries b on b.id=m.entry_two_id and b.draw_id=p_draw and b.group_id=g.id
        group by teams.group_id,teams.size
        having count(*)=teams.size*(teams.size-1)/2
           and count(distinct (least(a.id,b.id),greatest(a.id,b.id)))=count(*)
           and bool_and(a.id is not null and b.id is not null and a.id<>b.id
               and m.status in ('completed','walkover','retired')
               and m.winner_entry_id is not null and m.winner_entry_id in (a.id,b.id))
    ), groups as (
        select r.group_id,r.cohort,min(r.standing_position) as first_place
        from private.tm_group_rank_rows(p_draw) r join finished_groups g using(group_id)
        where cardinality(r.cohort)>1 group by r.group_id,r.cohort
    ), reviewed as (
        select g.*,private.tm_group_tie_evidence(p_draw,g.group_id) as evidence from groups g
    )
    select r.group_id,r.cohort,r.first_place,r.evidence,
        encode(sha256(convert_to(jsonb_build_array(r.evidence,r.cohort)::text,'UTF8')),'hex')
    from reviewed r
    where not exists (select from private.tournament_group_tie_decisions d
        where d.draw_id=p_draw and d.group_id=r.group_id and d.cohort=r.cohort and d.evidence=r.evidence)
$$;

create or replace function private.tm_score_refresh_standings(p_draw uuid)
returns void language plpgsql set search_path = '' as $$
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
    with orders as materialized (
        select d.group_id,d.cohort,d.entry_order
        from private.tournament_group_tie_decisions d
        where d.draw_id=p_draw and d.evidence=private.tm_group_tie_evidence(p_draw,d.group_id)
    )
    select p_draw,r.group_id,r.entry_id,r.played,r.won,r.played-r.won,r.sets_for,r.sets_against,
        r.games_for,r.games_against,r.won*2,
        coalesce(min(r.standing_position) over (partition by r.group_id,r.cohort) + array_position(d.entry_order,r.entry_id) - 1,r.standing_position),
        cardinality(r.cohort)>1 and d.entry_order is null,clock_timestamp()
    from private.tm_group_rank_rows(p_draw) r left join orders d using(group_id,cohort)
    on conflict(group_id,entry_id) do update set played=excluded.played,won=excluded.won,lost=excluded.lost,
        sets_for=excluded.sets_for,sets_against=excluded.sets_against,games_for=excluded.games_for,games_against=excluded.games_against,
        standings_points=excluded.standings_points,position=excluded.position,requires_manual_resolution=excluded.requires_manual_resolution,
        updated_at=excluded.updated_at;
end;
$$;

CREATE OR REPLACE FUNCTION public.tm_refresh_standings(p_draw uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
#variable_conflict use_column
BEGIN
 IF EXISTS (SELECT 1 FROM private.tournament_group_tie_decisions WHERE draw_id=p_draw) THEN
  PERFORM private.tm_score_refresh_standings(p_draw);
  RETURN;
 END IF;
 INSERT INTO public.draw_standings(draw_id,group_id,entry_id,played,won,lost,sets_for,sets_against,games_for,games_against,standings_points,position,requires_manual_resolution,updated_at)
 WITH totals AS (
 SELECT e.id,e.group_id,e.seed_number,
 count(DISTINCT m.id)::integer played,count(DISTINCT m.id) FILTER(WHERE m.winner_entry_id=e.id)::integer won,
 count(s.id) FILTER(WHERE CASE WHEN e.id=m.entry_one_id THEN s.entry_one_games>s.entry_two_games ELSE s.entry_two_games>s.entry_one_games END)::integer sf,
 count(s.id) FILTER(WHERE CASE WHEN e.id=m.entry_one_id THEN s.entry_one_games<s.entry_two_games ELSE s.entry_two_games<s.entry_one_games END)::integer sa,
 COALESCE(sum(CASE WHEN e.id=m.entry_one_id THEN s.entry_one_games ELSE s.entry_two_games END),0)::integer gf,
 COALESCE(sum(CASE WHEN e.id=m.entry_one_id THEN s.entry_two_games ELSE s.entry_one_games END),0)::integer ga
 FROM public.draw_entries e LEFT JOIN public.draw_matches m ON m.draw_id=e.draw_id AND m.group_id=e.group_id AND e.id IN(m.entry_one_id,m.entry_two_id) AND m.status IN('completed','walkover','retired') AND m.entry_one_id IS NOT NULL AND m.entry_two_id IS NOT NULL
 LEFT JOIN public.draw_match_sets s ON s.match_id=m.id WHERE e.draw_id=p_draw AND e.group_id IS NOT NULL GROUP BY e.id
 ), with_head_to_head AS (
 SELECT t.*,CASE WHEN (SELECT count(*) FROM totals o WHERE o.group_id=t.group_id AND o.won=t.won)=2 THEN COALESCE((SELECT CASE WHEN m.winner_entry_id=t.id THEN 1 ELSE -1 END FROM public.draw_matches m JOIN totals o ON o.group_id=t.group_id AND o.won=t.won AND o.id<>t.id WHERE m.draw_id=p_draw AND m.group_id=t.group_id AND m.winner_entry_id IS NOT NULL AND t.id IN(m.entry_one_id,m.entry_two_id) AND o.id IN(m.entry_one_id,m.entry_two_id) LIMIT 1),0) ELSE 0 END AS h2h FROM totals t
 ), ranked AS (
 SELECT *,row_number() OVER(PARTITION BY group_id ORDER BY won DESC,h2h DESC,sf-sa DESC,gf-ga DESC,gf DESC,seed_number NULLS LAST,id) pos,
 count(*) OVER(PARTITION BY group_id,won,h2h,sf-sa,gf-ga,gf)>1 tied FROM with_head_to_head
 )
 SELECT p_draw,group_id,id,played,won,played-won,sf,sa,gf,ga,won*2,pos,tied,clock_timestamp() FROM ranked
 ON CONFLICT(group_id,entry_id) DO UPDATE SET played=excluded.played,won=excluded.won,lost=excluded.lost,sets_for=excluded.sets_for,sets_against=excluded.sets_against,games_for=excluded.games_for,games_against=excluded.games_against,standings_points=excluded.standings_points,position=excluded.position,requires_manual_resolution=excluded.requires_manual_resolution,updated_at=excluded.updated_at;
END $$;


create function private.tm_reviewable_group_draw(p_event bigint,p_draw uuid)
returns boolean language sql stable set search_path = '' as $$
    select exists (
        select from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
        where d.id=p_draw and d.event_id=p_event and d.draw_kind='main'
            and (d.format='group_only' or (d.format='group_knockout' and
                coalesce(d.scoring_rules->'qualification'->>'mode','fixed')='fixed'))
            and d.status in ('published','in_progress') and v.is_active is distinct from false and v.cancelled_at is null
            and not exists (select from public.draw_matches m where m.draw_id=d.id and m.stage='knockout')
            and private.tm_tournament_finished_at(p_event) is null
            and not exists (select from public.tournament_finalisations f where f.event_id=p_event and f.division_id=v.id
                and f.fingerprint=public.tm_result_fingerprint(v.id))
    )
$$;

create function public.tm_review_group_ties(p_event bigint,p_draw uuid,p_organisation uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform private.tm_finish_event_scope(p_event,p_organisation);
    if not private.tm_reviewable_group_draw(p_event,p_draw) then
        raise exception 'Choose an open group draw in this tournament' using errcode='42501';
    end if;
    return jsonb_build_object('groups',coalesce((
        select jsonb_agg(jsonb_build_object('groupId',c.group_id,'entryIds',c.cohort,
            'groupName',g.name,'firstPlace',c.first_place,'token',c.token) order by g.display_order,c.group_id,c.first_place)
        from private.tm_group_tie_choices(p_draw) c join public.draw_groups g on g.id=c.group_id
    ),'[]'));
end;
$$;

create function public.tm_resolve_group_tie(p_event bigint,p_draw uuid,p_organisation uuid,
    p_group uuid,p_token text,p_order uuid[],p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    choice record;
    reason text := regexp_replace(coalesce(p_reason,''),'^[[:space:]]+|[[:space:]]+$','','g');
begin
    perform private.tm_finish_event_scope(p_event,p_organisation);
    perform private.tm_fixed_schedule_lock_event(p_event);
    perform private.tm_finish_event_lock(p_event,p_organisation);
    perform private.tm_fixed_schedule_lock_inputs(p_event);
    if not private.tm_reviewable_group_draw(p_event,p_draw) then
        raise exception 'Choose an open group draw in this tournament' using errcode='42501';
    end if;
    perform 1 from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
        where m.draw_id=p_draw and m.group_id=p_group order by s.match_id,s.set_number for share of s nowait;

    select * into choice from private.tm_group_tie_choices(p_draw) c where c.group_id=p_group and c.token=p_token;
    if not found then
        raise exception 'The tied group results changed. Review the current standings again' using errcode='40001';
    end if;
    if length(reason) not between 1 and 500
        or array_ndims(p_order) is distinct from 1 or array_lower(p_order,1) is distinct from 1
        or array(select id from unnest(p_order) id order by id) is distinct from choice.cohort then
        raise exception 'Order every tied team once and enter a reason' using errcode='22023';
    end if;
    insert into private.tournament_group_tie_decisions(draw_id,group_id,cohort,evidence,first_place,entry_order,reason,decided_by)
    values(p_draw,p_group,choice.cohort,choice.evidence,choice.first_place,p_order,reason,auth.uid())
    on conflict(draw_id,group_id,cohort) do update set evidence=excluded.evidence,
        first_place=excluded.first_place,entry_order=excluded.entry_order,reason=excluded.reason,decided_by=excluded.decided_by,decided_at=clock_timestamp();
    perform private.tm_score_refresh_standings(p_draw);
    perform public.tm_log(p_event,'group.tie_resolved',jsonb_build_object('draw_id',p_draw,'group_id',p_group,
        'entry_ids',p_order,'reason',reason));
    return jsonb_build_object('groupId',p_group,'entryIds',p_order);
exception when lock_not_available then
    raise exception 'The tournament is being updated. Review the current standings again' using errcode='40001';
end;
$$;

revoke all on function private.tm_group_rank_rows(uuid),private.tm_group_tie_evidence(uuid,uuid),
    private.tm_keep_reviewed_group_order(),private.tm_group_tie_choices(uuid),private.tm_reviewable_group_draw(bigint,uuid),
    public.tm_review_group_ties(bigint,uuid,uuid),
    public.tm_resolve_group_tie(bigint,uuid,uuid,uuid,text,uuid[],text)
    from public,anon,authenticated,service_role;
grant execute on function public.tm_review_group_ties(bigint,uuid,uuid),
    public.tm_resolve_group_tie(bigint,uuid,uuid,uuid,text,uuid[],text) to authenticated;
notify pgrst,'reload schema';
