-- A main group_only draw has no knockout rounds. Reuse the existing award
-- planner, pricing, locks, receipt and SAPA edition checks with exact places.
-- Only one complete round robin defines an overall order. Independent pools
-- still enter review, but cannot silently award multiple first places.
create function private.native_award_placements(p_draw uuid, p_last integer)
returns table(entry_id uuid, low integer, high integer, main boolean, placement_span integer)
language plpgsql stable set search_path='' as $$
declare
  pool uuid;
  size bigint;
begin
  if p_last is not null then
    return query select * from private.native_award_bracket_placements(p_draw,p_last);
    return;
  end if;

  select g.id into pool from public.draws d join public.draw_groups g on g.draw_id=d.id
  where d.id=p_draw and d.draw_kind='main' and d.format='group_only' and d.status='completed'
    and d.completed_at is not null and not exists (
      select from public.draw_groups other where other.draw_id=d.id and other.id<>g.id
    );
  if pool is null then return; end if;
  select count(*) into size from public.draw_entries e where e.draw_id=p_draw;
  if size<2 or exists (
    select from public.draw_entries e where e.draw_id=p_draw
      and (e.group_id is distinct from pool or e.status<>'active')
  ) or not (
    select count(*)=size*(size-1)/2
      and count(distinct (least(a.id,b.id),greatest(a.id,b.id)))=count(*)
      and bool_and(m.stage='group' and m.group_id is not distinct from pool
        and a.id is not null and b.id is not null and a.id<>b.id
        and m.status in ('completed','walkover','retired')
        and m.winner_entry_id is not null and m.winner_entry_id in (a.id,b.id)
        and m.loser_entry_id is not distinct from case when m.winner_entry_id=a.id then b.id else a.id end
        and (m.status<>'completed' or m.result_summary is not null
          or exists (select from public.draw_match_sets s where s.match_id=m.id)))
    from public.draw_matches m
    left join public.draw_entries a on a.draw_id=p_draw and a.id=m.entry_one_id
    left join public.draw_entries b on b.draw_id=p_draw and b.id=m.entry_two_id
    where m.draw_id=p_draw
  ) then return; end if;

  -- Recompute from the scores, including timed-game rules. Accept a tied
  -- cohort only with its current reviewed order. The saved final table must
  -- agree in full, even if an older client has rewritten standing positions.
  return query
  with expected as (
    select r.entry_id,r.played,r.won,
      case when cardinality(r.cohort)=1 then r.standing_position
        else min(r.standing_position) over (partition by r.cohort)
             + array_position(t.entry_order,r.entry_id)-1 end as place
    from private.tm_group_rank_rows(p_draw) r
    left join private.tournament_group_tie_decisions t
      on t.draw_id=p_draw and t.group_id=pool and t.cohort=r.cohort
      and t.evidence=private.tm_group_tie_evidence(p_draw,pool)
  ), checked as materialized (
    select r.entry_id,r.place from expected r
    join public.draw_standings s on s.draw_id=p_draw and s.group_id=pool and s.entry_id=r.entry_id
    where s.requires_manual_resolution is false and s.position=r.place and r.place between 1 and size
      and s.played=r.played and s.won=r.won and r.played=size-1
  )
  select c.entry_id,c.place,c.place,false,0 from checked c
  where (select count(distinct x.place) from checked x)=size
    and (select count(*) from public.draw_standings s where s.draw_id=p_draw)=size;
end $$;
revoke all on function private.native_award_placements(uuid,integer) from public,anon,authenticated,service_role;

-- Preserve deployed function identities, security settings and grants. Refuse
-- to change a planner or reader that differs from its reviewed predecessor.
do $round_robin$
declare
  target record;
  definition text;
  replacement text;
  formats constant text := $old$('knockout','group_knockout')$old$;
  extended constant text := $new$('knockout','group_knockout','group_only')$new$;
begin
  for target in select * from (values
    ('tm_rankings_handoff_candidates(bigint,timestamptz,uuid,integer)','e7aec38265a0ed9fb5268b8340c2d61a'),
    ('admin_native_ranking_award_snapshot(bigint,uuid,uuid,jsonb)','894a30d368116c4a1216567e6a61b277'),
    ('plan_admin_native_ranking_awards(uuid,jsonb)','5c7f7d7d8c6eb5e7899477de87a74006'),
    ('native_sapa_awards_event(bigint,uuid,date)','0a6990ee0e4d5684ca0f382404393ca8'),
    ('native_sapa_award_division(text,date,uuid)','dc382d0a5c851b4323af941106b07caf')
  ) as f(signature,hash) loop
    select pg_get_functiondef(p.oid) into definition from pg_proc p
      where p.oid=to_regprocedure('private.'||target.signature)
        and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=target.hash;
    if definition is null or strpos(definition,formats)=0 then
      raise exception 'Unexpected ranking predecessor for %',target.signature;
    end if;
    replacement:=replace(definition,formats,extended);
    replacement:=replace(replacement,'main knockout draw','main draw');
    if target.signature like 'admin_native_ranking_award_snapshot(%' then
      -- Round robins need the reviewed division checkpoint, not just the
      -- legacy flag on a completed draw.
      replacement:=replace(replacement,
        $old$or not exists(select from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout'$old$,
        $new$or (draw_record.format='group_only' and finalisation.division_id is null)
    or not exists(select from public.draw_matches m where m.draw_id=p_draw
      and m.stage=case when draw_record.format='group_only' then 'group' else 'knockout' end$new$);
      if strpos(replacement,'draw_record.format=''group_only''')=0 then raise exception 'Unexpected completion check'; end if;
    elsif target.signature like 'plan_admin_native_ranking_awards(%' then
      replacement:=replace(replacement,
        $old$select max(m.round_number),count(*) into final_round,match_count$old$,
        $new$if draw.format='group_only' then
    if not exists(select from private.native_award_placements(p_draw,null)) then
      return result||jsonb_build_object('issue','Check the round robin. Ranking points require one complete group with a verified final position for every team.');
    end if;
  else
  select max(m.round_number),count(*) into final_round,match_count$new$);
      replacement:=replace(replacement,
        $old$with candidates as (
    select distinct on (p.entry_id) p.* from private.native_award_bracket_placements(p_draw,final_round) p$old$,
        $new$end if;

  with candidates as (
    select distinct on (p.entry_id) p.* from private.native_award_placements(p_draw,final_round) p$new$);
      if strpos(replacement,'draw.format=''group_only''')=0 or strpos(replacement,'native_award_placements(p_draw,final_round)')=0 then
        raise exception 'Unexpected ranking planner';
      end if;
    elsif target.signature like 'native_sapa_award_division(%' then
      replacement:=replace(replacement,
        $old$if final_round is null or final_round not between 1 and 15 then$old$,
        $new$if draw.format='group_only' then
    if final_round is not null or not exists(select from private.native_award_placements(draw.id,null)) then
      return jsonb_build_object('issue',label||' needs verified round-robin standings.');
    end if;
  elsif final_round is null or final_round not between 1 and 15 then$new$);
      replacement:=replace(replacement,'native_award_bracket_placements(draw.id,final_round)','native_award_placements(draw.id,final_round)');
      if strpos(replacement,'draw.format=''group_only''')=0 or strpos(replacement,'native_award_placements(draw.id,final_round)')=0 then
        raise exception 'Unexpected SAPA edition reader';
      end if;
    end if;
    execute replacement;
  end loop;
end $round_robin$;
