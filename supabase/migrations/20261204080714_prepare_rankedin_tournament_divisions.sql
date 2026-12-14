-- Review only the public class metadata fetched by the handover worker.
create function private.admin_event_rankedin_division_plan(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  event_row public.calendar;
  class_item jsonb;
  class_id text;
  division_plan jsonb;
  division_snapshot jsonb;
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,null);
  if p_checked_at is null or p_checked_at<=clock_timestamp()-interval '2 minutes'
    or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'Check the RankedIn classes again before preparing these divisions.' using errcode='40001';
  end if;
  if jsonb_typeof(p_classes) is distinct from 'array' or pg_column_size(p_classes)>65536 then
    raise exception 'Use the verified RankedIn class list.' using errcode='22023';
  end if;
  if jsonb_array_length(p_classes) not between 1 and 64 then
    raise exception 'Use a RankedIn class list with between 1 and 64 classes.' using errcode='22023';
  end if;
  for class_item in select value from jsonb_array_elements(p_classes) loop
    class_id:=class_item->>'classId';
    if jsonb_typeof(class_item) is distinct from 'object'
      or jsonb_typeof(class_item->'classId') is distinct from 'string'
      or coalesce(class_id,'') !~ '^[1-9][0-9]{0,18}$'
      or (length(class_id)=19 and class_id collate "C">'9223372036854775807')
      or jsonb_typeof(class_item->'name') is distinct from 'string'
      or char_length(class_item->>'name') not between 1 and 200
      or class_item->>'name' is distinct from btrim(class_item->>'name')
      or class_item->>'name' ~ '[[:cntrl:]]' then
      raise exception 'A RankedIn class has an invalid identifier or name.' using errcode='22023';
    end if;
  end loop;
  if (select count(distinct value->>'classId') from jsonb_array_elements(p_classes))<>jsonb_array_length(p_classes) then
    raise exception 'The RankedIn class list contains repeated identifiers.' using errcode='22023';
  end if;

  select * into event_row from public.calendar where id=p_event;
  if event_row.id is null or private.admin_event_roster_provider(p_event) is distinct from p_expected_provider_id
    or exists(select from private.event_competition_handovers h where h.event_id=p_event) then
    raise exception 'This Calendar event has no unique, current RankedIn tournament source.'
      using errcode='40001',hint='division_setup_ineligible';
  end if;
  if lower(coalesce(event_row.event_status,'')) in ('cancelled','canceled','finished','completed','archived','live','in_progress','withdrawn')
    or event_row.cancelled_at is not null or event_row.start_date is null
    or event_row.start_date not between (clock_timestamp() at time zone 'Africa/Johannesburg')::date+1 and date '9999-12-31' then
    raise exception 'Prepare divisions before the event starts on a future South African date.'
      using errcode='40001',hint='division_setup_ineligible';
  end if;
  if private.event_handover_has_provider_publication(p_event,p_expected_provider_id) then
    raise exception 'A published RankedIn draw or result is already recorded for this tournament.'
      using errcode='40001',hint='division_setup_ineligible';
  end if;
  if exists(select from public.draws d where d.event_id=p_event
    and (d.status in ('published','in_progress','completed') or d.published_at is not null or d.completed_at is not null))
    or exists(select from public.tournament_schedules s where s.event_id=p_event
      and (s.status='published' or s.published_revision is not null))
    or exists(select from public.tournament_finalisations f where f.event_id=p_event) then
    raise exception 'A 4M draw, schedule or result has already been published for this tournament.'
      using errcode='40001',hint='division_setup_ineligible';
  end if;
  if exists(select from public.tournament_divisions v where v.event_id=p_event and v.is_active is distinct from false
    and v.cancelled_at is null and (
      lower(btrim(v.format)) in ('americano','team americano','team_americano','mexicano','team mexicano','team_mexicano','singles')
      or exists(select from public.draws d where d.division_id=v.id and d.event_id=p_event
        and d.format not in ('knockout','group_only','group_knockout') and d.status is distinct from 'archived')
      or exists(select from public.tournament_confirmations t where t.division_id=v.id and t.event_id=p_event
        and t.configuration->>'format' not in ('knockout','group_only','group_knockout'))
      or exists(select from public.draw_player_reviews r where r.division_id=v.id and r.event_id=p_event
        and r.state#>>'{workflow,format}' not in ('knockout','group_only','group_knockout')))) then
    raise exception 'An active 4M division uses a format outside fixed-pair tournament play.'
      using errcode='40001',hint='division_setup_ineligible';
  end if;

  with divisions as materialized (
    select d.*, lower(btrim(d.name)) as match_name, nullif(btrim(d.rankedin_class_id),'') as provider_class,
      d.is_active is distinct from false and d.cancelled_at is null as available
    from public.tournament_divisions d where d.event_id=p_event
  ), source_classes as (
    select value->>'classId' as class_id,value->>'name' as class_name,lower(btrim(value->>'name')) as match_name,
      count(*) over (partition by lower(btrim(value->>'name'))) as source_name_count
    from jsonb_array_elements(p_classes)
  ), candidates as (
    select c.*, mapped.matches as mapped_count, mapped.id as mapped_id, mapped.name as mapped_name,
      mapped.available as mapped_available, same_name.matches as name_count, same_name.id as existing_id,
      same_name.name as existing_name, same_name.available as existing_available, same_name.provider_class as existing_provider_class
    from source_classes c
    cross join lateral (
      select count(*) as matches,(array_agg(d.id order by d.id))[1] as id,min(d.name) as name,bool_and(d.available) as available
      from divisions d where d.provider_class=c.class_id
    ) mapped
    cross join lateral (
      select count(*) as matches,(array_agg(d.id order by d.id))[1] as id,min(d.name) as name,bool_and(d.available) as available,
        min(d.provider_class) as provider_class
      from divisions d where d.match_name=c.match_name
    ) same_name
  ), decisions as (
    select c.*, case
      when mapped_count>1 then 'Multiple 4M divisions already use this RankedIn class.'
      when mapped_count=1 and not mapped_available then 'The linked 4M division is cancelled or inactive.'
      when mapped_count=1 then null
      when source_name_count>1 then 'RankedIn has more than one class with this name.'
      when name_count>1 then 'Multiple 4M divisions have this name.'
      when name_count=1 and not existing_available then 'A cancelled or inactive 4M division already has this name.'
      when existing_provider_class is not null then 'The same-name 4M division is already linked to another RankedIn class.'
    end as reason from candidates c
  )
  select jsonb_agg(jsonb_build_object(
    'classId',c.class_id,'name',c.class_name,
    'status',case when reason is not null then 'blocked' when mapped_count=1 then 'mapped'
      when name_count=1 then 'link' else 'create' end,
    'divisionId',case when reason is not null then null when mapped_count=1 then mapped_id when name_count=1 then existing_id end,
    'divisionName',case when reason is not null then null when mapped_count=1 then mapped_name when name_count=1 then existing_name end,
    'reason',reason
  ) order by length(c.class_id),c.class_id collate "C") into division_plan from decisions c;

  select coalesce(jsonb_agg(to_jsonb(d) order by d.id),'[]'::jsonb) into division_snapshot
  from public.tournament_divisions d where d.event_id=p_event;
  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,'classes',division_plan,
    'reviewToken',encode(sha256(convert_to(jsonb_build_array('rankedin-division-setup-v1',p_actor,p_session_id,
      to_jsonb(event_row),p_expected_provider_id,division_plan,division_snapshot)::text,'UTF8')),'hex'));
end $$;

create function public.review_admin_event_rankedin_divisions(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb
) returns jsonb language sql stable security definer set search_path='' as $$
  select private.admin_event_rankedin_division_plan(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_classes)
$$;

create function public.apply_admin_event_rankedin_divisions(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb,
  p_review_token text,p_selected_class_ids text[]
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  review jsonb;
  class_item jsonb;
  division_row public.tournament_divisions;
  saved jsonb:='[]'::jsonb;
  available_count integer;
  next_sort bigint;
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,null);
  if coalesce(p_review_token,'') !~ '^[a-f0-9]{64}$' or array_ndims(p_selected_class_ids) is distinct from 1
    or cardinality(p_selected_class_ids) not between 1 and 64
    or (select count(distinct id) from unnest(p_selected_class_ids) id)<>cardinality(p_selected_class_ids) then
    raise exception 'Select one or more distinct classes from the current review.' using errcode='22023';
  end if;

  if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0)) then
    raise exception 'The event is being updated. Review the divisions again.' using errcode='40001';
  end if;
  -- Match the handover lock order. Hold Calendar writes while checking the
  -- exact provider link, which can also appear on other Calendar rows.
  lock table public.rankedin_cache,public.rankedin_results_cache,private.rankedin_history_records in share mode nowait;
  lock table public.calendar in share row exclusive mode nowait;
  perform 1 from public.calendar c where c.id=p_event for update nowait;
  if not pg_try_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||p_expected_provider_id,0)) then
    raise exception 'The RankedIn tournament is being updated. Review the divisions again.' using errcode='40001';
  end if;
  lock table public.tournament_divisions in share row exclusive mode nowait;
  lock table public.draws,public.tournament_schedules,public.tournament_finalisations,public.tournament_confirmations,
    public.draw_player_reviews in share mode nowait;

  review:=private.admin_event_rankedin_division_plan(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_classes);
  if review->>'reviewToken' is distinct from p_review_token then
    raise exception 'The event or its classes changed. Review the divisions again.' using errcode='40001';
  end if;
  select count(*) into available_count from jsonb_array_elements(review->'classes') c
  where c->>'status' in ('link','create');
  if (select count(*) from jsonb_array_elements(review->'classes') c
    where c->>'status' in ('link','create') and c->>'classId'=any(p_selected_class_ids))<>cardinality(p_selected_class_ids) then
    raise exception 'Select only classes that are ready to link or create.' using errcode='22023';
  end if;

  select coalesce(max(d.sort_order),-1)::bigint+1 into next_sort from public.tournament_divisions d where d.event_id=p_event;
  for class_item in select value from jsonb_array_elements(review->'classes') where value->>'classId'=any(p_selected_class_ids) loop
    if class_item->>'status'='link' then
      update public.tournament_divisions d set rankedin_class_id=class_item->>'classId'
      where d.event_id=p_event and d.id=(class_item->>'divisionId')::uuid and nullif(btrim(d.rankedin_class_id),'') is null
      returning * into strict division_row;
    else
      insert into public.tournament_divisions(event_id,name,rankedin_class_id,entry_fee,entries_close_at,sort_order,is_active)
      values(p_event,class_item->>'name',class_item->>'classId',null,clock_timestamp(),least(next_sort,2147483647)::integer,true)
      returning * into strict division_row;
      next_sort:=next_sort+1;
    end if;
    saved:=saved||jsonb_build_array(jsonb_build_object('classId',class_item->>'classId','action',class_item->>'status',
      'divisionId',division_row.id,'divisionName',division_row.name));
  end loop;

  insert into public.tournament_audit(event_id,action,details,actor)
  values(p_event,'division.rankedin_setup',jsonb_build_object('providerId',p_expected_provider_id,'divisions',saved),p_actor);
  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,'saved',saved,
    'remaining',available_count-cardinality(p_selected_class_ids));
exception when lock_not_available then
  raise exception 'The event is being updated. Review the divisions again.' using errcode='40001';
end $$;

revoke all on function private.admin_event_rankedin_division_plan(bigint,uuid,uuid,text,timestamptz,jsonb),
  public.review_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb),
  public.apply_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[])
from public,anon,authenticated,service_role;
grant execute on function public.review_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb),
  public.apply_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[]) to service_role;
notify pgrst,'reload schema';
