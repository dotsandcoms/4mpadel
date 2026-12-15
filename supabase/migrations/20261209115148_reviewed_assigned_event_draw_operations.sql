-- Exact event-level staff can submit reviewed results in published native
-- fixed-pair draws. The existing platform and organiser API signatures,
-- privileges, tournament effects and score validation stay in use.
do $assigned_score_release$
declare requirement record;
begin
  for requirement in select * from (values
    ('private.tm_lock_native_fixed_pair_draw(uuid,bigint,uuid,timestamptz)','e4b88ed4151a95ed813f32784189a392'),
    ('private.tm_record_native_fixed_pair_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean)','c6d0832e51e2fe04eb67b156e9ca041f')
  ) v(signature,body) loop
    if not exists (select from pg_proc p where p.oid=to_regprocedure(requirement.signature)
      and p.prokind='f' and not p.proretset and not p.prosecdef and p.proconfig=array['search_path=""']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=requirement.body) then
      raise exception 'Assigned scoring requires the reviewed definition of %',requirement.signature using errcode='55000';
    end if;
  end loop;
end;
$assigned_score_release$;

create function private.tm_assigned_draw_score_allowed(p_event bigint)
returns boolean language sql stable set search_path='' as $$
  select p_event>0 and auth.jwt()->>'role'='authenticated' and private.permission_actor_active() is true
    and exists (select from auth.users u where u.id=auth.uid() and u.email_confirmed_at is not null)
    and exists (select from public.admin_sidebar_permissions p
      where lower(p.email)=lower(auth.email()) and p.role='custom'
        and p.module_permissions->'event-mgmt'->'allowedEvents' @> jsonb_build_array(p_event))
    and exists (select from public.calendar c where c.id=p_event and private.tm_finish_public_tournament(c))
$$;

create function private.tm_lock_assigned_draw_score_event(p_event bigint)
returns void language plpgsql set search_path='' as $$
begin
  -- This runs only after checking the exact staff assignment. Keep the same
  -- authorising rows locked until the audited score is saved.
  perform from auth.users u join auth.sessions s on s.user_id=u.id
  where u.id=auth.uid() and u.email_confirmed_at is not null
    and s.id=case when pg_input_is_valid(auth.jwt()->>'session_id','uuid') then (auth.jwt()->>'session_id')::uuid end
    and (s.not_after is null or s.not_after>clock_timestamp())
  for share of u,s nowait;
  if not found then
    raise exception 'An active assigned scorer session is required' using errcode='42501';
  end if;

  perform from public.admin_sidebar_permissions p
  where lower(p.email)=lower(auth.email()) and p.role='custom'
    and p.module_permissions->'event-mgmt'->'allowedEvents' @> jsonb_build_array(p_event)
  for share nowait;
  if not found then
    raise exception 'Scoring requires a current assignment to this tournament' using errcode='42501';
  end if;

  perform from public.calendar c where c.id=p_event for update nowait;
  if not found or private.tm_assigned_draw_score_allowed(p_event) is distinct from true then
    raise exception 'Scoring requires the assigned public tournament' using errcode='42501';
  end if;
end $$;

create function private.tm_lock_native_fixed_pair_draw(
  p_org uuid,p_event bigint,p_draw uuid,p_expected timestamptz,p_assigned boolean
) returns public.draws language plpgsql set search_path='' as $$
declare reviewed public.draws;
begin
  if auth.uid() is null or p_event is null or p_event<=0
    or p_assigned is null
    or (p_assigned and (p_org is not null or private.tm_assigned_draw_score_allowed(p_event) is distinct from true))
    or (not p_assigned and p_org is null and public.is_super_admin() is distinct from true) then
    raise exception 'Choose an authorised tournament workspace' using errcode='42501';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
    or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
    raise exception 'The tournament is changing. Refresh and review the match again.' using errcode='40001';
  end if;
  if p_assigned then
    perform private.tm_lock_assigned_draw_score_event(p_event);
  else
    perform private.tm_finish_event_lock(p_event,p_org);
  end if;

  select d.* into reviewed from public.draws d
  join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
  where d.id=p_draw and d.event_id=p_event and v.is_active is true and v.cancelled_at is null
    and d.status in ('published','in_progress','completed')
    and (not p_assigned or d.status in ('published','in_progress'))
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

create function private.tm_record_native_fixed_pair_result(
  p_org uuid,p_event bigint,p_draw uuid,p_expected_draw timestamptz,p_match uuid,p_expected_match timestamptz,
  p_result jsonb,p_is_plate boolean,p_assigned boolean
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
  reviewed_draw:=private.tm_lock_native_fixed_pair_draw(p_org,p_event,p_draw,p_expected_draw,p_assigned);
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

-- Retain the installed private signatures and preserve their existing callers.
create or replace function private.tm_lock_native_fixed_pair_draw(
  p_org uuid,p_event bigint,p_draw uuid,p_expected timestamptz
) returns public.draws language sql set search_path='' as $$
  select private.tm_lock_native_fixed_pair_draw(p_org,p_event,p_draw,p_expected,false)
$$;

create or replace function private.tm_record_native_fixed_pair_result(
  p_org uuid,p_event bigint,p_draw uuid,p_expected_draw timestamptz,p_match uuid,p_expected_match timestamptz,
  p_result jsonb,p_is_plate boolean
) returns jsonb language sql set search_path='' as $$
  select private.tm_record_native_fixed_pair_result(p_org,p_event,p_draw,p_expected_draw,p_match,p_expected_match,
    p_result,p_is_plate,false)
$$;

create function public.can_record_assigned_draw_result(p_event_id bigint)
returns boolean language sql stable security definer set search_path='' as $$
  select private.tm_assigned_draw_score_allowed(p_event_id) is true
    and private.tm_tournament_finished_at(p_event_id) is null
    and exists (
      select from public.draws d
      join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
      where d.event_id=p_event_id and d.status in ('published','in_progress') and v.is_active is true
        and v.cancelled_at is null
        and ((d.draw_kind='main' and d.format in ('knockout','group_knockout','group_only'))
          or (d.draw_kind in ('silver','bronze') and d.format='knockout' and exists (
            select from public.draws parent
            where parent.event_id=d.event_id and parent.division_id=d.division_id
              and parent.draw_kind=case when d.draw_kind='silver' then 'main' else 'silver' end
              and (parent.format='knockout' or (parent.draw_kind='main' and parent.format='group_knockout'))
              and parent.status in ('published','in_progress','completed')
          )))
    )
$$;

create function public.native_record_assigned_draw_result(
  p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,p_match_id uuid,p_expected_match timestamptz,
  p_result jsonb,p_is_plate boolean
) returns jsonb language sql security definer set search_path='' as $$
  select private.tm_record_native_fixed_pair_result(null,p_event_id,p_draw_id,p_expected_draw,p_match_id,
    p_expected_match,p_result,p_is_plate,true)
$$;

revoke all on function private.tm_assigned_draw_score_allowed(bigint),private.tm_lock_assigned_draw_score_event(bigint),
  private.tm_lock_native_fixed_pair_draw(uuid,bigint,uuid,timestamptz,boolean),
  private.tm_record_native_fixed_pair_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean,boolean),
  public.can_record_assigned_draw_result(bigint),
  public.native_record_assigned_draw_result(bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean)
from public,anon,authenticated,service_role;
grant execute on function public.can_record_assigned_draw_result(bigint),
  public.native_record_assigned_draw_result(bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean) to authenticated;
notify pgrst,'reload schema';
