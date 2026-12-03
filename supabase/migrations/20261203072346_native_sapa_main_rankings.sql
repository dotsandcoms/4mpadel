-- Keep the 4M-published series separate from imported editions used by existing clients.
create table private.native_sapa_main_ranking_editions (
  category text not null check (category in ('men','women')),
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
  if p_category is null or p_category not in ('men','women') or p_edition is null
    or p_edition not between date '0001-01-01' and local_today or char_length(p_reference) is null
    or char_length(p_reference) not between 1 and 200 or p_reference !~ '[^[:space:]]'
    or p_reference ~ '[[:cntrl:]]' or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Choose a category, edition date and official SAPA reference, and provide the full ranking.'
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
  if base_revision is null then
    select e.edition into imported_edition from private.sapa_main_ranking_editions e where e.category=p_category;
  end if;
  if greatest(latest_edition,imported_edition)>p_edition then
    raise exception 'A newer SAPA Main edition is already published for this category.' using errcode='40001';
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
  select jsonb_build_object('men',(select receipt from latest where category='men'),
    'women',(select receipt from latest where category='women')) into result;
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
    raise exception 'Review the SAPA Main edition before publishing it.' using errcode='22023';
  end if;
  payload_key:=private.native_sapa_main_ranking_payload_key(p_category,p_edition,reference,p_rows);
  perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0));
  select * into latest from private.native_sapa_main_ranking_editions e
    where e.category=p_category order by e.revision desc limit 1;

  -- A lost response can be retried against the exact current receipt.
  if latest.review_key=p_review_key and latest.payload_key=payload_key and latest.publisher_id=actor then
    return private.native_sapa_main_ranking_receipt(latest);
  end if;
  if latest.revision is null then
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
  if p_category is null or p_category not in ('men','women') or p_take is null or p_take not between 1 and 10000 then
    raise exception 'Choose a SAPA Main category and a limit between 1 and 10000.' using errcode='22023';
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
    'verifiedAt',to_char(e.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'sourceCount',(select count(*) from visible),'rows',coalesce((
      select jsonb_agg(jsonb_build_object('playerId',p.player_id::text,'name',p.player_name,'rank',p.ranking_rank,
        'points',p.points,'change',p.ranking_change) order by p.position) from page p
    ),'[]'::jsonb)) into result from latest e;
  return result;
end $$;

create function public.get_public_native_sapa_main_ranking_player(p_player_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if p_player_id is null or p_player_id !~ '^[1-9][0-9]{0,18}$'
    or (char_length(p_player_id)=19 and p_player_id>'9223372036854775807') then
    raise exception 'Choose an exact 4M player ID.' using errcode='22023';
  end if;
  with latest as (
    select distinct on (e.category) e.category,e.revision,e.edition
    from private.native_sapa_main_ranking_editions e order by e.category,e.revision desc
  ), editions as (
    select e.category,jsonb_build_object('edition',to_char(e.edition,'YYYY-MM-DD'),
      'row',case when p.id is not null then jsonb_build_object('playerId',r.player_id::text,'name',p.name,
        'rank',r.ranking_rank,'points',r.points,'change',r.ranking_change) end) player
    from latest e left join private.native_sapa_main_ranking_rows r
      on r.category=e.category and r.revision=e.revision and r.player_id=p_player_id::bigint
    left join private.native_sapa_main_public_players p on p.id=r.player_id
  )
  select jsonb_build_object('men',(select player from editions where category='men'),
    'women',(select player from editions where category='women')) into result;
  return result;
end $$;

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
notify pgrst,'reload schema';
