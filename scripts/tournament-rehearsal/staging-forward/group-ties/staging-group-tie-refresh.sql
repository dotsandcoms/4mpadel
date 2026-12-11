-- Stage 07 scoring, Stage 08 qualification and the legacy projection share
-- this refreshed view. Keep the exact old body and ACL past the opt-in branch.
do $stage_standings_hook$
declare
  refresher constant regprocedure:='public.tm_refresh_standings(uuid)'::regprocedure;
  anchor constant text:=$copy$  begin
      if exists ($copy$;
  entry_point constant text:=$copy$  begin
      if private.tm_staging_group_ties_enrolled(p_draw) then
          perform private.tm_staging_score_refresh_standings(p_draw);
          return;
      end if;
      if exists ($copy$;
  definition text;
  prior_owner oid;
  prior_acl aclitem[];
  prior_config text[];
begin
  select pg_get_functiondef(p.oid),p.proowner,p.proacl,p.proconfig
    into definition,prior_owner,prior_acl,prior_config from pg_proc p where p.oid=refresher;
  if length(definition)-length(replace(definition,anchor,''))<>length(anchor) then
    raise exception 'The isolated Stage standings refresh anchor changed' using errcode='55000';
  end if;
  execute replace(definition,anchor,entry_point);
  if not exists(select from pg_proc p where p.oid=refresher and p.proowner=prior_owner
    and p.proacl is not distinct from prior_acl and p.proconfig is not distinct from prior_config and p.prosecdef) then
    raise exception 'The Stage standings refresh access contract changed' using errcode='55000';
  end if;
end;
$stage_standings_hook$;

revoke all on function private.tm_staging_score_refresh_standings(uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
