-- Extend only the checked Stage 08 qualifier. The original host and platform
-- token checks stay available; the fixed-pair token is scoped to enrollment.
do $staging_group_qualification_connector$
declare
  target regprocedure := to_regprocedure('private.tm_reviewed_group_qualification(uuid,bigint,text,jsonb)');
  booking_reader regprocedure := to_regprocedure('private.tm_fixed_group_booking_review(bigint,uuid)');
  elimination_writer regprocedure := to_regprocedure('private.tm_write_ranked_elimination(bigint,uuid,jsonb)');
  definition text;
  saved_acl aclitem[];
  saved_owner oid;
  patch record;
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging'
      or to_regclass('private.staging_fixed_pair_forward_events') is null
      or not exists (select from pg_proc p where p.oid=booking_reader
        and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='feb9d63fbc74023bc43f1a402056d3d9')
      or not exists (select from pg_proc p where p.oid=elimination_writer
        and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='b2ceebf4b94d15d643295c664fb3451e') then
    raise exception 'Install the reviewed isolated Staging court bridge first' using errcode='55000';
  end if;
  select pg_get_functiondef(p.oid),p.proacl,p.proowner into definition,saved_acl,saved_owner
  from pg_proc p
  where p.oid=target and p.prokind='f' and not p.prosecdef and not p.proretset
    and p.proconfig=array['search_path=""']
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('service_role',p.oid,'EXECUTE')
    and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='51b4a1883fc9d6c2ec78c0e89460008c';
  if definition is null then
    raise exception 'Review the installed Stage 08 group qualification predecessor' using errcode='55000';
  end if;

  for patch in select * from (values
    ($old$reservations jsonb;$old$,
     $new$reservations jsonb;
      staged_enrollment boolean;
      fully_published_revision integer;$new$),
    ($old$perform 1 from public.tournament_schedules s where s.event_id=p_event for update nowait;$old$,
     $new$staged_enrollment:=p_organisation is not null and exists (
        select from private.staging_fixed_pair_forward_events e
        where e.event_id=p_event and e.organisation_id=p_organisation
      );
      select case when staged_enrollment and s.status='published' and s.published_revision=s.revision
          then s.revision end
      into fully_published_revision
      from public.tournament_schedules s where s.event_id=p_event for update nowait;$new$),
    ($old$and p_payload->'p_group_booking_token' is distinct from reservations->'token' then$old$,
     $new$and p_payload->'p_group_booking_token' is distinct from reservations->'token'
        and not (
          staged_enrollment
          and jsonb_typeof(p_payload->'p_group_booking_token') is not distinct from 'string'
          and p_payload->'p_group_booking_token' is not distinct from
            (private.tm_fixed_group_booking_review(p_event,d.id)->'token')
        ) then$new$),
    ($old$perform private.tm_write_ranked_elimination(p_event,d.id,reviewed_matches);$old$,
     $new$perform private.tm_write_ranked_elimination(p_event,d.id,reviewed_matches);
      -- A fully published remap changes fixture identities in both versions.
      -- An older public revision continues to describe the earlier timetable.
      if fully_published_revision is not null then
          update public.tournament_schedules s set published_revision=s.revision
          where s.event_id=p_event and s.status='published'
            and s.revision=fully_published_revision+1 and s.published_revision=fully_published_revision;
      end if;$new$)
  ) v(before_text,after_text) loop
    if length(definition)-length(replace(definition,patch.before_text,''))<>length(patch.before_text) then
      raise exception 'The reviewed Stage 08 connector integration point changed' using errcode='55000';
    end if;
    definition:=replace(definition,patch.before_text,patch.after_text);
  end loop;

  execute definition;
  if not exists(select from pg_proc p where p.oid=target and p.proowner=saved_owner and p.proacl is not distinct from saved_acl) then
    raise exception 'Stage 08 qualification routine access changed unexpectedly' using errcode='55000';
  end if;
end
$staging_group_qualification_connector$;
