-- Apply within the authorized isolated Stage transaction after the #105 bridge.
do $stage_group_ties$
declare
  shape record;
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging'
    or to_regclass('private.staging_fixed_pair_forward_events') is null then
    raise exception 'Install the reviewed fixed-pair bridge on isolated Staging first' using errcode='55000';
  end if;
  for shape in select * from (values
    ('private.permission_actor_active()','3d0fe2fa06ecc85a959445087727ac54','boolean',true,'s',true,true),
    ('private.tm_require_staging_fixed_pair_event(uuid,bigint)','b26b69c52f799b3e63747dbd83c9d975','void',false,'s',false,false),
    ('private.tm_prepare_event(bigint,uuid,boolean)','ed40ef99bf7df4fd494f9115abcb5193','public.calendar',false,'v',false,false),
    ('private.tm_fixed_schedule_lock_event(bigint)','5ebf73574a103f6d4a33dd0af240faf4','void',false,'v',false,false),
    ('private.tm_fixed_schedule_lock_inputs(bigint)','d3932c287ff2fbcc6b58b86fbde81824','void',false,'v',false,false),
    ('private.tm_tournament_finished_at(bigint)','0de76b1ce3264b844cb6c1769f09075b','timestamptz',false,'s',false,false),
    ('public.tm_refresh_standings(uuid)','ea5516942667917eae428c236f45e5e6','void',true,'v',false,false)
  ) s(signature,digest,result,definer,volatility,authenticated,service_role) loop
    if not exists (select from pg_proc p where p.oid=to_regprocedure(shape.signature)
      and p.prokind='f' and not p.proretset and p.prorettype=to_regtype(shape.result)
      and p.prosecdef=shape.definer and p.provolatile::text=shape.volatility
      and p.proconfig=array['search_path=""']
      and not has_function_privilege('anon',p.oid,'EXECUTE')
      and has_function_privilege('authenticated',p.oid,'EXECUTE')=shape.authenticated
      and has_function_privilege('service_role',p.oid,'EXECUTE')=shape.service_role
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=shape.digest) then
      raise exception 'Review the isolated Stage group tie predecessor %',shape.signature using errcode='55000';
    end if;
  end loop;
end;
$stage_group_ties$;

create function private.tm_staging_group_tie_scope(p_event bigint,p_organisation uuid,p_lock boolean)
returns void language plpgsql set search_path='' as $$
declare
  event public.calendar;
begin
  perform private.tm_require_staging_fixed_pair_event(p_organisation,p_event);
  if p_lock then
    perform 1 from private.staging_fixed_pair_forward_events e
      where e.event_id=p_event and e.organisation_id=p_organisation for share nowait;
    if not found then
      raise exception 'Choose the enrolled staging tournament and organiser' using errcode='42501';
    end if;
  end if;
  event:=private.tm_prepare_event(p_event,p_organisation,p_lock);
  if event.is_visible is distinct from true or event.is_league is true or event.is_weekly is true or event.is_quick_event is true
    or lower(coalesce(event.event_status,'')) in ('draft','pending','private')
    or coalesce(nullif(event.registration_access,''),'public')<>'public'
    or coalesce(nullif(event.sanction_status,''),'approved')<>'approved' then
      raise exception 'Choose an active public 4M tournament in the enrolled organisation' using errcode='42501';
  end if;
end;
$$;

create function private.tm_staging_group_ties_enrolled(p_draw uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select from public.draws d
    join private.staging_fixed_pair_forward_events e on e.event_id=d.event_id
    join public.calendar c on c.id=e.event_id and c.organisation_id=e.organisation_id
    where d.id=p_draw and d.draw_kind='main'
      and (d.format='group_only' or (d.format='group_knockout'
          and coalesce(d.scoring_rules->'qualification'->>'mode','fixed')='fixed'))
  )
$$;

revoke all on function private.tm_staging_group_tie_scope(bigint,uuid,boolean),
  private.tm_staging_group_ties_enrolled(uuid) from public,anon,authenticated,service_role;
