-- Match checkout's explicit per-division licence switch during Tournament
-- Manager preparation. A missing policy retains the existing review behavior.
do $migration$
declare
    target record;
    original text;
    body text;
    adjusted text;
    statement text;
begin
    execute $helper$
create function private.tm_division_licence_optional(p_division uuid)
returns boolean language sql stable set search_path='' as $$
    select exists(select from public.tournament_divisions v
        where v.id=p_division and v.license_required is false);
$$;
$helper$;
    revoke all on function private.tm_division_licence_optional(uuid) from public,anon,authenticated,service_role;

    -- Preserve the installed host and platform authorization, payment rules,
    -- edition-specific licence checks, exception logic, and routine ACLs.
    for target in select * from (values
        ('private.tm_fixed_draw_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
         'if nullif(btrim(participant),'''') is not null and not exists (',
         'if not private.tm_division_licence_optional(p_division) and nullif(btrim(participant),'''') is not null and not exists ('),
        ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
         'IF NULLIF(trim(participant),'''') IS NOT NULL AND NOT EXISTS(',
         'IF NOT private.tm_division_licence_optional(p_division) AND NULLIF(trim(participant),'''') IS NOT NULL AND NOT EXISTS(')
    ) a(routine,previous_check,new_check) loop
        original:=pg_get_functiondef(target.routine);
        if cardinality(string_to_array(original,target.previous_check))<>2 then
            raise exception 'The installed Tournament Manager licence check changed in %',target.routine;
        end if;
        execute replace(original,target.previous_check,target.new_check);
    end loop;

    -- Explicitly optional divisions have a different review fingerprint.
    -- A later rule change must invalidate a private review before draw
    -- generation or publication. The required branch keeps its existing hash.
    for target in select * from (values
        ('public.tm_player_fingerprint(uuid)'::regprocedure,
         $optional$md5('tournament-licence-optional:' || coalesce((
            select jsonb_agg(to_jsonb(r) order by r.id)::text
            from public.event_registrations r where r.division_id=p_division
         ),'[]'))$optional$),
        ('private.tm_fixed_draw_licences(bigint,uuid)'::regprocedure,
         $optional$md5('tournament-licence-optional')$optional$)
    ) a(routine,optional_fingerprint) loop
        select p.prosrc into strict body from pg_proc p where p.oid=target.routine;
        original:=pg_get_functiondef(target.routine);
        statement:=regexp_replace(body,'^[[:space:]]+|[[:space:]]+$','','g');
        if cardinality(string_to_array(original,body))<>2 or statement !~* '^(with|select)[[:space:]]' then
            raise exception 'The installed preparation fingerprint changed in %',target.routine;
        end if;
        adjusted:=E'\n    select case when private.tm_division_licence_optional(p_division) then '
            ||target.optional_fingerprint||E'\n    else ('
            ||regexp_replace(statement,';$','')||E') end;\n';
        execute replace(original,body,adjusted);
    end loop;
end;
$migration$;
notify pgrst,'reload schema';
