-- Requires 20261208121701_activate_reviewed_organiser_scoring from the reviewed
-- finish release. The older fingerprint did not bind summary-only scores.
-- Apply the award functions together in one transaction.
do $reviewed_award_release$
declare
  requirement record;
  roster_table regclass:=to_regclass('private.americano_saved_rosters');
  roster_reader regprocedure:=to_regprocedure('private.draw_rules_with_saved_roster(uuid,jsonb)');
  missing text;
begin
  if to_regclass('private.admin_native_ranking_award_reviews') is not null
    or to_regprocedure('public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb)') is not null
    or to_regprocedure('public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)') is not null then
    raise exception 'The reviewed ranking award release overlaps an existing installation' using errcode='55000';
  end if;

  for requirement in select * from (values
    ('private.permission_actor_active()','boolean','3d0fe2fa06ecc85a959445087727ac54',array['search_path=""']),
    ('public.is_super_admin(text)','boolean','86b4fb007584946ed1ba15a2c0eb3ecc',array['search_path=pg_catalog, public, pg_temp']),
    ('public.tm_result_fingerprint(uuid)','text','8b654a79b98240d9f3896e3e744cc985',array['search_path=public'])
  ) v(signature,result,body,config) loop
    if not exists (select from pg_proc p
      where p.oid=to_regprocedure(requirement.signature) and p.prorettype=to_regtype(requirement.result)
        and p.prokind='f' and p.provolatile='s' and p.prosecdef and not p.proretset
        and p.proconfig=requirement.config and has_function_privilege(current_user,p.oid,'EXECUTE')
        and case when requirement.signature<>'public.tm_result_fingerprint(uuid)' then
          md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=requirement.body
        when roster_table is null and roster_reader is null then
          md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=requirement.body
        else
          md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='5fa71a0ba58ccbd1c49500dc2620e683'
          and roster_table is not null and exists (
            select from pg_proc r where r.oid=roster_reader and r.prokind='f'
              and r.prorettype='jsonb'::regtype and not r.proretset and not r.prosecdef and r.provolatile='s'
              and r.proisstrict and r.proconfig=array['search_path=""']
              and md5(regexp_replace(r.prosrc,'[[:space:]]+','','g'))='93711b2ccc090d130db27f52cadb57ff'
          )
        end) then
      raise exception 'The ranking award release requires the reviewed definition of %',requirement.signature using errcode='55000';
    end if;
  end loop;

  select string_agg(v.name,', ' order by v.name) into missing from (values
    ('public.calendar'),('public.tournament_divisions'),('public.draws'),('public.draw_matches'),
    ('public.draw_entries'),('public.draw_match_sets'),('public.draw_standings'),('public.players'),
    ('public.tournament_finalisations'),('public.player_ranking_points'),('public.ranking_tiers'),('public.ranking_points_table')
  ) v(name) where to_regclass(v.name) is null;
  if missing is not null then
    raise exception 'The ranking award release requires the reviewed tournament tables: %',missing using errcode='55000';
  end if;

  if not exists (select from pg_class c where c.oid='public.player_ranking_points'::regclass and c.relrowsecurity)
    or not exists (select from pg_constraint c where c.conrelid='public.player_ranking_points'::regclass
      and c.contype='u' and c.convalidated and not c.condeferrable
      and pg_get_constraintdef(c.oid)='UNIQUE (event_id, division_id, player_id)')
    or not exists (select from pg_constraint c where c.conrelid='public.player_ranking_points'::regclass
      and c.confrelid=c.conrelid and c.contype='f' and c.convalidated
      and pg_get_constraintdef(c.oid) like 'FOREIGN KEY (reversal_of) REFERENCES %player_ranking_points(id) ON DELETE SET NULL') then
    raise exception 'The ranking award release requires the existing ledger protections and deduplication' using errcode='55000';
  end if;
end;
$reviewed_award_release$;

-- The planner and award receipt follow 20261203110807 and 20261203110833 from the isolated
-- tournament workflow. Keep the existing ledger, rules, ranking editions and publication triggers.
-- Match the active super-admin check from 20261203072346 without adding the edition tables.

create function private.require_native_ranking_award_admin()
returns uuid language plpgsql stable set search_path='' as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  return actor;
end $$;
revoke all on function private.require_native_ranking_award_admin() from public,anon,authenticated,service_role;

-- Review-only planner. The public review/confirmation functions own caller
-- authorization and transaction locking. This function has no write path.
create function private.native_award_ordinal(p_place integer) returns text
language sql immutable set search_path='' as $$
  select p_place::text || case when p_place % 100 between 11 and 13 then 'th'
    when p_place % 10 = 1 then 'st' when p_place % 10 = 2 then 'nd'
    when p_place % 10 = 3 then 'rd' else 'th' end
$$;

create function private.native_award_bracket_placements(p_draw uuid,p_last integer)
returns table(entry_id uuid,low integer,high integer,main boolean,placement_span integer)
language sql stable set search_path='' as $$
  with matches as materialized (
    select * from public.draw_matches where draw_id=p_draw and status in ('completed','walkover','retired')
  ), placement_rounds as (
    select m.*, case when m.round_code='3_4' then array['3','4','1'] else
      regexp_match(m.round_code,'^places_([0-9]{1,5})_([0-9]{1,5})_r([0-9]{1,2})$') end as band
    from matches m where m.stage='placement'
  ), bands as (
    select m.*,band[1]::integer as lo,band[2]::integer as hi,band[3]::integer as rn
    from placement_rounds m where band is not null
  ), proposals as (
    select m.winner_entry_id as entry_id,1 as low,1 as high,true as main,0 as placement_span
    from matches m where m.stage='knockout' and m.round_number=p_last
    union all
    select m.loser_entry_id,(1<<(p_last-m.round_number))+1,1<<(p_last-m.round_number+1),true,(1<<(p_last-m.round_number))-1
    from matches m where m.stage='knockout'
    union all
    select m.winner_entry_id,m.lo,m.lo,false,0 from bands m where (1<<m.rn)=m.hi-m.lo+1
    union all
    select m.loser_entry_id,m.lo+(m.hi-m.lo+1)/(1<<m.rn),m.lo+(m.hi-m.lo+1)/(1<<(m.rn-1))-1,false,(m.hi-m.lo+1)/(1<<m.rn)-1
    from bands m
  )
  select distinct p.entry_id,p.low,p.high,p.main,p.placement_span from proposals p where p.entry_id is not null
$$;

create function private.native_award_placement(p_low integer,p_high integer,p_main boolean,p_tier text)
returns table(placement text,round_code text,note text)
language sql immutable set search_path='' as $$
  select case when p_main and p_low=9 and p_tier<>'major' then 'R16'
    when p_main and p_low=17 then 'R32' when p_main and p_low>32 then 'Placement not configured'
    when p_low=p_high then private.native_award_ordinal(p_low)
    else private.native_award_ordinal(p_low)||'–'||private.native_award_ordinal(p_high) end,
  case when p_low=1 and p_high=1 then 'winner' when p_low=2 and p_high=2 then 'finalist'
    when p_low>=3 and p_high<=4 then 'semifinal'
    when p_low>=5 and p_high<=8 then case when p_tier='major' then 'quarterfinal_5_8' else 'quarterfinal' end
    when p_low>=9 and p_high<=16 then case when p_tier<>'major' then 'r16'
      when p_low=9 and p_high=9 then 'r16_9' when p_low=10 and p_high=10 then 'r16_10'
      when p_low>=11 and p_high<=12 then 'r16_11_12' when p_low>=13 then 'r16_13_16' end
    when p_low>=17 and p_high<=32 then case when p_tier='major' then 'r32_17' else 'r32' end end,
  case when p_main and p_low=9 and p_tier='major' then 'Major R16 points depend on the exact placement playoff result.'
    when p_main and p_low>32 then 'This bracket round does not have a configured ranking-points outcome.'
    else 'The recorded placement does not identify a configured points band. Review the official placement.' end
$$;

create function private.plan_admin_native_ranking_awards(p_draw uuid,p_overrides jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  draw public.draws;
  division public.tournament_divisions;
  event public.calendar;
  tier public.ranking_tiers;
  final_round integer;
  match_count integer;
  rules jsonb;
  proposals jsonb;
  awards jsonb;
  missing text;
  duplicate_players boolean;
  invalid_override boolean;
  unresolved boolean;
  unconfigured boolean;
  result jsonb;
begin
  if p_overrides is null or jsonb_typeof(p_overrides)<>'object' or octet_length(p_overrides::text)>262144 then
    raise exception 'Review the points rule choices for these placements.' using errcode='22023';
  end if;
  select * into draw from public.draws where id=p_draw;
  select * into division from public.tournament_divisions where id=draw.division_id and event_id=draw.event_id;
  select * into event from public.calendar where id=draw.event_id;
  if draw.id is null or division.id is null or event.id is null then
    raise exception 'This draw is unavailable.' using errcode='22023';
  end if;
  result:=jsonb_build_object('eventId',draw.event_id::text,'divisionId',draw.division_id::text,'drawId',draw.id::text,
    'state','blocked','issue',null,'rows','[]'::jsonb,'awards','[]'::jsonb,'rules','[]'::jsonb,
    'existing',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'playerId',p.player_id::text,
      'name',coalesce(nullif(p.config_snapshot->>'player_name',''),n.name,'Player #'||p.player_id),
      'points',p.points,'placement',p.config_snapshot->>'final_placement',
      'rule',p.config_snapshot#>>'{points_rule,round_label}','roundCode',p.round_code) order by p.id)
      from public.player_ranking_points p
      left join lateral (select x.name from public.draw_entries e cross join lateral
        (values(e.player_one_id,e.player_one_name),(e.player_two_id,e.player_two_name)) x(id,name)
        where e.draw_id=p_draw and x.id=p.player_id and nullif(btrim(x.name),'') is not null order by e.id limit 1) n on true
      where p.event_id=draw.event_id and p.division_id=draw.division_id),'[]'::jsonb));

  if draw.draw_kind<>'main' or draw.status<>'completed' or draw.format not in ('knockout','group_knockout') then
    return result||jsonb_build_object('issue','Complete the main knockout draw before reviewing ranking points.');
  end if;
  if not coalesce(event.is_manual,false) or event.cancelled_at is not null or event.event_status in ('cancelled','canceled','withdrawn','archived')
    or division.cancelled_at is not null or division.is_active is false then
    return result||jsonb_build_object('issue','This event or division is closed to ranking awards.');
  end if;
  select * into tier from public.ranking_tiers where id=division.ranking_tier_id;
  if tier.id is null or division.ranking_category is null then
    return result||jsonb_build_object('issue','Set this division’s ranking tier and category in Event Builder first.');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'round_code',r.round_code,'round_label',r.round_label,
    'points',r.points,'display_order',r.display_order) order by r.display_order,r.id),'[]'::jsonb) into rules
    from public.ranking_points_table r where r.tier_id=tier.id and r.category=division.ranking_category;
  if jsonb_array_length(rules)=0 then
    return result||jsonb_build_object('issue','The selected ranking tier has no points rules for this category.');
  end if;

  if exists(select 1 from public.draw_matches m where m.draw_id=p_draw and m.status not in ('completed','walkover','retired','cancelled')) then
    return result||jsonb_build_object('issue','Resolve the remaining match results before awarding ranking points.');
  end if;
  select max(m.round_number),count(*) into final_round,match_count from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout';
  if final_round is null or final_round not between 1 and 15 or match_count<>((1<<final_round)-1) then
    return result||jsonb_build_object('issue','The main knockout bracket is incomplete or unsupported.');
  end if;
  if exists(
    select 1 from public.draw_matches m
    where m.draw_id=p_draw and m.stage='knockout' and (m.round_number not between 1 and final_round
      or m.bracket_position is null or m.bracket_position not between 1 and (1<<(final_round-m.round_number)))
  ) or exists(
    select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout'
    group by m.round_number,m.bracket_position having count(*)>1
  ) or exists(
    select 1 from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id]) ids(id)
    where m.draw_id=p_draw and m.stage='knockout' and ids.id is not null
    group by m.round_number,ids.id having count(*)>1
  ) or (draw.format='knockout' and exists(
    select 1 from public.draw_entries e where e.draw_id=p_draw and e.status='active' and not exists(
      select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout' and m.round_number=1
        and e.id in (m.entry_one_id,m.entry_two_id))
  )) or not exists(
    select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout' and m.round_number=final_round
      and m.winner_entry_id is not null
  ) then return result||jsonb_build_object('issue','The main knockout bracket is incomplete or unsupported.'); end if;

  if exists(
    select 1 from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id]) ids(id)
    left join public.draw_entries e on e.id=ids.id and e.draw_id=p_draw
    where m.draw_id=p_draw and ids.id is not null and e.id is null
  ) or exists(
    select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage in ('knockout','placement') and (
      (m.status='cancelled' and num_nonnulls(m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id)<>0)
      or (m.status<>'cancelled' and (m.winner_entry_id is null or m.winner_entry_id is distinct from m.entry_one_id and m.winner_entry_id is distinct from m.entry_two_id
        or m.loser_entry_id is distinct from case when m.winner_entry_id=m.entry_one_id then m.entry_two_id else m.entry_one_id end
        or (num_nonnulls(m.entry_one_id,m.entry_two_id)=1 and m.result_type is distinct from 'walkover' and m.status<>'walkover')))
    )
  ) or exists(
    select 1 from public.draw_matches m
    join public.draw_matches next on next.draw_id=p_draw and next.stage='knockout'
      and next.round_number=m.round_number+1 and next.bracket_position=(m.bracket_position+1)/2
    where m.draw_id=p_draw and m.stage='knockout' and (
      m.winner_entry_id is distinct from case when m.bracket_position%2=1 then next.entry_one_id else next.entry_two_id end
      or (m.winner_to_match_id is not null and (m.winner_to_match_id,m.winner_to_slot)
        is distinct from (next.id,case when m.bracket_position%2=1 then 1 else 2 end))
    )
  ) then return result||jsonb_build_object('issue','The draw has inconsistent results or advancement. Review the bracket first.'); end if;

  -- Check the placement bracket before using its encoded round and range.
  if exists(
    with bands as (
      select m.*,case when m.round_code='3_4' then array['3','4','1'] else
        regexp_match(m.round_code,'^places_([0-9]{1,5})_([0-9]{1,5})_r([0-9]{1,2})$') end as band
      from public.draw_matches m where m.draw_id=p_draw and m.stage='placement'
    ), scopes as (
      select b.*,band[1]::integer as lo,band[2]::integer as hi,band[3]::integer as rn
      from bands b
    )
    select 1 from scopes s where s.lo is null or s.lo<3 or s.hi>(1<<final_round) or s.lo>=s.hi
      or ((s.hi-s.lo+1)&(s.hi-s.lo))<>0 or s.rn not between 1 and final_round
      or case when s.rn between 1 and final_round then (1<<s.rn)>s.hi-s.lo+1 else true end
    union all
    select 1 from scopes s group by s.lo,s.hi,s.rn,s.bracket_position having count(*)>1
  ) or exists(
    with routes as (
      select m.id,m.draw_id,m.round_number, r.destination,r.slot,r.entry
      from public.draw_matches m cross join lateral (values
        (m.winner_to_match_id,m.winner_to_slot,m.winner_entry_id),
        (m.loser_to_match_id,m.loser_to_slot,m.loser_entry_id)) r(destination,slot,entry)
      where m.draw_id=p_draw and r.destination is not null
    )
    select 1 from routes r left join public.draw_matches m on m.id=r.destination and m.draw_id=r.draw_id
    where m.id is null or r.round_number>=m.round_number or r.slot is null
      or (m.stage='placement' and r.entry is distinct from case when r.slot=1 then m.entry_one_id else m.entry_two_id end)
    union all
    select 1 from routes r group by r.destination,r.slot having count(*)>1
  ) then return result||jsonb_build_object('issue','The draw has an invalid placement playoff. Review the bracket first.'); end if;

  if exists(
    with candidates as materialized (select * from private.native_award_bracket_placements(p_draw,final_round)),
    main_players as (select distinct ids.id from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id]) ids(id)
      where m.draw_id=p_draw and m.stage='knockout' and ids.id is not null)
    select 1 from main_players p where (select count(*) from candidates c where c.main and c.entry_id=p.id)<>1
    union all
    select 1 from candidates c where not c.main and not exists(
      select 1 from candidates k where k.main and k.entry_id=c.entry_id and k.low<=c.low and k.high>=c.high)
    union all
    select 1 from candidates c
      where c.placement_span=(select min(other.placement_span) from candidates other where other.entry_id=c.entry_id)
      group by c.entry_id having count(distinct (c.low,c.high))>1
    union all
    select 1 from candidates c
      where c.placement_span=0 and c.low=c.high and c.placement_span=(select min(other.placement_span) from candidates other where other.entry_id=c.entry_id)
      group by c.low having count(distinct c.entry_id)>1
  ) then return result||jsonb_build_object('issue','The draw has inconsistent finishing placements. Review the bracket first.'); end if;

  with candidates as (
    select distinct on (p.entry_id) p.* from private.native_award_bracket_placements(p_draw,final_round) p
    order by p.entry_id,p.placement_span,p.main desc,p.low,p.high
  ), priced as (
    select p.*,f.placement,f.round_code,f.note,e.team_name,
      case when jsonb_typeof(setting.value)='number' then
        case when (setting.value #>> '{}')::numeric between 0 and 2147483647
          and trunc((setting.value #>> '{}')::numeric)=(setting.value #>> '{}')::numeric then (setting.value #>> '{}')::numeric::integer end
      end as event_points
    from candidates p join public.draw_entries e on e.id=p.entry_id and e.draw_id=p_draw
    cross join lateral private.native_award_placement(p.low,p.high,p.main,tier.code) f
    cross join lateral (values(draw.scoring_rules->'ranking_points'->'placements'->f.placement)) setting(value)
  ), slots as materialized (
    select p.entry_id,s.slot,s.id,coalesce(nullif(btrim(s.name),''),case when s.id is not null then 'Player #'||s.id else p.team_name end) name,
      exists(select 1 from public.player_ranking_points r where r.event_id=draw.event_id and r.division_id=draw.division_id and r.player_id=s.id) recorded
    from priced p join public.draw_entries e on e.id=p.entry_id
    cross join lateral (values (1,e.player_one_id,e.player_one_name),(2,e.player_two_id,e.player_two_name)) s(slot,id,name)
    where s.slot=1 or s.id is not null or nullif(btrim(s.name),'') is not null
  ), pending as (
    select p.*,reviewed.choices,jsonb_agg(jsonb_build_object('id',s.id::text,'name',s.name) order by s.slot) players
    from priced p join slots s on s.entry_id=p.entry_id and not s.recorded
    cross join lateral (
      select coalesce(jsonb_agg(r.value order by r.ordinality),'[]'::jsonb) choices from jsonb_array_elements(rules) with ordinality r(value,ordinality)
      where p.event_points is null and p.round_code is null and (
        (tier.code='major' and p.low>=9 and p.high<=16 and (
          (r.value->>'round_code'='r16_9' and p.low<=9 and p.high>=9)
          or (r.value->>'round_code'='r16_10' and p.low<=10 and p.high>=10)
          or (r.value->>'round_code'='r16_11_12' and p.low<=12 and p.high>=11)
          or (r.value->>'round_code'='r16_13_16' and p.low<=16 and p.high>=13)))
        or (p.low>32 and tier.code='major' and r.value->>'round_code'='r32_17' and r.value->>'round_label' ~ '17th[[:space:]]*\+')
      )
    ) reviewed
    group by p.entry_id,p.low,p.high,p.main,p.placement_span,p.placement,p.round_code,p.note,p.team_name,p.event_points,reviewed.choices
  ), selected as (
    select p.*,choice.rule is not null as manual,
      case when p.event_points is not null then jsonb_build_object('id',null,'points',p.event_points,
        'round_code','placement_'||regexp_replace(regexp_replace(p.placement,'[^0-9]+','_','g'),'_$',''),
        'round_label',p.placement,'source',draw.scoring_rules#>>'{ranking_points,source_url}',
        'basis',draw.scoring_rules#>>'{ranking_points,basis}')
      else coalesce(choice.rule,configured.rule) end as rule
    from pending p
    left join lateral (select c as rule from jsonb_array_elements(p.choices) c
      where c->>'round_code'=p_overrides->>p.entry_id::text limit 1) choice on true
    left join lateral (select r as rule from jsonb_array_elements(rules) r where r->>'round_code'=p.round_code limit 1) configured on true
  )
  select coalesce((select jsonb_agg(jsonb_build_object('entry_id',p.entry_id,'entry',jsonb_build_object('id',p.entry_id,'team_name',p.team_name),
    'placement',p.placement,'placementBand',jsonb_build_object('low',p.low,'high',p.high),
    'roundCode',p.round_code,'requiresManualPlacement',p.round_code is null and p.event_points is null,
    'note',case when p.round_code is null and p.event_points is null then p.note end,'overrideRules',p.choices,
    'selectedRoundCode',coalesce(p.rule->>'round_code',p.round_code,''),'pointsRule',p.rule,'players',p.players)
    order by coalesce(substring(p.placement from '[0-9]+')::integer,99),p.team_name,p.entry_id) from selected p),'[]'::jsonb),
  coalesce((select jsonb_agg(jsonb_build_object('player_id',s.id::text,'event_id',draw.event_id::text,'division_id',draw.division_id,
    'points_table_id',p.rule->'id','round_code',p.rule->>'round_code','points',p.rule->'points','event_date',event.start_date,
    'config_snapshot',jsonb_build_object('source','native_draw','draw_id',draw.id,'draw_kind','main','entry_id',p.entry_id,
      'team_name',p.team_name,'player_name',s.name,'final_placement',p.placement,'ranking_category',division.ranking_category,
      'ranking_tier',jsonb_build_object('id',tier.id,'code',tier.code,'name',tier.name),
      'points_rule',jsonb_build_object('id',p.rule->'id','round_code',p.rule->>'round_code','round_label',p.rule->>'round_label',
        'points',p.rule->'points','source',coalesce(nullif(p.rule->>'source',''),'ranking_points_table'),'basis',nullif(p.rule->>'basis',''))
        || case when p.manual then '{"selection":"manual"}'::jsonb else '{}'::jsonb end))
    order by coalesce(substring(p.placement from '[0-9]+')::integer,99),p.team_name,p.entry_id,s.slot)
    from selected p join slots s on s.entry_id=p.entry_id and not s.recorded where p.rule is not null and s.id is not null),'[]'::jsonb),
  (select string_agg(s.name,', ' order by s.entry_id,s.slot) from slots s where s.id is null or s.id<=0),
  exists(select 1 from slots s where s.id is not null group by s.id having count(*)>1),
  exists(select 1 from jsonb_each(p_overrides) o where jsonb_typeof(o.value)<>'string'
    or not exists(select 1 from selected p where p.entry_id::text=o.key and p.manual)),
  exists(select 1 from selected p where p.rule is null),
  exists(select 1 from selected p where p.rule is null and jsonb_array_length(p.choices)=0)
  into proposals,awards,missing,duplicate_players,invalid_override,unresolved,unconfigured;

  result:=result||jsonb_build_object('rules',rules,'rows',proposals,'evidence',jsonb_build_object(
    'results',public.tm_result_fingerprint(draw.division_id),'eventDate',event.start_date,
    'placementRules',draw.scoring_rules->'ranking_points','rankingTier',tier.id,'rankingCategory',division.ranking_category));
  if invalid_override then return result||jsonb_build_object('issue','A points rule choice does not apply to this unresolved placement.'); end if;
  if missing is not null then return result||jsonb_build_object('issue','Link the 4M profiles before awarding points for '||missing||'.'); end if;
  if duplicate_players then return result||jsonb_build_object('issue','A player appears in multiple placements. Review the draw first.'); end if;
  if unconfigured then return result||jsonb_build_object('issue','Configure a verified points rule for the uncovered placements before awarding points.'); end if;
  if unresolved then return result||jsonb_build_object('issue','Review a points rule for every placement.'); end if;
  return result||jsonb_build_object('state',case when jsonb_array_length(awards)>0 then 'ready' else 'recorded' end,'awards',awards);
end $$;

revoke all on function private.native_award_ordinal(integer),private.native_award_bracket_placements(uuid,integer),
  private.native_award_placement(integer,integer,boolean,text),private.plan_admin_native_ranking_awards(uuid,jsonb)
  from public,anon,authenticated,service_role;

-- New Admin signs the exact server-computed award plan. The installed ledger
-- privileges and notification triggers remain compatible with older clients.
create table private.admin_native_ranking_award_reviews (
  token uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  event_id bigint not null,
  division_id uuid not null,
  draw_id uuid not null,
  overrides jsonb not null,
  plan_hash text not null,
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  receipt jsonb,
  check ((receipt is null)=(confirmed_at is null))
);
create index admin_native_ranking_award_review_expiry
  on private.admin_native_ranking_award_reviews(actor_id,event_id,division_id,draw_id,expires_at)
  where confirmed_at is null;
alter table private.admin_native_ranking_award_reviews enable row level security;
revoke all on table private.admin_native_ranking_award_reviews from public,anon,authenticated,service_role;

create function private.admin_native_ranking_award_snapshot(
  p_event bigint,p_division uuid,p_draw uuid,p_overrides jsonb
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  draw_record public.draws;
  finalisation public.tournament_finalisations;
  fingerprint text;
  ledger_hash text;
  plan jsonb;
begin
  select d.* into draw_record
  from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
  join public.calendar c on c.id=d.event_id
  where d.id=p_draw and d.event_id=p_event and d.division_id=p_division
    and d.draw_kind='main' and d.format in ('knockout','group_knockout')
    and v.is_active is distinct from false and v.cancelled_at is null
    and c.is_manual is true and c.is_visible is true and c.cancelled_at is null
    and coalesce(nullif(btrim(c.registration_access),''),'public')='public'
    and coalesce(nullif(btrim(c.sanction_status),''),'approved')='approved'
    and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','cancelled','canceled','withdrawn','archived');
  if not found then
    raise exception 'Choose the current main knockout draw for this exact 4M event and division.'
      using errcode='22023';
  end if;

  -- Legacy native completion records completion on the draw itself. When
  -- Tournament Manager has a finalisation, its results must still match.
  select * into finalisation from public.tournament_finalisations f where f.division_id=p_division;
  fingerprint:=public.tm_result_fingerprint(p_division);
  if draw_record.status is distinct from 'completed' or draw_record.completed_at is null
    or exists(select from public.draws d where d.event_id=p_event and d.division_id=p_division and d.status<>'archived'
      and (d.status<>'completed' or (d.format='group_knockout' and not exists (
        select from public.draw_matches m where m.draw_id=d.id and m.stage='knockout'))))
    or exists(select from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.event_id=p_event and d.division_id=p_division and d.status<>'archived' and m.status not in ('completed','walkover','retired','cancelled'))
    or exists(select from public.draw_standings s join public.draws d on d.id=s.draw_id
      where d.event_id=p_event and d.division_id=p_division and d.status<>'archived' and s.requires_manual_resolution)
    or not exists(select from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout'
      and m.entry_one_id is not null and m.entry_two_id is not null)
    or (finalisation.division_id is not null and
      (finalisation.event_id is distinct from p_event or finalisation.fingerprint is distinct from fingerprint)) then
    return jsonb_build_object('eventId',p_event::text,'divisionId',p_division::text,'drawId',p_draw::text,
      'state','blocked','issue','Resolve and finalise every draw and tied group in this division before reviewing ranking points.',
      'rows','[]'::jsonb,'existing','[]'::jsonb,'rules','[]'::jsonb,'awards','[]'::jsonb);
  end if;

  plan:=private.plan_admin_native_ranking_awards(p_draw,p_overrides);
  if plan->>'eventId' is distinct from p_event::text or plan->>'divisionId' is distinct from p_division::text
    or plan->>'drawId' is distinct from p_draw::text then
    raise exception 'The award plan could not verify its event, division and draw.' using errcode='40001';
  end if;
  select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(a) order by a.player_id),'[]')::text,'UTF8')),'hex')
    into ledger_hash from public.player_ranking_points a where a.event_id=p_event and a.division_id=p_division;
  return plan||jsonb_build_object('completionEvidence',jsonb_build_array(fingerprint,draw_record.completed_at,
    draw_record.updated_at,finalisation.finalised_at,finalisation.fingerprint,ledger_hash),
    'requiresFinalisation',finalisation.division_id is null);
end $$;

create function private.lock_admin_native_ranking_award_scope(
  p_event bigint,p_division uuid
) returns void language plpgsql volatile set search_path='' as $$
declare
  tier uuid;
begin
  -- Both namespaces are already used by Tournament Manager and the older
  -- division editors. Acquire them before the Calendar and competition rows.
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  perform pg_advisory_xact_lock(hashtextextended(p_division::text,0));
  perform c.id from public.calendar c where c.id=p_event for share;
  select v.ranking_tier_id into tier from public.tournament_divisions v
    where v.id=p_division and v.event_id=p_event for update;
  if not found then return; end if;

  -- Lock the division's existing draws, including linked consolation draws:
  -- Tournament Manager's finalisation fingerprint spans the division. The
  -- installed plate scorer can hold a draw while waiting for the division.
  begin
    perform d.id from public.draws d where d.event_id=p_event and d.division_id=p_division
      order by d.id for update nowait;
  exception when lock_not_available then
    raise exception 'A draw in this division is being edited. Wait for the edit to finish and review the awards again.'
      using errcode='40001';
  end;
  perform m.id from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id=p_event and d.division_id=p_division order by m.id for update of m;
  perform e.id from public.draw_entries e join public.draws d on d.id=e.draw_id
    where d.event_id=p_event and d.division_id=p_division order by e.id for share of e;
  perform s.id from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
    join public.draws d on d.id=m.draw_id where d.event_id=p_event and d.division_id=p_division
    order by s.id for share of s;
  perform s.id from public.draw_standings s join public.draws d on d.id=s.draw_id
    where d.event_id=p_event and d.division_id=p_division order by s.id for share of s;
  perform f.division_id from public.tournament_finalisations f where f.division_id=p_division for share;
  perform p.id from public.players p where p.id in (
    select player_id
    from public.draw_entries e join public.draws d on d.id=e.draw_id
    cross join lateral (values(e.player_one_id),(e.player_two_id)) sides(player_id)
    where d.event_id=p_event and d.division_id=p_division
  ) order by p.id for share;

  -- The tier's FK lock prevents new rules from joining this tier mid-award.
  -- Lock its existing rules too, including rows that could switch category.
  perform t.id from public.ranking_tiers t where t.id=tier for update;
  perform r.id from public.ranking_points_table r where r.tier_id=tier order by r.id for share;
  perform a.id from public.player_ranking_points a where a.event_id=p_event and a.division_id=p_division
    order by a.id for share;
end $$;

create function public.review_admin_native_ranking_awards(
  p_event bigint,p_division uuid,p_draw uuid,p_overrides jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_ranking_award_admin();
  plan jsonb;
  review private.admin_native_ranking_award_reviews;
begin
  if p_event is null or p_event<1 or p_division is null or p_draw is null
    or jsonb_typeof(p_overrides) is distinct from 'object' then
    raise exception 'Choose an exact event, division and draw with valid placement selections.' using errcode='22023';
  end if;
  plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,p_overrides);
  if plan->>'state'='ready' then
    if jsonb_typeof(plan->'awards') is distinct from 'array' or jsonb_array_length(plan->'awards')<1 then
      raise exception 'The current review has no verified player awards.' using errcode='40001';
    end if;
    delete from private.admin_native_ranking_award_reviews r where r.actor_id=actor
      and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw
      and r.confirmed_at is null and r.expires_at<=clock_timestamp();

    insert into private.admin_native_ranking_award_reviews(actor_id,event_id,division_id,draw_id,overrides,plan_hash,expires_at)
    values(actor,p_event,p_division,p_draw,p_overrides,
      encode(sha256(convert_to(plan::text,'UTF8')),'hex'),
      clock_timestamp()+interval '20 minutes')
    returning * into review;
  end if;
  return (plan-array['awards','evidence','completionEvidence','requiresFinalisation'])||jsonb_build_object(
    'version',1,'reviewToken',review.token,
    'expiresAt',to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end $$;

create function public.confirm_admin_native_ranking_awards(
  p_event bigint,p_division uuid,p_draw uuid,p_review_token uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_ranking_award_admin();
  review private.admin_native_ranking_award_reviews;
  plan jsonb;
  awards jsonb;
  awarded_at timestamptz;
  recorded_count integer;
  saved_receipt jsonb;
begin
  if p_event is null or p_event<1 or p_division is null or p_draw is null or p_review_token is null then
    raise exception 'Review the exact knockout awards before recording them.' using errcode='22023';
  end if;
  select * into review from private.admin_native_ranking_award_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw;
  if not found then
    raise exception 'This award review is unavailable. Review the current draw again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  perform private.lock_admin_native_ranking_award_scope(p_event,p_division);
  perform private.require_native_ranking_award_admin();
  select * into review from private.admin_native_ranking_award_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw for update;
  if not found or (review.receipt is null and clock_timestamp()>=review.expires_at) then
    raise exception 'This award review expired. Review the current draw again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  begin
    plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,review.overrides);
  exception when sqlstate '22023' then
    raise exception 'The reviewed placements, rules or award ledger changed. Review the draw again.' using errcode='40001';
  end;
  if plan->>'state' is distinct from 'ready'
    or encode(sha256(convert_to(plan::text,'UTF8')),'hex') is distinct from review.plan_hash then
    raise exception 'The reviewed placements, rules or award ledger changed. Review the draw again.' using errcode='40001';
  end if;
  awards:=plan->'awards';
  awarded_at:=clock_timestamp();

  if plan->'requiresFinalisation'='true'::jsonb then
    -- The legacy Event Manager marks individual draws complete but does not
    -- create the checkpoint required by the public event points sheet.
    insert into public.tournament_finalisations(division_id,event_id,fingerprint,finalised_by,finalised_at)
    values(p_division,p_event,plan#>>'{completionEvidence,0}',actor,awarded_at)
    on conflict (division_id) do nothing;
    if not found then
      raise exception 'The division finalisation changed. Review the current awards again.' using errcode='40001';
    end if;
  end if;

  with recorded as (
    insert into public.player_ranking_points(player_id,event_id,division_id,points_table_id,round_code,
      points,event_date,date_awarded,config_snapshot)
    select a.player_id,p_event,p_division,a.points_table_id,a.round_code,a.points,a.event_date,
      (awarded_at at time zone 'UTC')::date,
      a.config_snapshot||jsonb_build_object(
        'awarded_at',to_char(awarded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
    from jsonb_populate_recordset(null::public.player_ranking_points,awards) a
    where a.event_id=p_event and a.division_id=p_division and a.config_snapshot->>'draw_id'=p_draw::text
    order by a.player_id
    on conflict (event_id,division_id,player_id) do nothing
    returning id,player_id,points,round_code
  )
  select count(*),jsonb_agg(jsonb_build_object('id',id::text,'playerId',player_id::text,
    'points',points,'roundCode',round_code) order by player_id)
  into recorded_count,saved_receipt from recorded;
  if recorded_count<>jsonb_array_length(awards) then
    raise exception 'The award ledger changed during confirmation. Review the current awards again.' using errcode='40001';
  end if;
  saved_receipt:=jsonb_build_object('version',1,'eventId',p_event::text,'divisionId',p_division::text,
    'drawId',p_draw::text,'reviewToken',review.token,'awardCount',recorded_count,'awards',saved_receipt,
    'confirmedAt',to_char(awarded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  update private.admin_native_ranking_award_reviews r set confirmed_at=awarded_at,receipt=saved_receipt
    where r.token=p_review_token;
  return saved_receipt;
end $$;

revoke all on function private.admin_native_ranking_award_snapshot(bigint,uuid,uuid,jsonb),
  private.lock_admin_native_ranking_award_scope(bigint,uuid),
  public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb),
  public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb),
  public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid) to authenticated;
notify pgrst,'reload schema';
