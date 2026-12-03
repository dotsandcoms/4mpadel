-- Extend the reviewed 4M ranking editions without rewriting legacy cache rows.
create function private.native_circuit_ranking_categories()
returns text[] language sql immutable set search_path='' as $$
  select array['broll-men','broll-women','grand-tour-men-35','grand-tour-men-40','grand-tour-men-45',
    'grand-tour-men-50','grand-tour-men-55']::text[]
$$;

create function private.native_ranking_categories()
returns text[] language sql immutable set search_path='' as $$
  select array['men','women']::text[]||private.native_circuit_ranking_categories()
$$;

alter table private.native_sapa_main_ranking_editions
  drop constraint native_sapa_main_ranking_editions_category_check,
  add constraint native_sapa_main_ranking_editions_category_check check (category=any(private.native_ranking_categories()));

create or replace function public.get_admin_native_sapa_main_status()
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

create or replace function private.native_sapa_main_ranking_payload_key(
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

create or replace function private.native_sapa_main_ranking_review(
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

create or replace function public.publish_native_sapa_main_ranking_edition(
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

create or replace function public.get_public_native_sapa_main_ranking_edition(p_category text,p_take integer)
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
    'verifiedAt',to_char(e.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'sourceCount',(select count(*) from visible),'rows',coalesce((
      select jsonb_agg(jsonb_build_object('playerId',p.player_id::text,'name',p.player_name,'rank',p.ranking_rank,
        'points',p.points,'change',p.ranking_change) order by p.position) from page p
    ),'[]'::jsonb)) into result from latest e;
  return result;
end $$;

-- This wrapper also lets clients identify databases with circuit support
-- without treating a rejected category as an empty published edition.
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
    'edition',to_char(latest.edition,'YYYY-MM-DD'),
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

create or replace function public.get_public_native_sapa_main_ranking_player(p_player_id text)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.native_ranking_player_editions(p_player_id,array['men','women']);
$$;

create function public.get_public_native_circuit_ranking_player(p_player_id text)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.native_ranking_player_editions(p_player_id,private.native_circuit_ranking_categories());
$$;

revoke all on function private.native_circuit_ranking_categories(),private.native_ranking_categories(),
  private.native_ranking_player_editions(text,text[]),public.get_public_native_circuit_ranking_edition(text,integer),
  public.get_public_native_circuit_ranking_player(text) from public,anon,authenticated,service_role;
grant execute on function public.get_public_native_circuit_ranking_edition(text,integer),
  public.get_public_native_circuit_ranking_player(text) to anon,authenticated;
notify pgrst,'reload schema';
