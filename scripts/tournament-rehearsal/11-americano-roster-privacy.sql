-- Isolated follow-up to 10-public-tournament-readback.sql. This moves frozen
-- player roster metadata out of the directly readable draw JSON. Pairing keys
-- stay unchanged for older score, court and notification consumers.
do $americano_roster_release$
declare
  contract record;
  proc_id oid;
  definition text;
  draw_row_expression constant text := $expr$jsonb_set(to_jsonb(d),'{scoring_rules}',
      coalesce(private.draw_rules_with_saved_roster(d.id,d.scoring_rules),'null'::jsonb),false)$expr$;
  stored_legacy_writer oid := to_regprocedure('public.save_americano_draw(bigint,uuid,jsonb,text,timestamptz)');
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging' then
    raise exception 'Americano roster privacy requires an explicit isolated staging target' using errcode='55000';
  end if;
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role'))<>3
    or not exists(select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or not has_schema_privilege(current_user,'private','CREATE')
    or to_regprocedure('public.native_draw_manager_entries(bigint,uuid)') is null
    or to_regclass('private.americano_saved_rosters') is not null then
    raise exception 'Americano roster privacy requires the reviewed staging readback and database operator' using errcode='55000';
  end if;

  -- Replace only the reviewed fingerprint/readback definitions, preserving their
  -- existing ACL, signature and OID. Never overwrite a league-aware reader.
  for contract in select * from (values
    ('public.tm_source_fingerprint(bigint)','965bef1eb794ef1b8b1944deb3daee21'),
    ('public.tm_result_fingerprint(uuid)','2c26abfb6f2b897f7f9caae77e0672d5'),
    ('private.tm_host_draw_token(uuid)','89cc801389b9581d106c12acf840d367'),
    ('public.get_public_player_upcoming_fixtures(bigint)','691db2292add7b9549f820420dea3bef')
  ) v(signature,digest) loop
    if not exists(select from pg_proc p where p.oid=to_regprocedure(contract.signature)
      and p.prokind='f' and p.provolatile='s' and p.proconfig=array['search_path=""']
      and p.prosecdef=(contract.signature not like 'private.%')
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=contract.digest) then
      raise exception 'Unexpected Americano roster prerequisite: %',contract.signature using errcode='55000';
    end if;
  end loop;
  if stored_legacy_writer is not null and (not has_schema_privilege('authenticated','private','USAGE')
    or not exists(select from pg_proc p where p.oid=stored_legacy_writer and p.prorettype='jsonb'::regtype
      and not p.prosecdef and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='29b5a2ba760938bd1b2290c389ffcdda')) then
    raise exception 'The installed legacy Americano writer is outside the reviewed source' using errcode='55000';
  end if;

  perform set_config('lock_timeout','3s',true);
  lock table public.draws in share row exclusive mode;

  create table private.americano_saved_rosters (
    draw_id uuid primary key references public.draws(id) on delete cascade deferrable initially deferred,
    source_players jsonb not null check (jsonb_typeof(source_players)='array'),
    display_players jsonb not null check (jsonb_typeof(display_players)='array')
  );
  alter table private.americano_saved_rosters enable row level security;
  revoke all on private.americano_saved_rosters from public,anon,authenticated,service_role;

  create function private.americano_display_rotation(p_rotation jsonb) returns jsonb
  language plpgsql immutable strict set search_path='' as $$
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
  end $$;

  create function private.draw_rules_with_saved_roster(p_draw uuid,p_rules jsonb) returns jsonb
  language sql stable strict set search_path='' as $$
    select coalesce((select jsonb_set(p_rules,'{americano,players}',r.source_players,false)
      from private.americano_saved_rosters r where r.draw_id=p_draw
        and r.display_players=p_rules#>'{americano,players}'),p_rules);
  $$;

  create function private.keep_americano_roster_private() returns trigger
  language plpgsql security definer set search_path='' as $$
  declare
    original jsonb:=new.scoring_rules->'americano';
    visible jsonb:=private.americano_display_rotation(original);
    saved jsonb;
  begin
    if original is not distinct from visible then
      -- Timetable and score writes use the already-projected roster. Keep its
      -- exact original evidence, but discard it if a draft changes entrants.
      if tg_op='UPDATE' then
        delete from private.americano_saved_rosters r where r.draw_id=new.id
          and r.display_players is distinct from visible->'players';
      end if;
      return new;
    end if;

    if tg_op='INSERT' then
      -- A raw INSERT must be a new draw. Do not let a conflicting INSERT
      -- replace private evidence or emit the original roster into Realtime.
      if exists(select from public.draws where id=new.id) then
        raise exception 'Update the saved Americano draw to change its roster' using errcode='23505';
      end if;
      insert into private.americano_saved_rosters(draw_id,source_players,display_players)
      values(new.id,original->'players',visible->'players');
    else
      select source_players into saved from private.americano_saved_rosters where draw_id=new.id;
      if old.status is distinct from 'draft' and saved is not null and saved is distinct from original->'players' then
        raise exception 'The saved roster of a published Americano draw cannot change' using errcode='22023';
      end if;
      insert into private.americano_saved_rosters(draw_id,source_players,display_players)
      values(new.id,original->'players',visible->'players')
      on conflict(draw_id) do update set source_players=excluded.source_players,display_players=excluded.display_players
        where (americano_saved_rosters.source_players,americano_saved_rosters.display_players)
          is distinct from (excluded.source_players,excluded.display_players);
    end if;
    new.scoring_rules:=jsonb_set(new.scoring_rules,'{americano}',visible,false);
    return new;
  end $$;

  revoke all on function private.americano_display_rotation(jsonb),private.draw_rules_with_saved_roster(uuid,jsonb),
    private.keep_americano_roster_private() from public,anon,authenticated,service_role;

  create trigger protect_americano_roster_update before update of scoring_rules on public.draws
    for each row when (old.scoring_rules ? 'americano' or new.scoring_rules ? 'americano')
    execute function private.keep_americano_roster_private();
  create trigger protect_americano_roster_insert before insert on public.draws
    for each row when (new.scoring_rules ? 'americano') execute function private.keep_americano_roster_private();

  -- Exercise the same partitioning used on every write. Existing malformed
  -- rosters require review: failure rolls back the whole change.
  update public.draws d set scoring_rules=d.scoring_rules
  where d.scoring_rules->'americano' is distinct from private.americano_display_rotation(d.scoring_rules->'americano');

  proc_id:='public.tm_source_fingerprint(bigint)'::regprocedure;
  definition:=replace(pg_get_functiondef(proc_id),
    'to_jsonb(d) ORDER BY d.id) FROM public.draws d',draw_row_expression||' ORDER BY d.id) FROM public.draws d');
  execute definition;
  proc_id:='private.tm_host_draw_token(uuid)'::regprocedure;
  -- This internal helper needs the private roster even when its caller is an
  -- invoker routine. Its existing execute grants exclude all API client roles.
  execute replace(replace(pg_get_functiondef(proc_id),'to_jsonb(d),',draw_row_expression||','),
    E'LANGUAGE sql\n STABLE',E'LANGUAGE sql\n STABLE SECURITY DEFINER');
  execute replace(pg_get_functiondef('public.tm_result_fingerprint(uuid)'::regprocedure),
    $rotation$d.scoring_rules->'americano'$rotation$,
    $rotation$private.draw_rules_with_saved_roster(d.id,d.scoring_rules)->'americano'$rotation$);
  execute replace(pg_get_functiondef('public.get_public_player_upcoming_fixtures(bigint)'::regprocedure),
    $rotation$d.scoring_rules->'americano' rotation$rotation$,
    $rotation$private.draw_rules_with_saved_roster(d.id,d.scoring_rules)->'americano' rotation$rotation$);

  if stored_legacy_writer is not null then
    -- The old editor can round-trip either the previous frozen roster or the
    -- projected roster. Pairings, score checks and caller authority stay intact.
    grant execute on function private.americano_display_rotation(jsonb) to authenticated;
    definition:=replace(pg_get_functiondef(stored_legacy_writer),$writer$p_state - 'fixtures'$writer$,
      $writer$private.americano_display_rotation(p_state) - 'fixtures'$writer$);
    execute replace(definition,'RETURN to_jsonb(result);',
      $writer$RETURN jsonb_set(to_jsonb(result),'{scoring_rules,americano}',private.americano_display_rotation(result.scoring_rules->'americano'),false);$writer$);
  end if;
end;
$americano_roster_release$;
