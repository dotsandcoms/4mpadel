-- Controlled staging release after reviewed results and group qualification.
-- Set fourm.rehearsal_target to 'isolated-staging' in the release transaction.
do $native_ranking_release$
declare
  mismatch text;
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging' then
    raise exception 'Native seeding and awards require an explicit isolated staging target' using errcode='55000';
  end if;
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role'))<>3
    or not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('auth') is null or to_regnamespace('private') is null
    or not has_schema_privilege(current_user,'public','CREATE')
    or not has_schema_privilege(current_user,'private','CREATE') then
    raise exception 'Native seeding and awards require the reviewed Supabase roles and database operator' using errcode='55000';
  end if;

  -- Keep the existing points rules, awards, and official edition cache.
  with required as (
    select relation,field,data_type
    from (values
      ('private.sapa_main_ranking_editions','text',array['category']),
      ('private.sapa_main_ranking_editions','date',array['edition']),
      ('private.sapa_main_ranking_editions','jsonb',array['ranking_rows']),
      ('public.players_public','bigint',array['id']),
      ('public.players_public','text',array['account_type','name']),
      ('public.players_public','boolean',array['approved']),
      ('public.players','bigint',array['id']),
      ('public.players','text',array['account_type','email','rankedin_id']),
      ('public.players','boolean',array['approved']),
      ('public.calendar','bigint',array['id']),
      ('public.calendar','text',array['event_name','event_status','sapa_status','registration_access','sanction_status']),
      ('public.calendar','date',array['start_date','end_date']),
      ('public.calendar','timestamptz',array['cancelled_at']),
      ('public.calendar','boolean',array['is_manual','is_visible','is_league','is_quick_event','is_weekly']),
      ('public.tournament_divisions','uuid',array['id','ranking_tier_id']),
      ('public.tournament_divisions','bigint',array['event_id']),
      ('public.tournament_divisions','smallint',array['ranking_category']),
      ('public.tournament_divisions','text',array['format','gender']),
      ('public.tournament_divisions','boolean',array['is_active']),
      ('public.tournament_divisions','timestamptz',array['cancelled_at']),
      ('public.event_registrations','timestamptz',array['created_at']),
      ('public.draw_entries','numeric',array['seeding_value']),
      ('public.ranking_tiers','uuid',array['id']),
      ('public.ranking_tiers','text',array['code','name']),
      ('public.ranking_tiers','boolean',array['is_active']),
      ('public.ranking_points_table','uuid',array['id','tier_id']),
      ('public.ranking_points_table','smallint',array['category']),
      ('public.ranking_points_table','text',array['round_code','round_label']),
      ('public.ranking_points_table','integer',array['points']),
      ('public.player_ranking_points','uuid',array['id','division_id','points_table_id','reversal_of']),
      ('public.player_ranking_points','bigint',array['event_id','player_id']),
      ('public.player_ranking_points','text',array['round_code']),
      ('public.player_ranking_points','integer',array['points']),
      ('public.player_ranking_points','date',array['event_date','date_awarded']),
      ('public.player_ranking_points','jsonb',array['config_snapshot'])
    ) v(relation,data_type,fields) cross join lateral unnest(v.fields) columns(field)
  )
  select string_agg(r.relation||'.'||r.field,', ' order by r.relation,r.field) into mismatch
  from required r left join pg_attribute a on a.attrelid=to_regclass(r.relation)
    and a.attname=r.field and a.attnum>0 and not a.attisdropped
  where a.atttypid is distinct from to_regtype(r.data_type);
  if mismatch is not null then
    raise exception 'Missing or incompatible native ranking columns: %',mismatch using errcode='55000';
  end if;

  if exists (
    select from (values ('private.sapa_main_ranking_editions'),('public.ranking_tiers'),
      ('public.ranking_points_table'),('public.player_ranking_points')) v(relation)
    left join pg_class c on c.oid=to_regclass(v.relation)
    where c.relkind is distinct from 'r' or c.relrowsecurity is distinct from true
  ) or exists (
    select from (values ('anon'),('authenticated'),('service_role')) r(role_name)
    where has_table_privilege(r.role_name,'private.sapa_main_ranking_editions','SELECT,INSERT,UPDATE,DELETE')
  ) or not exists (
    select from pg_class c where c.oid=to_regclass('public.players_public') and c.relkind='v'
  ) then
    raise exception 'Native ranking requires the reviewed private cache, player view and existing ledger protections'
      using errcode='55000';
  end if;

  if not exists (
    select from pg_constraint c
    where c.conrelid='public.player_ranking_points'::regclass and c.contype='u' and not c.condeferrable
      and cardinality(c.conkey)=3 and c.conkey @> array(
        select a.attnum from pg_attribute a where a.attrelid=c.conrelid and a.attname in ('event_id','division_id','player_id')
      )
  ) or not exists (
    select from pg_constraint c
    join pg_attribute a on a.attrelid=c.conrelid and a.attname='reversal_of'
    join pg_attribute b on b.attrelid=c.confrelid and b.attname='id'
    where c.conrelid='public.player_ranking_points'::regclass and c.contype='f'
      and c.confrelid=c.conrelid and c.convalidated and c.conkey=array[a.attnum] and c.confkey=array[b.attnum]
  ) then
    raise exception 'Native ranking requires the exact award deduplication and reversal constraints' using errcode='55000';
  end if;

  if exists (
    select from (values
      ('public.tm_result_fingerprint(uuid)','2c26abfb6f2b897f7f9caae77e0672d5'),
      ('private.tm_review_save_draw(bigint,uuid,integer,jsonb,uuid)','d9a416139c1567612cea379a58f96259'),
      ('private.tm_validate_group_qualification_config(jsonb)','821962788f80d8d576de95bd96bf4a45')
    ) v(signature,body_hash) left join pg_proc p on p.oid=to_regprocedure(v.signature)
    where md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) is distinct from v.body_hash
      or p.proconfig is distinct from array['search_path=""']
  ) or to_regprocedure('private.permission_actor_active()') is null
    or to_regprocedure('public.tm_finalise_reviewed_division(bigint,uuid,text)') is null
    or to_regprocedure('public.tm_host_group_qualification(uuid,bigint,text,jsonb)') is null then
    raise exception 'Native ranking requires the exact reviewed draw, results and qualification predecessors' using errcode='55000';
  end if;

  if to_regclass('private.native_sapa_main_ranking_editions') is not null
    or to_regclass('private.native_sapa_main_ranking_rows') is not null
    or to_regclass('private.native_ranking_breakdown_publications') is not null
    or to_regclass('private.native_ranking_breakdown_rows') is not null
    or to_regprocedure('public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb)') is not null
    or to_regprocedure('public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)') is not null then
    raise exception 'The native ranking release overlaps installed objects' using errcode='55000';
  end if;

  -- Native SAPA and circuit edition storage from 20261203072346 and 20261203082646.

  create function private.native_circuit_ranking_categories()
  returns text[] language sql immutable set search_path='' as $$
    select array['broll-men','broll-women','grand-tour-men-35','grand-tour-men-40','grand-tour-men-45',
      'grand-tour-men-50','grand-tour-men-55']::text[]
  $$;

  create function private.native_ranking_categories()
  returns text[] language sql immutable set search_path='' as $$
    select array['men','women']::text[]||private.native_circuit_ranking_categories()
  $$;

  create table private.native_sapa_main_ranking_editions (
    category text not null check (category=any(private.native_ranking_categories())),
    revision integer not null check (revision>0),
    edition date not null check (edition between date '0001-01-01' and date '9999-12-31'),
    reference text not null check (char_length(reference) between 1 and 200),
    source_count integer not null check (source_count between 1 and 10000),
    published_at timestamptz not null default clock_timestamp(),
    publisher_id uuid not null,
    payload_key text not null,
    review_key text not null,
    primary key (category,revision),
    unique (category,review_key)
  );

  create table private.native_sapa_main_ranking_rows (
    category text not null,
    revision integer not null,
    position integer not null check (position between 1 and 10000),
    player_id bigint not null check (player_id>0),
    reviewed_name text not null,
    ranking_rank integer not null check (ranking_rank>0),
    points numeric not null check (points between 0 and '1.7976931348623157e308'::numeric),
    ranking_change integer,
    primary key (category,revision,position),
    unique (category,revision,player_id),
    foreign key (category,revision) references private.native_sapa_main_ranking_editions(category,revision)
  );

  -- RPC-only storage. Even the provider sync role has no direct access.
  alter table private.native_sapa_main_ranking_editions enable row level security;
  alter table private.native_sapa_main_ranking_rows enable row level security;
  revoke all on table private.native_sapa_main_ranking_editions,private.native_sapa_main_ranking_rows
    from public,anon,authenticated,service_role;

  create view private.native_sapa_main_public_players as
  select p.id,btrim(p.name) as name from public.players_public p
  where p.approved is true and p.account_type='player' and p.name ~ '[^[:space:]]';
  revoke all on table private.native_sapa_main_public_players from public,anon,authenticated,service_role;

  create function private.require_native_sapa_main_admin()
  returns uuid language plpgsql stable set search_path='' as $$
  declare actor uuid:=auth.uid();
  begin
    if actor is null or private.permission_actor_active() is distinct from true
      or public.is_super_admin(auth.email()) is distinct from true then
      raise exception 'A current platform administrator session is required.' using errcode='42501';
    end if;
    return actor;
  end $$;

  create function private.native_sapa_main_ranking_receipt(p_edition private.native_sapa_main_ranking_editions)
  returns jsonb language sql stable strict set search_path='' as $$
    select jsonb_build_object('category',p_edition.category,'edition',to_char(p_edition.edition,'YYYY-MM-DD'),
      'revision',p_edition.revision,'reference',p_edition.reference,'sourceCount',p_edition.source_count,
      'publishedAt',to_char(p_edition.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
  $$;

  create function private.native_sapa_main_ranking_payload_key(
    p_category text,p_edition date,p_reference text,p_rows jsonb
  ) returns text language plpgsql stable set search_path='' as $$
  declare local_today date:=(current_timestamp at time zone 'Africa/Johannesburg')::date;
  begin
    if p_category is null or not (p_category=any(private.native_ranking_categories())) or p_edition is null
      or p_edition not between date '0001-01-01' and local_today or char_length(p_reference) is null
      or char_length(p_reference) not between 1 and 200 or p_reference !~ '[^[:space:]]'
      or p_reference ~ '[[:cntrl:]]' or jsonb_typeof(p_rows) is distinct from 'array' then
      raise exception 'Choose a category, edition date and official ranking reference, and provide the full ranking.'
        using errcode='22023';
    end if;
    if jsonb_array_length(p_rows) not between 1 and 10000 then
      raise exception 'Provide between 1 and 10,000 ranking rows.' using errcode='22023';
    end if;
    return encode(sha256(convert_to(jsonb_build_array(p_category,p_edition,p_reference,p_rows)::text,'UTF8')),'hex');
  end $$;

  create function private.native_sapa_main_ranking_review(
    p_category text,p_edition date,p_reference text,p_rows jsonb,p_payload_key text,p_actor uuid
  ) returns jsonb language plpgsql stable set search_path='' as $$
  declare
    latest_edition date;
    base_revision integer;
    imported_edition date;
    reviewed_rows jsonb;
    valid boolean;
    review_key text;
  begin
    select e.edition,e.revision into latest_edition,base_revision
      from private.native_sapa_main_ranking_editions e where e.category=p_category order by e.revision desc limit 1;
    if base_revision is null and p_category in ('men','women') then
      select e.edition into imported_edition from private.sapa_main_ranking_editions e where e.category=p_category;
    end if;
    if greatest(latest_edition,imported_edition)>p_edition then
      raise exception 'A newer ranking edition is already published for this category.' using errcode='40001';
    end if;

    with supplied as (
      select r.position,r.value,
        case when jsonb_typeof(r.value->'playerId')='string' and r.value->>'playerId' ~ '^[1-9][0-9]{0,18}$'
          and (char_length(r.value->>'playerId')<19 or r.value->>'playerId'<='9223372036854775807')
          then (r.value->>'playerId')::bigint end player_id,
        case when jsonb_typeof(r.value->'rank')='number' then (r.value->>'rank')::numeric end raw_rank,
        case when jsonb_typeof(r.value->'points')='number' then (r.value->>'points')::numeric end points
      from jsonb_array_elements(p_rows) with ordinality r(value,position)
    ), ranked as (
      select s.*,case when s.raw_rank between 1 and 2147483647 and trunc(s.raw_rank)=s.raw_rank
        then s.raw_rank::integer end ranking_rank from supplied s
    ), ordered as (
      select r.*,lag(r.ranking_rank) over (order by r.position) previous_rank from ranked r
    )
    select bool_and(coalesce(
        case when jsonb_typeof(o.value)='object' then o.value-array['playerId','rank','points']='{}'::jsonb else false end
        and p.id is not null and o.ranking_rank is not null and
        (case when o.position=1 then o.ranking_rank=1 else o.ranking_rank>=o.previous_rank end)
        and o.points between 0 and '1.7976931348623157e308'::numeric,false))
        and count(distinct o.player_id)=jsonb_array_length(p_rows),
      jsonb_agg(jsonb_build_object('playerId',o.player_id::text,'name',p.name,'rank',o.ranking_rank,
        'points',o.points,'change',prior.ranking_rank-o.ranking_rank) order by o.position)
    into valid,reviewed_rows from ordered o
    left join private.native_sapa_main_public_players p on p.id=o.player_id
    left join private.native_sapa_main_ranking_rows prior on prior.category=p_category
      and prior.revision=base_revision and prior.player_id=o.player_id;

    if valid is distinct from true then
      raise exception 'Use unique public 4M player IDs and valid rank and points in standings order.' using errcode='22023';
    end if;

    review_key:=encode(sha256(convert_to(jsonb_build_array(p_actor,coalesce(base_revision,0),p_payload_key,reviewed_rows)::text,'UTF8')),'hex');
    return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
      'revision',coalesce(base_revision,0),'reference',p_reference,'sourceCount',jsonb_array_length(p_rows),
      'reviewKey',review_key,'rows',reviewed_rows);
  end $$;

  create function public.get_admin_native_sapa_main_status()
  returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare result jsonb;
  begin
    perform private.require_native_sapa_main_admin();
    with latest as (
      select distinct on (e.category) e.category,private.native_sapa_main_ranking_receipt(e) receipt
      from private.native_sapa_main_ranking_editions e order by e.category,e.revision desc
    )
    select jsonb_object_agg(c.category,e.receipt) into result
    from unnest(private.native_ranking_categories()) c(category) left join latest e using(category);
    return result;
  end $$;

  create function public.review_native_sapa_main_ranking_edition(p_category text,p_edition date,p_reference text,p_rows jsonb)
  returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare actor uuid:=private.require_native_sapa_main_admin(); reference text:=btrim(p_reference);
  begin
    return private.native_sapa_main_ranking_review(p_category,p_edition,reference,p_rows,
      private.native_sapa_main_ranking_payload_key(p_category,p_edition,reference,p_rows),actor);
  end $$;

  create function public.publish_native_sapa_main_ranking_edition(
    p_category text,p_edition date,p_reference text,p_rows jsonb,p_review_key text
  ) returns jsonb language plpgsql volatile security definer set search_path='' as $$
  declare
    actor uuid:=private.require_native_sapa_main_admin();
    reference text:=btrim(p_reference);
    payload_key text;
    review jsonb;
    latest private.native_sapa_main_ranking_editions;
    published private.native_sapa_main_ranking_editions;
  begin
    if p_review_key is null or p_review_key !~ '^[a-f0-9]{64}$' then
      raise exception 'Review the ranking edition before publishing it.' using errcode='22023';
    end if;
    payload_key:=private.native_sapa_main_ranking_payload_key(p_category,p_edition,reference,p_rows);
    perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0));
    select * into latest from private.native_sapa_main_ranking_editions e
      where e.category=p_category order by e.revision desc limit 1;

    -- A lost response can be retried against the exact current receipt.
    if latest.review_key=p_review_key and latest.payload_key=payload_key and latest.publisher_id=actor then
      return private.native_sapa_main_ranking_receipt(latest);
    end if;
    if latest.revision is null and p_category in ('men','women') then
      -- On first publication, compare against the newest imported edition while
      -- holding off a competing importer write through this transaction.
      lock table private.sapa_main_ranking_editions in share mode;
    end if;
    review:=private.native_sapa_main_ranking_review(p_category,p_edition,reference,p_rows,payload_key,actor);
    if review->>'reviewKey' is distinct from p_review_key then
      raise exception 'The edition changed after review. Review it again before publishing.' using errcode='40001';
    end if;
    if latest.payload_key=payload_key then
      return private.native_sapa_main_ranking_receipt(latest);
    end if;

    insert into private.native_sapa_main_ranking_editions(category,revision,edition,reference,source_count,publisher_id,payload_key,review_key)
    values(p_category,coalesce(latest.revision,0)+1,p_edition,reference,(review->>'sourceCount')::integer,actor,payload_key,p_review_key)
    returning * into published;
    insert into private.native_sapa_main_ranking_rows(category,revision,position,player_id,reviewed_name,ranking_rank,points,ranking_change)
    select p_category,published.revision,r.position,(r.value->>'playerId')::bigint,r.value->>'name',
      (r.value->>'rank')::integer,(r.value->>'points')::numeric,(r.value->>'change')::integer
    from jsonb_array_elements(review->'rows') with ordinality r(value,position);
    return private.native_sapa_main_ranking_receipt(published);
  end $$;

  create function public.get_public_native_sapa_main_ranking_edition(p_category text,p_take integer)
  returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare result jsonb;
  begin
    if p_category is null or not (p_category=any(private.native_ranking_categories())) or p_take is null or p_take not between 1 and 10000 then
      raise exception 'Choose a 4M ranking category and a limit between 1 and 10000.' using errcode='22023';
    end if;
    with latest as (
      select e.category,e.revision,e.edition,e.published_at from private.native_sapa_main_ranking_editions e
      where e.category=p_category order by e.revision desc limit 1
    ), visible as materialized (
      select r.position,r.player_id,r.ranking_rank,r.points,r.ranking_change,p.name as player_name
      from latest e join private.native_sapa_main_ranking_rows r on r.category=e.category and r.revision=e.revision
      join private.native_sapa_main_public_players p on p.id=r.player_id
    ), page as (
      select * from visible order by position limit p_take
    )
    select jsonb_build_object('category',e.category,'edition',to_char(e.edition,'YYYY-MM-DD'),
      'revision',e.revision,'verifiedAt',to_char(e.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'sourceCount',(select count(*) from visible),'rows',coalesce((
        select jsonb_agg(jsonb_build_object('playerId',p.player_id::text,'name',p.player_name,'rank',p.ranking_rank,
          'points',p.points,'change',p.ranking_change) order by p.position) from page p
      ),'[]'::jsonb)) into result from latest e;
    return result;
  end $$;

  create function public.get_public_native_circuit_ranking_edition(p_category text,p_take integer)
  returns jsonb language plpgsql stable security definer set search_path='' as $$
  begin
    if p_category is null or not (p_category=any(private.native_circuit_ranking_categories())) then
      raise exception 'Choose a 4M circuit ranking category.' using errcode='22023';
    end if;
    return public.get_public_native_sapa_main_ranking_edition(p_category,p_take);
  end $$;

  create function private.native_ranking_player_editions(p_player_id text,p_categories text[])
  returns jsonb language plpgsql stable set search_path='' as $$
  declare result jsonb;
  begin
    if p_player_id is null or p_player_id !~ '^[1-9][0-9]{0,18}$'
      or (char_length(p_player_id)=19 and p_player_id collate "C">'9223372036854775807') then
      raise exception 'Choose an exact 4M player ID.' using errcode='22023';
    end if;
    select jsonb_object_agg(requested.category,case when latest.edition is not null then jsonb_build_object(
      'edition',to_char(latest.edition,'YYYY-MM-DD'),'revision',latest.revision,
      'row',case when p.id is not null then jsonb_build_object('playerId',r.player_id::text,'name',p.name,
        'rank',r.ranking_rank,'points',r.points,'change',r.ranking_change) end) end)
    into result from unnest(p_categories) requested(category)
    left join lateral (
      select e.revision,e.edition from private.native_sapa_main_ranking_editions e where e.category=requested.category
      order by e.revision desc limit 1
    ) latest on true
    left join private.native_sapa_main_ranking_rows r on r.category=requested.category
      and r.revision=latest.revision and r.player_id=p_player_id::bigint
    left join private.native_sapa_main_public_players p on p.id=r.player_id;
    return result;
  end $$;

  create function public.get_public_native_sapa_main_ranking_player(p_player_id text)
  returns jsonb language sql stable security definer set search_path='' as $$
    select private.native_ranking_player_editions(p_player_id,array['men','women']);
  $$;

  create function public.get_public_native_circuit_ranking_player(p_player_id text)
  returns jsonb language sql stable security definer set search_path='' as $$
    select private.native_ranking_player_editions(p_player_id,private.native_circuit_ranking_categories());
  $$;

  revoke all on function private.require_native_sapa_main_admin(),
    private.native_sapa_main_ranking_receipt(private.native_sapa_main_ranking_editions),
    private.native_sapa_main_ranking_payload_key(text,date,text,jsonb),
    private.native_sapa_main_ranking_review(text,date,text,jsonb,text,uuid),
    public.get_admin_native_sapa_main_status(),public.review_native_sapa_main_ranking_edition(text,date,text,jsonb),
    public.publish_native_sapa_main_ranking_edition(text,date,text,jsonb,text),
    public.get_public_native_sapa_main_ranking_edition(text,integer),public.get_public_native_sapa_main_ranking_player(text)
    from public,anon,authenticated,service_role;
  grant execute on function public.get_admin_native_sapa_main_status(),
    public.review_native_sapa_main_ranking_edition(text,date,text,jsonb),
    public.publish_native_sapa_main_ranking_edition(text,date,text,jsonb,text) to authenticated;
  grant execute on function public.get_public_native_sapa_main_ranking_edition(text,integer),
    public.get_public_native_sapa_main_ranking_player(text) to anon,authenticated;

  revoke all on function private.native_circuit_ranking_categories(),private.native_ranking_categories(),
    private.native_ranking_player_editions(text,text[]),public.get_public_native_circuit_ranking_edition(text,integer),
    public.get_public_native_circuit_ranking_player(text) from public,anon,authenticated,service_role;
  grant execute on function public.get_public_native_circuit_ranking_edition(text,integer),
    public.get_public_native_circuit_ranking_player(text) to anon,authenticated;

  -- Published breakdown evidence from 20261203104104. This install binds sources to native tournament divisions.

  create table private.native_ranking_breakdown_publications (
    category text not null,
    edition_revision integer not null,
    revision integer not null check (revision > 0),
    reference text not null check (char_length(reference) between 1 and 200),
    player_count integer not null check (player_count between 1 and 10000),
    row_count integer not null check (row_count between player_count and 25000),
    published_at timestamptz not null default clock_timestamp(),
    publisher_id uuid not null,
    payload_key text not null,
    review_key text not null,
    primary key (category, edition_revision, revision),
    foreign key (category, edition_revision)
      references private.native_sapa_main_ranking_editions(category, revision)
  );

  create table private.native_ranking_breakdown_rows (
    category text not null,
    edition_revision integer not null,
    revision integer not null,
    player_id bigint not null,
    event_id bigint not null,
    division_id text not null,
    points numeric not null check (points between 0 and '1.7976931348623157e308'::numeric),
    placement text not null check (char_length(placement) between 1 and 50),
    counted boolean not null,
    reviewed_event jsonb not null,
    primary key (category, edition_revision, revision, player_id, event_id, division_id),
    foreign key (category, edition_revision, revision)
      references private.native_ranking_breakdown_publications(category, edition_revision, revision),
    foreign key (category, edition_revision, player_id)
      references private.native_sapa_main_ranking_rows(category, revision, player_id)
  );

  alter table private.native_ranking_breakdown_publications enable row level security;
  alter table private.native_ranking_breakdown_rows enable row level security;
  revoke all on table private.native_ranking_breakdown_publications,private.native_ranking_breakdown_rows
    from public,anon,authenticated,service_role;

  create function private.native_breakdown_exact_id(p_id text)
  returns boolean language sql immutable strict set search_path='' as $$
    select p_id ~ '^[1-9][0-9]{0,18}$'
      and (char_length(p_id)<19 or p_id collate "C"<='9223372036854775807');
  $$;

  create function private.native_breakdown_is_uuid(p_id text)
  returns boolean language sql immutable strict set search_path='' as $$
    select p_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  $$;

  create function private.native_breakdown_edition(p_category text,p_edition_revision integer)
  returns private.native_sapa_main_ranking_editions language plpgsql stable set search_path='' as $$
  declare
    edition private.native_sapa_main_ranking_editions;
  begin
    if p_category is null or not (p_category=any(private.native_ranking_categories()))
      or p_edition_revision is null or p_edition_revision<1 then
      raise exception 'Choose an exact published 4M ranking edition.' using errcode='22023';
    end if;
    select * into edition from private.native_sapa_main_ranking_editions e
      where e.category=p_category order by e.revision desc limit 1;
    if edition.revision is distinct from p_edition_revision then
      raise exception 'The current ranking edition changed. Review the breakdown for the current edition.'
        using errcode='40001';
    end if;
    return edition;
  end $$;

  create function private.native_breakdown_input(p_reference text,p_rows jsonb)
  returns jsonb language plpgsql immutable set search_path='' as $$
  declare
    result jsonb;
  begin
    if p_reference is null or char_length(p_reference) not between 1 and 200
      or p_reference !~ '[^[:space:]]' or p_reference ~ '[[:cntrl:]]' then
      raise exception 'Enter an approved source reference of up to 200 characters.' using errcode='22023';
    end if;
    if jsonb_typeof(p_rows) is distinct from 'array' then
      raise exception 'Supply an array of reviewed result rows.' using errcode='22023';
    end if;
    if jsonb_array_length(p_rows) not between 1 and 25000 then
      raise exception 'Supply between 1 and 25000 reviewed result rows.' using errcode='22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_rows) r(value)
      where case when jsonb_typeof(r.value)='object' then
        r.value-array['playerId','eventId','divisionId','points','position','counted']<>'{}'::jsonb
        or jsonb_typeof(r.value->'playerId') is distinct from 'string'
        or private.native_breakdown_exact_id(r.value->>'playerId') is distinct from true
        or jsonb_typeof(r.value->'eventId') is distinct from 'string'
        or private.native_breakdown_exact_id(r.value->>'eventId') is distinct from true
        or jsonb_typeof(r.value->'divisionId') is distinct from 'string'
        or private.native_breakdown_is_uuid(r.value->>'divisionId') is distinct from true
        or case when jsonb_typeof(r.value->'points')='number' then
          (r.value->>'points')::numeric not between 0 and '1.7976931348623157e308'::numeric
          else true end
        or jsonb_typeof(r.value->'position') is distinct from 'string'
        or char_length(btrim(r.value->>'position')) not between 1 and 50
        or r.value->>'position' !~ '[^[:space:]]' or r.value->>'position' ~ '[[:cntrl:]]'
        or jsonb_typeof(r.value->'counted') is distinct from 'boolean'
        else true end
    ) then
      raise exception 'Each row needs exact player, event and division IDs, nonnegative points, a placement and a counted flag.'
        using errcode='22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_rows) r(value)
      group by r.value->>'playerId',r.value->>'eventId',r.value->>'divisionId' having count(*)>1
    ) then
      raise exception 'A player can have only one result per exact event and division.' using errcode='22023';
    end if;
    select jsonb_agg(r.value||jsonb_build_object(
      'points',trim_scale((r.value->>'points')::numeric),
      'position',case when lower(btrim(r.value->>'position'))='1st' then '1'
        else btrim(r.value->>'position') end
    ) order by r.number) into result from jsonb_array_elements(p_rows) with ordinality r(value,number);
    return result;
  end $$;

  create function private.native_breakdown_event(p_event bigint,p_division text,p_edition date)
  returns jsonb language sql stable set search_path='' as $$
    select jsonb_build_object(
      'eventName',btrim(c.event_name),'divisionName',btrim(v.name),
      'eventDate',to_char(coalesce(c.end_date,c.start_date),'YYYY-MM-DD'),
      'source','native','eventType','tournament',
      'evidenceKey',encode(sha256(convert_to(jsonb_build_array(f.fingerprint,f.finalised_at)::text,'UTF8')),'hex'),
      'tier',case when lower(btrim(c.sapa_status))<>'none' then nullif(btrim(c.sapa_status),'') end)
    from public.calendar c
    join public.tournament_divisions v on v.event_id=c.id
      and v.id=case when private.native_breakdown_is_uuid(p_division) then p_division::uuid end
    join public.tournament_finalisations f on f.event_id=c.id and f.division_id=v.id
    where c.id=p_event and c.is_manual is true and c.is_visible is true and c.cancelled_at is null
      and lower(coalesce(c.event_status,'')) not in ('cancelled','canceled','withdrawn','archived','draft','private','pending')
      and coalesce(nullif(c.sanction_status,''),'approved')='approved'
      and coalesce(nullif(c.registration_access,''),'public')='public'
      and c.is_quick_event is distinct from true and c.is_weekly is distinct from true and c.is_league is distinct from true
      and coalesce(c.end_date,c.start_date)<=p_edition
      and (lower(coalesce(c.event_status,'')) in ('finished','completed')
        or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)
      and nullif(btrim(c.event_name),'') is not null and nullif(btrim(v.name),'') is not null
      and v.cancelled_at is null and v.is_active is true
      and f.fingerprint=public.tm_result_fingerprint(v.id)
      and exists(select from public.draws d where d.division_id=v.id and d.event_id=c.id
        and d.status='completed' and d.draw_kind='main');
  $$;

  create function private.native_breakdown_event_member(p_event bigint,p_division text,p_player bigint,p_source jsonb)
  returns boolean language sql stable set search_path='' as $$
    select coalesce(p_source->>'source'='native' and p_source->>'eventType'='tournament',false)
      and exists(select from public.draws d join public.draw_entries e on e.draw_id=d.id
        where d.event_id=p_event and d.division_id=case when private.native_breakdown_is_uuid(p_division) then p_division::uuid end
          and d.status='completed' and d.draw_kind='main' and (e.player_one_id=p_player or e.player_two_id=p_player));
  $$;

  create function private.native_breakdown_receipt(
    p_publication private.native_ranking_breakdown_publications,p_edition date
  ) returns jsonb language sql stable strict set search_path='' as $$
    select jsonb_build_object('version',1,'category',p_publication.category,'edition',to_char(p_edition,'YYYY-MM-DD'),
      'editionRevision',p_publication.edition_revision,'revision',p_publication.revision,
      'reference',p_publication.reference,'playerCount',p_publication.player_count,'rowCount',p_publication.row_count,
      'publishedAt',to_char(p_publication.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  $$;

  create function private.build_native_breakdown_review(
    p_edition private.native_sapa_main_ranking_editions,p_reference text,p_rows jsonb,p_actor uuid
  ) returns jsonb language plpgsql stable set search_path='' as $$
  declare
    reviewed jsonb;
    next_revision integer;
    player_count integer;
    totals_mismatch bigint;
    ineligible_row integer;
  begin
    select coalesce(max(r.revision),0)+1 into next_revision
      from private.native_ranking_breakdown_publications r
      where r.category=p_edition.category and r.edition_revision=p_edition.revision;
    with submitted as materialized (
      select r.value,r.number,(r.value->>'playerId')::bigint player_id,(r.value->>'eventId')::bigint event_id,
        r.value->>'divisionId' division_id,(r.value->>'points')::numeric points,(r.value->>'counted')::boolean counted
      from jsonb_array_elements(p_rows) with ordinality r(value,number)
    ), contexts as materialized (
      select s.event_id,s.division_id,private.native_breakdown_event(s.event_id,s.division_id,p_edition.edition) context
      from (select distinct event_id,division_id from submitted) s
    ), players as materialized (
      select s.player_id,p.name,r.points ranking_points
      from (select distinct player_id from submitted) s
      join private.native_sapa_main_ranking_rows r on r.category=p_edition.category
        and r.revision=p_edition.revision and r.player_id=s.player_id
      join private.native_sapa_main_public_players p on p.id=s.player_id
    ), player_totals as (
      select s.player_id,count(*) filter (where s.counted) counted,
        coalesce(sum(s.points) filter (where s.counted),0) total
      from submitted s group by s.player_id
    )
    select jsonb_agg(s.value||c.context||jsonb_build_object('playerName',p.name,'rankingPoints',p.ranking_points)
        order by s.number) filter (where p.player_id is not null and c.context is not null),
      (select count(*) from player_totals),
      (select min(t.player_id) from player_totals t join players p2 using(player_id)
        where t.total<>p2.ranking_points or (p_edition.category in ('men','women') and t.counted>8)),
      min(s.number) filter (where case when p.player_id is not null and c.context is not null then
        not private.native_breakdown_event_member(s.event_id,s.division_id,s.player_id,c.context) else true end)
    into reviewed,player_count,totals_mismatch,ineligible_row
    from submitted s left join players p using(player_id) left join contexts c using(event_id,division_id);
    if ineligible_row is not null then
      raise exception 'Result row % must belong to a public player in this edition and an exact eligible competition and division.',
        ineligible_row
        using errcode='22023';
    end if;
    if totals_mismatch is not null then
      raise exception 'Counted results for player % must match the published total.%',totals_mismatch,
        case when p_edition.category in ('men','women') then ' SAPA Main accepts at most eight counted results.' else '' end
        using errcode='22023';
    end if;
    return jsonb_build_object('version',1,'category',p_edition.category,'edition',to_char(p_edition.edition,'YYYY-MM-DD'),
      'editionRevision',p_edition.revision,'revision',next_revision,'reference',p_reference,
      'rowCount',jsonb_array_length(p_rows),'playerCount',player_count,'rows',reviewed,
      'reviewKey',encode(sha256(convert_to(jsonb_build_array(p_actor,p_edition.category,p_edition.revision,
        next_revision,p_reference,reviewed)::text,'UTF8')),'hex'));
  end $$;

  create function public.get_admin_native_ranking_breakdown_status(p_category text,p_edition_revision integer)
  returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare
    edition private.native_sapa_main_ranking_editions;
    saved private.native_ranking_breakdown_publications;
  begin
    perform private.require_native_sapa_main_admin();
    edition:=private.native_breakdown_edition(p_category,p_edition_revision);
    select * into saved from private.native_ranking_breakdown_publications r
      where r.category=p_category and r.edition_revision=p_edition_revision order by r.revision desc limit 1;
    if not found then return null; end if;
    return private.native_breakdown_receipt(saved,edition.edition);
  end $$;

  create function public.review_native_ranking_breakdown(
    p_category text,p_edition_revision integer,p_reference text,p_rows jsonb
  ) returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare
    actor uuid:=private.require_native_sapa_main_admin();
    edition private.native_sapa_main_ranking_editions;
    review jsonb;
    display_rows jsonb;
  begin
    edition:=private.native_breakdown_edition(p_category,p_edition_revision);
    review:=private.build_native_breakdown_review(edition,btrim(p_reference),
      private.native_breakdown_input(btrim(p_reference),p_rows),actor);
    select jsonb_agg(value-'evidenceKey' order by number) into display_rows
      from jsonb_array_elements(review->'rows') with ordinality r(value,number);
    return jsonb_set(review,'{rows}',display_rows);
  end $$;

  create function public.publish_native_ranking_breakdown(
    p_category text,p_edition_revision integer,p_reference text,p_rows jsonb,p_review_key text
  ) returns jsonb language plpgsql volatile security definer set search_path='' as $$
  declare
    actor uuid:=private.require_native_sapa_main_admin();
    edition private.native_sapa_main_ranking_editions;
    saved private.native_ranking_breakdown_publications;
    reference text:=btrim(p_reference);
    normalized jsonb;
    source_event bigint;
    payload_key text;
    review jsonb;
  begin
    if p_review_key is null or p_review_key !~ '^[a-f0-9]{64}$' then
      raise exception 'Review the breakdown before publishing it.' using errcode='22023';
    end if;
    normalized:=private.native_breakdown_input(reference,p_rows);
    payload_key:=encode(sha256(convert_to(jsonb_build_array(reference,normalized)::text,'UTF8')),'hex');

    -- Share the edition publisher's category lock so a reviewed breakdown
    -- cannot race publication of a newer standings revision.
    perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0));
    edition:=private.native_breakdown_edition(p_category,p_edition_revision);
    select * into saved from private.native_ranking_breakdown_publications r
      where r.category=p_category and r.edition_revision=p_edition_revision order by r.revision desc limit 1;
    if saved.review_key=p_review_key and saved.payload_key=payload_key and saved.publisher_id=actor then
      return private.native_breakdown_receipt(saved,edition.edition);
    end if;

    -- Use the same category → event lock order as native edition publication.
    for source_event in
      select distinct (r.value->>'eventId')::bigint event_id
      from jsonb_array_elements(normalized) r(value) order by event_id
    loop
      perform pg_advisory_xact_lock(hashtextextended('tm:'||source_event,0));
    end loop;
    perform c.id from public.calendar c where c.id in (
      select (r.value->>'eventId')::bigint from jsonb_array_elements(normalized) r(value)
    ) order by c.id for share;
    perform d.id from public.tournament_divisions d join (
      select distinct (r.value->>'eventId')::bigint event_id,
        case when private.native_breakdown_is_uuid(r.value->>'divisionId') then (r.value->>'divisionId')::uuid end division_id
      from jsonb_array_elements(normalized) r(value)
    ) submitted on submitted.event_id=d.event_id and submitted.division_id=d.id
    order by d.id for share of d;
    perform p.id from public.players p where p.id in (
      select (r.value->>'playerId')::bigint from jsonb_array_elements(normalized) r(value)
    ) order by p.id for share;
    begin
      review:=private.build_native_breakdown_review(edition,reference,normalized,actor);
    exception when sqlstate '22023' then
      raise exception 'The result rows or their eligibility changed. Review the breakdown again.' using errcode='40001';
    end;
    if review->>'reviewKey' is distinct from p_review_key then
      raise exception 'The reviewed breakdown changed. Review it again before publishing.' using errcode='40001';
    end if;

    insert into private.native_ranking_breakdown_publications(category,edition_revision,revision,reference,
      player_count,row_count,publisher_id,payload_key,review_key)
    values(p_category,p_edition_revision,(review->>'revision')::integer,reference,
      (review->>'playerCount')::integer,(review->>'rowCount')::integer,actor,payload_key,p_review_key)
    returning * into saved;
    insert into private.native_ranking_breakdown_rows(category,edition_revision,revision,player_id,event_id,
      division_id,points,placement,counted,reviewed_event)
    select p_category,p_edition_revision,saved.revision,(r.value->>'playerId')::bigint,
      (r.value->>'eventId')::bigint,r.value->>'divisionId',(r.value->>'points')::numeric,r.value->>'position',
      (r.value->>'counted')::boolean,r.value-array['playerId','playerName','rankingPoints','eventId','divisionId','points','position','counted']
    from jsonb_array_elements(review->'rows') r(value);
    return private.native_breakdown_receipt(saved,edition.edition);
  end $$;

  create function public.get_public_native_ranking_breakdown(
    p_category text,p_player_id text,p_edition_revision integer
  ) returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare
    result jsonb;
  begin
    if p_category is null or not (p_category=any(private.native_ranking_categories()))
      or private.native_breakdown_exact_id(p_player_id) is distinct from true
      or p_edition_revision is null or p_edition_revision<1 then return null; end if;

    with current_edition as materialized (
      select e.category,e.revision,e.edition from private.native_sapa_main_ranking_editions e
        where e.category=p_category order by e.revision desc limit 1
    ), player as materialized (
      select e.edition,e.revision,r.player_id,r.ranking_rank,r.points
      from current_edition e join private.native_sapa_main_ranking_rows r
        on r.category=e.category and r.revision=e.revision
      join private.native_sapa_main_public_players p on p.id=r.player_id
      where e.revision=p_edition_revision and r.player_id=p_player_id::bigint
    ), publication as materialized (
      select b.revision from private.native_ranking_breakdown_publications b join player p on p.revision=b.edition_revision
      where b.category=p_category order by b.revision desc limit 1
    ), evidence as materialized (
      select r.*,private.native_breakdown_event(r.event_id,r.division_id,p.edition) context
      from player p cross join publication b join private.native_ranking_breakdown_rows r
        on r.category=p_category and r.edition_revision=p.revision and r.revision=b.revision and r.player_id=p.player_id
    ), visible as (
      select jsonb_agg((r.context-'evidenceKey')||jsonb_build_object('eventId',r.event_id::text,'divisionId',r.division_id,
        'points',r.points,'position',r.placement,'counted',r.counted)
        order by r.context->>'eventDate' desc,r.event_id,r.division_id) rows
      from evidence r
      -- A partial result list would no longer substantiate the published total.
      having count(*)>0 and bool_and(case when r.context is not null
        and r.context->'source'=r.reviewed_event->'source' and r.context->'eventType'=r.reviewed_event->'eventType'
        and r.context->'evidenceKey'=r.reviewed_event->'evidenceKey'
        then private.native_breakdown_event_member(r.event_id,r.division_id,r.player_id,r.context) else false end)
    )
    select jsonb_build_object('version',1,'category',p_category,'edition',to_char(p.edition,'YYYY-MM-DD'),
      'editionRevision',p.revision,'revision',b.revision,'playerId',p.player_id::text,
      'rank',p.ranking_rank,'points',p.points,'rows',v.rows)
    into result from player p cross join publication b cross join visible v;
    return result;
  end $$;

  revoke all on function private.native_breakdown_exact_id(text),private.native_breakdown_is_uuid(text),
    private.native_breakdown_edition(text,integer),private.native_breakdown_input(text,jsonb),
    private.native_breakdown_event(bigint,text,date),private.native_breakdown_event_member(bigint,text,bigint,jsonb),
    private.native_breakdown_receipt(private.native_ranking_breakdown_publications,date),
    private.build_native_breakdown_review(private.native_sapa_main_ranking_editions,text,jsonb,uuid),
    public.get_admin_native_ranking_breakdown_status(text,integer),
    public.review_native_ranking_breakdown(text,integer,text,jsonb),
    public.publish_native_ranking_breakdown(text,integer,text,jsonb,text),
    public.get_public_native_ranking_breakdown(text,text,integer)
    from public,anon,authenticated,service_role;
  grant execute on function public.get_admin_native_ranking_breakdown_status(text,integer),
    public.review_native_ranking_breakdown(text,integer,text,jsonb),
    public.publish_native_ranking_breakdown(text,integer,text,jsonb,text) to authenticated;
  grant execute on function public.get_public_native_ranking_breakdown(text,text,integer) to anon,authenticated;

  -- Reviewed seeding and decimal provenance from 20261203074024.
  -- Preserve the full reviewed point precision. Widen only the staged
  -- predecessor; an already widened numeric column needs no table change.
  do $native_seeding_precision$
  declare
    current_type text;
  begin
    select format_type(a.atttypid,a.atttypmod) into current_type
    from pg_attribute a where a.attrelid='public.draw_entries'::regclass
      and a.attname='seeding_value' and a.attnum>0 and not a.attisdropped;
    case current_type
      when 'numeric(12,2)' then
        alter table public.draw_entries alter column seeding_value type numeric;
      when 'numeric' then null;
      else raise exception 'The reviewed draw seeding value column is missing or incompatible' using errcode='55000';
    end case;
  end;
  $native_seeding_precision$;

  create function private.tm_native_sapa_registrations(p_event bigint,p_division uuid,p_excluded jsonb)
  returns table(registration_id uuid,player_email text,partner_email text,partner_name text)
  language sql stable set search_path='' as $$
    with included as (
      select r.id,lower(btrim(coalesce(r.email,''))) as player_email,lower(btrim(coalesce(r.partner_email,''))) as partner_email,
        r.partner_name,
        (nullif(r.partner_name,'') is not null)::integer+(nullif(r.partner_email,'') is not null)::integer as preferred,
        coalesce(to_jsonb(r)->>'created_at','') as added
      from public.event_registrations r where r.event_id=p_event and r.division_id=p_division
        and r.status is distinct from 'withdrawn' and not (coalesce(p_excluded,'[]'::jsonb)?r.id::text)
    ), ranked as (
      select i.*,row_number() over (partition by case when i.player_email<>'' and i.partner_email<>''
        then jsonb_build_array(least(i.player_email,i.partner_email),greatest(i.player_email,i.partner_email))
        else jsonb_build_array(i.id) end order by i.preferred desc,i.added collate "C",i.id) as pair_position
      from included i
    ), in_pair as (
      select email.value from ranked r cross join lateral (values(r.player_email),(r.partner_email)) email(value)
      where r.pair_position=1 and r.player_email<>'' and r.partner_email<>'' and r.player_email<>r.partner_email
        and nullif(btrim(r.partner_name),'') is not null
    )
    select r.id,r.player_email,r.partner_email,r.partner_name from ranked r
    where r.pair_position=1 and (nullif(btrim(r.partner_name),'') is not null or r.partner_email<>''
      or not exists(select from in_pair p where p.value=r.player_email))
  $$;

  create function private.tm_native_sapa_review(p_event bigint,p_division uuid,p_source text,p_expected integer,p_organisation uuid)
  returns jsonb language plpgsql volatile set search_path='' as $$
  declare
    actor uuid:=auth.uid();
    v_category text;
    confirmed public.tournament_confirmations;
    edition private.native_sapa_main_ranking_editions;
    teams jsonb;
    incomplete boolean;
    duplicated boolean;
    token text;
  begin
    if p_organisation is null then
      perform public.tm_require(p_event,'seeds');
    end if;
    perform private.tm_prepare_event(p_event,p_organisation,false);

    v_category:=case p_source when 'fourm:sapa-main:men' then 'men' when 'fourm:sapa-main:women' then 'women' end;
    if v_category is null then
      raise exception 'Choose a 4M SAPA Main ranking.' using errcode='22023';
    end if;

    -- The edition publisher takes the category before its ordered event locks.
    -- Recheck event and actor scope after both locks have been acquired.
    perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||v_category,0));
    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
    if p_organisation is null then
      perform public.tm_require(p_event,'seeds');
    end if;
    perform private.tm_prepare_event(p_event,p_organisation,true);
    perform private.tm_prepare_division(p_event,p_division);

    if exists(select from public.draws d where d.event_id=p_event and d.division_id=p_division
      and (d.status<>'draft' or d.published_at is not null or d.completed_at is not null)) then
      raise exception 'Published preparation is locked. Reopen the draw before reviewing seeding.';
    end if;
    select * into confirmed from public.tournament_confirmations c
      where c.event_id=p_event and c.division_id=p_division for update;
    if not found or confirmed.revision is distinct from p_expected then
      raise exception 'Preparation changed. Reload the division and review the seeds again.' using errcode='40001';
    end if;
    if confirmed.players_confirmed_at is null
      or confirmed.players_fingerprint is distinct from public.tm_player_fingerprint(p_division) then
      raise exception 'Confirm the current player list before reviewing SAPA Main seeds.';
    end if;

    select * into edition from private.native_sapa_main_ranking_editions e where e.category=v_category
      order by e.revision desc limit 1;
    if edition.revision is null then
      raise exception 'No 4M SAPA Main edition has been published for this category. Ask the administrator to publish one.';
    end if;

    with registrations as materialized (
      select * from private.tm_native_sapa_registrations(p_event,p_division,confirmed.review->'excluded')
    ), people as (
      select distinct email.value from registrations r cross join lateral (values(r.player_email),(r.partner_email)) email(value)
      where email.value<>''
    ), matches as (
      select person.value, count(p.id) as matches,
        case when count(p.id)=1 then min(p.id) filter(where p.approved is true) end as player_id
      from people person left join public.players p on lower(btrim(p.email))=person.value and p.account_type='player'
      group by person.value
    ), evidence as (
      select m.value,coalesce(r.points,0) as points,jsonb_build_object('playerId',m.player_id::text,'points',coalesce(r.points,0),
        'status',case when m.matches>1 then 'ambiguous' when m.player_id is null then 'unmatched'
          when r.player_id is null then 'unranked' else 'ranked' end) as player
      from matches m left join private.native_sapa_main_public_players p on p.id=m.player_id
      left join private.native_sapa_main_ranking_rows r on r.category=edition.category and r.revision=edition.revision and r.player_id=p.id
    ), duplicate_people as (
      select email.value from registrations r cross join lateral (values(r.player_email),(r.partner_email)) email(value)
      group by email.value having count(*)>1
    )
    select jsonb_agg(jsonb_build_object('registrationId',r.registration_id::text,'points',a.points+b.points,
        'players',jsonb_build_array(a.player,b.player)) order by r.registration_id),
      bool_or(r.player_email='' or r.partner_email='' or nullif(btrim(r.partner_name),'') is null),
      exists(select from duplicate_people)
    into teams,incomplete,duplicated from registrations r left join evidence a on a.value=r.player_email
      left join evidence b on b.value=r.partner_email;

    if coalesce(jsonb_array_length(teams),0)<2 or incomplete or duplicated then
      raise exception 'The draw needs at least two complete pairs, with each player in one team. Review the player list.';
    end if;
    if exists(select from jsonb_array_elements(teams) t where (t->>'points')::numeric>'1.7976931348623157e308'::numeric) then
      raise exception 'A team ranking total exceeds the supported point range. Review the published SAPA Main edition.';
    end if;
    token:=encode(sha256(convert_to(jsonb_build_array(actor,p_event,p_division,p_organisation,p_source,confirmed.revision,
      confirmed.players_fingerprint,edition.revision,teams)::text,'UTF8')),'hex');
    return jsonb_build_object('category',edition.category,'edition',to_char(edition.edition,'YYYY-MM-DD'),
      'editionRevision',edition.revision,'reviewToken',token,'entries',teams);
  exception when lock_not_available then
    raise exception 'This division is being edited. Reload and review the 4M seeds again.' using errcode='40001';
  end $$;

  create function public.tm_review_native_sapa_seeding(
    p_event bigint,p_division uuid,p_source text,p_expected integer,p_organisation uuid default null
  ) returns jsonb language sql volatile security definer set search_path='' as $$
    select private.tm_native_sapa_review(p_event,p_division,p_source,p_expected,p_organisation)
  $$;

  create function public.tm_confirm_native_sapa_seeding(
    p_event bigint,p_division uuid,p_configuration jsonb,p_seeds jsonb,p_expected integer,p_review_token text,p_organisation uuid default null
  ) returns void language plpgsql volatile security definer set search_path='' as $$
  declare
    reviewed jsonb;
    configuration jsonb;
    source text:=p_configuration->>'ranking_source';
    protected_count numeric;
  begin
    reviewed:=private.tm_native_sapa_review(p_event,p_division,source,p_expected,p_organisation);
    if reviewed->>'reviewToken' is distinct from p_review_token then
      raise exception 'The SAPA Main edition or player list changed. Review the current seeds again.' using errcode='40001';
    end if;
    if jsonb_typeof(p_seeds) is distinct from 'array' or coalesce(p_configuration->>'format','') not in ('knockout','group_only','group_knockout')
      or jsonb_typeof(p_configuration->'seeded_team_count') is distinct from 'number' then
      raise exception 'Choose a fixed-pair format, protected team count and complete seed order.' using errcode='22023';
    end if;
    protected_count:=(p_configuration->>'seeded_team_count')::numeric;
    if protected_count not between 0 and least(32767,jsonb_array_length(reviewed->'entries'))
      or protected_count<>trunc(protected_count) or jsonb_array_length(p_seeds)<>jsonb_array_length(reviewed->'entries')
      or (select count(distinct s.value) from jsonb_array_elements(p_seeds) s)<>jsonb_array_length(p_seeds)
      or exists(select from jsonb_array_elements(p_seeds) s where not exists (
        select from jsonb_array_elements(reviewed->'entries') r where r->'registrationId'=s.value)) then
      raise exception 'Include every reviewed team exactly once and choose a valid protected team count.' using errcode='22023';
    end if;

    -- Reuse the existing format authority and write the already validated native
    -- seed order and evidence together, keeping the usual two revision changes.
    select jsonb_object_agg(o.key,o.value) into configuration from jsonb_each(p_configuration) o
      where o.key in ('format','groups','group_seeding','advancers','sets_to_win','match_tiebreak',
        'seeded_team_count','plate_mode','playoff_mode','qualification');
    configuration:=configuration||jsonb_build_object('ranking_source','active','seeded_team_count',protected_count::integer);
    if p_organisation is null then
      perform private.tm_review_confirm(p_event,p_division,'format',configuration,p_expected,null);
    else
      perform public.tm_host_draw_preparation(p_organisation,p_event,'confirm',jsonb_build_object('p_division',p_division,
        'p_kind','format','p_expected',p_expected,'p_payload',configuration));
    end if;
    update public.tournament_confirmations c set configuration=c.configuration||jsonb_build_object('ranking_source',source),
      review=c.review||jsonb_build_object('seeds',p_seeds,'native_seeding',reviewed-'reviewToken'),
      seeds_confirmed_at=now(),revision=c.revision+1,updated_by=auth.uid()
      where c.event_id=p_event and c.division_id=p_division and c.revision=p_expected+1;
    if not found then
      raise exception 'Preparation changed. Reload the division and review the seeds again.' using errcode='40001';
    end if;
    update public.tournament_divisions v set seeding_ranking_source=source where v.id=p_division and v.event_id=p_event;
    perform public.tm_log(p_event,'seeds.confirmed',jsonb_build_object('division_id',p_division));
  end $$;

  revoke all on function private.tm_native_sapa_registrations(bigint,uuid,jsonb),
    private.tm_native_sapa_review(bigint,uuid,text,integer,uuid),public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid),
    public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid) from public,anon,authenticated,service_role;
  grant execute on function public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid),
    public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid) to authenticated;

  -- Older direct draw editors may manage their own draws, but only the reviewed
  -- RPC can attach verified SAPA Main provenance or change its frozen evidence.
  create function private.tm_guard_native_sapa_draw_metadata()
  returns trigger language plpgsql set search_path='' as $$
  declare old_value jsonb; new_value jsonb;
  begin
    if current_user not in ('anon','authenticated','service_role') then return new; end if;
    if tg_table_name='draws' then
      new_value:=jsonb_build_object('hasEdition',new.scoring_rules?'native_seed_edition','edition',new.scoring_rules->'native_seed_edition',
        'source',case when new.scoring_rules->>'ranking_source' like 'fourm:sapa-main:%' then new.scoring_rules->'ranking_source' end);
      old_value:=case when tg_op='INSERT' then '{"hasEdition":false,"edition":null,"source":null}'::jsonb else
        jsonb_build_object('hasEdition',old.scoring_rules?'native_seed_edition','edition',old.scoring_rules->'native_seed_edition',
          'source',case when old.scoring_rules->>'ranking_source' like 'fourm:sapa-main:%' then old.scoring_rules->'ranking_source' end) end;
    else
      new_value:=case when new.seeding_ranking_source like 'fourm:sapa-main:%' then to_jsonb(new.seeding_ranking_source) end;
      if tg_op='UPDATE' and old.seeding_ranking_source like 'fourm:sapa-main:%' then
        old_value:=to_jsonb(old.seeding_ranking_source);
      end if;
    end if;
    if new_value is distinct from old_value then
      raise exception 'Use reviewed 4M seeding to change SAPA Main provenance.' using errcode='42501';
    end if;
    return new;
  end $$;

  create function private.tm_guard_native_sapa_draw_entry()
  returns trigger language plpgsql set search_path='' as $$
  begin
    if current_user not in ('anon','authenticated','service_role') then return new; end if;
    if tg_op='UPDATE' and row(new.draw_id,new.source_registration_id,new.player_one_id,new.player_two_id,new.seed_number,new.seeding_value)
      is not distinct from row(old.draw_id,old.source_registration_id,old.player_one_id,old.player_two_id,old.seed_number,old.seeding_value) then
      return new;
    end if;
    if exists(select from public.draws d where d.id in (new.draw_id,case when tg_op='UPDATE' then old.draw_id end)
      and d.scoring_rules ? 'native_seed_edition') then
      raise exception 'Use reviewed 4M seeding to change frozen SAPA Main teams or points.' using errcode='42501';
    end if;
    return new;
  end $$;

  create trigger tm_guard_native_sapa_draw_metadata before insert or update of scoring_rules on public.draws
  for each row execute function private.tm_guard_native_sapa_draw_metadata();
  create trigger tm_guard_native_sapa_division_source before insert or update of seeding_ranking_source on public.tournament_divisions
  for each row execute function private.tm_guard_native_sapa_draw_metadata();
  create trigger tm_guard_native_sapa_draw_entry before insert or update on public.draw_entries
  for each row execute function private.tm_guard_native_sapa_draw_entry();
  revoke all on function private.tm_guard_native_sapa_draw_metadata(),private.tm_guard_native_sapa_draw_entry()
    from public,anon,authenticated,service_role;

  -- Reviewed awards and edition publication from 20261203110807 through 20261203113136.
  -- Review-only planner. The public review/confirmation functions own caller
  -- authorization and transaction locking. This function has no write path.
  create function private.native_award_ordinal(p_place integer) returns text
  language sql immutable set search_path='' as $$
    select p_place::text || case when p_place % 100 between 11 and 13 then 'th'
      when p_place % 10 = 1 then 'st' when p_place % 10 = 2 then 'nd'
      when p_place % 10 = 3 then 'rd' else 'th' end
  $$;

  create function private.native_award_bracket_placements(p_draw uuid,p_last integer)
  returns table(entry_id uuid,low integer,high integer,main boolean,placement_span integer)
  language sql stable set search_path='' as $$
    with matches as materialized (
      select * from public.draw_matches where draw_id=p_draw and status in ('completed','walkover','retired')
    ), placement_rounds as (
      select m.*, case when m.round_code='3_4' then array['3','4','1'] else
        regexp_match(m.round_code,'^places_([0-9]{1,5})_([0-9]{1,5})_r([0-9]{1,2})$') end as band
      from matches m where m.stage='placement'
    ), bands as (
      select m.*,band[1]::integer as lo,band[2]::integer as hi,band[3]::integer as rn
      from placement_rounds m where band is not null
    ), proposals as (
      select m.winner_entry_id as entry_id,1 as low,1 as high,true as main,0 as placement_span
      from matches m where m.stage='knockout' and m.round_number=p_last
      union all
      select m.loser_entry_id,(1<<(p_last-m.round_number))+1,1<<(p_last-m.round_number+1),true,(1<<(p_last-m.round_number))-1
      from matches m where m.stage='knockout'
      union all
      select m.winner_entry_id,m.lo,m.lo,false,0 from bands m where (1<<m.rn)=m.hi-m.lo+1
      union all
      select m.loser_entry_id,m.lo+(m.hi-m.lo+1)/(1<<m.rn),m.lo+(m.hi-m.lo+1)/(1<<(m.rn-1))-1,false,(m.hi-m.lo+1)/(1<<m.rn)-1
      from bands m
    )
    select distinct p.entry_id,p.low,p.high,p.main,p.placement_span from proposals p where p.entry_id is not null
  $$;

  create function private.native_award_placement(p_low integer,p_high integer,p_main boolean,p_tier text)
  returns table(placement text,round_code text,note text)
  language sql immutable set search_path='' as $$
    select case when p_main and p_low=9 and p_tier<>'major' then 'R16'
      when p_main and p_low=17 then 'R32' when p_main and p_low>32 then 'Placement not configured'
      when p_low=p_high then private.native_award_ordinal(p_low)
      else private.native_award_ordinal(p_low)||'–'||private.native_award_ordinal(p_high) end,
    case when p_low=1 and p_high=1 then 'winner' when p_low=2 and p_high=2 then 'finalist'
      when p_low>=3 and p_high<=4 then 'semifinal'
      when p_low>=5 and p_high<=8 then case when p_tier='major' then 'quarterfinal_5_8' else 'quarterfinal' end
      when p_low>=9 and p_high<=16 then case when p_tier<>'major' then 'r16'
        when p_low=9 and p_high=9 then 'r16_9' when p_low=10 and p_high=10 then 'r16_10'
        when p_low>=11 and p_high<=12 then 'r16_11_12' when p_low>=13 then 'r16_13_16' end
      when p_low>=17 and p_high<=32 then case when p_tier='major' then 'r32_17' else 'r32' end end,
    case when p_main and p_low=9 and p_tier='major' then 'Major R16 points depend on the exact placement playoff result.'
      when p_main and p_low>32 then 'This bracket round does not have a configured ranking-points outcome.'
      else 'The recorded placement does not identify a configured points band. Review the official placement.' end
  $$;

  create function private.plan_admin_native_ranking_awards(p_draw uuid,p_overrides jsonb default '{}') returns jsonb
  language plpgsql stable security definer set search_path='' as $$
  declare
    draw public.draws;
    division public.tournament_divisions;
    event public.calendar;
    tier public.ranking_tiers;
    final_round integer;
    match_count integer;
    rules jsonb;
    proposals jsonb;
    awards jsonb;
    missing text;
    duplicate_players boolean;
    invalid_override boolean;
    unresolved boolean;
    unconfigured boolean;
    result jsonb;
  begin
    if p_overrides is null or jsonb_typeof(p_overrides)<>'object' or octet_length(p_overrides::text)>262144 then
      raise exception 'Review the points rule choices for these placements.' using errcode='22023';
    end if;
    select * into draw from public.draws where id=p_draw;
    select * into division from public.tournament_divisions where id=draw.division_id and event_id=draw.event_id;
    select * into event from public.calendar where id=draw.event_id;
    if draw.id is null or division.id is null or event.id is null then
      raise exception 'This draw is unavailable.' using errcode='22023';
    end if;
    result:=jsonb_build_object('eventId',draw.event_id::text,'divisionId',draw.division_id::text,'drawId',draw.id::text,
      'state','blocked','issue',null,'rows','[]'::jsonb,'awards','[]'::jsonb,'rules','[]'::jsonb,
      'existing',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'playerId',p.player_id::text,
        'name',coalesce(nullif(p.config_snapshot->>'player_name',''),n.name,'Player #'||p.player_id),
        'points',p.points,'placement',p.config_snapshot->>'final_placement',
        'rule',p.config_snapshot#>>'{points_rule,round_label}','roundCode',p.round_code) order by p.id)
        from public.player_ranking_points p
        left join lateral (select x.name from public.draw_entries e cross join lateral
          (values(e.player_one_id,e.player_one_name),(e.player_two_id,e.player_two_name)) x(id,name)
          where e.draw_id=p_draw and x.id=p.player_id and nullif(btrim(x.name),'') is not null order by e.id limit 1) n on true
        where p.event_id=draw.event_id and p.division_id=draw.division_id),'[]'::jsonb));

    if draw.draw_kind<>'main' or draw.status<>'completed' or draw.format not in ('knockout','group_knockout') then
      return result||jsonb_build_object('issue','Complete the main knockout draw before reviewing ranking points.');
    end if;
    if not coalesce(event.is_manual,false) or event.cancelled_at is not null or lower(btrim(coalesce(event.event_status,''))) in ('cancelled','canceled','withdrawn','archived')
      or division.cancelled_at is not null or division.is_active is false then
      return result||jsonb_build_object('issue','This event or division is closed to ranking awards.');
    end if;
    select * into tier from public.ranking_tiers where id=division.ranking_tier_id;
    if tier.id is null or division.ranking_category is null then
      return result||jsonb_build_object('issue','Set this division’s ranking tier and category in Event Builder first.');
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'round_code',r.round_code,'round_label',r.round_label,
      'points',r.points,'display_order',r.display_order) order by r.display_order,r.id),'[]'::jsonb) into rules
      from public.ranking_points_table r where r.tier_id=tier.id and r.category=division.ranking_category;
    if jsonb_array_length(rules)=0 then
      return result||jsonb_build_object('issue','The selected ranking tier has no points rules for this category.');
    end if;

    if exists(select 1 from public.draw_matches m where m.draw_id=p_draw and m.status not in ('completed','walkover','retired','cancelled')) then
      return result||jsonb_build_object('issue','Resolve the remaining match results before awarding ranking points.');
    end if;
    select max(m.round_number),count(*) into final_round,match_count from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout';
    if final_round is null or final_round not between 1 and 15 or match_count<>((1<<final_round)-1) then
      return result||jsonb_build_object('issue','The main knockout bracket is incomplete or unsupported.');
    end if;
    if exists(
      select 1 from public.draw_matches m
      where m.draw_id=p_draw and m.stage='knockout' and (m.round_number not between 1 and final_round
        or m.bracket_position is null or m.bracket_position not between 1 and (1<<(final_round-m.round_number)))
    ) or exists(
      select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout'
      group by m.round_number,m.bracket_position having count(*)>1
    ) or exists(
      select 1 from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id]) ids(id)
      where m.draw_id=p_draw and m.stage='knockout' and ids.id is not null
      group by m.round_number,ids.id having count(*)>1
    ) or (draw.format='knockout' and exists(
      select 1 from public.draw_entries e where e.draw_id=p_draw and e.status='active' and not exists(
        select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout' and m.round_number=1
          and e.id in (m.entry_one_id,m.entry_two_id))
    )) or not exists(
      select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout' and m.round_number=final_round
        and m.winner_entry_id is not null
    ) then return result||jsonb_build_object('issue','The main knockout bracket is incomplete or unsupported.'); end if;

    if exists(
      select 1 from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id]) ids(id)
      left join public.draw_entries e on e.id=ids.id and e.draw_id=p_draw
      where m.draw_id=p_draw and ids.id is not null and e.id is null
    ) or exists(
      select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage in ('knockout','placement') and (
        (m.status='cancelled' and num_nonnulls(m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id)<>0)
        or (m.status<>'cancelled' and (m.winner_entry_id is null or m.winner_entry_id is distinct from m.entry_one_id and m.winner_entry_id is distinct from m.entry_two_id
          or m.loser_entry_id is distinct from case when m.winner_entry_id=m.entry_one_id then m.entry_two_id else m.entry_one_id end
          or (num_nonnulls(m.entry_one_id,m.entry_two_id)=1 and m.result_type is distinct from 'walkover' and m.status<>'walkover')))
      )
    ) or exists(
      select 1 from public.draw_matches m
      join public.draw_matches next on next.draw_id=p_draw and next.stage='knockout'
        and next.round_number=m.round_number+1 and next.bracket_position=(m.bracket_position+1)/2
      where m.draw_id=p_draw and m.stage='knockout' and (
        m.winner_entry_id is distinct from case when m.bracket_position%2=1 then next.entry_one_id else next.entry_two_id end
        or (m.winner_to_match_id is not null and (m.winner_to_match_id,m.winner_to_slot)
          is distinct from (next.id,case when m.bracket_position%2=1 then 1 else 2 end))
      )
    ) then return result||jsonb_build_object('issue','The draw has inconsistent results or advancement. Review the bracket first.'); end if;

    -- Check the placement bracket before using its encoded round and range.
    if exists(
      with bands as (
        select m.*,case when m.round_code='3_4' then array['3','4','1'] else
          regexp_match(m.round_code,'^places_([0-9]{1,5})_([0-9]{1,5})_r([0-9]{1,2})$') end as band
        from public.draw_matches m where m.draw_id=p_draw and m.stage='placement'
      ), scopes as (
        select b.*,band[1]::integer as lo,band[2]::integer as hi,band[3]::integer as rn
        from bands b
      )
      select 1 from scopes s where s.lo is null or s.lo<3 or s.hi>(1<<final_round) or s.lo>=s.hi
        or ((s.hi-s.lo+1)&(s.hi-s.lo))<>0 or s.rn not between 1 and final_round
        or case when s.rn between 1 and final_round then (1<<s.rn)>s.hi-s.lo+1 else true end
      union all
      select 1 from scopes s group by s.lo,s.hi,s.rn,s.bracket_position having count(*)>1
    ) or exists(
      with routes as (
        select m.id,m.draw_id,m.round_number, r.destination,r.slot,r.entry
        from public.draw_matches m cross join lateral (values
          (m.winner_to_match_id,m.winner_to_slot,m.winner_entry_id),
          (m.loser_to_match_id,m.loser_to_slot,m.loser_entry_id)) r(destination,slot,entry)
        where m.draw_id=p_draw and r.destination is not null
      )
      select 1 from routes r left join public.draw_matches m on m.id=r.destination and m.draw_id=r.draw_id
      where m.id is null or r.round_number>=m.round_number or r.slot is null
        or (m.stage='placement' and r.entry is distinct from case when r.slot=1 then m.entry_one_id else m.entry_two_id end)
      union all
      select 1 from routes r group by r.destination,r.slot having count(*)>1
    ) then return result||jsonb_build_object('issue','The draw has an invalid placement playoff. Review the bracket first.'); end if;

    if exists(
      with candidates as materialized (select * from private.native_award_bracket_placements(p_draw,final_round)),
      main_players as (select distinct ids.id from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id]) ids(id)
        where m.draw_id=p_draw and m.stage='knockout' and ids.id is not null)
      select 1 from main_players p where (select count(*) from candidates c where c.main and c.entry_id=p.id)<>1
      union all
      select 1 from candidates c where not c.main and not exists(
        select 1 from candidates k where k.main and k.entry_id=c.entry_id and k.low<=c.low and k.high>=c.high)
      union all
      select 1 from candidates c
        where c.placement_span=(select min(other.placement_span) from candidates other where other.entry_id=c.entry_id)
        group by c.entry_id having count(distinct (c.low,c.high))>1
      union all
      select 1 from candidates c
        where c.placement_span=0 and c.low=c.high and c.placement_span=(select min(other.placement_span) from candidates other where other.entry_id=c.entry_id)
        group by c.low having count(distinct c.entry_id)>1
    ) then return result||jsonb_build_object('issue','The draw has inconsistent finishing placements. Review the bracket first.'); end if;

    with candidates as (
      select distinct on (p.entry_id) p.* from private.native_award_bracket_placements(p_draw,final_round) p
      order by p.entry_id,p.placement_span,p.main desc,p.low,p.high
    ), priced as (
      select p.*,f.placement,f.round_code,f.note,e.team_name,
        case when jsonb_typeof(setting.value)='number' then
          case when (setting.value #>> '{}')::numeric between 0 and 2147483647
            and trunc((setting.value #>> '{}')::numeric)=(setting.value #>> '{}')::numeric then (setting.value #>> '{}')::numeric::integer end
        end as event_points
      from candidates p join public.draw_entries e on e.id=p.entry_id and e.draw_id=p_draw
      cross join lateral private.native_award_placement(p.low,p.high,p.main,tier.code) f
      cross join lateral (values(draw.scoring_rules->'ranking_points'->'placements'->f.placement)) setting(value)
    ), slots as materialized (
      select p.entry_id,s.slot,s.id,coalesce(nullif(btrim(s.name),''),case when s.id is not null then 'Player #'||s.id else p.team_name end) name,
        exists(select 1 from public.player_ranking_points r where r.event_id=draw.event_id and r.division_id=draw.division_id and r.player_id=s.id) recorded
      from priced p join public.draw_entries e on e.id=p.entry_id
      cross join lateral (values (1,e.player_one_id,e.player_one_name),(2,e.player_two_id,e.player_two_name)) s(slot,id,name)
      where s.slot=1 or s.id is not null or nullif(btrim(s.name),'') is not null
    ), pending as (
      select p.*,reviewed.choices,jsonb_agg(jsonb_build_object('id',s.id::text,'name',s.name) order by s.slot) players
      from priced p join slots s on s.entry_id=p.entry_id and not s.recorded
      cross join lateral (
        select coalesce(jsonb_agg(r.value order by r.ordinality),'[]'::jsonb) choices from jsonb_array_elements(rules) with ordinality r(value,ordinality)
        where p.event_points is null and p.round_code is null and (
          (tier.code='major' and p.low>=9 and p.high<=16 and (
            (r.value->>'round_code'='r16_9' and p.low<=9 and p.high>=9)
            or (r.value->>'round_code'='r16_10' and p.low<=10 and p.high>=10)
            or (r.value->>'round_code'='r16_11_12' and p.low<=12 and p.high>=11)
            or (r.value->>'round_code'='r16_13_16' and p.low<=16 and p.high>=13)))
          or (p.low>32 and tier.code='major' and r.value->>'round_code'='r32_17' and r.value->>'round_label' ~ '17th[[:space:]]*\+')
        )
      ) reviewed
      group by p.entry_id,p.low,p.high,p.main,p.placement_span,p.placement,p.round_code,p.note,p.team_name,p.event_points,reviewed.choices
    ), selected as (
      select p.*,choice.rule is not null as manual,
        case when p.event_points is not null then jsonb_build_object('id',null,'points',p.event_points,
          'round_code','placement_'||regexp_replace(regexp_replace(p.placement,'[^0-9]+','_','g'),'_$',''),
          'round_label',p.placement,'source',draw.scoring_rules#>>'{ranking_points,source_url}',
          'basis',draw.scoring_rules#>>'{ranking_points,basis}')
        else coalesce(choice.rule,configured.rule) end as rule
      from pending p
      left join lateral (select c as rule from jsonb_array_elements(p.choices) c
        where c->>'round_code'=p_overrides->>p.entry_id::text limit 1) choice on true
      left join lateral (select r as rule from jsonb_array_elements(rules) r where r->>'round_code'=p.round_code limit 1) configured on true
    )
    select coalesce((select jsonb_agg(jsonb_build_object('entry_id',p.entry_id,'entry',jsonb_build_object('id',p.entry_id,'team_name',p.team_name),
      'placement',p.placement,'placementBand',jsonb_build_object('low',p.low,'high',p.high),
      'roundCode',p.round_code,'requiresManualPlacement',p.round_code is null and p.event_points is null,
      'note',case when p.round_code is null and p.event_points is null then p.note end,'overrideRules',p.choices,
      'selectedRoundCode',coalesce(p.rule->>'round_code',p.round_code,''),'pointsRule',p.rule,'players',p.players)
      order by coalesce(substring(p.placement from '[0-9]+')::integer,99),p.team_name,p.entry_id) from selected p),'[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('player_id',s.id::text,'event_id',draw.event_id::text,'division_id',draw.division_id,
      'points_table_id',p.rule->'id','round_code',p.rule->>'round_code','points',p.rule->'points','event_date',event.start_date,
      'config_snapshot',jsonb_build_object('source','native_draw','draw_id',draw.id,'draw_kind','main','entry_id',p.entry_id,
        'team_name',p.team_name,'player_name',s.name,'final_placement',p.placement,'ranking_category',division.ranking_category,
        'ranking_tier',jsonb_build_object('id',tier.id,'code',tier.code,'name',tier.name),
        'points_rule',jsonb_build_object('id',p.rule->'id','round_code',p.rule->>'round_code','round_label',p.rule->>'round_label',
          'points',p.rule->'points','source',coalesce(nullif(p.rule->>'source',''),'ranking_points_table'),'basis',nullif(p.rule->>'basis',''))
          || case when p.manual then '{"selection":"manual"}'::jsonb else '{}'::jsonb end))
      order by coalesce(substring(p.placement from '[0-9]+')::integer,99),p.team_name,p.entry_id,s.slot)
      from selected p join slots s on s.entry_id=p.entry_id and not s.recorded where p.rule is not null and s.id is not null),'[]'::jsonb),
    (select string_agg(s.name,', ' order by s.entry_id,s.slot) from slots s where s.id is null or s.id<=0),
    exists(select 1 from slots s where s.id is not null group by s.id having count(*)>1),
    exists(select 1 from jsonb_each(p_overrides) o where jsonb_typeof(o.value)<>'string'
      or not exists(select 1 from selected p where p.entry_id::text=o.key and p.manual)),
    exists(select 1 from selected p where p.rule is null),
    exists(select 1 from selected p where p.rule is null and jsonb_array_length(p.choices)=0)
    into proposals,awards,missing,duplicate_players,invalid_override,unresolved,unconfigured;

    result:=result||jsonb_build_object('rules',rules,'rows',proposals,'evidence',jsonb_build_object(
      'results',public.tm_result_fingerprint(draw.division_id),'eventDate',event.start_date,
      'placementRules',draw.scoring_rules->'ranking_points','rankingTier',tier.id,'rankingCategory',division.ranking_category));
    if invalid_override then return result||jsonb_build_object('issue','A points rule choice does not apply to this unresolved placement.'); end if;
    if missing is not null then return result||jsonb_build_object('issue','Link the 4M profiles before awarding points for '||missing||'.'); end if;
    if duplicate_players then return result||jsonb_build_object('issue','A player appears in multiple placements. Review the draw first.'); end if;
    if unconfigured then return result||jsonb_build_object('issue','Configure a verified points rule for the uncovered placements before awarding points.'); end if;
    if unresolved then return result||jsonb_build_object('issue','Review a points rule for every placement.'); end if;
    return result||jsonb_build_object('state',case when jsonb_array_length(awards)>0 then 'ready' else 'recorded' end,'awards',awards);
  end $$;

  revoke all on function private.native_award_ordinal(integer),private.native_award_bracket_placements(uuid,integer),
    private.native_award_placement(integer,integer,boolean,text),private.plan_admin_native_ranking_awards(uuid,jsonb)
    from public,anon,authenticated,service_role;

  -- New Admin signs the exact server-computed award plan. The installed ledger
  -- privileges and notification triggers remain compatible with older clients.
  create table private.admin_native_ranking_award_reviews (
    token uuid primary key default gen_random_uuid(),
    actor_id uuid not null,
    event_id bigint not null,
    division_id uuid not null,
    draw_id uuid not null,
    overrides jsonb not null,
    plan_hash text not null,
    expires_at timestamptz not null,
    confirmed_at timestamptz,
    receipt jsonb,
    check ((receipt is null)=(confirmed_at is null))
  );
  create index admin_native_ranking_award_review_expiry
    on private.admin_native_ranking_award_reviews(actor_id,event_id,division_id,draw_id,expires_at)
    where confirmed_at is null;
  alter table private.admin_native_ranking_award_reviews enable row level security;
  revoke all on table private.admin_native_ranking_award_reviews from public,anon,authenticated,service_role;

  create function private.admin_native_ranking_award_snapshot(
    p_event bigint,p_division uuid,p_draw uuid,p_overrides jsonb
  ) returns jsonb language plpgsql stable set search_path='' as $$
  declare
    draw_record public.draws;
    finalisation public.tournament_finalisations;
    fingerprint text;
    ledger_hash text;
    plan jsonb;
  begin
    select d.* into draw_record
    from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    join public.calendar c on c.id=d.event_id
    where d.id=p_draw and d.event_id=p_event and d.division_id=p_division
      and d.draw_kind='main' and d.format in ('knockout','group_knockout')
      and v.is_active is distinct from false and v.cancelled_at is null
      and c.is_manual is true and c.cancelled_at is null
      and lower(btrim(coalesce(c.event_status,''))) not in ('cancelled','canceled','withdrawn','archived');
    if not found then
      raise exception 'Choose the current main knockout draw for this exact 4M event and division.'
        using errcode='22023';
    end if;

    -- Legacy native completion records completion on the draw itself. When
    -- Tournament Manager has a finalisation, its results must still match.
    select * into finalisation from public.tournament_finalisations f where f.division_id=p_division;
    fingerprint:=public.tm_result_fingerprint(p_division);
    if draw_record.status is distinct from 'completed' or draw_record.completed_at is null
      or exists(select from public.draws d where d.event_id=p_event and d.division_id=p_division
        and (d.status<>'completed' or (d.format='group_knockout' and not exists (
          select from public.draw_matches m where m.draw_id=d.id and m.stage='knockout'))))
      or exists(select from public.draw_matches m join public.draws d on d.id=m.draw_id
        where d.event_id=p_event and d.division_id=p_division and m.status not in ('completed','walkover','retired','cancelled'))
      or exists(select from public.draw_standings s join public.draws d on d.id=s.draw_id
        where d.event_id=p_event and d.division_id=p_division and s.requires_manual_resolution)
      or not exists(select from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout'
        and m.entry_one_id is not null and m.entry_two_id is not null)
      or (finalisation.division_id is not null and
        (finalisation.event_id is distinct from p_event or finalisation.fingerprint is distinct from fingerprint)) then
      return jsonb_build_object('eventId',p_event::text,'divisionId',p_division::text,'drawId',p_draw::text,
        'state','blocked','issue','Resolve and finalise every draw and tied group in this division before reviewing ranking points.',
        'rows','[]'::jsonb,'existing','[]'::jsonb,'rules','[]'::jsonb,'awards','[]'::jsonb);
    end if;

    plan:=private.plan_admin_native_ranking_awards(p_draw,p_overrides);
    if plan->>'eventId' is distinct from p_event::text or plan->>'divisionId' is distinct from p_division::text
      or plan->>'drawId' is distinct from p_draw::text then
      raise exception 'The award plan could not verify its event, division and draw.' using errcode='40001';
    end if;
    select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(a) order by a.player_id),'[]')::text,'UTF8')),'hex')
      into ledger_hash from public.player_ranking_points a where a.event_id=p_event and a.division_id=p_division;
    return plan||jsonb_build_object('completionEvidence',jsonb_build_array(fingerprint,draw_record.completed_at,
      draw_record.updated_at,finalisation.finalised_at,finalisation.fingerprint,ledger_hash),
      'requiresFinalisation',finalisation.division_id is null);
  end $$;

  create function private.lock_admin_native_ranking_award_scope(
    p_event bigint,p_division uuid
  ) returns void language plpgsql volatile set search_path='' as $$
  declare
    tier uuid;
  begin
    -- Match Stage 07's event and court lock order before taking the older
    -- division editor's advisory lock and the underlying competition rows.
    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
    perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
    perform pg_advisory_xact_lock(hashtextextended(p_division::text,0));
    perform c.id from public.calendar c where c.id=p_event for share;
    select v.ranking_tier_id into tier from public.tournament_divisions v
      where v.id=p_division and v.event_id=p_event for update;
    if not found then return; end if;

    -- Lock the division's existing draws, including linked consolation draws:
    -- Tournament Manager's finalisation fingerprint spans the division. The
    -- installed plate scorer can hold a draw while waiting for the division.
    begin
      perform d.id from public.draws d where d.event_id=p_event and d.division_id=p_division
        order by d.id for update nowait;
    exception when lock_not_available then
      raise exception 'A draw in this division is being edited. Wait for the edit to finish and review the awards again.'
        using errcode='40001';
    end;
    perform m.id from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.event_id=p_event and d.division_id=p_division order by m.id for update of m;
    perform e.id from public.draw_entries e join public.draws d on d.id=e.draw_id
      where d.event_id=p_event and d.division_id=p_division order by e.id for share of e;
    perform s.id from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
      join public.draws d on d.id=m.draw_id where d.event_id=p_event and d.division_id=p_division
      order by s.id for share of s;
    perform s.id from public.draw_standings s join public.draws d on d.id=s.draw_id
      where d.event_id=p_event and d.division_id=p_division order by s.id for share of s;
    perform f.division_id from public.tournament_finalisations f where f.division_id=p_division for share;
    perform p.id from public.players p where p.id in (
      select player_id
      from public.draw_entries e join public.draws d on d.id=e.draw_id
      cross join lateral (values(e.player_one_id),(e.player_two_id)) sides(player_id)
      where d.event_id=p_event and d.division_id=p_division
    ) order by p.id for share;

    -- The tier's FK lock prevents new rules from joining this tier mid-award.
    -- Lock its existing rules too, including rows that could switch category.
    perform t.id from public.ranking_tiers t where t.id=tier for update;
    perform r.id from public.ranking_points_table r where r.tier_id=tier order by r.id for share;
    perform a.id from public.player_ranking_points a where a.event_id=p_event and a.division_id=p_division
      order by a.id for share;
  end $$;

  create function public.review_admin_native_ranking_awards(
    p_event bigint,p_division uuid,p_draw uuid,p_overrides jsonb default '{}'::jsonb
  ) returns jsonb language plpgsql volatile security definer set search_path='' as $$
  declare
    actor uuid:=private.require_native_sapa_main_admin();
    plan jsonb;
    review private.admin_native_ranking_award_reviews;
  begin
    if p_event is null or p_event<1 or p_division is null or p_draw is null
      or jsonb_typeof(p_overrides) is distinct from 'object' then
      raise exception 'Choose an exact event, division and draw with valid placement selections.' using errcode='22023';
    end if;
    plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,p_overrides);
    if plan->>'state'='ready' then
      if jsonb_typeof(plan->'awards') is distinct from 'array' or jsonb_array_length(plan->'awards')<1 then
        raise exception 'The current review has no verified player awards.' using errcode='40001';
      end if;
      delete from private.admin_native_ranking_award_reviews r where r.actor_id=actor
        and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw
        and r.confirmed_at is null and r.expires_at<=clock_timestamp();

      insert into private.admin_native_ranking_award_reviews(actor_id,event_id,division_id,draw_id,overrides,plan_hash,expires_at)
      values(actor,p_event,p_division,p_draw,p_overrides,
        encode(sha256(convert_to(plan::text,'UTF8')),'hex'),
        clock_timestamp()+interval '20 minutes')
      returning * into review;
    end if;
    return (plan-array['awards','evidence','completionEvidence','requiresFinalisation'])||jsonb_build_object(
      'version',1,'reviewToken',review.token,
      'expiresAt',to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  end $$;

  create function public.confirm_admin_native_ranking_awards(
    p_event bigint,p_division uuid,p_draw uuid,p_review_token uuid
  ) returns jsonb language plpgsql volatile security definer set search_path='' as $$
  declare
    actor uuid:=private.require_native_sapa_main_admin();
    review private.admin_native_ranking_award_reviews;
    plan jsonb;
    awards jsonb;
    awarded_at timestamptz;
    recorded_count integer;
    saved_receipt jsonb;
  begin
    if p_event is null or p_event<1 or p_division is null or p_draw is null or p_review_token is null then
      raise exception 'Review the exact knockout awards before recording them.' using errcode='22023';
    end if;
    select * into review from private.admin_native_ranking_award_reviews r where r.token=p_review_token
      and r.actor_id=actor and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw;
    if not found then
      raise exception 'This award review is unavailable. Review the current draw again.' using errcode='40001';
    end if;
    if review.receipt is not null then return review.receipt; end if;

    perform private.lock_admin_native_ranking_award_scope(p_event,p_division);
    perform private.require_native_sapa_main_admin();
    select * into review from private.admin_native_ranking_award_reviews r where r.token=p_review_token
      and r.actor_id=actor and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw for update;
    if not found or (review.receipt is null and clock_timestamp()>=review.expires_at) then
      raise exception 'This award review expired. Review the current draw again.' using errcode='40001';
    end if;
    if review.receipt is not null then return review.receipt; end if;

    begin
      plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,review.overrides);
    exception when sqlstate '22023' then
      raise exception 'The reviewed placements, rules or award ledger changed. Review the draw again.' using errcode='40001';
    end;
    if plan->>'state' is distinct from 'ready'
      or encode(sha256(convert_to(plan::text,'UTF8')),'hex') is distinct from review.plan_hash then
      raise exception 'The reviewed placements, rules or award ledger changed. Review the draw again.' using errcode='40001';
    end if;
    awards:=plan->'awards';
    awarded_at:=clock_timestamp();

    if plan->'requiresFinalisation'='true'::jsonb then
      -- The legacy Event Manager marks individual draws complete but does not
      -- create the checkpoint required by the public event points sheet.
      insert into public.tournament_finalisations(division_id,event_id,fingerprint,finalised_by,finalised_at)
      values(p_division,p_event,plan#>>'{completionEvidence,0}',actor,awarded_at)
      on conflict (division_id) do nothing;
      if not found then
        raise exception 'The division finalisation changed. Review the current awards again.' using errcode='40001';
      end if;
    end if;

    with recorded as (
      insert into public.player_ranking_points(player_id,event_id,division_id,points_table_id,round_code,
        points,event_date,date_awarded,config_snapshot)
      select a.player_id,p_event,p_division,a.points_table_id,a.round_code,a.points,a.event_date,
        (awarded_at at time zone 'UTC')::date,
        a.config_snapshot||jsonb_build_object(
          'awarded_at',to_char(awarded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      from jsonb_populate_recordset(null::public.player_ranking_points,awards) a
      where a.event_id=p_event and a.division_id=p_division and a.config_snapshot->>'draw_id'=p_draw::text
      order by a.player_id
      on conflict (event_id,division_id,player_id) do nothing
      returning id,player_id,points,round_code
    )
    select count(*),jsonb_agg(jsonb_build_object('id',id::text,'playerId',player_id::text,
      'points',points,'roundCode',round_code) order by player_id)
    into recorded_count,saved_receipt from recorded;
    if recorded_count<>jsonb_array_length(awards) then
      raise exception 'The award ledger changed during confirmation. Review the current awards again.' using errcode='40001';
    end if;
    saved_receipt:=jsonb_build_object('version',1,'eventId',p_event::text,'divisionId',p_division::text,
      'drawId',p_draw::text,'reviewToken',review.token,'awardCount',recorded_count,'awards',saved_receipt,
      'confirmedAt',to_char(awarded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
    update private.admin_native_ranking_award_reviews r set confirmed_at=awarded_at,receipt=saved_receipt
      where r.token=p_review_token;
    return saved_receipt;
  end $$;

  revoke all on function private.admin_native_ranking_award_snapshot(bigint,uuid,uuid,jsonb),
    private.lock_admin_native_ranking_award_scope(bigint,uuid),
    public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb),
    public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)
    from public,anon,authenticated,service_role;
  grant execute on function public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb),
    public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid) to authenticated;

  -- SAPA Main uses the best eight tournament results in a rolling 12 months.
  -- Only confirmed 4M awards feed the calculator. Native and archived
  -- standings are separate; an old edition may serve only as a movement baseline.
  create index admin_native_ranking_award_review_confirmed_scope
    on private.admin_native_ranking_award_reviews(event_id,division_id,draw_id)
    where confirmed_at is not null;

  create index if not exists idx_player_ranking_points_reversal
    on public.player_ranking_points(reversal_of) where reversal_of is not null;

  create function private.native_sapa_award_division(
    p_category text,p_edition date,p_division uuid
  ) returns jsonb language plpgsql stable set search_path='' as $$
  declare
    division public.tournament_divisions;
    event public.calendar;
    draw public.draws;
    event_date date;
    context jsonb;
    label text;
    final_round integer;
    verified_count bigint;
    nonpublic_count bigint;
    invalid_count bigint;
    awards jsonb;
    evidence_key text;
  begin
    select * into division from public.tournament_divisions where id=p_division;
    select * into event from public.calendar where id=division.event_id;
    if event.id is null or event.id<1 then
      return jsonb_build_object('issue','Choose an existing 4M tournament division.');
    end if;
    label:=coalesce(nullif(btrim(event.event_name),''),'Event #'||event.id::text)
      ||' · '||coalesce(nullif(btrim(division.name),''),'Division #'||p_division::text);
    event_date:=coalesce(event.end_date,event.start_date);
    if event_date is null or event_date>p_edition or event_date+interval '12 months'<=p_edition then
      return jsonb_build_object('issue',label||' is outside this edition’s rolling 12-month window.');
    end if;
    if lower(btrim(division.gender)) is distinct from (case p_category when 'men' then 'men' when 'women' then 'ladies' end)
      or coalesce(lower(btrim(division.format)),'') ~ '(^|[^a-z])singles?([^a-z]|$)' then
      return jsonb_build_object('issue',label||' needs a matching saved Men or Ladies doubles division.');
    end if;
    if lower(btrim(coalesce(event.event_status,''))) in ('draft','pending','cancelled','canceled','withdrawn','archived','private') then
      return jsonb_build_object('issue',label||' must be an eligible public, completed tournament division.');
    end if;
    context:=private.native_breakdown_event(event.id,p_division::text,p_edition);
    if context->>'source' is distinct from 'native' or context->>'eventType' is distinct from 'tournament' then
      return jsonb_build_object('issue',label||' must be public, approved and finalised with unchanged 4M results.');
    end if;
    if context->>'tier' is null then
      return jsonb_build_object('issue',label||' needs a saved SAPA sanction tier.');
    end if;
    select * into draw from public.draws d where d.event_id=event.id and d.division_id=p_division
      and d.draw_kind='main' and d.status='completed' and d.completed_at is not null
      and d.format in ('knockout','group_knockout');
    if draw.id is null then
      return jsonb_build_object('issue',label||' needs a completed 4M main knockout draw.');
    end if;
    select max(m.round_number) into final_round from public.draw_matches m
      where m.draw_id=draw.id and m.stage='knockout';
    if final_round is null or final_round not between 1 and 15 then
      return jsonb_build_object('issue',label||' needs a verified knockout result.');
    end if;

    -- Fail the whole division when a live award is missing a confirmed receipt
    -- or no longer matches its booked team, final placement, or recorded award.
    with placements as materialized (
      select distinct on (p.entry_id) p.*
      from private.native_award_bracket_placements(draw.id,final_round) p
      order by p.entry_id,p.placement_span,p.main desc,p.low,p.high
    ), proofs as materialized (
      select a.value award,r.plan_hash,r.token,r.confirmed_at,r.receipt->>'confirmedAt' stamp
      from private.admin_native_ranking_award_reviews r
      cross join lateral jsonb_array_elements(case when jsonb_typeof(r.receipt->'awards')='array'
        then r.receipt->'awards' else '[]'::jsonb end) a(value)
      where r.event_id=event.id and r.division_id=p_division and r.draw_id=draw.id and r.confirmed_at is not null
        and r.receipt->'version'='1'::jsonb and r.receipt->>'eventId'=event.id::text
        and r.receipt->>'divisionId'=p_division::text and r.receipt->>'drawId'=draw.id::text
        and r.receipt->>'reviewToken'=r.token::text
        and r.receipt->>'confirmedAt'=to_char(r.confirmed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        and r.receipt->'awardCount'=to_jsonb(case when jsonb_typeof(r.receipt->'awards')='array'
          then jsonb_array_length(r.receipt->'awards') end)
    ), ledger as materialized (
      select a.* from public.player_ranking_points a where a.event_id=event.id and a.division_id=p_division
    ), missing_slots as (
      select count(*) missing
      from placements p join public.draw_entries e on e.id=p.entry_id and e.draw_id=draw.id
      cross join lateral (values(e.player_one_id),(e.player_two_id)) slots(player_id)
      where slots.player_id is null or slots.player_id<1 or e.player_one_id=e.player_two_id
        or not exists(select from ledger a where a.player_id=slots.player_id and a.reversal_of is null
          and a.config_snapshot->>'entry_id'=e.id::text)
    ), checked as (
      select a.id,a.player_id,a.points,a.round_code,a.config_snapshot,
        r.token,r.plan_hash,
        -- A deeper reviewed knockout band can be displayed as its exact bracket
        -- placement range even if its original award needed a rule selection.
        case when p.main and p.low>32 then
          private.native_award_ordinal(p.low)||'–'||private.native_award_ordinal(p.high)
          else position.placement end as placement,
        visible.id is not null as public_player,
        r.award->>'playerId'=a.player_id::text and r.award->'points'=to_jsonb(a.points)
          and r.award->>'roundCode'=a.round_code and a.player_id>0
          and a.event_date is not distinct from event.start_date
          and a.date_awarded=(r.confirmed_at at time zone 'UTC')::date
          and a.config_snapshot->>'awarded_at'=r.stamp
          and a.config_snapshot->>'source'='native_draw' and a.config_snapshot->>'draw_kind'='main'
          and a.config_snapshot->>'draw_id'=draw.id::text
          and e.player_one_id>0 and e.player_two_id>0 and e.player_one_id<>e.player_two_id
          and a.player_id in (e.player_one_id,e.player_two_id)
          and a.config_snapshot#>>'{ranking_tier,code}' ~ '[^[:space:]]'
          and a.config_snapshot#>>'{points_rule,round_code}'=a.round_code
          and a.config_snapshot#>'{points_rule,points}'=to_jsonb(a.points)
          and a.config_snapshot->>'final_placement'=position.placement
          and p.entry_id is not null as valid
      from ledger a
      left join proofs r on r.award->>'id'=a.id::text
      left join public.draw_entries e on e.draw_id=draw.id and e.id::text=a.config_snapshot->>'entry_id'
      left join placements p on p.entry_id=e.id
      left join lateral private.native_award_placement(p.low,p.high,p.main,a.config_snapshot#>>'{ranking_tier,code}') position on true
      left join private.native_sapa_main_public_players visible on visible.id=a.player_id
      where a.reversal_of is null and not exists(select from public.player_ranking_points b where b.reversal_of=a.id)
    )
    select count(*) filter (where c.public_player),count(*) filter (where not c.public_player),
      count(*) filter (where c.valid is distinct from true)
        + count(*)-count(distinct c.id)
        + (select missing from missing_slots)
        + (select count(*) from proofs r where not exists(select from ledger a where a.id::text=r.award->>'id')),
      coalesce(jsonb_agg(jsonb_build_object('playerId',c.player_id::text,'eventId',event.id::text,
        'divisionId',p_division::text,'eventDate',to_char(event_date,'YYYY-MM-DD'),
        'position',c.placement,'points',c.points) order by c.player_id) filter (where c.public_player),'[]'::jsonb),
      encode(sha256(convert_to(jsonb_build_array(context,draw.id,
        jsonb_agg(jsonb_build_array(c.id,c.player_id,c.points,c.round_code,c.config_snapshot,
          c.token,c.plan_hash,c.public_player) order by c.player_id,c.id))::text,'UTF8')),'hex')
    into verified_count,nonpublic_count,invalid_count,awards,evidence_key
    from checked c;

    if invalid_count<>0 then
      return jsonb_build_object('issue',label||' has awards that do not match the confirmed 4M receipt and finalised results. '
        ||'Check the original award records or use the approved edition import.');
    end if;
    if verified_count=0 then
      return jsonb_build_object('issue',label||' has no confirmed, unreversed awards for public 4M players.');
    end if;
    return jsonb_build_object('summary',jsonb_build_object('eventId',event.id::text,'eventName',context->>'eventName',
      'divisionId',p_division::text,'divisionName',context->>'divisionName','eventDate',to_char(event_date,'YYYY-MM-DD'),
      'awardCount',verified_count,'nonpublicAwardCount',nonpublic_count),
      'evidenceKey',evidence_key,'awards',awards);
  end $$;

  create function public.list_admin_native_sapa_award_divisions(
    p_category text,p_edition date,p_from date,p_through date,p_limit integer default 50,
    p_offset integer default 0,p_query text default null
  ) returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare
    local_today date:=(current_timestamp at time zone 'Africa/Johannesburg')::date;
    query text:=nullif(btrim(p_query),'');
    divisions jsonb;
    has_more boolean;
  begin
    perform private.require_native_sapa_main_admin();
    if p_category is null or p_category not in ('men','women')
      or p_edition is null or p_edition not between date '0001-01-01' and local_today
      or p_from is null or p_through is null or p_from not between date '0001-01-01' and p_through
      or p_through>p_edition or p_limit is null or p_limit not between 1 and 100
      or p_offset is null or p_offset not between 0 and 2147483547
      or char_length(query)>100 or query ~ '[[:cntrl:]]' then
      raise exception 'Choose a SAPA Main category, eligible edition and valid source search dates.' using errcode='22023';
    end if;

    with page as materialized (
      select candidate.id,candidate.event_id,candidate.event_date,source.division->'summary' summary
      from (
        select d.id,c.id event_id,coalesce(c.end_date,c.start_date) event_date
        from public.calendar c join public.tournament_divisions d on d.event_id=c.id
        where c.is_manual is true and c.is_league is distinct from true and c.is_visible is distinct from false
          and c.cancelled_at is null and d.cancelled_at is null and d.is_active is distinct from false
          and lower(btrim(d.gender))=(case p_category when 'men' then 'men' else 'ladies' end)
          and coalesce(c.end_date,c.start_date) between p_from and p_through
          and coalesce(c.end_date,c.start_date)+interval '12 months'>p_edition
          and (query is null or strpos(lower(c.event_name),lower(query))>0 or strpos(lower(d.name),lower(query))>0)
          and exists(select from private.admin_native_ranking_award_reviews r
            where r.event_id=c.id and r.division_id=d.id and r.confirmed_at is not null)
        order by coalesce(c.end_date,c.start_date) desc,c.id desc,d.id
      ) candidate
      cross join lateral (select private.native_sapa_award_division(p_category,p_edition,candidate.id) division offset 0) source
      where source.division ? 'summary'
      order by candidate.event_date desc,candidate.event_id desc,candidate.id
      limit p_limit+1 offset p_offset
    ), numbered as (
      select *,row_number() over(order by event_date desc,event_id desc,id) row_number from page
    )
    select coalesce(jsonb_agg(summary order by row_number) filter (where row_number<=p_limit),'[]'::jsonb),
      count(*)>p_limit into divisions,has_more from numbered;

    return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
      'from',to_char(p_from,'YYYY-MM-DD'),'through',to_char(p_through,'YYYY-MM-DD'),'query',query,
      'policy','sapa_main_best_8_rolling_12_months','divisions',divisions,'hasMore',has_more,
      'nextOffset',case when has_more then p_offset+p_limit end);
  end $$;

  create function private.plan_admin_native_sapa_ranking_edition(
    p_category text,p_edition date,p_division_ids uuid[],p_counted_limit integer
  ) returns jsonb language plpgsql stable set search_path='' as $$
  declare
    local_today date:=(current_timestamp at time zone 'Africa/Johannesburg')::date;
    selected uuid[];
    sources jsonb;
    source_issue text;
    result_count bigint;
    player_count bigint;
    overlap record;
    standings jsonb;
    results jsonb;
    tie_breaks jsonb;
  begin
    if p_category is null or p_category not in ('men','women')
      or p_edition is null or p_edition not between date '0001-01-01' and local_today
      or p_counted_limit is distinct from 8 or p_division_ids is null
      or cardinality(p_division_ids) not between 1 and 25000 then
      raise exception 'Choose an eligible SAPA Main date and award divisions using the Best 8 tournaments policy.'
        using errcode='22023';
    end if;
    select array_agg(distinct id order by id) filter (where id is not null)
      into selected from unnest(p_division_ids) entries(id);
    if coalesce(cardinality(selected),0)<>cardinality(p_division_ids) then
      raise exception 'Choose each exact source division once.' using errcode='22023';
    end if;

    with resolved as materialized (
      select id,private.native_sapa_award_division(p_category,p_edition,id) source from unnest(selected) a(id)
    )
    select jsonb_agg(source order by id),min(source->>'issue'),sum(jsonb_array_length(source->'awards'))
      into sources,source_issue,result_count from resolved;
    if source_issue is not null then
      raise exception '%',source_issue using errcode='22023';
    end if;
    if result_count is null or result_count not between 1 and 25000 then
      raise exception 'This edition needs between 1 and 25,000 confirmed public 4M award results.' using errcode='22023';
    end if;

    select r."playerId" player_id,r."eventId" event_id,s.value#>>'{summary,eventName}' event_name,
      (select p.name from private.native_sapa_main_public_players p where p.id=r."playerId") player_name,
      array_agg(s.value#>>'{summary,divisionName}' order by r."divisionId") division_names
    into overlap
    from jsonb_array_elements(sources) s(value)
    cross join lateral jsonb_to_recordset(s.value->'awards') r("playerId" bigint,"eventId" bigint,"divisionId" uuid)
    group by r."playerId",r."eventId",s.value#>>'{summary,eventName}' having count(*)>1
    order by r."eventId",r."playerId" limit 1;
    if found then
      raise exception '% (#%) has awards in multiple selected divisions of % (event #%). Review the selection or remove one of these divisions: %.',
        overlap.player_name,overlap.player_id,overlap.event_name,overlap.event_id,array_to_string(overlap.division_names,', ')
        using errcode='22023';
    end if;

    with ranked_results as materialized (
      select r.*,row_number() over(partition by r."playerId"
        order by r.points desc,r."eventDate" desc,r."eventId",r."divisionId") count_order
      from jsonb_array_elements(sources) s(value)
      cross join lateral jsonb_to_recordset(s.value->'awards') r("playerId" bigint,"eventId" bigint,"divisionId" uuid,
        "eventDate" date,position text,points integer)
    ), totals as (
      select "playerId",sum(points) filter (where count_order<=p_counted_limit) points
      from ranked_results group by "playerId"
    ), standings_rows as (
      select *,rank() over(order by points desc) rank from totals
    )
    select (select count(*) from totals),
      (select jsonb_agg(jsonb_build_object('playerId',"playerId"::text,'rank',rank,'points',points) order by rank,"playerId")
        from standings_rows),
      (select jsonb_agg(jsonb_build_object('playerId',"playerId"::text,'eventId',"eventId"::text,'divisionId',"divisionId"::text,
        'position',position,'points',points,'counted',count_order<=p_counted_limit) order by "playerId",count_order)
        from ranked_results),
      (select coalesce(jsonb_agg(jsonb_build_object('playerId',a."playerId"::text,'points',a.points,
        'counted',jsonb_build_object('eventId',a."eventId"::text,'divisionId',a."divisionId"::text,
          'eventDate',to_char(a."eventDate",'YYYY-MM-DD')),
        'additional',jsonb_build_object('eventId',b."eventId"::text,'divisionId',b."divisionId"::text,
          'eventDate',to_char(b."eventDate",'YYYY-MM-DD'))) order by a."playerId"),'[]'::jsonb)
        from ranked_results a join ranked_results b on b."playerId"=a."playerId" and b.points=a.points
        where a.count_order=p_counted_limit and b.count_order=p_counted_limit+1)
    into player_count,standings,results,tie_breaks;
    if player_count not between 1 and 10000 then
      raise exception 'This edition needs between 1 and 10,000 public 4M players.' using errcode='22023';
    end if;

    return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),'divisionIds',to_jsonb(selected),
      'countedLimit',p_counted_limit,'policy','sapa_main_best_8_rolling_12_months',
      'standings',standings,'results',results,'tieBreaks',tie_breaks,
      'divisions',(select jsonb_agg(s.value->'summary' order by (s.value#>>'{summary,eventDate}')::date desc,
        (s.value#>>'{summary,eventId}')::bigint desc,s.value#>>'{summary,divisionId}') from jsonb_array_elements(sources) s(value)),
      'evidence',(select jsonb_agg(jsonb_build_object('divisionId',s.value#>>'{summary,divisionId}',
        'key',s.value->>'evidenceKey') order by s.value#>>'{summary,divisionId}') from jsonb_array_elements(sources) s(value)));
  end $$;

  revoke all on function private.native_sapa_award_division(text,date,uuid),
    private.plan_admin_native_sapa_ranking_edition(text,date,uuid[],integer),
    public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text)
    from public,anon,authenticated,service_role;
  grant execute on function public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text)
    to authenticated;

  -- Keep reviewed award-based cutover proof and the two publication receipts
  -- together without changing either existing reviewed CSV publication contract.
  create table private.native_sapa_award_edition_reviews (
    token uuid primary key default gen_random_uuid(),
    actor_id uuid not null,
    category text not null check (category in ('men','women')),
    edition date not null,
    selected_divisions uuid[] not null,
    reference text not null,
    counted_limit integer not null check (counted_limit=8),
    plan_hash text not null,
    expires_at timestamptz not null,
    published_at timestamptz,
    source_evidence jsonb,
    receipt jsonb,
    check ((receipt is null)=(published_at is null) and (receipt is null)=(source_evidence is null))
  );
  create index native_sapa_award_edition_reviews_expiry
    on private.native_sapa_award_edition_reviews(actor_id,category,expires_at) where published_at is null;
  alter table private.native_sapa_award_edition_reviews enable row level security;
  revoke all on table private.native_sapa_award_edition_reviews from public,anon,authenticated,service_role;

  create function private.native_sapa_award_edition_baseline(p_category text,p_standings jsonb)
  returns jsonb language plpgsql stable set search_path='' as $$
  declare
    prior_native private.native_sapa_main_ranking_editions;
    prior_archive private.sapa_main_ranking_editions;
    source text;
    prior_date date;
    prior_count integer;
    mapped_ids jsonb;
    unavailable_count integer;
    removed_count integer;
    added_count integer;
    source_key text;
  begin
    select * into prior_native from private.native_sapa_main_ranking_editions r
      where r.category=p_category order by r.revision desc limit 1;
    if found then
      source:='fourm';
      prior_date:=prior_native.edition;
      prior_count:=prior_native.source_count;
      source_key:=prior_native.payload_key;
      select coalesce(jsonb_agg(r.player_id::text order by r.player_id),'[]'::jsonb) into mapped_ids
        from private.native_sapa_main_ranking_rows r
        where r.category=p_category and r.revision=prior_native.revision;
    else
      select * into prior_archive from private.sapa_main_ranking_editions a where a.category=p_category;
      if found then
        source:='archive';
        prior_date:=prior_archive.edition;
        prior_count:=prior_archive.source_count;
        source_key:=encode(sha256(convert_to(prior_archive.ranking_rows::text,'UTF8')),'hex');
        -- An ambiguous provider ID provides no verified 4M roster comparison,
        -- even when only one of the approved profiles is currently visible.
        with approved_ids as (
          select upper(btrim(p.rankedin_id)) provider_id,min(p.id) player_id,count(*) matches
          from public.players p join (
            select e.value->>'providerId' id from jsonb_array_elements(prior_archive.ranking_rows) e(value)
          ) archived on archived.id=upper(btrim(p.rankedin_id))
          where p.approved is true and p.account_type='player' group by upper(btrim(p.rankedin_id))
        )
        select coalesce(jsonb_agg(a.player_id::text order by a.player_id),'[]'::jsonb) into mapped_ids
        from approved_ids a join private.native_sapa_main_public_players p on p.id=a.player_id
        where a.matches=1;
      else
        source:='unavailable';
      end if;
    end if;

    if source<>'unavailable' then
      unavailable_count:=prior_count-jsonb_array_length(mapped_ids);
      with previous as materialized (select value id from jsonb_array_elements_text(mapped_ids)),
        proposed as materialized (select r.value->>'playerId' id from jsonb_array_elements(p_standings) r(value))
      select (select count(*) from previous p where not exists(select from proposed n where n.id=p.id)),
        case when unavailable_count=0 then
          (select count(*) from proposed n where not exists(select from previous p where p.id=n.id))
        end
      into removed_count,added_count;
    end if;
    return jsonb_build_object('baseline',jsonb_build_object('source',source,'edition',to_char(prior_date,'YYYY-MM-DD'),
        'playerCount',prior_count,'unmappedPlayerCount',unavailable_count),
      'removedPlayerCount',removed_count,'addedPlayerCount',added_count,
      'baselineEvidence',jsonb_build_array(source_key,mapped_ids));
  end $$;

  create function private.native_sapa_award_edition_plan(
    p_category text,p_edition date,p_division_ids uuid[],p_reference text,p_counted_limit integer,p_actor uuid
  ) returns jsonb language plpgsql stable set search_path='' as $$
  declare
    plan jsonb;
    standings jsonb;
    results jsonb;
    source_key text;
    standings_review jsonb;
    baseline jsonb;
  begin
    plan:=private.plan_admin_native_sapa_ranking_edition(p_category,p_edition,p_division_ids,p_counted_limit);
    standings:=plan->'standings';
    results:=private.native_breakdown_input(p_reference,plan->'results');

    source_key:=private.native_sapa_main_ranking_payload_key(p_category,p_edition,p_reference,standings);
    standings_review:=private.native_sapa_main_ranking_review(p_category,p_edition,p_reference,standings,source_key,p_actor);
    if exists (
      with standing_ids as (select r.value->>'playerId' id from jsonb_array_elements(standings) r(value)),
        result_ids as (select distinct r.value->>'playerId' id from jsonb_array_elements(results) r(value))
      select from standing_ids s full outer join result_ids r using(id) where s.id is null or r.id is null
    ) then
      raise exception 'Every player in the proposed standings needs a complete result history.' using errcode='22023';
    end if;
    baseline:=private.native_sapa_award_edition_baseline(p_category,standings);

    return jsonb_build_object('version',1,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
      'divisionIds',to_jsonb(p_division_ids),'reference',p_reference,'countedLimit',p_counted_limit,
      'baseRevision',standings_review->'revision','nextRevision',(standings_review->>'revision')::integer+1,
      'standingCount',standings_review->'sourceCount','resultCount',jsonb_array_length(results),
      'divisions',plan->'divisions','standings',standings_review->'rows',
      'tieBreaks',coalesce(plan->'tieBreaks','[]'::jsonb),
      'results',results,'standingsPayloadKey',source_key,'standingsReviewKey',standings_review->>'reviewKey',
      'sourceEvidence',coalesce(plan->'evidence','[]'::jsonb))||baseline;
  end $$;

  create function private.lock_native_sapa_award_edition_sources(p_division_ids uuid[])
  returns void language plpgsql volatile set search_path='' as $$
  declare
    event_ids bigint[];
    event_id bigint;
    division_id uuid;
  begin
    select array_agg(s.event_id order by s.event_id) into event_ids
    from (select distinct v.event_id from public.tournament_divisions v where v.id=any(p_division_ids)) s;
    -- Acquire whole-event advisory locks in a common order, before narrower
    -- draw and row locks used by scoring and the native award transaction.
    foreach event_id in array coalesce(event_ids,'{}'::bigint[]) loop
      perform pg_advisory_xact_lock(hashtextextended('tm:'||event_id,0));
    end loop;
    foreach event_id in array coalesce(event_ids,'{}'::bigint[]) loop
      perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||event_id,0));
    end loop;
    for division_id in select v.id from public.tournament_divisions v where v.id=any(p_division_ids) order by v.id loop
      perform pg_advisory_xact_lock(hashtextextended(division_id::text,0));
    end loop;
    perform c.id from public.calendar c where c.id=any(event_ids) order by c.id for share;
    perform v.id from public.tournament_divisions v where v.id=any(p_division_ids) order by v.id for update;

    -- The installed plate scorer may hold a draw while waiting on its division.
    begin
      perform d.id from public.draws d where d.division_id=any(p_division_ids) order by d.id for update nowait;
    exception when lock_not_available then
      raise exception 'A selected draw is being edited. Wait for it to finish and review the SAPA edition again.'
        using errcode='40001';
    end;
    perform m.id from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.division_id=any(p_division_ids) order by m.id for update of m;
    perform s.id from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
      join public.draws d on d.id=m.draw_id where d.division_id=any(p_division_ids) order by s.id for share of s;
    perform e.id from public.draw_entries e join public.draws d on d.id=e.draw_id
      where d.division_id=any(p_division_ids) order by e.id for share of e;
    perform s.id from public.draw_standings s join public.draws d on d.id=s.draw_id
      where d.division_id=any(p_division_ids) order by s.id for share of s;
    perform f.division_id from public.tournament_finalisations f where f.division_id=any(p_division_ids)
      order by f.division_id for share;
    -- Also freeze the foreign-key targets of possible reversal rows in other
    -- divisions while comparing and publishing this exact award source.
    begin
      perform a.id from public.player_ranking_points a where a.division_id=any(p_division_ids) and a.event_id=any(event_ids)
        order by a.id for update nowait;
    exception when lock_not_available then
      raise exception 'Saved awards are being edited. Wait for the edit to finish and review the SAPA edition again.'
        using errcode='40001';
    end;
    perform p.id from public.players p where p.id in (
      select a.player_id from public.player_ranking_points a
      where a.division_id=any(p_division_ids) and a.event_id=any(event_ids)
    ) order by p.id for share;
  end $$;

  create function public.review_admin_native_sapa_ranking_edition(
    p_category text,p_edition date,p_division_ids uuid[],p_reference text,p_counted_limit integer
  ) returns jsonb language plpgsql volatile security definer set search_path='' as $$
  declare
    actor uuid:=private.require_native_sapa_main_admin();
    reference text:=btrim(p_reference);
    plan jsonb;
    review private.native_sapa_award_edition_reviews;
  begin
    if p_category is null or p_category not in ('men','women') or p_edition is null
      or p_edition not between date '0001-01-01' and (now() at time zone 'Africa/Johannesburg')::date
      or p_counted_limit is distinct from 8 then
      raise exception 'Choose a current SAPA Main edition using the approved Best 8 tournament policy.' using errcode='22023';
    end if;
    if reference is null or char_length(reference) not between 1 and 200 or reference !~ '[^[:space:]]'
      or reference ~ '[[:cntrl:]]' then
      raise exception 'Enter an approved policy reference of up to 200 characters.' using errcode='22023';
    end if;

    plan:=private.native_sapa_award_edition_plan(p_category,p_edition,p_division_ids,reference,p_counted_limit,actor);
    delete from private.native_sapa_award_edition_reviews r
      where r.actor_id=actor and r.category=p_category and r.published_at is null and r.expires_at<=clock_timestamp();
    insert into private.native_sapa_award_edition_reviews(actor_id,category,edition,selected_divisions,reference,
      counted_limit,plan_hash,expires_at)
    values(actor,p_category,p_edition,p_division_ids,reference,p_counted_limit,
      encode(sha256(convert_to(plan::text,'UTF8')),'hex'),clock_timestamp()+interval '20 minutes')
    returning * into review;
    return (plan-array['results','standingsPayloadKey','standingsReviewKey','sourceEvidence','baselineEvidence'])
      ||jsonb_build_object('reviewToken',review.token,'expiresAt',
        to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  end $$;

  create function public.confirm_admin_native_sapa_ranking_edition(
    p_category text,p_edition date,p_review_token uuid,p_confirm_complete boolean
  ) returns jsonb language plpgsql volatile security definer set search_path='' as $$
  declare
    actor uuid:=private.require_native_sapa_main_admin();
    review private.native_sapa_award_edition_reviews;
    saved private.native_sapa_main_ranking_editions;
    plan jsonb;
    breakdown_review jsonb;
    breakdown_receipt jsonb;
    saved_receipt jsonb;
  begin
    if p_category is null or p_category not in ('men','women') or p_edition is null or p_review_token is null
      or p_confirm_complete is distinct from true then
      raise exception 'Review the edition and confirm this is the complete event selection for its standings and results.'
        using errcode='22023';
    end if;
    select * into review from private.native_sapa_award_edition_reviews r where r.token=p_review_token
      and r.actor_id=actor and r.category=p_category and r.edition=p_edition;
    if not found then
      raise exception 'This ranking review is unavailable. Review the current SAPA edition again.' using errcode='40001';
    end if;
    if review.receipt is not null then return review.receipt; end if;

    -- Both existing CSV tools use this same category lock.
    perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0));
    perform private.require_native_sapa_main_admin();
    select * into review from private.native_sapa_award_edition_reviews r where r.token=p_review_token
      and r.actor_id=actor and r.category=p_category and r.edition=p_edition for update;
    if not found or (review.receipt is null and review.expires_at<=clock_timestamp()) then
      raise exception 'This ranking review expired. Review the current SAPA edition again.' using errcode='40001';
    end if;
    if review.receipt is not null then return review.receipt; end if;

    if not exists(select from private.native_sapa_main_ranking_editions e where e.category=p_category) then
      -- The parallel imported-edition worker does not take the native lock.
      lock table private.sapa_main_ranking_editions in share mode;
    end if;
    perform private.lock_native_sapa_award_edition_sources(review.selected_divisions);
    perform private.require_native_sapa_main_admin();
    if review.expires_at<=clock_timestamp() then
      raise exception 'This ranking review expired. Review the current SAPA edition again.' using errcode='40001';
    end if;
    begin
      plan:=private.native_sapa_award_edition_plan(p_category,p_edition,review.selected_divisions,
        review.reference,review.counted_limit,actor);
    exception when sqlstate '22023' then
      raise exception 'The selected divisions, awards, or current standing changed. Review the SAPA edition again.' using errcode='40001';
    end;
    if encode(sha256(convert_to(plan::text,'UTF8')),'hex') is distinct from review.plan_hash then
      raise exception 'The selected divisions, awards, or current standing changed. Review the SAPA edition again.' using errcode='40001';
    end if;

    -- A new award-source review always owns its results in a distinct edition
    -- revision, including when a correction leaves the standings totals unchanged.
    insert into private.native_sapa_main_ranking_editions(category,revision,edition,reference,source_count,
      publisher_id,payload_key,review_key)
    values(p_category,(plan->>'nextRevision')::integer,p_edition,review.reference,(plan->>'standingCount')::integer,
      actor,plan->>'standingsPayloadKey',plan->>'standingsReviewKey')
    returning * into saved;
    insert into private.native_sapa_main_ranking_rows(category,revision,position,player_id,reviewed_name,ranking_rank,points,ranking_change)
    select p_category,saved.revision,r.position,(r.value->>'playerId')::bigint,r.value->>'name',
      (r.value->>'rank')::integer,(r.value->>'points')::numeric,(r.value->>'change')::integer
    from jsonb_array_elements(plan->'standings') with ordinality r(value,position);

    -- Reuse the existing exact-edition history validation and writer. A failure
    -- here rolls back the standings, receipt, and all associated result rows.
    breakdown_review:=private.build_native_breakdown_review(saved,review.reference,plan->'results',actor);
    breakdown_receipt:=public.publish_native_ranking_breakdown(
      p_category,saved.revision,review.reference,plan->'results',breakdown_review->>'reviewKey');
    if breakdown_receipt->'playerCount' is distinct from plan->'standingCount'
      or breakdown_receipt->'rowCount' is distinct from plan->'resultCount'
      or (breakdown_receipt->>'editionRevision')::integer is distinct from saved.revision then
      raise exception 'The standings and result breakdown could not be published together.' using errcode='40001';
    end if;

    saved_receipt:=jsonb_build_object('version',1,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
      'editionRevision',saved.revision,'breakdownRevision',breakdown_receipt->'revision','reference',review.reference,
      'divisionCount',cardinality(review.selected_divisions),'standingCount',plan->'standingCount',
      'resultCount',plan->'resultCount','publishedAt',breakdown_receipt->>'publishedAt','reviewToken',review.token);
    update private.native_sapa_award_edition_reviews r set published_at=saved.published_at,receipt=saved_receipt,
      source_evidence=jsonb_build_object('awards',plan->'sourceEvidence','priorEdition',plan->'baseline',
        'newlyIdentifiedPlayers',plan->'addedPlayerCount','omittedIdentifiedPlayers',plan->'removedPlayerCount')
      where r.token=review.token;
    return saved_receipt;
  end $$;

  revoke all on function private.native_sapa_award_edition_baseline(text,jsonb),
    private.native_sapa_award_edition_plan(text,date,uuid[],text,integer,uuid),
    private.lock_native_sapa_award_edition_sources(uuid[]),
    public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer),
    public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)
    from public,anon,authenticated,service_role;
  grant execute on function public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer),
    public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean) to authenticated;

  notify pgrst, 'reload schema';
end;
$native_ranking_release$;
