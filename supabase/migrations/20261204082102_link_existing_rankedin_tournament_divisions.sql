-- Preserve the verified source label for explicitly matched divisions whose
-- local names differ. Entries and existing payment records keep their labels.
create table private.rankedin_division_link_evidence (
  division_id uuid primary key references public.tournament_divisions(id) on delete cascade,
  event_id bigint not null references public.calendar(id) on delete cascade,
  provider_id text not null check (provider_id ~ '^[1-9][0-9]{0,18}$'),
  class_id text not null check (class_id ~ '^[1-9][0-9]{0,18}$'),
  class_name text not null check (char_length(class_name) between 1 and 200 and class_name=btrim(class_name)),
  class_name_unique boolean not null
);
create index rankedin_division_link_evidence_event_provider_idx
  on private.rankedin_division_link_evidence(event_id,provider_id);
alter table private.rankedin_division_link_evidence enable row level security;
revoke all on table private.rankedin_division_link_evidence from public,anon,authenticated,service_role;

-- Keep the original pre-play eligibility checks and review token. The token
-- already binds all local divisions, including IDs, names and existing links.
create function private.admin_event_rankedin_division_choices(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  review jsonb:=private.admin_event_rankedin_division_plan(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_classes);
  class_choices jsonb;
  division_choices jsonb;
  choices_truncated boolean;
begin
  select jsonb_agg(c.value||jsonb_build_object('canLinkExisting',not exists(
    select from public.tournament_divisions d where d.event_id=p_event and btrim(d.rankedin_class_id)=c.value->>'classId'
  )) order by c.ordinality) into class_choices
  from jsonb_array_elements(review->'classes') with ordinality c;

  with candidates as (
    select d.id,d.name,d.sort_order
    from public.tournament_divisions d
    where d.event_id=p_event and d.is_active is distinct from false and d.cancelled_at is null
      and nullif(btrim(d.rankedin_class_id),'') is null
      and char_length(d.name) between 1 and 512 and btrim(d.name)<>''
      and d.name !~ U&'[[:cntrl:]\200B-\200F\2028-\202E\2060-\206F\FEFF]'
    order by d.sort_order,d.name collate "C",d.id limit 65
  ), limited as (
    select id,name,row_number() over (order by sort_order,name collate "C",id) as position
    from candidates
  )
  select coalesce(jsonb_agg(jsonb_build_object('divisionId',id,'divisionName',name) order by position)
    filter (where position<=64),'[]'::jsonb),count(*)>64
  into division_choices,choices_truncated from limited;

  return review||jsonb_build_object('classes',class_choices,'availableDivisions',division_choices,
    'availableDivisionsTruncated',choices_truncated);
end $$;

create or replace function public.review_admin_event_rankedin_divisions(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb
) returns jsonb language sql stable security definer set search_path='' as $$
  select private.admin_event_rankedin_division_choices(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_classes)
$$;

create function private.apply_admin_event_rankedin_division_choices(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb,
  p_review_token text,p_selected_class_ids text[],p_division_selections jsonb
) returns jsonb language plpgsql volatile set search_path='' as $$
declare
  review jsonb;
  selection_item jsonb;
  selected_plan jsonb;
  class_item jsonb;
  division_row public.tournament_divisions;
  saved jsonb:='[]'::jsonb;
  remaining integer;
  next_sort bigint;
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,null);
  if coalesce(p_review_token,'') !~ '^[a-f0-9]{64}$' or array_ndims(p_selected_class_ids) is distinct from 1
    or cardinality(p_selected_class_ids) not between 1 and 64
    or (select count(distinct id) from unnest(p_selected_class_ids) id)<>cardinality(p_selected_class_ids) then
    raise exception 'Select one or more distinct classes from the current review.' using errcode='22023';
  end if;
  if jsonb_typeof(p_division_selections) is distinct from 'array' or pg_column_size(p_division_selections)>8192 then
    raise exception 'Use the reviewed links for the selected classes.' using errcode='22023';
  end if;
  for selection_item in select value from jsonb_array_elements(p_division_selections) loop
    if jsonb_typeof(selection_item) is distinct from 'object' then
      raise exception 'Use the reviewed links for the selected classes.' using errcode='22023';
    end if;
    if selection_item-'classId'-'divisionId'<>'{}'::jsonb
      or jsonb_typeof(selection_item->'classId') is distinct from 'string'
      or not (selection_item->>'classId'=any(p_selected_class_ids))
      or jsonb_typeof(selection_item->'divisionId') is distinct from 'string'
      or selection_item->>'divisionId' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      raise exception 'Use the reviewed links for the selected classes.' using errcode='22023';
    end if;
  end loop;
  if exists(select from jsonb_array_elements(p_division_selections) s group by s->>'classId' having count(*)>1)
    or exists(select from jsonb_array_elements(p_division_selections) s group by lower(s->>'divisionId') having count(*)>1) then
    raise exception 'Select each RankedIn class and 4M division once.' using errcode='22023';
  end if;

  if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0)) then
    raise exception 'The event is being updated. Review the divisions again.' using errcode='40001';
  end if;
  -- Use the same lock order as the original division setup and handover.
  lock table public.rankedin_cache,public.rankedin_results_cache,private.rankedin_history_records in share mode nowait;
  lock table public.calendar in share row exclusive mode nowait;
  perform 1 from public.calendar c where c.id=p_event for update nowait;
  if not pg_try_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||p_expected_provider_id,0)) then
    raise exception 'The RankedIn tournament is being updated. Review the divisions again.' using errcode='40001';
  end if;
  lock table public.tournament_divisions in share row exclusive mode nowait;
  lock table public.draws,public.tournament_schedules,public.tournament_finalisations,public.tournament_confirmations,
    public.draw_player_reviews in share mode nowait;

  review:=private.admin_event_rankedin_division_choices(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_classes);
  if review->>'reviewToken' is distinct from p_review_token then
    raise exception 'The event or its classes changed. Review the divisions again.' using errcode='40001';
  end if;

  select coalesce(jsonb_agg(
    case when choice.value is null then c.value
      else c.value||destination.value||jsonb_build_object('status','link') end order by c.ordinality
  ),'[]'::jsonb) into selected_plan
  from jsonb_array_elements(review->'classes') with ordinality c
  left join jsonb_array_elements(p_division_selections) choice on choice.value->>'classId'=c.value->>'classId'
  left join jsonb_array_elements(review->'availableDivisions') destination
    on destination.value->>'divisionId'=lower(choice.value->>'divisionId')
  where c.value->>'classId'=any(p_selected_class_ids)
    and (
      (choice.value is null and c.value->>'status' in ('link','create'))
      or (c.value->>'canLinkExisting'='true' and destination.value is not null)
    );
  if jsonb_array_length(selected_plan)<>cardinality(p_selected_class_ids) then
    raise exception 'Select only classes ready to prepare and available divisions from this event.' using errcode='22023';
  end if;
  if exists(select from jsonb_array_elements(selected_plan) s where s->>'status'='link'
    group by s->>'divisionId' having count(*)>1) then
    raise exception 'Each 4M division can be linked to only one RankedIn class.' using errcode='22023';
  end if;

  select coalesce(max(d.sort_order),-1)::bigint+1 into next_sort from public.tournament_divisions d where d.event_id=p_event;
  for class_item in select value from jsonb_array_elements(selected_plan) loop
    if class_item->>'status'='link' then
      update public.tournament_divisions d set rankedin_class_id=class_item->>'classId'
      where d.event_id=p_event and d.id=(class_item->>'divisionId')::uuid and nullif(btrim(d.rankedin_class_id),'') is null
        and d.is_active is distinct from false and d.cancelled_at is null
      returning * into strict division_row;
      if exists(select from jsonb_array_elements(p_division_selections) s where s->>'classId'=class_item->>'classId') then
        insert into private.rankedin_division_link_evidence(division_id,event_id,provider_id,class_id,class_name,class_name_unique)
        values(division_row.id,p_event,p_expected_provider_id,class_item->>'classId',class_item->>'name',
          (select count(*)=1 from jsonb_array_elements(p_classes) c
           where lower(btrim(c->>'name'))=lower(btrim(class_item->>'name'))))
        on conflict (division_id) do update set event_id=excluded.event_id,provider_id=excluded.provider_id,
          class_id=excluded.class_id,class_name=excluded.class_name,class_name_unique=excluded.class_name_unique;
      end if;
    else
      insert into public.tournament_divisions(event_id,name,rankedin_class_id,entry_fee,entries_close_at,sort_order,is_active)
      values(p_event,class_item->>'name',class_item->>'classId',null,clock_timestamp(),least(next_sort,2147483647)::integer,true)
      returning * into strict division_row;
      next_sort:=next_sort+1;
    end if;
    saved:=saved||jsonb_build_array(jsonb_build_object('classId',class_item->>'classId','action',class_item->>'status',
      'divisionId',division_row.id,'divisionName',division_row.name));
  end loop;

  if p_division_selections<>'[]'::jsonb then
    review:=private.admin_event_rankedin_division_plan(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_classes);
  end if;
  select count(*) into remaining
  from jsonb_array_elements(review->'classes') c
  where c->>'status' in ('link','create') and not (c->>'classId'=any(p_selected_class_ids));
  insert into public.tournament_audit(event_id,action,details,actor)
  values(p_event,'division.rankedin_setup',jsonb_build_object('providerId',p_expected_provider_id,'divisions',saved),p_actor);
  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,'saved',saved,'remaining',remaining);
exception when lock_not_available then
  raise exception 'The event is being updated. Review the divisions again.' using errcode='40001';
end $$;

create or replace function public.apply_admin_event_rankedin_divisions(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb,
  p_review_token text,p_selected_class_ids text[]
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.apply_admin_event_rankedin_division_choices(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_classes,
    p_review_token,p_selected_class_ids,'[]'::jsonb)
$$;

-- Different named arguments keep both PostgREST contracts unambiguous.
create function public.apply_admin_event_rankedin_divisions(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_classes jsonb,
  p_review_token text,p_selected_class_ids text[],p_division_selections jsonb
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.apply_admin_event_rankedin_division_choices(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_classes,
    p_review_token,p_selected_class_ids,p_division_selections)
$$;

revoke all on function private.admin_event_rankedin_division_choices(bigint,uuid,uuid,text,timestamptz,jsonb),
  private.apply_admin_event_rankedin_division_choices(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[],jsonb),
  public.review_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb),
  public.apply_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[]),
  public.apply_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[],jsonb)
from public,anon,authenticated,service_role;
grant execute on function public.review_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb),
  public.apply_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[]),
  public.apply_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[],jsonb) to service_role;
notify pgrst,'reload schema';
