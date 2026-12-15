-- Move frozen Americano roster metadata out of public draw JSON while keeping
-- the reviewed Live draw, scheduling, points and notification contracts.
do $migration$
declare
  contract record;
  prior_state jsonb;
  projected_state jsonb;
  definition text;
  replacement text;
  draw_row_sql constant text := $expression$jsonb_set(to_jsonb(d),'{scoring_rules}',
    coalesce(private.draw_rules_with_saved_roster(d.id,d.scoring_rules),'null'::jsonb),false)$expression$;
  fingerprint_sql constant text := $check$
    select coalesce(jsonb_agg(jsonb_build_array(d.id,public.tm_source_fingerprint(d.event_id),
      public.tm_result_fingerprint(d.division_id)) order by d.id),'[]'::jsonb)
    from public.draws d where d.scoring_rules ? 'americano'
  $check$;
begin
  if to_regclass('private.americano_saved_rosters') is not null
    or not has_schema_privilege('authenticated','private','USAGE')
    or not has_schema_privilege('service_role','private','USAGE') then
    raise exception 'Americano roster privacy requires the reviewed Live private schema' using errcode='55000';
  end if;

  -- Do not replace newer staging/organiser contracts or an unknown reader.
  for contract in select * from (values
    ('public.tm_source_fingerprint(bigint)','965bef1eb794ef1b8b1944deb3daee21',true,'s'),
    ('public.tm_result_fingerprint(uuid)','6dcf3602db8336d9e87170991791f7ff',true,'s'),
    ('public.save_americano_draw(bigint,uuid,jsonb,text,timestamptz)','29b5a2ba760938bd1b2290c389ffcdda',false,'v'),
    ('public.tm_match_players(uuid)','bee913b0e907a8f2641b810d083c39bb',true,'s'),
    ('public.notification_match_recipients(uuid)','a329cdd2dbcce5859cc20762302af600',true,'s'),
    ('public.notification_match_state(uuid)','4ba80a1e01a014adc493a1f6ccfd245c',true,'s'),
    ('public.record_following_native_result(uuid,timestamptz)','7eb7d8eef7566fa682a7c6956e2c4974',true,'v'),
    ('public.following_tournament_changed()','a831b40e534817a27022d7ba187ece68',true,'v'),
    ('public.notify_draw_published()','0f91b680275f34f9b14f7da434dc014f',true,'v'),
    ('public.notify_followed_draw_published()','d49d0db1a75119a2f91948b31e93631b',true,'v')
  ) expected(signature,digest,security_definer,volatility) loop
    if not exists(select from pg_proc p where p.oid=to_regprocedure(contract.signature)
      and p.prokind='f' and p.provolatile::text=contract.volatility and p.proconfig=array['search_path=public']
      and p.prosecdef=contract.security_definer
      and (md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=contract.digest
        or (contract.signature='public.tm_result_fingerprint(uuid)'
          and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='8b654a79b98240d9f3896e3e744cc985'))) then
      raise exception 'Unexpected Americano privacy prerequisite: %',contract.signature using errcode='55000';
    end if;
  end loop;

  perform set_config('lock_timeout','3s',true);
  lock table public.draws in share row exclusive mode;
  -- The public backfill only touches scoring_rules. Guard the live draw triggers
  -- so it cannot change an updated_at fingerprint or replay publication effects.
  if (select array_agg(t.tgname::text order by t.tgname) from pg_trigger t
      where t.tgrelid='public.draws'::regclass and not t.tgisinternal and (t.tgtype & 16)<>0)
      is distinct from array['following_draw_changed','notify_draw_published','notify_followed_draw_published']
    or exists(select from pg_trigger t where t.tgrelid='public.draws'::regclass and t.tgname in
      ('following_draw_changed','notify_draw_published','notify_followed_draw_published')
      and (t.tgenabled<>'O' or t.tgtype<>21 or case t.tgname
        when 'following_draw_changed' then t.tgfoid<>'public.following_tournament_changed()'::regprocedure
          or t.tgattr::text is distinct from (select a.attnum::text from pg_attribute a
            where a.attrelid=t.tgrelid and a.attname='status' and not a.attisdropped)
        when 'notify_draw_published' then t.tgfoid<>'public.notify_draw_published()'::regprocedure or t.tgattr::text<>''
        else t.tgfoid<>'public.notify_followed_draw_published()'::regprocedure or t.tgattr::text<>''
      end)) then
    raise exception 'Unexpected Americano draw trigger contract' using errcode='55000';
  end if;

  execute fingerprint_sql into prior_state;
  create table private.americano_saved_rosters (
    draw_id uuid primary key references public.draws(id) on delete cascade deferrable initially deferred,
    source_players jsonb not null check (jsonb_typeof(source_players)='array'),
    display_players jsonb not null check (jsonb_typeof(display_players)='array')
  );
  alter table private.americano_saved_rosters enable row level security;
  revoke all on table private.americano_saved_rosters from public,anon,authenticated,service_role;

  create function private.americano_display_rotation(p_rotation jsonb) returns jsonb
  language plpgsql immutable strict set search_path='' as $function$
  declare roster jsonb:=p_rotation->'players';
  begin
    if roster is null then return p_rotation; end if;
    if jsonb_typeof(roster) is distinct from 'array' then
      raise exception 'Americano players must be an array' using errcode='22023';
    end if;
    if exists(select from jsonb_array_elements(roster) r(value)
      where jsonb_typeof(r.value->'id') is distinct from 'string'
        or r.value->>'id' !~ '^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}(:partner)?$'
        or jsonb_typeof(r.value->'name') is distinct from 'string') then
      raise exception 'An Americano roster has an unsupported player key or display name' using errcode='22023';
    end if;
    return jsonb_set(p_rotation,'{players}',coalesce((
      select jsonb_agg(jsonb_build_object('id',r.value->'id','name',r.value->'name') order by r.ordinal)
      from jsonb_array_elements(roster) with ordinality r(value,ordinal)
    ),'[]'::jsonb),false);
  end $function$;

  create function private.draw_rules_with_saved_roster(p_draw uuid,p_rules jsonb) returns jsonb
  language sql stable strict set search_path='' as $function$
    select coalesce((select jsonb_set(p_rules,'{americano,players}',r.source_players,false)
      from private.americano_saved_rosters r where r.draw_id=p_draw
        and r.display_players=p_rules#>'{americano,players}'),p_rules);
  $function$;

  create function private.keep_americano_roster_private() returns trigger
  language plpgsql security definer set search_path='' as $function$
  declare
    original jsonb:=new.scoring_rules->'americano';
    visible jsonb:=private.americano_display_rotation(original);
    previous jsonb;
    saved jsonb;
  begin
    if tg_op='UPDATE' and old.scoring_rules ? 'americano' and old.status is distinct from 'draft' then
      previous:=old.scoring_rules->'americano';
      if (visible->'players') is distinct from (private.americano_display_rotation(previous)->'players') then
        raise exception 'The saved roster of a published Americano draw cannot change' using errcode='22023';
      end if;
      if original is distinct from visible then
        select source_players into saved from private.americano_saved_rosters where draw_id=new.id;
        if coalesce(saved,previous->'players') is distinct from original->'players' then
          raise exception 'The saved roster of a published Americano draw cannot change' using errcode='22023';
        end if;
      end if;
    end if;

    if original is not distinct from visible then
      -- Existing scores and schedules write back the safe projection. Preserve
      -- the frozen source if the same entrants are being saved.
      if tg_op='UPDATE' then
        delete from private.americano_saved_rosters r where r.draw_id=new.id
          and r.display_players is distinct from visible->'players';
      end if;
      return new;
    end if;

    if tg_op='INSERT' then
      -- A conflicting insert must not replace private evidence for a saved draw.
      if exists(select from public.draws where id=new.id) then
        raise exception 'Update the saved Americano draw to change its roster' using errcode='23505';
      end if;
      insert into private.americano_saved_rosters(draw_id,source_players,display_players)
      values(new.id,original->'players',visible->'players');
    else
      insert into private.americano_saved_rosters(draw_id,source_players,display_players)
      values(new.id,original->'players',visible->'players')
      on conflict(draw_id) do update set source_players=excluded.source_players,display_players=excluded.display_players
        where (americano_saved_rosters.source_players,americano_saved_rosters.display_players)
          is distinct from (excluded.source_players,excluded.display_players);
    end if;
    new.scoring_rules:=jsonb_set(new.scoring_rules,'{americano}',visible,false);
    return new;
  end $function$;

  revoke all on function private.americano_display_rotation(jsonb),private.draw_rules_with_saved_roster(uuid,jsonb),
    private.keep_americano_roster_private() from public,anon,authenticated,service_role;
  -- This invoker writer needs only the pure display transformation.
  grant execute on function private.americano_display_rotation(jsonb) to authenticated,service_role;

  create trigger protect_americano_roster_update before update of scoring_rules on public.draws
    for each row when (old.scoring_rules ? 'americano' or new.scoring_rules ? 'americano')
    execute function private.keep_americano_roster_private();
  create trigger protect_americano_roster_insert before insert on public.draws
    for each row when (new.scoring_rules ? 'americano') execute function private.keep_americano_roster_private();

  update public.draws d set scoring_rules=d.scoring_rules
  where d.scoring_rules->'americano' is distinct from private.americano_display_rotation(d.scoring_rules->'americano');

  definition:=pg_get_functiondef('public.tm_source_fingerprint(bigint)'::regprocedure);
  replacement:=replace(definition,'to_jsonb(d) ORDER BY d.id) FROM public.draws d',
    draw_row_sql||' ORDER BY d.id) FROM public.draws d');
  if replacement=definition then raise exception 'Cannot preserve the installed schedule fingerprint' using errcode='55000'; end if;
  execute replacement;

  definition:=pg_get_functiondef('public.tm_result_fingerprint(uuid)'::regprocedure);
  replacement:=replace(definition,$result$d.scoring_rules->'americano'$result$,
    $result$private.draw_rules_with_saved_roster(d.id,d.scoring_rules)->'americano'$result$);
  if replacement=definition then raise exception 'Cannot preserve the installed points fingerprint' using errcode='55000'; end if;
  execute replacement;

  -- Accept both display-only and pre-migration clients editing existing scores,
  -- but continue comparing the rest of the published rotation and fixtures.
  definition:=pg_get_functiondef('public.save_americano_draw(bigint,uuid,jsonb,text,timestamptz)'::regprocedure);
  replacement:=replace(definition,$writer$p_state - 'fixtures'$writer$,
    $writer$private.americano_display_rotation(p_state) - 'fixtures'$writer$);
  if replacement=definition then raise exception 'Cannot preserve the installed Americano editor' using errcode='55000'; end if;
  execute replacement;

  execute fingerprint_sql into projected_state;
  if prior_state is distinct from projected_state then
    raise exception 'Existing Americano schedule or result fingerprints changed' using errcode='55000';
  end if;
end $migration$;
