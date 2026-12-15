-- Reviewed organisation gateway adapted from the plate builders in
-- 20261120120915. Use the #71 host scope, #73 court/schedule locks, and #70
-- route and finish contracts. The installed platform creator is independent.
do $organiser_plate_release$
declare requirement record;
begin
  for requirement in select * from (values
    ('private.tm_fixed_draw_scope(bigint,uuid,boolean)','b8d110c50dc050892369666c5686a9cf'),
    ('private.tm_fixed_schedule_lock_event(bigint)','5ebf73574a103f6d4a33dd0af240faf4'),
    ('private.tm_finish_public_tournament(public.calendar)','1a5066ad7310613dc71ab3649e2d8cb6'),
    ('private.tm_tournament_finished_at(bigint)','0de76b1ce3264b844cb6c1769f09075b'),
    ('private.tm_review_or_finalise_division(bigint,uuid,uuid,text)','20da4d89a180bee86c03ff4bc1e861aa'),
    ('private.tm_score_check_routes(uuid)','ae405912ca87d0af65e9d8a8716be8e4'),
    ('private.tm_score_resolve_routes(uuid)','7e8a9be889829a89d0e1aefd8791ad53')
  ) v(signature,body) loop
    if not exists (select from pg_proc p where p.oid=to_regprocedure(requirement.signature)
      and p.prokind='f' and not p.proretset and p.proconfig=array['search_path=""']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=requirement.body
      and has_function_privilege(current_user,p.oid,'EXECUTE')) then
      raise exception 'Reviewed organiser plates require the reviewed definition of %',requirement.signature using errcode='55000';
    end if;
  end loop;
  if not exists (select from pg_proc p
    where p.oid=to_regprocedure('public.native_create_linked_plate(bigint,uuid,timestamptz,jsonb)')
      and not p.prosecdef and p.proconfig=array['search_path=""']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='24361c9b72e8125d12cc035a2f8fa212'
      and has_function_privilege('authenticated',p.oid,'EXECUTE')
      and has_function_privilege('service_role',p.oid,'EXECUTE')
      and not has_function_privilege('anon',p.oid,'EXECUTE')) then
    raise exception 'Reviewed organiser plates require the existing platform plate creator' using errcode='55000';
  end if;
end;
$organiser_plate_release$;

create function private.tm_require_new_host_plate(p_source public.draws)
returns void language plpgsql set search_path='' as $$
begin
  if private.tm_tournament_finished_at(p_source.event_id) is not null
    or exists(select from public.tournament_finalisations f
      where f.event_id=p_source.event_id and f.division_id=p_source.division_id)
    or exists(select from public.player_ranking_points r
      where r.event_id=p_source.event_id and r.division_id=p_source.division_id) then
    raise exception 'Resolve the existing completion or awarded points before creating another plate' using errcode='40001';
  end if;
end $$;

create function private.tm_create_reviewed_host_plate(
  p_source public.draws,p_expected timestamptz,p_expected_matches jsonb
) returns jsonb language plpgsql set search_path='' as $$
declare
  target public.draws;
  source_match public.draw_matches;
  source_entry public.draw_entries;
  entry_id uuid;
  losers uuid[]:='{}';
  seen uuid[]:='{}';
  seed_order integer[]:=array[1,2];
  next_seeds integer[];
  entrants uuid[];
  plate_kind text;
  mode text:=p_source.scoring_rules->>'plate_mode';
  stored_parent text;
  rule_options jsonb;
  opening_round integer;
  reviewed_count integer:=0;
  entry_count integer;
  matches_in_round integer;
  total_rounds integer:=1;
  draw_round integer;
  position integer;
  remaining integer;
  label text;
  first_entry uuid;
  second_entry uuid;
  bye_winner uuid;
  written_at timestamptz:=clock_timestamp();
begin
  if p_source.draw_kind='main' and p_source.format in ('knockout','group_knockout') and mode in ('double','triple')
    and not exists (select from public.draw_matches m where m.draw_id=p_source.id
      and m.stage='placement' and left(m.round_code,7)='places_') then
    plate_kind:='silver';
  elsif p_source.draw_kind='silver' and p_source.format='knockout' and mode='triple' then
    perform 1 from public.draws m where m.event_id=p_source.event_id and m.division_id=p_source.division_id
      and m.draw_kind='main' and m.format in ('knockout','group_knockout')
      and m.status in ('published','in_progress','completed') for share nowait;
    if not found then raise exception 'Choose the Silver plate of this tournament division' using errcode='42501'; end if;
    plate_kind:='bronze';
  else raise exception 'This source draw does not use a separate linked plate' using errcode='22023';
  end if;

  -- The stored division/kind uniqueness is shared with the platform creator.
  select d.* into target from public.draws d
  where d.division_id=p_source.division_id and d.draw_kind=plate_kind for share nowait;
  if found then
    select count(*) into entry_count from public.draw_entries where draw_id=target.id;
    stored_parent:=target.scoring_rules->>'parent_draw_id';
    if target.event_id is distinct from p_source.event_id or target.status not in ('published','in_progress','completed')
      or target.format<>'knockout' or entry_count<2
      or (select count(*) from public.draw_matches where draw_id=target.id)
        <>power(2,ceil(log(2,greatest(2,entry_count)::numeric)))::integer-1
      or (select count(*) from public.draw_matches where draw_id=target.id and winner_to_match_id is null)<>1
      or (stored_parent is not null and stored_parent<>p_source.id::text and not (plate_kind='bronze' and exists (
        -- Current Admin could copy the Main parent when creating Bronze.
        select from public.draws m where m.id::text=stored_parent and m.event_id=p_source.event_id
          and m.division_id=p_source.division_id and m.draw_kind='main'
      ))) then raise exception 'This plate already has a record that requires review' using errcode='40001'; end if;
    perform private.tm_score_check_routes(target.id);
    return jsonb_build_object('id',target.id,'kind',plate_kind,'created',false);
  end if;

  perform private.tm_require_new_host_plate(p_source);
  if p_expected is null or p_source.updated_at is distinct from p_expected
    or jsonb_typeof(p_expected_matches) is distinct from 'object' then
    raise exception 'The source draw changed. Review its opening results again.' using errcode='40001';
  end if;
  perform private.tm_score_check_routes(p_source.id);
  select min(m.round_number) into opening_round from public.draw_matches m where m.draw_id=p_source.id and m.stage='knockout';
  for source_match in select * from public.draw_matches m where m.draw_id=p_source.id and m.stage='knockout'
    and m.round_number=opening_round order by m.bracket_position,m.id for share nowait loop
    reviewed_count:=reviewed_count+1;
    if jsonb_typeof(p_expected_matches->source_match.id::text) is distinct from 'string'
      or not pg_input_is_valid(p_expected_matches->>source_match.id::text,'timestamptz')
      or source_match.status not in ('completed','walkover','retired')
      or source_match.winner_entry_id is null
      or (source_match.winner_entry_id is distinct from source_match.entry_one_id
        and source_match.winner_entry_id is distinct from source_match.entry_two_id) then
      raise exception 'The opening matches changed or still need results' using errcode='40001';
    end if;
    if source_match.updated_at is distinct from (p_expected_matches->>source_match.id::text)::timestamptz then
      raise exception 'The opening matches changed. Review their current results.' using errcode='40001';
    end if;
    foreach entry_id in array array[source_match.entry_one_id,source_match.entry_two_id] loop
      if entry_id is null then continue; end if;
      if entry_id=any(seen) then raise exception 'An opening entrant appears more than once' using errcode='40001'; end if;
      seen:=array_append(seen,entry_id);
      select e.* into strict source_entry from public.draw_entries e
      where e.id=entry_id and e.draw_id=p_source.id for share nowait;
      if entry_id<>source_match.winner_entry_id then
        if source_entry.status='withdrawn' or (source_match.loser_entry_id is not null and source_match.loser_entry_id<>entry_id) then
          raise exception 'An opening result has inconsistent or ineligible losing entrants' using errcode='40001';
        end if;
        losers:=array_append(losers,entry_id);
      end if;
    end loop;
    if (source_match.entry_one_id is null or source_match.entry_two_id is null) and source_match.loser_entry_id is not null then
      raise exception 'A bye cannot provide a losing entrant' using errcode='40001';
    end if;
  end loop;
  entry_count:=cardinality(losers);
  if reviewed_count<>(select count(*) from jsonb_object_keys(p_expected_matches)) or entry_count<2 then
    raise exception 'Review all opening results and the eligible losing teams' using errcode='40001';
  end if;

  -- Do not copy private organiser metadata, custom ranking configuration or
  -- player contact snapshots to publicly readable rows. Retain draw settings
  -- used by the fixed-pair scorer and public views.
  if coalesce(p_source.scoring_rules->>'sets_to_win','2') !~ '^[1-5]$'
    or coalesce(p_source.scoring_rules->>'golden_point','true') not in ('true','false')
    or coalesce(p_source.scoring_rules->>'match_tiebreak','false') not in ('true','false') then
    raise exception 'Review the source draw scoring settings before creating the plate' using errcode='22023';
  end if;
  rule_options:=jsonb_build_object('sets_to_win',coalesce((p_source.scoring_rules->>'sets_to_win')::integer,2),
    'golden_point',coalesce((p_source.scoring_rules->>'golden_point')::boolean,true),
    'match_tiebreak',coalesce((p_source.scoring_rules->>'match_tiebreak')::boolean,false),
    'plate_mode',mode,'parent_draw_id',p_source.id);
  insert into public.draws(event_id,division_id,draw_kind,format,status,seeding_method,scoring_rules,generated_at,published_at,updated_at)
  values(p_source.event_id,p_source.division_id,plate_kind,'knockout','published','manual',rule_options,written_at,written_at,written_at)
  returning * into target;
  insert into public.draw_entries(draw_id,source_registration_id,player_one_id,player_two_id,team_name,
    player_one_name,player_two_name,seed_number,seeding_value,snapshot)
  select target.id,r.id,e.player_one_id,e.player_two_id,e.team_name,e.player_one_name,e.player_two_name,
    row_number() over (order by e.seed_number nulls last,coalesce(e.seeding_value,0) desc,e.team_name,e.id),e.seeding_value,'{}'::jsonb
  from public.draw_entries e left join public.event_registrations r on r.id=e.source_registration_id
    and r.event_id=p_source.event_id and r.division_id=p_source.division_id
  where e.draw_id=p_source.id and e.id=any(losers);
  select array_agg(e.id order by e.seed_number) into entrants from public.draw_entries e where e.draw_id=target.id;

  -- Use the existing alternating seed order and route the opening byes using
  -- the same resolver as the reviewed fixed-pair scorer.
  while cardinality(seed_order)<entry_count loop
    next_seeds:='{}';
    for position in 1..cardinality(seed_order) loop
      if position%2=1 then
        next_seeds:=next_seeds||array[seed_order[position],2*cardinality(seed_order)+1-seed_order[position]];
      else
        next_seeds:=next_seeds||array[2*cardinality(seed_order)+1-seed_order[position],seed_order[position]];
      end if;
    end loop;
    seed_order:=next_seeds;
    total_rounds:=total_rounds+1;
  end loop;
  matches_in_round:=cardinality(seed_order)/2;
  for draw_round in 1..total_rounds loop
    remaining:=total_rounds-draw_round;
    label:=case remaining when 0 then 'Final' when 1 then 'Semifinals' when 2 then 'Quarterfinals'
      else 'Round of '||(2*matches_in_round)::text end;
    for position in 1..matches_in_round loop
      first_entry:=null; second_entry:=null; bye_winner:=null;
      if draw_round=1 then
        first_entry:=entrants[seed_order[2*position-1]];
        second_entry:=entrants[seed_order[2*position]];
        if (first_entry is null)<>(second_entry is null) then bye_winner:=coalesce(first_entry,second_entry); end if;
      end if;
      insert into public.draw_matches(draw_id,stage,round_code,round_label,round_number,bracket_position,
        entry_one_id,entry_two_id,winner_entry_id,status,result_type)
      values(target.id,'knockout','r'||(remaining+1)::text,label,draw_round,position,first_entry,second_entry,bye_winner,
        case when bye_winner is null then 'pending' else 'completed' end,case when bye_winner is not null then 'walkover' end);
    end loop;
    matches_in_round:=matches_in_round/2;
  end loop;
  update public.draw_matches feeder set winner_to_match_id=next_match.id,
    winner_to_slot=case when feeder.bracket_position%2=1 then 1 else 2 end
  from public.draw_matches next_match where feeder.draw_id=target.id and next_match.draw_id=target.id
    and next_match.round_number=feeder.round_number+1 and next_match.bracket_position=(feeder.bracket_position+1)/2;
  perform private.tm_score_resolve_routes(target.id);
  insert into public.draw_match_audit(match_id,action,after_state,actor_email)
  select m.id,'created',jsonb_build_object('draw_kind',plate_kind,'parent_draw_id',p_source.id,
    'source',p_source.draw_kind||'_opening_round_losers','entry_count',entry_count),auth.email()
  from public.draw_matches m where m.draw_id=target.id order by m.round_number,m.bracket_position limit 1;
  perform public.tm_log(p_source.event_id,'draw.plate_created',jsonb_build_object('draw_id',target.id,
    'parent_draw_id',p_source.id,'draw_kind',plate_kind,'entry_count',entry_count));
  return jsonb_build_object('id',target.id,'kind',plate_kind,'created',true,'entry_count',entry_count);
end $$;

create function public.native_manage_organisation_draw_plate(
  p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
  p_action text,p_expected_matches jsonb default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  scoped_event public.calendar;
  source public.draws;
  revised timestamptz;
  receipt jsonb;
begin
  if p_organisation_id is null or p_event_id is null or p_event_id<=0 or p_draw_id is null
    or p_action is null or p_action not in ('enable-silver','create-plate')
    or auth.jwt()->>'role' is distinct from 'authenticated' then
    raise exception 'Choose an organisation and a reviewed plate action' using errcode='42501';
  end if;
  perform private.tm_fixed_draw_scope(p_event_id,p_organisation_id,false);
  perform private.tm_fixed_schedule_lock_event(p_event_id);
  scoped_event:=private.tm_fixed_draw_scope(p_event_id,p_organisation_id,true);
  if private.tm_finish_public_tournament(scoped_event) is distinct from true then
    raise exception 'Choose the exact public 4M tournament' using errcode='42501';
  end if;
  select d.* into source from public.draws d
  join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
  where d.id=p_draw_id and d.event_id=p_event_id and v.is_active is true and v.cancelled_at is null
    and d.status in ('published','in_progress','completed')
  for update of d for share of v nowait;
  if not found then raise exception 'Choose a published source draw in this tournament' using errcode='42501'; end if;

  if p_action='create-plate' then
    receipt:=private.tm_create_reviewed_host_plate(source,p_expected_draw,p_expected_matches);
  else
    perform private.tm_require_new_host_plate(source);
    if p_expected_matches is not null then raise exception 'Review the Silver setting separately from its opening results' using errcode='22023'; end if;
    if p_expected_draw is null or source.updated_at is distinct from p_expected_draw then
      raise exception 'The source draw changed. Review its Silver plate setting again.' using errcode='40001';
    end if;
    if source.draw_kind<>'main' or source.format not in ('knockout','group_knockout')
      or jsonb_typeof(source.scoring_rules) is distinct from 'object'
      or coalesce(source.scoring_rules->'plate_mode','null'::jsonb) not in ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
      or exists(select from public.draws d where d.division_id=source.division_id and d.draw_kind='silver') then
      raise exception 'Choose a main draw without a conflicting plate setting' using errcode='22023';
    end if;
    perform 1 from public.draw_matches m where m.draw_id=source.id order by m.id for share nowait;
    if not exists(select from public.draw_matches m where m.draw_id=source.id and m.stage='knockout')
      or exists(select from public.draw_matches m where m.draw_id=source.id and left(m.round_code,7)='places_') then
      raise exception 'The main draw needs knockout matches and no placement fixtures' using errcode='22023';
    end if;
    perform private.tm_score_check_routes(source.id);
    update public.draws set scoring_rules=jsonb_set(source.scoring_rules,'{plate_mode}','"double"'::jsonb),
      updated_at=clock_timestamp() where id=source.id and event_id=p_event_id returning updated_at into revised;
    receipt:=jsonb_build_object('id',source.id,'division_id',source.division_id,'plate_mode','double','updated_at',revised);
  end if;
  return receipt||jsonb_build_object('organisation_id',p_organisation_id,'event_id',p_event_id,
    'source_draw_id',p_draw_id,'action',p_action);
exception when lock_not_available or unique_violation then
  raise exception 'The draw or court schedule changed. Refresh and review the plate again.' using errcode='40001';
end $$;

-- An enabled standalone plate must be played before a new reviewed
-- finalisation when the opening results produce enough eligible teams.
create function private.tm_require_linked_plates_for_finalisation(p_event bigint,p_division uuid)
returns void language plpgsql stable set search_path='' as $$
declare missing_kind text;
begin
  -- Preserve existing finalisations and finished tournaments, including retries.
  if private.tm_tournament_finished_at(p_event) is not null
    or exists(select from public.tournament_finalisations f where f.event_id=p_event and f.division_id=p_division) then
    return;
  end if;

  with sources as (
    select d.id,case when d.draw_kind='main' then 'silver' else 'bronze' end as plate_kind
    from public.draws d
    where d.event_id=p_event and d.division_id=p_division and d.status in ('published','in_progress','completed')
      and ((d.draw_kind='main' and d.format in ('knockout','group_knockout')
          and d.scoring_rules->>'plate_mode' in ('double','triple')
          and not exists(select from public.draw_matches m where m.draw_id=d.id
            and m.stage='placement' and left(m.round_code,7)='places_'))
        or (d.draw_kind='silver' and d.format='knockout' and d.scoring_rules->>'plate_mode'='triple'))
  )
  select d.plate_kind into missing_kind
  from sources d
  cross join lateral (
    select
      bool_and(m.status in ('completed','walkover','retired') and winner.id is not null
        and (m.entry_one_id is null or one.id is not null)
        and (m.entry_two_id is null or two.id is not null)
        and (m.entry_one_id is null or m.entry_two_id is null or one.id<>two.id)
        and (m.loser_entry_id is null or m.loser_entry_id=loser.id and loser.id is not null)
        and (loser.id is null or loser.status<>'withdrawn')) as reviewable,
      count(distinct loser.id) as losing_teams,
      array_agg(m.entry_one_id)||array_agg(m.entry_two_id) as opening_entrants
    from public.draw_matches m
    left join public.draw_entries one on one.draw_id=d.id and one.id=m.entry_one_id
    left join public.draw_entries two on two.draw_id=d.id and two.id=m.entry_two_id
    left join public.draw_entries winner on winner.draw_id=d.id and winner.id=m.winner_entry_id
      and winner.id in (one.id,two.id)
    left join public.draw_entries loser on loser.draw_id=d.id
      and loser.id=case when winner.id=one.id then two.id when winner.id=two.id then one.id end
    where m.draw_id=d.id and m.stage='knockout'
      and m.round_number=(select min(first.round_number) from public.draw_matches first
        where first.draw_id=d.id and first.stage='knockout')
  ) opening
  where opening.reviewable is true and opening.losing_teams>=2
    and (select count(e)=count(distinct e) from unnest(opening.opening_entrants) e)
    -- An existing archived plate is an explicit historic disposition. A
    -- present draft still blocks finalisation under the original helper.
    and not exists(select from public.draws plate where plate.event_id=p_event
      and plate.division_id=p_division and plate.draw_kind=d.plate_kind)
  order by (d.plate_kind='silver') desc
  limit 1;
  if found then
    raise exception 'Publish and complete the % plate before finalising this division',initcap(missing_kind)
      using errcode='40001';
  end if;
end $$;

-- Add only the sequencing check to the reviewed #70 helper. The guarded source
-- anchor preserves its existing definition, owner and grants everywhere else.
do $organiser_plate_finalisation$
declare
  target constant regprocedure:='private.tm_review_or_finalise_division(bigint,uuid,uuid,text)'::regprocedure;
  source text:=pg_get_functiondef(target);
  anchor constant text:='    current_result_fingerprint := public.tm_result_fingerprint(p_division);';
begin
  if length(source)-length(replace(source,anchor,''))<>length(anchor) then
    raise exception 'Cannot locate the reviewed division finalisation check' using errcode='55000';
  end if;
  execute replace(source,anchor,
    '    perform private.tm_require_linked_plates_for_finalisation(p_event,p_division);'||chr(10)||chr(10)||anchor);
end
$organiser_plate_finalisation$;

revoke all on function private.tm_require_linked_plates_for_finalisation(bigint,uuid),
  private.tm_require_new_host_plate(public.draws),
  private.tm_create_reviewed_host_plate(public.draws,timestamptz,jsonb),
  public.native_manage_organisation_draw_plate(uuid,bigint,uuid,timestamptz,text,jsonb)
from public,anon,authenticated,service_role;
grant execute on function public.native_manage_organisation_draw_plate(uuid,bigint,uuid,timestamptz,text,jsonb) to authenticated;
notify pgrst,'reload schema';
