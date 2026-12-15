-- Qualification materialises existing court reservations without publishing a
-- private draft. Keep an already published timetable current for booking edits.
do $keep_published_group_timetable$
declare
    writer regprocedure:=to_regprocedure(
        'private.tm_host_group_write(public.draws,public.tournament_schedules,jsonb,uuid[],jsonb)');
    prior_definition text;
    prior_digest text;
    original constant text:=$old$fixtures=new_fixtures,revision=s.revision+1,source_fingerprint=rebased_source,$old$;
    revised constant text:=$new$fixtures=new_fixtures,revision=s.revision+1,
            published_revision=case when s.status='published' and s.published_revision=s.revision
                then s.revision+1 else s.published_revision end,
            source_fingerprint=rebased_source,$new$;
begin
    select pg_get_functiondef(p.oid),md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))
        into prior_definition,prior_digest from pg_proc p where p.oid=writer;
    if prior_digest is distinct from 'f3267e8be3716f39020535a21417d6cf'
        or length(prior_definition)-length(replace(prior_definition,original,''))<>length(original) then
        raise exception 'The group qualification timetable writer differs from the reviewed definition'
            using errcode='55000';
    end if;
    execute replace(prior_definition,original,revised);
end;
$keep_published_group_timetable$;
