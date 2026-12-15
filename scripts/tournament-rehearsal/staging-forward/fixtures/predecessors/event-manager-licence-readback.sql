-- Install only the existing Event Manager batch reader after Stage 02 in the
-- reviewed isolated staging transaction. Source: 20261015093222, lines 349–354.
do $rehearsal_licence_readback$
declare
  eligibility oid:=to_regprocedure('public.player_license_eligibility(bigint,bigint)');
  batch_reader oid:=to_regprocedure('public.event_license_status(bigint,bigint[])');
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging'
    or not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or not has_schema_privilege(current_user,'public','CREATE')
    or (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role'))<>3 then
    raise exception 'Confirm the isolated staging operator before installing the event licence reader' using errcode='55000';
  end if;

  if not exists (select from pg_proc p where p.oid=eligibility and p.prokind='f'
      and p.prorettype='jsonb'::regtype and not p.proretset and p.prosecdef and p.provolatile='s'
      and p.proconfig=array['search_path=""'] and p.proargnames=array['p_player_id','p_event_id']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='75118c704ba70bdaac6339f571daf997')
    or exists (select from pg_roles r where r.rolname in ('anon','authenticated','service_role')
        and not has_function_privilege(r.oid,eligibility,'EXECUTE')) then
    raise exception 'Install or review the Stage 02 event-year licence eligibility contract first' using errcode='55000';
  end if;

  if batch_reader is null then
    create function public.event_license_status(p_event_id bigint,p_player_ids bigint[])
    returns table(player_id bigint,eligibility jsonb)
    language sql stable security definer set search_path='' as $body$
      select id,public.player_license_eligibility(id,p_event_id)
      from (select distinct unnest(p_player_ids) as id limit 1000)s
    $body$;

    revoke all on function public.event_license_status(bigint,bigint[]) from public,anon,authenticated,service_role;
    grant execute on function public.event_license_status(bigint,bigint[]) to anon,authenticated,service_role;
    notify pgrst,'reload schema';
    batch_reader:='public.event_license_status(bigint,bigint[])'::regprocedure;
  end if;

  if not exists (select from pg_proc p join pg_language l on l.oid=p.prolang join pg_roles function_owner on function_owner.oid=p.proowner
    where p.oid=batch_reader and p.prokind='f' and l.lanname='sql' and (function_owner.rolsuper or function_owner.rolbypassrls)
      and p.prorettype='record'::regtype and p.proretset and p.prosecdef and p.provolatile='s' and not p.proisstrict
      and p.pronargdefaults=0 and p.proparallel='u' and p.proconfig=array['search_path=""']
      and p.proargnames=array['p_event_id','p_player_ids','player_id','eligibility']
      and p.proargmodes=array['i','i','t','t']::"char"[]
      and p.proallargtypes=array['bigint'::regtype,'bigint[]'::regtype,'bigint'::regtype,'jsonb'::regtype]::oid[]
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='d0a02c77a0d6a80f6e4a156f7917a880'
      and (select count(*)=3 and count(distinct a.grantee)=3
          and bool_and((r.rolname in ('anon','authenticated','service_role')) is true
            and a.privilege_type='EXECUTE' and not a.is_grantable)
        from aclexplode(p.proacl) a left join pg_roles r on r.oid=a.grantee
        where a.grantee<>p.proowner) is true) then
    raise exception 'The event licence reader differs from the reviewed definition or grants' using errcode='55000';
  end if;
end;
$rehearsal_licence_readback$;
