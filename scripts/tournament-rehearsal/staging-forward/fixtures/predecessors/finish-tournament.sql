-- Reviewed tournament completion for the isolated rehearsal after packages 01–10.
-- Set fourm.rehearsal_target = 'isolated-staging' for this transaction.
do $finish_tournament_release$
declare
  patch record;
  definition text;
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging'
    or not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role'))<>3
    or not coalesce(has_schema_privilege(current_user,to_regnamespace('private'),'CREATE'),false)
    or not has_schema_privilege(current_user,'public','CREATE') then
    raise exception 'Tournament completion requires the reviewed isolated staging operator' using errcode='55000';
  end if;

  if to_regclass('private.tournament_finishes') is not null or exists (
    select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and p.proname in (
      'tm_tournament_finished_at','tm_tournament_finish_status','tm_tournament_finish_scope','tm_tournament_finish_review',
      'tm_review_tournament_finish','tm_finish_reviewed_tournament','tm_host_division_finalisation',
      'tm_validate_host_division_finalisation','tm_write_host_division_finalisation')
  ) then
    raise exception 'Tournament completion overlaps existing definitions' using errcode='55000';
  end if;

  for patch in select * from (values
    ('private.tm_validate_division_finalisation(bigint,uuid)','b977064b649f0b5d5e52fedbfae26d7f','text',false),
    ('private.tm_write_division_finalisation(bigint,uuid,text)','a7efcd531927aa24d57ef8740b1347b8','text',false),
    ('private.native_breakdown_event(bigint,text,date)','198833270412750808ee50b5833b4bb2','jsonb',false),
    ('public.get_event_points_sheet(bigint)','c3473d629501ebc7839c8bc7f768c3fd','jsonb',true),
    ('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)','7cd10b51c670ffb2d6d98ad0c8126f4a','jsonb',true),
    ('public.tm_snapshot(bigint)','eaa4ca98a8d7a352a7ef3c43c5b052e7','jsonb',true)
  ) v(signature,digest,result_type,definer) loop
    if not exists (
      select from pg_proc p where p.oid=to_regprocedure(patch.signature)
      and p.prorettype=to_regtype(patch.result_type) and p.prokind='f' and not p.proretset
      and p.prosecdef=patch.definer and p.proconfig=array['search_path=""']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=patch.digest
    ) then
      raise exception 'Tournament completion requires the reviewed predecessor for %',patch.signature using errcode='55000';
    end if;
  end loop;

  create table private.tournament_finishes (
    event_id bigint primary key references public.calendar(id) on delete cascade,
    organisation_id uuid,
    actor_id uuid not null,
    session_id uuid not null,
    review_token text not null check (review_token ~ '^[a-f0-9]{64}$'),
    finished_at timestamptz not null default clock_timestamp()
  );
  alter table private.tournament_finishes enable row level security;
  revoke all on table private.tournament_finishes from public,anon,authenticated,service_role;

  create function private.tm_tournament_finished_at(p_event bigint) returns timestamptz
  language sql stable set search_path='' as $$
    select f.finished_at from private.tournament_finishes f where f.event_id=p_event
  $$;

  create function private.tm_tournament_finish_status(p_event bigint) returns jsonb
  language sql stable set search_path='' as $$
    select jsonb_build_object('finishedAt',private.tm_tournament_finished_at(c.id))
    from public.calendar c where c.id=p_event and c.is_manual is true and c.is_visible is true
      and c.cancelled_at is null and lower(coalesce(c.event_status,'')) not in (
        'draft','pending','private','cancelled','canceled','withdrawn','archived')
      and coalesce(nullif(c.registration_access,''),'public')='public'
      and coalesce(nullif(c.sanction_status,''),'approved')='approved'
      and c.is_league is not true and c.is_weekly is not true and c.is_quick_event is not true
  $$;

  create function private.tm_tournament_finish_scope(p_event bigint,p_organisation uuid) returns public.calendar
  language plpgsql set search_path='' as $$
  declare event public.calendar;
  begin
    perform private.tm_require_match_event(p_event,p_organisation,true);
    if p_organisation is null then
      perform private.tm_require_match_capability(p_event,'corrections');
    end if;
    select c.* into strict event from public.calendar c where c.id=p_event;
    if event.is_league is true or event.is_weekly is true or event.is_quick_event is true then
      raise exception 'Choose the exact public 4M tournament' using errcode='42501';
    end if;
    return event;
  end $$;

  -- Keep the Stage 07 checks. Hosts complete a rotation through its score
  -- workflow before it is included in a reviewed division finalisation.
  select pg_get_functiondef(to_regprocedure('private.tm_validate_division_finalisation(bigint,uuid)')) into definition;
  execute replace(replace(definition,
    'CREATE OR REPLACE FUNCTION private.tm_validate_division_finalisation(p_event bigint, p_division uuid)',
    'CREATE FUNCTION private.tm_validate_host_division_finalisation(p_event bigint, p_division uuid, p_organisation uuid)'),
    $old$perform public.tm_require(p_event,'corrections');
    perform private.tm_require_match_event(p_event,null::uuid,false);
    perform private.tm_require_match_capability(p_event,'corrections');$old$,
    $new$perform private.tm_tournament_finish_scope(p_event,p_organisation);
    if exists (
      select from public.draws d where d.event_id=p_event and d.division_id=p_division
        and d.draw_kind='main' and d.format='americano' and d.status<>'archived'
        and (d.status<>'completed' or d.completed_at is null)
    ) then raise exception 'Complete the rotation before finalising this division'; end if;$new$);

  select pg_get_functiondef(to_regprocedure('private.tm_write_division_finalisation(bigint,uuid,text)')) into definition;
  execute replace(replace(definition,
    'CREATE OR REPLACE FUNCTION private.tm_write_division_finalisation(p_event bigint, p_division uuid, p_expected text)',
    'CREATE FUNCTION private.tm_write_host_division_finalisation(p_event bigint, p_division uuid, p_expected text, p_organisation uuid)'),
    'private.tm_validate_division_finalisation(p_event,p_division)',
    'private.tm_validate_host_division_finalisation(p_event,p_division,p_organisation)');

  create function public.tm_host_division_finalisation(
    p_organisation uuid,p_event bigint,p_division uuid,p_expected text default null
  ) returns jsonb language plpgsql security definer set search_path='' as $$
  declare fingerprint text;
  begin
    if p_organisation is null then
      raise exception 'Choose the reviewed host organisation' using errcode='42501';
    end if;
    if p_expected is null then
      fingerprint:=private.tm_validate_host_division_finalisation(p_event,p_division,p_organisation);
    else
      if p_expected !~ '^[a-f0-9]{32}$' then
        raise exception 'Review this division before finalising' using errcode='22023';
      end if;
      fingerprint:=private.tm_write_host_division_finalisation(p_event,p_division,p_expected,p_organisation);
    end if;
    return jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation,
      'divisionId',p_division,'fingerprint',fingerprint);
  end $$;

  create function private.tm_tournament_finish_review(event public.calendar,p_organisation uuid) returns jsonb
  language plpgsql set search_path='' as $$
  declare
    divisions jsonb;
    evidence jsonb;
    end_day date:=coalesce(event.end_date,event.start_date);
    finished timestamptz:=private.tm_tournament_finished_at(event.id);
    state text;
    token text;
  begin
    with populated as materialized (
      select v.id,v.name,v.sort_order
      from public.tournament_divisions v where v.event_id=event.id and v.is_active is true and v.cancelled_at is null
      and (exists(select from public.event_registrations r where r.event_id=event.id and r.division_id=v.id
             and lower(btrim(coalesce(r.status,''))) not in ('withdrawn','cancelled','canceled'))
        or exists(select from public.draws d where d.event_id=event.id and d.division_id=v.id and d.status<>'archived'))
    ), reviewed as materialized (
      select v.*,f.fingerprint,f.finalised_at,
        f.fingerprint is not null and f.fingerprint=public.tm_result_fingerprint(v.id)
        and exists(select from public.draws d where d.event_id=event.id and d.division_id=v.id
          and d.draw_kind='main' and d.status='completed' and d.completed_at is not null)
        and not exists(select from public.draws d where d.event_id=event.id and d.division_id=v.id
          and (d.status<>'completed' or d.completed_at is null)) as finalised
      from populated v left join public.tournament_finalisations f on f.event_id=event.id and f.division_id=v.id
    )
    select coalesce(jsonb_agg(jsonb_build_object('divisionId',r.id,'name',r.name,'finalised',r.finalised)
        order by r.sort_order,r.id),'[]'),
      jsonb_agg(jsonb_build_array(r.id,r.name,r.fingerprint,r.finalised_at) order by r.sort_order,r.id)
    into divisions,evidence from reviewed r;

    state:=case
      when finished is not null then 'finished'
      when end_day is null or end_day>(statement_timestamp() at time zone 'Africa/Johannesburg')::date then 'before-end-date'
      when jsonb_array_length(divisions)=0 then 'no-divisions'
      when exists(select from jsonb_array_elements(divisions) v where (v->>'finalised')::boolean is not true) then 'needs-finalisation'
      else 'ready' end;
    if state='ready' then
      token:=encode(sha256(convert_to(jsonb_build_array(event.id,event.organisation_id,event.event_name,
        event.start_date,event.end_date,event.event_status,event.is_visible,event.registration_access,event.sanction_status,
        p_organisation,auth.uid(),auth.jwt()->>'session_id',evidence)::text,'UTF8')),'hex');
    end if;
    return jsonb_build_object('eventId',event.id::text,'organisationId',p_organisation,'state',state,
      'divisions',divisions,'endDate',end_day,'reviewToken',token,'finishedAt',finished);
  end $$;

  create function public.tm_review_tournament_finish(p_event bigint,p_organisation uuid default null) returns jsonb
  language plpgsql security definer set search_path='' as $$
  declare event public.calendar:=private.tm_tournament_finish_scope(p_event,p_organisation);
  begin
    return private.tm_tournament_finish_review(event,p_organisation);
  end $$;

  create function public.tm_finish_reviewed_tournament(p_event bigint,p_organisation uuid,p_expected text) returns jsonb
  language plpgsql security definer set search_path='' as $$
  declare
    event public.calendar:=private.tm_tournament_finish_scope(p_event,p_organisation);
    review jsonb;
    saved private.tournament_finishes;
    actor uuid:=auth.uid();
    session uuid:=(auth.jwt()->>'session_id')::uuid;
  begin
    if p_expected is null or p_expected !~ '^[a-f0-9]{64}$' then
      raise exception 'Review the exact tournament before finishing' using errcode='22023';
    end if;
    -- Serialize direct Calendar and division edits with the reviewed write.
    perform 1 from public.calendar c where c.id=p_event for update nowait;
    perform 1 from public.tournament_divisions v where v.event_id=p_event order by v.id for share nowait;
    select f.* into saved from private.tournament_finishes f where f.event_id=p_event;
    if found then
      if (saved.review_token,saved.actor_id,saved.session_id,saved.organisation_id)
        is distinct from (p_expected,actor,session,p_organisation) then
        raise exception 'This tournament has already been finished. Refresh its results.' using errcode='40001';
      end if;
    else
      review:=private.tm_tournament_finish_review(event,p_organisation);
      if review->>'state' is distinct from 'ready' or review->>'reviewToken' is distinct from p_expected then
        raise exception 'The tournament changed. Review its finalised divisions again before finishing.' using errcode='40001';
      end if;
      insert into private.tournament_finishes(event_id,organisation_id,actor_id,session_id,review_token)
      values(p_event,p_organisation,actor,session,p_expected) returning * into saved;
      perform public.tm_log(p_event,'tournament.finished',jsonb_build_object('divisionCount',jsonb_array_length(review->'divisions')));
    end if;
    return jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation,'state','finished',
      'reviewToken',p_expected,'finishedAt',saved.finished_at);
  end $$;

  for patch in select * from (values
    ('private.native_breakdown_event(bigint,text,date)',
      $old$or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)$old$,
      $new$or (coalesce(c.end_date,c.start_date)<=(now() at time zone 'Africa/Johannesburg')::date
          and private.tm_tournament_finished_at(c.id) is not null)
        or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)$new$),
    ('public.get_event_points_sheet(bigint)',
      $old$or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)$old$,
      $new$or (coalesce(c.end_date,c.start_date)<=(now() at time zone 'Africa/Johannesburg')::date
            and private.tm_tournament_finished_at(c.id) is not null)
          or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)$new$),
    ('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)',
      $old$'playDays','[]'::jsonb,'finalisations','[]'::jsonb,'audit','[]'::jsonb,$old$,
      $new$'playDays','[]'::jsonb,'audit','[]'::jsonb,
                  'tournamentFinish',private.tm_tournament_finish_status(p_event),
                  'finalisations',coalesce((select jsonb_agg(jsonb_build_object(
                      'division_id',f->'division_id','valid',f->'valid')) from jsonb_array_elements(snapshot->'finalisations') f),'[]'),$new$),
    ('public.tm_snapshot(bigint)',
      $old$then jsonb_build_object('canCorrectCompletedResults',true) else '{}'::jsonb end$old$,
      $new$then jsonb_build_object('canCorrectCompletedResults',true,'tournamentFinish',
            private.tm_tournament_finish_status(p_event)) else '{}'::jsonb end$new$)
  ) v(signature,original,replacement) loop
    select pg_get_functiondef(to_regprocedure(patch.signature)) into definition;
    if length(definition)-length(replace(definition,patch.original,'')) is distinct from length(patch.original) then
      raise exception 'The reviewed finish integration point has changed for %',patch.signature using errcode='55000';
    end if;
    execute replace(definition,patch.original,patch.replacement);
  end loop;

  revoke all on function private.tm_tournament_finished_at(bigint),private.tm_tournament_finish_status(bigint),
    private.tm_tournament_finish_scope(bigint,uuid),
    private.tm_tournament_finish_review(public.calendar,uuid),private.tm_validate_host_division_finalisation(bigint,uuid,uuid),
    private.tm_write_host_division_finalisation(bigint,uuid,text,uuid),public.tm_host_division_finalisation(uuid,bigint,uuid,text),
    public.tm_review_tournament_finish(bigint,uuid),public.tm_finish_reviewed_tournament(bigint,uuid,text)
  from public,anon,authenticated,service_role;
  grant execute on function public.tm_host_division_finalisation(uuid,bigint,uuid,text),
    public.tm_review_tournament_finish(bigint,uuid),public.tm_finish_reviewed_tournament(bigint,uuid,text) to authenticated;
  notify pgrst,'reload schema';
end;
$finish_tournament_release$;
