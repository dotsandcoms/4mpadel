-- Exact native Admin receipts over #70's reviewed fixed-pair scorer and host
-- authority. Install alongside the scoped draw and timetable releases. Keep
-- the installed platform scorer, native score writers and their grants.
do $direct_host_score_release$
declare requirement record;
begin
  for requirement in select * from (values
    ('private.tm_finish_event_lock(bigint,uuid)','75c496e3a5f356d6affb82d3f02738ed'),
    ('private.tm_tournament_finished_at(bigint)','0de76b1ce3264b844cb6c1769f09075b'),
    ('private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb)','3d4d2c42b87b7bd1e837c838941af7ce'),
    ('private.tm_score_check_routes(uuid)','ae405912ca87d0af65e9d8a8716be8e4')
  ) v(signature,body) loop
    if not exists (select from pg_proc p where p.oid=to_regprocedure(requirement.signature)
      and p.prokind='f' and not p.proretset and p.proconfig=array['search_path=""']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=requirement.body
      and has_function_privilege(current_user,p.oid,'EXECUTE')) then
      raise exception 'Direct organiser scores require the reviewed definition of %',requirement.signature using errcode='55000';
    end if;
  end loop;
  if to_regprocedure('public.tm_match_players(uuid)') is null
    or to_regprocedure('public.tm_log(bigint,text,jsonb)') is null
    or to_regprocedure('public.is_super_admin()') is null then
    raise exception 'Direct organiser scores require the installed tournament, audit and platform authority readers'
      using errcode='55000';
  end if;
end;
$direct_host_score_release$;

create function private.tm_lock_native_fixed_pair_draw(
  p_org uuid,p_event bigint,p_draw uuid,p_expected timestamptz
) returns public.draws language plpgsql set search_path='' as $$
declare reviewed public.draws;
begin
  if auth.uid() is null or p_event is null or p_event<=0
    or (p_org is null and public.is_super_admin() is distinct from true) then
    raise exception 'Choose an authorised tournament workspace' using errcode='42501';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
    or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
    raise exception 'The tournament is changing. Refresh and review the match again.' using errcode='40001';
  end if;
  perform private.tm_finish_event_lock(p_event,p_org);

  select d.* into reviewed from public.draws d
  join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
  where d.id=p_draw and d.event_id=p_event and v.is_active is true and v.cancelled_at is null
    and d.status in ('published','in_progress','completed')
    and ((d.draw_kind='main' and d.format in ('knockout','group_knockout','group_only'))
      or (d.draw_kind in ('silver','bronze') and d.format='knockout'))
  for update of d for share of v nowait;
  if not found then raise exception 'Choose a published fixed-pair draw in this tournament' using errcode='42501'; end if;
  if p_expected is null or reviewed.updated_at is distinct from p_expected then
    raise exception 'The reviewed draw changed. Refresh the tournament.' using errcode='40001';
  end if;
  if reviewed.status<>'completed' and private.tm_tournament_finished_at(p_event) is not null then
    raise exception 'This tournament has already been finished. Review its completed results.' using errcode='40001';
  end if;

  -- Current Admin did not always stamp the parent ID, especially for Bronze.
  -- Lock the live same-event, same-division parent draw of the expected kind.
  if reviewed.draw_kind in ('silver','bronze') then
    perform 1 from public.draws parent
    where parent.event_id=p_event and parent.division_id=reviewed.division_id
      and parent.draw_kind=case when reviewed.draw_kind='silver' then 'main' else 'silver' end
      and (parent.format='knockout' or (parent.draw_kind='main' and parent.format='group_knockout'))
      and parent.status in ('published','in_progress','completed') for share nowait;
    if not found then raise exception 'Choose a plate with a published parent in this division' using errcode='42501'; end if;
  end if;
  return reviewed;
end $$;

create function private.tm_lock_native_fixed_pair_match(
  p_draw public.draws,p_match uuid,p_expected timestamptz
) returns public.draw_matches language plpgsql set search_path='' as $$
declare reviewed public.draw_matches;
begin
  select m.* into reviewed from public.draw_matches m
  join public.draw_entries a on a.id=m.entry_one_id and a.draw_id=m.draw_id
  join public.draw_entries b on b.id=m.entry_two_id and b.draw_id=m.draw_id
  where m.id=p_match and m.draw_id=p_draw.id and a.id<>b.id
    and ((m.stage='group' and p_draw.draw_kind='main' and p_draw.format in ('group_only','group_knockout')
      and a.group_id=m.group_id and b.group_id=m.group_id and exists (
        select from public.draw_groups g where g.id=m.group_id and g.draw_id=m.draw_id
      )) or (m.group_id is null and ((p_draw.draw_kind='main' and p_draw.format in ('knockout','group_knockout')
        and m.stage in ('knockout','placement')) or (p_draw.draw_kind in ('silver','bronze') and m.stage='knockout'))))
  for update of m for share of a,b nowait;
  if not found or p_expected is null or reviewed.updated_at is distinct from p_expected then
    raise exception 'The reviewed match changed. Refresh this draw and try again.' using errcode='40001';
  end if;
  return reviewed;
end $$;

create function private.tm_start_native_fixed_pair_match(p_draw public.draws,p_match public.draw_matches)
returns void language plpgsql set search_path='' as $$
begin
  if p_draw.status='completed' or p_match.status not in ('pending','scheduled') or p_match.result_type is not null
    or p_match.winner_entry_id is not null or p_match.loser_entry_id is not null then
    raise exception 'This match cannot start. Refresh the reviewed fixtures.' using errcode='40001';
  end if;
  perform private.tm_score_check_routes(p_draw.id);
  if exists (select from public.draw_matches feeder where feeder.draw_id=p_draw.id
    and p_match.id in (feeder.winner_to_match_id,feeder.loser_to_match_id)
    and feeder.status not in ('completed','walkover','retired','cancelled')) then
    raise exception 'An earlier match is still unresolved' using errcode='40001';
  end if;
  if exists (select from public.draw_matches other join public.draws d on d.id=other.draw_id
    where d.event_id=p_draw.event_id and d.status<>'archived' and other.id<>p_match.id and other.status='in_progress'
      and (lower(btrim(other.court_name))=nullif(lower(btrim(p_match.court_name)),'')
        or public.tm_match_players(other.id) && public.tm_match_players(p_match.id))) then
    raise exception 'A court or player is already in a live match' using errcode='40001';
  end if;
  update public.draw_matches set status='in_progress',actual_start=coalesce(actual_start,clock_timestamp()),
    updated_at=clock_timestamp() where id=p_match.id and draw_id=p_draw.id;
  insert into public.draw_match_audit(match_id,action,before_state,after_state,actor_email)
  values(p_match.id,'status_changed',to_jsonb(p_match),'{"kind":"live"}'::jsonb,auth.email());
  perform public.tm_log(p_draw.event_id,'match.started',jsonb_build_object('draw_id',p_draw.id,'match_id',p_match.id));
end $$;

create function private.tm_record_native_fixed_pair_result(
  p_org uuid,p_event bigint,p_draw uuid,p_expected_draw timestamptz,p_match uuid,p_expected_match timestamptz,
  p_result jsonb,p_is_plate boolean
) returns jsonb language plpgsql set search_path='' as $$
declare
  reviewed_draw public.draws;
  reviewed_match public.draw_matches;
  saved public.draw_matches;
  kind text:=p_result->>'kind';
  correction boolean;
begin
  if jsonb_typeof(p_result) is distinct from 'object' or kind is null
    or p_result - array['kind','winner','sets','summary','reason']<>'{}'::jsonb
    or (p_result->'reason' is not null and jsonb_typeof(p_result->'reason') not in ('null','string'))
    or (kind='live' and p_result->>'winner' is not null)
    or (kind<>'live' and (kind not in ('played','walkover','withdrawal','retirement')
      or jsonb_typeof(p_result->'winner') is distinct from 'string'))
    or (kind in ('walkover','withdrawal') and p_result->>'summary' is not null) then
    raise exception 'Review the match score and winner before saving' using errcode='22023';
  end if;
  reviewed_draw:=private.tm_lock_native_fixed_pair_draw(p_org,p_event,p_draw,p_expected_draw);
  if (reviewed_draw.draw_kind in ('silver','bronze')) is distinct from p_is_plate then
    raise exception 'Choose the exact main draw or linked plate in this tournament' using errcode='42501';
  end if;
  reviewed_match:=private.tm_lock_native_fixed_pair_match(reviewed_draw,p_match,p_expected_match);
  correction:=reviewed_match.status in ('completed','walkover','retired');
  if reviewed_draw.status='completed' and (
    not coalesce(reviewed_match.result_type in ('played','retirement'),false)
    or reviewed_match.result_type is distinct from kind
    or reviewed_match.winner_entry_id::text is distinct from p_result->>'winner'
  ) then raise exception 'A completed draw only accepts a score correction with its original outcome and winner' using errcode='40001'; end if;

  perform 1 from public.draw_matches m where m.draw_id=p_draw order by m.id for update nowait;
  perform 1 from public.draw_match_sets s where s.match_id=p_match order by s.id for update nowait;
  if kind='live' and reviewed_match.status in ('pending','scheduled') then
    perform private.tm_start_native_fixed_pair_match(reviewed_draw,reviewed_match);
    select m.* into strict reviewed_match from public.draw_matches m where m.id=p_match and m.draw_id=p_draw;
  end if;
  if kind='live' and (reviewed_match.status<>'in_progress' or reviewed_match.result_type is not null
    or reviewed_match.winner_entry_id is not null or reviewed_match.loser_entry_id is not null) then
    raise exception 'The live match changed. Refresh and review the score again.' using errcode='40001';
  end if;

  perform private.tm_score_store_fixed_pair(reviewed_draw,reviewed_match,p_result);
  select m.* into strict saved from public.draw_matches m where m.id=p_match and m.draw_id=p_draw;
  perform public.tm_log(p_event,case when kind='live' then 'match.live_score'
    when correction then 'result.corrected' else 'result.recorded' end,
    jsonb_build_object('draw_id',p_draw,'match_id',saved.id,'reason',p_result->>'reason')
    || case when kind<>'live' and saved.result_summary is not null and jsonb_array_length(p_result->'sets')=0
        then '{"reviewed_summary_score":true}'::jsonb else '{}'::jsonb end);
  return jsonb_build_object('organisation_id',p_org,'event_id',p_event,'draw_id',p_draw,'match_id',saved.id,
    'status',saved.status,'winner_entry_id',saved.winner_entry_id,'updated_at',saved.updated_at);
exception when lock_not_available then
  raise exception 'The tournament is changing. Refresh and review the match again.' using errcode='40001';
end $$;

create function public.native_record_reviewed_main_result(
  p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
  p_match_id uuid,p_expected_match timestamptz,p_result jsonb
) returns jsonb language sql security definer set search_path='' as $$
  select private.tm_record_native_fixed_pair_result(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,
    p_match_id,p_expected_match,p_result,false)
$$;

create function public.native_record_reviewed_plate_result(
  p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
  p_match_id uuid,p_expected_match timestamptz,p_result jsonb
) returns jsonb language sql security definer set search_path='' as $$
  select private.tm_record_native_fixed_pair_result(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,
    p_match_id,p_expected_match,p_result,true)
$$;

create function public.native_manage_organisation_draw(
  p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,p_action text,
  p_match_id uuid default null,p_expected_match timestamptz default null,p_matches jsonb default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  reviewed_draw public.draws;
  reviewed_match public.draw_matches;
  next_status text;
  featured boolean;
begin
  if p_organisation_id is null or p_action is null or p_action not in ('live','feature','complete') then
    raise exception 'Choose an organisation and an authorised draw action' using errcode='42501';
  end if;
  reviewed_draw:=private.tm_lock_native_fixed_pair_draw(p_organisation_id,p_event_id,p_draw_id,p_expected_draw);
  if reviewed_draw.status='completed' then raise exception 'This draw is already complete' using errcode='40001'; end if;
  perform 1 from public.draw_matches m where m.draw_id=p_draw_id order by m.id for update nowait;
  if p_action in ('live','feature') then
    reviewed_match:=private.tm_lock_native_fixed_pair_match(reviewed_draw,p_match_id,p_expected_match);
    if p_action='live' then
      if reviewed_match.status='in_progress' and reviewed_match.result_type is null
        and reviewed_match.winner_entry_id is null and reviewed_match.loser_entry_id is null then
        next_status:=case when reviewed_match.scheduled_start is not null then 'scheduled' else 'pending' end;
        update public.draw_matches set status=next_status,updated_at=clock_timestamp()
        where id=reviewed_match.id and draw_id=p_draw_id;
        perform public.tm_log(p_event_id,'match.live_cleared',jsonb_build_object('draw_id',p_draw_id,'match_id',p_match_id));
      else
        perform private.tm_start_native_fixed_pair_match(reviewed_draw,reviewed_match);
        next_status:='in_progress';
      end if;
    else
      featured:=not coalesce(reviewed_match.is_featured,false);
      if featured and (select count(*) from public.draw_matches where draw_id=p_draw_id and is_featured)>=4 then
        raise exception 'Remove a featured match before adding another' using errcode='22023';
      end if;
      update public.draw_matches set is_featured=featured,updated_at=clock_timestamp()
      where id=reviewed_match.id and draw_id=p_draw_id;
    end if;
  else
    if p_match_id is not null or p_expected_match is not null or jsonb_typeof(p_matches) is distinct from 'object' then
      raise exception 'Review every match before completing this draw' using errcode='22023';
    end if;
    perform private.tm_score_check_routes(reviewed_draw.id);
    perform 1 from public.draw_standings s where s.draw_id=p_draw_id order by s.id for share nowait;
    if (select count(*) from jsonb_object_keys(p_matches))<>(select count(*) from public.draw_matches where draw_id=p_draw_id)
      or exists (select from public.draw_matches m where m.draw_id=p_draw_id and (
        jsonb_typeof(p_matches->m.id::text) is distinct from 'array'
        or (p_matches->m.id::text->>0) is distinct from m.status
        or (case when pg_input_is_valid(p_matches->m.id::text->>1,'timestamptz')
             then (p_matches->m.id::text->>1)::timestamptz end) is distinct from m.updated_at
      )) then raise exception 'The reviewed results changed. Refresh the draw again.' using errcode='40001'; end if;
    if not exists (
      select from public.draw_matches m join public.draw_entries a on a.id=m.entry_one_id and a.draw_id=m.draw_id
      join public.draw_entries b on b.id=m.entry_two_id and b.draw_id=m.draw_id where m.draw_id=p_draw_id and a.id<>b.id
    ) or exists (select from public.draw_matches m where m.draw_id=p_draw_id
      and m.status not in ('completed','walkover','retired','cancelled'))
      or (reviewed_draw.format='group_knockout' and not exists (
        select from public.draw_matches m where m.draw_id=p_draw_id and m.stage='knockout'
      )) or exists (select from public.draw_standings s where s.draw_id=p_draw_id and s.requires_manual_resolution) then
      raise exception 'Resolve all played matches, elimination rounds and tied standings before completing this draw' using errcode='40001';
    end if;
    next_status:='completed';
    update public.draws set status=next_status,completed_at=clock_timestamp(),updated_at=clock_timestamp()
    where id=p_draw_id and event_id=p_event_id;
    perform public.tm_log(p_event_id,'draw.completed',jsonb_build_object('draw_id',p_draw_id));
  end if;
  return jsonb_build_object('organisation_id',p_organisation_id,'event_id',p_event_id,'draw_id',p_draw_id,
    'match_id',reviewed_match.id,'action',p_action,'status',next_status,'featured',featured);
exception when lock_not_available then
  raise exception 'The tournament is changing. Refresh and review this draw again.' using errcode='40001';
end $$;

revoke all on function private.tm_lock_native_fixed_pair_draw(uuid,bigint,uuid,timestamptz),
  private.tm_lock_native_fixed_pair_match(public.draws,uuid,timestamptz),
  private.tm_start_native_fixed_pair_match(public.draws,public.draw_matches),
  private.tm_record_native_fixed_pair_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean),
  public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb),
  public.native_record_reviewed_plate_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb),
  public.native_manage_organisation_draw(uuid,bigint,uuid,timestamptz,text,uuid,timestamptz,jsonb)
from public,anon,authenticated,service_role;
grant execute on function public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb),
  public.native_record_reviewed_plate_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb),
  public.native_manage_organisation_draw(uuid,bigint,uuid,timestamptz,text,uuid,timestamptz,jsonb) to authenticated;
notify pgrst,'reload schema';
