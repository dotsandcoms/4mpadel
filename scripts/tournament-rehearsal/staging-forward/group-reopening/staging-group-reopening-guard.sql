-- Reuse the isolated group authority and the reviewed Stage 08 fixture remapper.
do $stage_group_reopening$
declare
    requirement record;
begin
    if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging' then
        raise exception 'Use the verified isolated Staging tournament' using errcode='55000';
    end if;
    for requirement in select * from (values
        ('private.tm_staging_group_tie_scope(bigint,uuid,boolean)','d0accb10e79d536df9abc97d4983e299'),
        ('private.tm_fixed_schedule_lock_event(bigint)','5ebf73574a103f6d4a33dd0af240faf4'),
        ('private.tm_fixed_schedule_lock_inputs(bigint)','d3932c287ff2fbcc6b58b86fbde81824'),
        ('private.tm_tournament_finished_at(bigint)','0de76b1ce3264b844cb6c1769f09075b'),
        ('private.tm_fixed_schedule_future_groups(uuid,jsonb,integer,integer)','d09f9742f628866e653d2c673c09a6ab'),
        ('private.tm_remap_qualification_fixtures(jsonb,jsonb)','d3e90da9dc2a5c27ea631ac2606bb8f8'),
        ('public.tm_source_fingerprint(bigint)','965bef1eb794ef1b8b1944deb3daee21')
    ) r(signature,digest) loop
        if not exists (select from pg_proc p where p.oid=to_regprocedure(requirement.signature)
            and p.proconfig=array['search_path=""']
            and not has_function_privilege('anon',p.oid,'EXECUTE')
            and not has_function_privilege('authenticated',p.oid,'EXECUTE')
            and not has_function_privilege('service_role',p.oid,'EXECUTE')
            and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=requirement.digest) then
            raise exception 'Review the isolated Stage group reopening predecessor %',requirement.signature using errcode='55000';
        end if;
    end loop;
end;
$stage_group_reopening$;
