set local lock_timeout='3s';

-- Public tournament history for the existing web and native profile contract.
-- Invoker rights preserve RLS. Staff callers must meet the same visibility rules.
create index if not exists draw_entries_player_one_lookup on public.draw_entries(player_one_id) where player_one_id is not null;
create index if not exists draw_entries_player_two_lookup on public.draw_entries(player_two_id) where player_two_id is not null;

create function public.get_public_player_competition_results(p_player_id bigint)
returns jsonb language sql stable security invoker set search_path='' as $$
  with results as materialized (
    select m.id, d.event_id, c.event_name, v.name as division_name, m.round_label,
      coalesce(m.actual_finish, m.actual_start, m.scheduled_start, c.start_date::timestamp at time zone 'Africa/Johannesburg') as played_at,
      array_remove(array[a.player_one_name,a.player_two_name],null) as first_team,
      array_remove(array[b.player_one_name,b.player_two_name],null) as second_team,
      case when mine.id=a.id then 1 else 2 end as player_team,
      case when m.winner_entry_id=a.id then 1 else 2 end as winner_team,
      m.status='retired' or m.result_type is not distinct from 'retirement' as retired, m.result_summary
    from public.draw_entries mine
    join public.draw_matches m on m.draw_id=mine.draw_id and mine.id in (m.entry_one_id,m.entry_two_id)
    join public.draw_entries a on a.id=m.entry_one_id and a.draw_id=m.draw_id
    join public.draw_entries b on b.id=m.entry_two_id and b.draw_id=m.draw_id
    join public.draws d on d.id=m.draw_id
    join public.calendar c on c.id=d.event_id
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=c.id
    where (mine.player_one_id=p_player_id or mine.player_two_id=p_player_id)
      and not coalesce(p_player_id in (case when mine.id=a.id then b.player_one_id else a.player_one_id end,
                                      case when mine.id=a.id then b.player_two_id else a.player_two_id end),false)
      and c.is_visible is true and c.cancelled_at is null and c.is_manual is true
      and c.is_league is not true and c.is_weekly is not true
      and coalesce(nullif(btrim(c.registration_access),''),'public')='public'
      and coalesce(nullif(btrim(c.sanction_status),''),'approved')='approved'
      and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','withdrawn','cancelled','canceled','archived')
      and v.cancelled_at is null and v.is_active is distinct from false
      and d.published_at is not null and d.status in ('published','in_progress','completed')
      and d.format in ('knockout','group_knockout','group_only')
      and m.status in ('completed','retired') and (m.result_type is null or m.result_type in ('played','retirement'))
      and m.winner_entry_id in (a.id,b.id)
    order by played_at desc nulls last,m.id limit 20
  )
  select jsonb_build_object('playerId',p_player_id::text,'matches',coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',r.id,'eventId',r.event_id::text,'eventName',r.event_name,'divisionName',r.division_name,
      'roundLabel',nullif(trim(r.round_label),''),'playedAt',r.played_at,
      'teamOne',r.first_team,'teamTwo',r.second_team,'playerTeam',r.player_team,'winnerTeam',r.winner_team,
      'retired',r.retired,'resultSummary',r.result_summary,'sets',coalesce((
        select jsonb_agg(jsonb_build_array(s.entry_one_games,s.entry_two_games) order by s.set_number)
        from public.draw_match_sets s where s.match_id=r.id
      ),'[]'::jsonb)
    ) order by r.played_at desc nulls last,r.id) from results r
  ),'[]'::jsonb))
  where p_player_id>0 and exists(select from public.players_public p where p.id=p_player_id)
$$;
revoke all on function public.get_public_player_competition_results(bigint) from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_competition_results(bigint) to anon,authenticated;

-- Mirror mobile's SAPA Main selection. The flat players.points value is never
-- an input. Other circuits and ambiguous identities cannot supply the base.
create function private.profile_sapa_main(rows_json jsonb, gender text, category text)
returns jsonb language sql immutable set search_path='' as $$
  with identity as (
    select case when value ~* '\m(women|woman|female|ladies|lady)\M' then 'women' else 'men' end as sex
    from unnest(array[gender,category]) with ordinality t(value,n)
    where value ~* '\m(men|man|male|women|woman|female|ladies|lady)\M' order by n limit 1
  ), candidates as (
    select r, n, lower(trim(coalesce(nullif(r->>'age_group',''),r->>'division',''))) as age,
      lower(trim(coalesce(r->>'match_type',''))) as kind, r->>'age_group_id' as age_id
    from jsonb_array_elements(case when jsonb_typeof(rows_json)='array' then rows_json else '[]' end)
      with ordinality t(r,n)
    where r->>'ranking_id'='15809' or (r->>'ranking_id' is null and lower(trim(r->>'org')) in ('sapa','sapa ranking'))
  ), qualified as (
    select c.*,sex from candidates c cross join (values ('men','82','3'),('women','83','4')) as main(sex,id,rt)
    where (age_id=id or (age_id is null and age=sex||'-main')) and age in ('',sex||'-main')
      and coalesce(r->>'ranking_type',rt)=rt and kind in ('','doubles',sex||'-doubles')
  ), chosen as (
    select *,dense_rank() over(order by (kind=sex||'-doubles') desc) as priority from qualified
    where sex=coalesce((select sex from identity),(select min(sex) from qualified having count(distinct sex)=1))
  )
  select (jsonb_agg(r order by n)->0) from chosen where priority=1
  having count(distinct (r->>'rank',r->>'points'))=1
$$;

-- Add only the improvement in the counted results, including when a full
-- scorecard displaces a lower score or the provider catches up with 4M.
create function private.profile_sapa_total(main jsonb, awards jsonb, today date)
returns integer language sql immutable set search_path='' as $$
  with policy as (
    select today>=date '2027-01-01' as distinct_events, private.sapa_main_event_limit(today) as cap
  ), counted as (
    select lower(regexp_replace(trim(r->>'name'),'\s+',' ','g')) as name,
      lower(regexp_replace(trim(coalesce(r->>'class','')),'\s+',' ','g')) as division,
      case when r->>'date' ~ '^\d{1,2}/\d{1,2}/\d{4}$'
        then split_part(r->>'date','/',3)||'-'||lpad(split_part(r->>'date','/',2),2,'0')||'-'||lpad(split_part(r->>'date','/',1),2,'0')
        else left(r->>'date',10) end as day,
      case when r->>'points' ~ '^[0-9]{1,9}(\.[0-9]+)?$' then (r->>'points')::numeric else 0 end as score
    from jsonb_array_elements(case when jsonb_typeof(main->'details')='array' then main->'details' else '[]' end) r
  ), extras as (
    select max((a->>'points')::numeric) as score
    from jsonb_array_elements(awards) a cross join policy p
    where (a->>'date')::date > today - interval '1 year' and (a->>'date')::date<=today
      and not exists (
        select from counted c where c.day=a->>'date'
          and c.name=lower(regexp_replace(trim(a->>'eventName'),'\s+',' ','g'))
          and (p.distinct_events or c.division='' or
            starts_with(reverse(c.division),reverse(lower(regexp_replace(trim(a->>'division'),'\s+',' ','g')))))
      )
    group by a->>'eventId', case when not p.distinct_events then a->>'divisionId' end
  ), before_scores as (
    select score from counted order by score desc limit (select cap from policy)
  ), after_scores as (
    select score from counted union all select score from extras order by score desc limit (select cap from policy)
  )
  select (case when main->>'points' ~ '^[0-9]{1,9}(\.[0-9]+)?$' then (main->>'points')::numeric else 0 end
    + coalesce((select sum(score) from after_scores),0) - coalesce((select sum(score) from before_scores),0))::integer
$$;

-- Keep only active confirmed sources so a provider refresh never overwrites a
-- 4M award. A withdrawal or expiry removes the source and restores the base.
create table private.sapa_profile_sources (
  player_id bigint primary key references public.players(id) on delete cascade,
  awards jsonb not null check (jsonb_typeof(awards)='array' and awards<>'[]'::jsonb)
);
alter table private.sapa_profile_sources enable row level security;
revoke all on private.sapa_profile_sources from public,anon,authenticated,service_role;

create function private.protect_sapa_profile_points() returns trigger
language plpgsql security definer set search_path='' as $$
declare confirmed jsonb;
begin
  select awards into confirmed from private.sapa_profile_sources where player_id=new.id;
  if found then
    new.points := private.profile_sapa_total(private.profile_sapa_main(new.rankings,new.gender,new.category),
      confirmed,(now() at time zone 'Africa/Johannesburg')::date);
  end if;
  return new;
end $$;

-- The existing server-field guard still checks the original write first.
create trigger preserve_sapa_profile_points before update of points,rankings on public.players
for each row execute function private.protect_sapa_profile_points();

create function private.refresh_sapa_profile_points() returns integer
language plpgsql set search_path='' as $$
declare
  today date := (now() at time zone 'Africa/Johannesburg')::date;
  profile record;
  confirmed jsonb;
  main jsonb;
  target integer;
  changed integer := 0;
begin
  -- Include previous recipients even if an award has since disappeared.
  for profile in
    select id,rankings,gender,category,points,preferred_ranking from public.players
    where id in (
      select player_id from public.player_ranking_points
      where event_date > today - interval '1 year' and reversal_of is null
      union select player_id from private.sapa_profile_sources
    ) order by id
  loop
    select coalesce(jsonb_agg(a order by n),'[]'::jsonb) into confirmed
    from jsonb_array_elements(private.sapa_profile_event_points(profile.id)) with ordinality t(a,n)
    where (a->>'date')::date > today - interval '1 year' and (a->>'date')::date<=today;
    if confirmed='[]'::jsonb then
      delete from private.sapa_profile_sources where player_id=profile.id;
      if not found then continue; end if;
    else
      insert into private.sapa_profile_sources as saved(player_id,awards) values(profile.id,confirmed)
        on conflict(player_id) do update set awards=excluded.awards where saved.awards is distinct from excluded.awards;
    end if;

    main := private.profile_sapa_main(profile.rankings,profile.gender,profile.category);
    target := private.profile_sapa_total(main,confirmed,today);
    if confirmed='[]'::jsonb and profile.preferred_ranking is not null then
      target := coalesce((
        select round((r->>'points')::numeric)::integer
        from jsonb_array_elements(case when jsonb_typeof(profile.rankings)='array' then profile.rankings else '[]' end) r
        where concat_ws('|',r->>'org',r->>'age_group',r->>'match_type')=profile.preferred_ranking
          and r->>'points' ~ '^[0-9]{1,9}(\.[0-9]+)?$' limit 1
      ),target);
    end if;
    if profile.points is distinct from target then
      update public.players set points=target where id=profile.id and points is not distinct from profile.points
        and rankings is not distinct from profile.rankings;
      if found then changed:=changed+1; end if;
    end if;
  end loop;
  return changed;
end $$;

revoke all on function private.profile_sapa_main(jsonb,text,text), private.profile_sapa_total(jsonb,jsonb,date),
  private.protect_sapa_profile_points(), private.refresh_sapa_profile_points() from public,anon,authenticated,service_role;

select private.refresh_sapa_profile_points();
do $$begin
  if exists(select from pg_extension where extname='pg_cron') then
    perform cron.schedule('sapa-profile-points','*/5 * * * *','select private.refresh_sapa_profile_points()');
  end if;
end $$;
notify pgrst,'reload schema';
