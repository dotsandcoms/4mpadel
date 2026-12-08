-- A platform override replaces the exact assignment. Look up host
-- provenance independently of any current Calendar ownership.
create function private.tm_host_scorer_organisation(p_event bigint) returns uuid
language sql stable set search_path = '' set timezone = 'UTC' as $$
    select (latest.details->>'organisationId')::uuid
    from public.tournament_access a
    join lateral (
        select l.action, l.details from public.tournament_audit l
        where l.event_id = a.event_id and l.details->>'userId' = a.user_id::text
            and l.action in ('access.host_scoring_granted', 'access.host_scoring_revoked')
        order by l.id desc limit 1
    ) latest on true
    where a.event_id = p_event and a.user_id = auth.uid() and a.capabilities = array['results']::text[]
        and public.is_super_admin() is distinct from true
        and latest.action = 'access.host_scoring_granted' and latest.details->'assignment' = to_jsonb(a)
$$;

create function private.tm_host_scorer_event_allowed(p_event bigint, p_organisation uuid) returns boolean
language sql stable set search_path = '' as $$
    select coalesce(auth.jwt()->>'role' = 'authenticated',false) and private.permission_actor_active() is true
        and exists (select from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null)
        and exists (
            select from public.calendar c join public.organisations o on o.id = c.organisation_id
            where c.id = p_event and o.id = p_organisation and o.status = 'approved'
                and c.is_manual is true and c.is_visible is true and c.cancelled_at is null
                and lower(btrim(c.event_status)) in ('active', 'published')
                and coalesce(nullif(btrim(c.registration_access), ''), 'public') = 'public'
                and coalesce(nullif(btrim(c.sanction_status), ''), 'approved') = 'approved'
                and c.is_league is not true and c.is_weekly is not true and c.is_quick_event is not true
        )
$$;

-- Called only by the score-writing gateways after taking the event's TM lock.
-- NULL means the reviewed score contract. The legacy gateway passes its payload.
create function private.tm_check_host_scorer_result(
    p_event bigint, p_draw uuid, p_legacy_payload jsonb default null
) returns boolean
language plpgsql set search_path = '' as $$
declare
    actor uuid := auth.uid();
    grant_organisation uuid := private.tm_host_scorer_organisation(p_event);
begin
    if grant_organisation is null then
        return false;
    end if;

    perform 1 from public.tournament_access a
    where a.event_id = p_event and a.user_id = actor and a.capabilities = array['results']::text[]
    for share nowait;
    if not found or private.tm_host_scorer_organisation(p_event) is distinct from grant_organisation then
        raise exception 'Scorer access changed. Refresh this match.' using errcode = '40001';
    end if;

    if auth.jwt()->>'role' is distinct from 'authenticated'
        or private.permission_actor_active() is distinct from true then
        raise exception 'An active scorer session is required' using errcode = '42501';
    end if;
    perform 1 from auth.users u join auth.sessions s on s.user_id = u.id
    where u.id = actor and u.email_confirmed_at is not null and s.id::text = auth.jwt()->>'session_id'
        and (s.not_after is null or s.not_after > clock_timestamp())
    for share of u, s nowait;
    if not found or private.permission_actor_active() is distinct from true then
        raise exception 'An active scorer session is required' using errcode = '42501';
    end if;

    perform 1 from public.calendar c join public.organisations o on o.id = c.organisation_id
    where c.id = p_event and o.id = grant_organisation
    for share of c, o nowait;
    if not found or private.tm_host_scorer_event_allowed(p_event,grant_organisation) is distinct from true then
        raise exception 'Scorer access requires the assigned public tournament' using errcode = '42501';
    end if;

    perform 1 from public.draws d join public.tournament_divisions v on v.id = d.division_id and v.event_id = d.event_id
    where d.id = p_draw and d.event_id = p_event and d.status in ('published', 'in_progress')
        and d.draw_kind in ('main', 'silver', 'bronze') and d.format in ('knockout', 'group_only', 'group_knockout')
        and v.is_active is true and v.cancelled_at is null
    for share of d, v nowait;
    if not found then
        raise exception 'Scorer access requires a published fixed-pair draw' using errcode = '42501';
    end if;

    if p_legacy_payload is not null and p_legacy_payload <> '{"kind":"live"}'::jsonb then
        raise exception 'Open the reviewed score in Tournament Manager' using errcode = '42501';
    end if;
    return true;
exception when lock_not_available then
    raise exception 'Scorer access or tournament details changed. Refresh this match.' using errcode = '40001';
end;
$$;

revoke all on function private.tm_host_scorer_organisation(bigint), private.tm_host_scorer_event_allowed(bigint,uuid),
    private.tm_check_host_scorer_result(bigint,uuid,jsonb)
    from public, anon, authenticated, service_role;
-- Extend only the exact live legacy Start gateway. Keep its void receipt,
-- installed signatures, permissions and old platform scoring behavior.
do $host_scorer_legacy_start$
declare
    signature constant regprocedure := to_regprocedure('public.tm_record_result(bigint,uuid,timestamptz,jsonb)');
    original constant text := $old$ correction:=m.status IN('completed','walkover','retired');$old$;
    replacement constant text := $new$ IF private.tm_check_host_scorer_result(p_event,d.id,coalesce(p_result,'null'::jsonb)) THEN
  IF m.status NOT IN ('pending','scheduled') OR m.result_type IS NOT NULL
   OR m.winner_entry_id IS NOT NULL OR m.loser_entry_id IS NOT NULL
   OR NOT EXISTS (
     SELECT FROM public.draw_entries one JOIN public.draw_entries two ON two.id=m.entry_two_id
     WHERE one.id=m.entry_one_id AND one.id<>two.id AND one.draw_id=d.id AND two.draw_id=d.id
       AND ((d.draw_kind='main' AND d.format IN ('group_only','group_knockout') AND m.stage='group'
             AND one.group_id=m.group_id AND two.group_id=m.group_id AND EXISTS (
                 SELECT FROM public.draw_groups g WHERE g.id=m.group_id AND g.draw_id=d.id))
           OR (m.group_id IS NULL AND ((d.draw_kind='main' AND d.format IN ('knockout','group_knockout')
                AND m.stage IN ('knockout','placement')) OR (d.draw_kind IN ('silver','bronze')
                AND d.format='knockout' AND m.stage='knockout'))))
   ) THEN RAISE EXCEPTION 'This match cannot start. Refresh the reviewed fixtures.' USING ERRCODE='40001'; END IF;
 END IF;
 correction:=m.status IN('completed','walkover','retired');$new$;
    definition text;
    original_acl aclitem[];
begin
    select pg_get_functiondef(p.oid),p.proacl into definition,original_acl
    from pg_proc p where p.oid=signature and p.prokind='f' and not p.proretset
        and p.prorettype='void'::regtype and p.prosecdef and p.provolatile='v'
        and p.prolang=(select oid from pg_language where lanname='plpgsql')
        and p.proconfig=array['search_path=public']
        and md5(p.prosrc)='4bb4cfd0ac403fa17b7f14788dde2e21'
        and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='cbd2a6b430b7dbbc68eb0c7238aef2f9'
        and not has_function_privilege('anon',p.oid,'EXECUTE')
        and has_function_privilege('authenticated',p.oid,'EXECUTE')
        and has_function_privilege('service_role',p.oid,'EXECUTE');
    if definition is null or length(definition)-length(replace(definition,original,''))<>length(original) then
        raise exception 'Scorer access requires the reviewed live legacy Start predecessor' using errcode='55000';
    end if;
    execute replace(definition,original,replacement);
    if (select proacl is distinct from original_acl from pg_proc where oid=signature) then
        raise exception 'Legacy Start permissions changed unexpectedly' using errcode='55000';
    end if;
end;
$host_scorer_legacy_start$;
-- Reviewed platform and delegated fixed-pair scoring. The legacy native
-- scoring functions and their grants retain their installed definitions.

create function private.tm_score_check_routes(p_draw uuid) returns void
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

create function private.tm_score_resolve_routes(p_draw_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
#variable_conflict use_column
DECLARE m record; f record; slot integer; all_known boolean; v uuid; one_id uuid; two_id uuid; changed boolean; pass integer;
BEGIN
    PERFORM 1 FROM public.draws WHERE id=p_draw_id FOR UPDATE;
    PERFORM private.tm_score_check_routes(p_draw_id);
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

create function private.tm_score_refresh_standings(p_draw uuid)
returns void language plpgsql set search_path = ''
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

create function private.tm_score_store_fixed_pair(p_draw public.draws,p_match public.draw_matches,p_result jsonb)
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
 PERFORM private.tm_score_check_routes(d.id);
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
  PERFORM private.tm_score_resolve_routes(d.id);
 END IF;
 IF kind<>'live' AND m.stage='group' THEN PERFORM private.tm_score_refresh_standings(d.id); END IF;
 INSERT INTO public.draw_match_audit(match_id,action,before_state,after_state,actor_email)
 VALUES(m.id,CASE WHEN correction THEN 'score_corrected' WHEN kind='live' THEN 'status_changed' ELSE 'score_recorded' END,
  to_jsonb(m),
  p_result,auth.email());
END;
$$;

create function private.tm_write_reviewed_fixed_pair_score(
    p_event bigint,p_draw uuid,p_match uuid,p_expected_draw timestamptz,p_expected_match timestamptz,
    p_result jsonb,p_live boolean
) returns jsonb
language plpgsql set search_path = '' as $$
declare
    reviewed_draw public.draws;
    reviewed_match public.draw_matches;
    saved_match public.draw_matches;
    kind text:=p_result->>'kind';
    capability text;
    current_caps text[];
    target_group uuid;
begin
    if private.permission_actor_active() is distinct from true then
        raise exception 'A current session is required to score this tournament' using errcode='42501';
    end if;
    current_caps:=public.tm_capabilities(p_event);
    if (p_live and not coalesce('results'=any(current_caps),false))
        or (not p_live and not coalesce(current_caps&&array['results','corrections'],false)) then
        raise exception 'Results or corrections access is required for this tournament' using errcode='42501';
    end if;
    if jsonb_typeof(p_result) is distinct from 'object' then
        raise exception 'Review the exact match score' using errcode='22023';
    end if;
    if p_live then
        if kind is distinct from 'live' or p_result->>'winner' is not null
            or p_result - array['kind','winner','sets','summary'] <> '{}'::jsonb then
            raise exception 'Review a live score without a final winner' using errcode='22023';
        end if;
    elsif kind is null or kind not in ('played','walkover','withdrawal','retirement')
        or jsonb_typeof(p_result->'winner') is distinct from 'string'
        or p_result - array['kind','winner','sets','summary','reason'] <> '{}'::jsonb
        or (kind in ('walkover','withdrawal') and p_result->>'summary' is not null)
        or (p_result->>'reason' is not null and jsonb_typeof(p_result->'reason') <> 'string') then
        raise exception 'Review the match outcome and winner before saving' using errcode='22023';
    end if;

    if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
        or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
        raise exception 'The tournament is changing. Refresh and review the score again' using errcode='40001';
    end if;
    perform 1 from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=auth.uid() and s.id::text=auth.jwt()->>'session_id' for share of u,s nowait;
    if not found or private.permission_actor_active() is distinct from true then
        raise exception 'A current session is required to score this tournament' using errcode='42501';
    end if;
    perform private.tm_check_host_scorer_result(p_event,p_draw,null);

    perform 1 from public.calendar c where c.id=p_event and c.is_manual is true and c.cancelled_at is null
        and lower(coalesce(c.event_status,'')) not in ('cancelled','canceled','withdrawn','archived')
        and (not p_live or (
            c.is_visible is true and lower(coalesce(c.event_status,'')) not in ('draft','pending','private')
            and coalesce(nullif(c.registration_access,''),'public')='public'
            and coalesce(nullif(c.sanction_status,''),'approved')='approved'
        )) for share nowait;
    if not found then
        raise exception 'Choose an active 4M event in the reviewed scoring scope' using errcode='42501';
    end if;

    select d.* into reviewed_draw from public.draws d
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.id=p_draw and d.event_id=p_event and v.is_active is true and v.cancelled_at is null
        and d.format in ('knockout','group_only','group_knockout')
        and (d.status in ('published','in_progress') or (not p_live and d.status='completed'))
    for update of d nowait;
    if not found or p_expected_draw is null or reviewed_draw.updated_at is distinct from p_expected_draw then
        raise exception 'The reviewed draw changed. Refresh and review it again' using errcode='40001';
    end if;
    perform 1 from public.tournament_divisions v
    where v.id=reviewed_draw.division_id and v.event_id=p_event and v.is_active is true and v.cancelled_at is null
    for share nowait;
    if not found then
        raise exception 'The reviewed division changed. Refresh the draw' using errcode='40001';
    end if;
    select m.* into reviewed_match from public.draw_matches m
    where m.id=p_match and m.draw_id=reviewed_draw.id
    for update nowait;
    if not found or p_expected_match is null or reviewed_match.updated_at is distinct from p_expected_match then
        raise exception 'The reviewed match changed. Refresh and review its score again' using errcode='40001';
    end if;
    if p_live and (reviewed_match.status<>'in_progress' or reviewed_match.result_type is not null
        or reviewed_match.winner_entry_id is not null or reviewed_match.loser_entry_id is not null) then
        raise exception 'The live match changed. Refresh and review the score again' using errcode='40001';
    end if;
    capability:=case when reviewed_match.status in ('completed','walkover','retired') then 'corrections' else 'results' end;
    perform public.tm_require(p_event,capability);
    if not coalesce(public.is_super_admin(),false) then
        perform 1 from public.tournament_access a
        where a.event_id=p_event and a.user_id=auth.uid() and capability=any(a.capabilities) for share nowait;
        if not found then
            raise exception 'You no longer have % access for this tournament',capability using errcode='42501';
        end if;
    end if;
    if reviewed_draw.status='completed' and (
        not coalesce(reviewed_match.result_type in ('played','retirement'),false)
        or reviewed_match.result_type is distinct from kind
        or reviewed_match.winner_entry_id::text is distinct from p_result->>'winner'
    ) then
        raise exception 'The completed draw only accepts score corrections with the recorded outcome and winner';
    end if;

    -- The draw lock serializes the native result writers and the court lock
    -- serializes the review against the published timetable.
    perform 1 from public.draw_entries e where e.id in (reviewed_match.entry_one_id,reviewed_match.entry_two_id)
        and e.draw_id=reviewed_draw.id order by e.id for share nowait;
    target_group:=reviewed_match.group_id;
    if target_group is not null then
        perform 1 from public.draw_groups g where g.id=target_group and g.draw_id=reviewed_draw.id for share nowait;
    end if;
    perform 1 from public.draw_match_sets s where s.match_id=reviewed_match.id order by s.id for update nowait;

    perform private.tm_score_store_fixed_pair(reviewed_draw,reviewed_match,p_result);
    select m.* into strict saved_match from public.draw_matches m where m.id=p_match and m.draw_id=reviewed_draw.id;
    perform public.tm_log(p_event,case when p_live then 'match.live_score'
        when capability='corrections' then 'result.corrected' else 'result.recorded' end,
        jsonb_build_object('draw_id',reviewed_draw.id,'match_id',saved_match.id,'reason',p_result->>'reason')
        || case when not p_live and saved_match.result_summary is not null and jsonb_array_length(p_result->'sets')=0
            then '{"reviewed_summary_score":true}'::jsonb else '{}'::jsonb end);
    return jsonb_build_object('eventId',p_event::text,'drawId',reviewed_draw.id,'matchId',saved_match.id,
        'status',saved_match.status,'updatedAt',saved_match.updated_at)
        || case when p_live then '{}'::jsonb else jsonb_build_object('winnerEntryId',saved_match.winner_entry_id) end;
exception when lock_not_available then
    raise exception 'The tournament is changing. Refresh and review the score again' using errcode='40001';
end;
$$;

create function public.tm_record_live_score(
    p_event bigint,p_draw uuid,p_match uuid,p_expected_draw timestamptz,p_expected_match timestamptz,p_result jsonb
) returns jsonb
language sql security definer set search_path = '' as $$
    select private.tm_write_reviewed_fixed_pair_score(p_event,p_draw,p_match,p_expected_draw,p_expected_match,p_result,true);
$$;

create function public.tm_record_reviewed_result(
    p_event bigint,p_draw uuid,p_match uuid,p_expected_draw timestamptz,p_expected_match timestamptz,p_result jsonb
) returns jsonb
language sql security definer set search_path = '' as $$
    select private.tm_write_reviewed_fixed_pair_score(p_event,p_draw,p_match,p_expected_draw,p_expected_match,p_result,false);
$$;

revoke all on function private.tm_score_check_routes(uuid),private.tm_score_resolve_routes(uuid),
    private.tm_score_refresh_standings(uuid),private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb),
    private.tm_write_reviewed_fixed_pair_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb,boolean),
    public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb),
    public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb),
    public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb) to authenticated;
notify pgrst,'reload schema';
-- Keep the installed result hash for divisions without a reviewed summary
-- and preserve the grants used by finalisation and the public points sheet.
do $score_fingerprint_predecessor$
declare
    predecessor oid:=to_regprocedure('public.tm_result_fingerprint(uuid)');
    roster_table regclass:=to_regclass('private.americano_saved_rosters');
    roster_reader regprocedure:=to_regprocedure('private.draw_rules_with_saved_roster(uuid,jsonb)');
    digest text;
    definition constant text:=$definition$
create or replace function public.tm_result_fingerprint(p_division uuid) returns text
language sql stable security definer set search_path = public as $fingerprint$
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
      and exists (
        select from public.tournament_audit a where a.event_id=d.event_id
          and a.action in ('result.recorded','result.corrected')
          and a.details @> jsonb_build_object('match_id',m.id,'reviewed_summary_score',true)
      )
  )
  select md5((case when summaries.evidence is null then history.evidence
    else history.evidence || jsonb_build_array(summaries.evidence) end)::text)
  from history cross join summaries
$fingerprint$;
$definition$;
begin
    select md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) into digest
    from pg_proc p where p.oid=predecessor and p.prokind='f'
        and p.prorettype='text'::regtype and not p.proretset and p.prosecdef and p.provolatile='s'
        and p.proargnames=array['p_division'] and p.proconfig=array['search_path=public'];

    if digest='6dcf3602db8336d9e87170991791f7ff' and roster_table is null and roster_reader is null then
        execute definition;
    elsif digest='f76e5623be7b9370e346edafca8f62c9' and roster_table is not null and exists (
        select from pg_proc p where p.oid=roster_reader and p.prokind='f'
            and p.prorettype='jsonb'::regtype and not p.proretset and not p.prosecdef and p.provolatile='s'
            and p.proisstrict and p.proconfig=array['search_path=""']
            and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='93711b2ccc090d130db27f52cadb57ff'
    ) then
        -- Keep the private frozen roster in the hash after adding summary scores.
        execute replace(definition,$legacy$d.scoring_rules->'americano'$legacy$,
            $projected$private.draw_rules_with_saved_roster(d.id,d.scoring_rules)->'americano'$projected$);
    else
        raise exception 'Review the installed legacy result fingerprint before adding reviewed summary scores'
            using errcode='55000';
    end if;
end;
$score_fingerprint_predecessor$;

-- Results-only grants from a host confer access only while the exact event
-- is public and the original organisation and scorer session are current.
create function private.tm_host_scorer_read_denied(p_event bigint)
returns boolean language sql stable set search_path = '' as $definition$
    select scope.organisation_id is not null
        and private.tm_host_scorer_event_allowed(p_event, scope.organisation_id) is distinct from true
    from (select private.tm_host_scorer_organisation(p_event) as organisation_id) scope;
$definition$;

revoke all on function private.tm_host_scorer_read_denied(bigint) from public, anon, authenticated, service_role;

-- Retain existing platform grants and the installed RPC permissions. The
-- tournament list and snapshot already use this capability reader.
do $scope_scorer_reads$
declare
    definition text;
    source_acl aclitem[];
    target regprocedure := to_regprocedure('public.tm_capabilities(bigint)');
    original constant text := 'ELSE COALESCE((SELECT capabilities FROM public.tournament_access';
    replacement constant text := $capability$WHEN private.tm_host_scorer_read_denied(p_event) THEN '{}'::text[]
      ELSE COALESCE((SELECT capabilities FROM public.tournament_access$capability$;
begin
    select pg_get_functiondef(p.oid), p.proacl into definition, source_acl
    from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = target and p.prokind = 'f' and l.lanname = 'sql'
        and p.prorettype = 'text[]'::regtype and not p.proretset and p.provolatile = 's'
        and p.prosecdef and p.proconfig = array['search_path=public']
        and md5(regexp_replace(p.prosrc, '[[:space:]]+', '', 'g')) = '04e33039b70b1d3b02a73e1ac406e516';
    if definition is null or length(definition) - length(replace(definition, original, '')) <> length(original) then
        raise exception 'Scorer access requires the reviewed live tournament capability reader' using errcode = '55000';
    end if;

    execute replace(definition, original, replacement);
    if (select p.proacl is distinct from source_acl from pg_proc p where p.oid = target) then
        raise exception 'Tournament capability permissions changed unexpectedly' using errcode = '55000';
    end if;
end;
$scope_scorer_reads$;

-- The reviewed scorer UI needs the event visibility flag. It is projected
-- for this grant alone. Staff with pre-existing access keep their snapshots.
do $scope_scorer_snapshot$
declare
    definition text;
    source_acl aclitem[];
    target regprocedure := to_regprocedure('public.tm_snapshot(bigint)');
    original constant text := ' RETURN result;';
    replacement constant text := $snapshot$ IF caps = ARRAY['results']::text[] AND private.tm_host_scorer_organisation(p_event) IS NOT NULL THEN
  result := jsonb_set(result, '{event,is_visible}', 'true'::jsonb) || jsonb_build_object(
   'audit', '[]'::jsonb,
   'settings', '{}'::jsonb,
   'settingsRevision', 0,
   'playDays', '[]'::jsonb,
   'finalisations', '[]'::jsonb,
   'sets', COALESCE((
    SELECT jsonb_agg(s.evidence ORDER BY s.position)
    FROM jsonb_array_elements(result->'sets') WITH ORDINALITY s(evidence,position)
    WHERE EXISTS (SELECT FROM jsonb_array_elements(result->'matches') m WHERE m->>'id' = s.evidence->>'match_id')
   ), '[]'::jsonb),
   'standings', COALESCE((
    SELECT jsonb_agg(s.evidence ORDER BY s.position)
    FROM jsonb_array_elements(result->'standings') WITH ORDINALITY s(evidence,position)
    WHERE EXISTS (SELECT FROM jsonb_array_elements(result->'draws') d WHERE d->>'id' = s.evidence->>'draw_id')
   ), '[]'::jsonb)
  );
 END IF;
 RETURN result;$snapshot$;
begin
    select pg_get_functiondef(p.oid), p.proacl into definition, source_acl
    from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = target and p.prokind = 'f' and l.lanname = 'plpgsql'
        and p.prorettype = 'jsonb'::regtype and not p.proretset and p.provolatile = 's'
        and p.prosecdef and p.proconfig = array['search_path=public']
        and md5(regexp_replace(p.prosrc, '[[:space:]]+', '', 'g')) = '048f161b290e3fb5ccbd903859161289';
    if definition is null or length(definition) - length(replace(definition, original, '')) <> length(original) then
        raise exception 'Scorer access requires the reviewed tournament finish snapshot' using errcode = '55000';
    end if;

    execute replace(definition, original, replacement);
    if (select p.proacl is distinct from source_acl from pg_proc p where p.oid = target) then
        raise exception 'Tournament snapshot permissions changed unexpectedly' using errcode = '55000';
    end if;
end;
$scope_scorer_snapshot$;
