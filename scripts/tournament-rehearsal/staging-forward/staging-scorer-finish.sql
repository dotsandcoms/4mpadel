-- Continue the opt-in staging draw/schedule bridge with staged scoring and
-- finish compatibility. Existing non-enrolled event responses stay intact.
do $verify_staged_scorer_finish$
declare r record;
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging'
      or to_regclass('private.staging_fixed_pair_forward_events') is null then
    raise exception 'Install the reviewed bridge in isolated staging first' using errcode='55000';
  end if;

  for r in select * from (values
    ('private.permission_actor_active()','3d0fe2fa06ecc85a959445087727ac54',true,true,true,false),
    ('private.tm_current_host_scorers(bigint,uuid)','50d9322f4f0ddbb7c5535d0182193f71',false,false,false,true),
    ('private.tm_tournament_finish_status(bigint)','6f60cead82009213d0517e1be6b9b07a',false,false,false,false),
    ('private.tm_fixed_draw_snapshot(public.calendar,uuid)','21bff9572e763d6484a7d9020f0bece4',false,false,false,false),
    ('public.tm_capabilities(bigint)','ac5ed68d0389797b0ac6d2f84d10fa25',false,false,true,false),
    ('public.tm_snapshot(bigint)','fe6f5b8ae6a9e3199040706509086e0d',true,false,true,false),
    ('public.tm_host_scoring_access(uuid,bigint,text,jsonb)','23e9e192e864cbbaf9f438982243d9c0',true,false,true,true),
    ('public.tm_record_result(bigint,uuid,timestamptz,jsonb)','1b713e7a3d2e25b5095c99205bb4bedc',true,false,true,false),
    ('public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)','307f4235d128cf5e2faf3fb67b3f11c7',true,false,true,false),
    ('public.tm_host_division_finalisation(uuid,bigint,uuid,text)','412381022c04159eee293da52a6de045',true,false,true,false),
    ('public.tm_review_tournament_finish(bigint,uuid)','3973957c4ed2493d444a033733673ac2',true,false,true,false),
    ('public.tm_finish_reviewed_tournament(bigint,uuid,text)','5493f719bebe0068a63deb883f3553a1',true,false,true,false)
  ) x(signature,expected_md5,authenticated,service_role,definer,timezone_utc) loop
    if not exists (select from pg_proc p where p.oid=to_regprocedure(r.signature)
      and p.prokind='f' and p.proretset=(r.signature='private.tm_current_host_scorers(bigint,uuid)')
      and p.prosecdef=r.definer
      and p.proconfig=case when r.timezone_utc then array['search_path=""','TimeZone=UTC'] else array['search_path=""'] end
      and not has_function_privilege('anon',p.oid,'EXECUTE')
      and has_function_privilege('authenticated',p.oid,'EXECUTE')=r.authenticated
      and has_function_privilege('service_role',p.oid,'EXECUTE')=r.service_role
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=r.expected_md5) then
      raise exception 'Review the staged scorer/finish predecessor %',r.signature using errcode='55000';
    end if;
  end loop;

  if exists (
    select from (values
      ('auth.users','id','uuid'),('auth.users','email','character varying(255)'),
      ('auth.users','email_confirmed_at','timestamp with time zone'),('auth.users','deleted_at','timestamp with time zone'),
      ('auth.users','banned_until','timestamp with time zone'),('auth.users','is_anonymous','boolean'),
      ('auth.sessions','id','uuid'),('auth.sessions','user_id','uuid'),('auth.sessions','not_after','timestamp with time zone')
    ) x(relation,column_name,data_type)
    where not exists(select from pg_attribute a where a.attrelid=to_regclass(x.relation)
      and a.attname=x.column_name and a.attnum>0 and not a.attisdropped and format_type(a.atttypid,a.atttypmod)=x.data_type)
  ) then
    raise exception 'The staged scorer bridge requires the verified Auth and session columns' using errcode='55000';
  end if;
end
$verify_staged_scorer_finish$;

-- Only an exact organisation-issued results-only assignment on an enrolled
-- event receives this guard. Platform assignments and other events are intact.
create function private.tm_staging_opt_in_scorer(p_event bigint) returns boolean
language sql stable set search_path='' as $$
  select coalesce(auth.jwt()->>'role'='authenticated',false) and exists (
    select from private.staging_fixed_pair_forward_events e
    cross join lateral private.tm_current_host_scorers(e.event_id,e.organisation_id) scorer
    where e.event_id=p_event and scorer.user_id=auth.uid()
  )
$$;

create function private.tm_staging_scorer_public_event(p_event bigint) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select from private.staging_fixed_pair_forward_events e
    join public.calendar c on c.id=e.event_id and c.organisation_id=e.organisation_id
    where e.event_id=p_event and private.tm_tournament_finish_status(p_event) is not null
  )
$$;

revoke all on function private.tm_staging_opt_in_scorer(bigint),private.tm_staging_scorer_public_event(bigint)
from public,anon,authenticated,service_role;

-- Retain the installed function identities and access. The staging read and
-- score entry points share this one capability guard, including legacy Start.
do $stage_scope_scorer_finish$
declare r record; definition text; target oid; saved_grants aclitem[]; saved_owner oid; anchor integer;
begin
  for r in select * from (values
    ('public.tm_capabilities(bigint)',
      array[$old$      else coalesce(($old$],
      array[$new$      when private.tm_staging_opt_in_scorer(p_event)
        and not private.tm_staging_scorer_public_event(p_event) then '{}'::text[]
      else coalesce(($new$]),
    ('public.tm_snapshot(bigint)',
      array[$old$      )
      select (case$old$,$old$      from score_visibility;$old$],
      array[$new$      ), checked as (
      select (case$new$,
      $new$      as payload from score_visibility)
      select case when payload->'capabilities'='["results"]'::jsonb and private.tm_staging_opt_in_scorer(p_event)
          then payload||jsonb_build_object('audit','[]'::jsonb,'settings','{}'::jsonb,
            'settingsRevision',0,'playDays','[]'::jsonb,'finalisations','[]'::jsonb)
          else payload end
      from checked;$new$]),
    ('private.tm_fixed_draw_snapshot(public.calendar,uuid)',
      array[$old$        'settings',jsonb_build_object($old$],
      array[$new$        'tournamentFinish',private.tm_tournament_finish_status(p_event.id),
        'settings',jsonb_build_object($new$])
  ) x(signature,original,replacement) loop
    target:=to_regprocedure(r.signature);
    select pg_get_functiondef(p.oid),p.proacl,p.proowner into definition,saved_grants,saved_owner
    from pg_proc p where p.oid=target;
    for anchor in 1..cardinality(r.original) loop
      if definition is null or length(definition)-length(replace(definition,r.original[anchor],''))<>length(r.original[anchor]) then
        raise exception 'The staged scope integration point changed for %',r.signature using errcode='55000';
      end if;
      definition:=replace(definition,r.original[anchor],r.replacement[anchor]);
    end loop;
    execute definition;
    if not exists(select from pg_proc p where p.oid=target and p.proowner=saved_owner and p.proacl is not distinct from saved_grants) then
      raise exception 'Routine access changed unexpectedly for %',r.signature using errcode='55000';
    end if;
  end loop;
end
$stage_scope_scorer_finish$;
notify pgrst,'reload schema';
