-- Version the SAPA table by tournament start date, never by the date a
-- result is entered. Today and earlier (including events in progress) keep
-- their original rules. Never update an award, its rule or its receipt.
alter table public.ranking_tiers
  add column revised_from date,
  add column previous_max_points integer;

update public.ranking_tiers t
set revised_from=(now() at time zone 'Africa/Johannesburg')::date + 1,
    previous_max_points=t.max_points, max_points=v.points, updated_at=now()
from (values ('major',2600), ('super_gold',1500), ('gold',1000), ('silver',400), ('bronze',200)) v(code,points)
where t.code=v.code;

alter table public.ranking_points_table
  add column schedule_version smallint not null default 1 check (schedule_version in (1,2)),
  drop constraint ranking_points_table_tier_id_category_round_code_key,
  add unique (tier_id, schedule_version, category, round_code);

-- Version 1 includes the original Major playoff bands and category 4.
-- Version 2 uses 1 = Open, 2 = Advanced and 3 = Intermediate.
-- Round Open first, then compute Advanced and Intermediate independently.
-- E.g. Major 13th is 322 / 52 / 17. Rounding only at the end gives 51.
with finishes(code,label,rate,sort) as (
  values ('winner','Winner (1st)',100,1), ('finalist','Finalist (2nd)',60,2),
    ('semifinal','Semi-finalist (3rd–4th)',36,4),
    ('quarterfinal','Quarter-finalist (5th–8th)',18,8),
    ('r16','Round of 16 (9th–16th)',9,16), ('r32','Round of 32 (17th–32nd)',4.5,32)
  union all
  select 'playoff_'||n, private.native_award_ordinal(n)||' place',
    case when n=3 then 48 when n=4 then 36 when n<=8 then 18+(8-n)*4.5
      else 9+(16-n)*1.125 end, n
  from generate_series(3,16) n
), schedule as (
  select t.id, f.code, f.label, round(t.max_points*f.rate/100) as open_points,
    2*f.sort + case when f.code in ('semifinal','quarterfinal','r16') then 1 else 0 end as display_order
  from public.ranking_tiers t cross join finishes f
  where t.revised_from is not null
)
insert into public.ranking_points_table(tier_id,schedule_version,category,round_code,round_label,points,display_order)
select s.id,2,d.category,s.code,s.label,round(s.open_points*d.numerator/d.denominator),s.display_order
from schedule s cross join (values (1,1,1),(2,4,25),(3,4,75)) d(category,numerator,denominator);

-- The four-argument function stays unchanged for old draws and receipt
-- validation. Preserve placement strings used by explicit draw overrides.
create function private.native_award_placement(
  p_low integer,p_high integer,p_main boolean,p_tier text,p_revised boolean
) returns table(placement text,round_code text,note text)
language sql immutable set search_path='' as $$
  select original.placement,
    case when not p_revised then original.round_code
      when p_low=1 and p_high=1 then 'winner'
      when p_low=2 and p_high=2 then 'finalist'
      when not p_main and p_low=p_high and p_low between 3 and 16 then 'playoff_'||p_low
      when p_low>=3 and p_high<=4 then 'semifinal'
      when p_low>=5 and p_high<=8 then 'quarterfinal'
      when p_low>=9 and p_high<=16 then 'r16'
      when p_low>=17 and p_high<=32 then 'r32' end,
    original.note
  from private.native_award_placement(p_low,p_high,p_main,p_tier) original
$$;
revoke all on function private.native_award_placement(integer,integer,boolean,text,boolean)
  from public,anon,authenticated,service_role;

-- Keep each host's reviewed planner, including its validation and review
-- evidence. Both review and confirmation call this same function.
do $planner$
declare
  definition text:=pg_get_functiondef('private.plan_admin_native_ranking_awards(uuid,jsonb)'::regprocedure);
  change record;
begin
  for change in select * from (values
    ('from public.ranking_points_table r where r.tier_id=tier.id and r.category=division.ranking_category;',
     $new$from public.ranking_points_table r where r.tier_id=tier.id and r.category=division.ranking_category
      and r.schedule_version=case when event.start_date>=tier.revised_from then 2 else 1 end;$new$),
    ('private.native_award_placement(p.low,p.high,p.main,tier.code)',
     'private.native_award_placement(p.low,p.high,p.main,tier.code,coalesce(event.start_date>=tier.revised_from,false))')
  ) as edits(anchor,replacement) loop
    if strpos(definition,change.anchor)=0 then
      raise exception 'Unexpected native awards function. Review SAPA pricing before migration.';
    end if;
    definition:=replace(definition,change.anchor,change.replacement);
  end loop;
  execute definition;
end $planner$;

-- Refresh future 4M defaults only when the saved value still matches the
-- original schedule. A Quick Event uses its configured division's winner.
-- Leave conflicting division names/tags for the existing setup review.
with defaults as (
  select c.id,t.name,old_rule.points old_points,new_rule.points new_points
  from public.calendar c
  join public.ranking_tiers t on t.name=c.sapa_status and c.start_date>=t.revised_from
  left join public.tournament_divisions d on c.is_quick_event and d.event_id=c.id
  join public.ranking_points_table old_rule on old_rule.tier_id=t.id and old_rule.round_code='winner'
    and old_rule.category=case when c.is_quick_event then d.ranking_category else 1 end and old_rule.schedule_version=1
  join public.ranking_points_table new_rule on new_rule.tier_id=t.id and new_rule.category=old_rule.category
    and new_rule.round_code='winner' and new_rule.schedule_version=2
  where c.is_manual and c.is_weekly is not true and c.is_league is not true and c.cancelled_at is null
    and c.event_status='active' and c.sanction_status='approved' and old_rule.points<>new_rule.points
    and c.pending_changes is null and c.pending_changes_status is null
    and nullif(trim(c.rankedin_id::text),'') is null and nullif(trim(c.rankedin_url),'') is null
    and not exists (select from public.player_ranking_points a where a.event_id=c.id)
    and not exists (select from public.draws b where b.event_id=c.id and b.scoring_rules ? 'ranking_points')
    and (c.is_quick_event is not true or (
      d.ranking_tier_id=t.id and d.is_active and d.cancelled_at is null
      and not exists (select from public.tournament_divisions other where other.event_id=c.id and other.id<>d.id)
      and case lower(trim(d.name)) when 'open' then 1 when 'advanced' then 2
        when 'intermediate' then 3 else d.ranking_category end=d.ranking_category
    ))
)
update public.calendar c
set points=case when c.points=v.old_points then v.new_points else c.points end,
    organiser_badge_text=case when c.organiser_badge_text='SAPA '||upper(v.name)||' '||v.old_points
      then 'SAPA '||upper(v.name)||' '||v.new_points else c.organiser_badge_text end
from defaults v
where c.id=v.id and (c.points=v.old_points or c.organiser_badge_text='SAPA '||upper(v.name)||' '||v.old_points);

-- The separately released Quick Event function is not present on every host.
-- Patch just its pricing and placement evidence, preserving invoker security,
-- authorisation, roster validation, confirmation token and ledger checks.
do $quick$
declare
  routine regprocedure:=to_regprocedure('public.admin_quick_event_standings(bigint,jsonb,text)');
  definition text;
  change record;
begin
  if routine is null then return; end if;
  definition:=pg_get_functiondef(routine);
  for change in select * from (values
    ($old$and round_code='winner' and points>0 for share;$old$,
     $new$and schedule_version=case when ev.start_date>=tier.revised_from then 2 else 1 end
      and round_code='winner' and points>0 for share;$new$),
    -- Knockout winners have priority 0. The final loser has a one-place
    -- span (priority 1). An unplayed playoff cannot be inferred from an
    -- isolated knockout loss in a bracket with byes.
    ('  place_codes text[];', $new$  place_codes text[];
  exact_places jsonb;$new$),
    ($old$      select distinct on (positions.entry) positions.entry,place from positions where positions.entry is not null order by positions.entry,priority
    ) select jsonb_object_agg(de.source_registration_id::text,r.place) into placements$old$,
     $new$      select distinct on (positions.entry) positions.entry,place,priority
      from positions where positions.entry is not null order by positions.entry,priority
    ) select jsonb_object_agg(de.source_registration_id::text,r.place),
        jsonb_object_agg(de.source_registration_id::text,r.priority<=1)
      into placements,exact_places$new$),
    -- Do not invalidate an in-flight review token for a past event.
    ($old$'draw',bracket.id,'entries',entries);$old$,
     $new$'draw',bracket.id,'entries',entries);
  if rule.schedule_version=2 then result:=result||jsonb_build_object('scheduleVersion',2); end if;$new$),
    ($old$when tier.code='major' then 'quarterfinal_5_8'$old$,
     $new$when ev.start_date<tier.revised_from and tier.code='major' then 'quarterfinal_5_8'$new$),
    ($old$when tier.code<>'major' then 'r16'$old$,
     $new$when ev.start_date>=tier.revised_from or tier.code<>'major' then 'r16'$new$),
    ($old$when tier.code='major' then 'r32_17'$old$,
     $new$when ev.start_date<tier.revised_from and tier.code='major' then 'r32_17'$new$),
    ($old$and r.round_code=place_codes[pos] for share;$old$,
     $new$and r.schedule_version=case when ev.start_date>=tier.revised_from then 2 else 1 end
      and r.round_code=case when ev.start_date>=tier.revised_from and pos between 3 and 16 and tied=1
        and (method<>'knockout' or coalesce(exact_places->>(entry->>'id'),exact_places->>(entry->>'partner'))='true')
        then 'playoff_'||pos else place_codes[pos] end for share;$new$)
  ) as edits(anchor,replacement) loop
    if strpos(definition,change.anchor)=0 then
      raise exception 'Unexpected Quick Event standings function. Review SAPA pricing before migration.';
    end if;
    definition:=replace(definition,change.anchor,change.replacement);
  end loop;
  execute definition;
end $quick$;

notify pgrst,'reload schema';
