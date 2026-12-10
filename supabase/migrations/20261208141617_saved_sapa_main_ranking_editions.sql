-- The verified source worker publishes one complete SAPA Main edition per category.
create table private.sapa_main_ranking_editions (
  category text primary key check (category in ('men','women')),
  edition date not null check (edition between date '0001-01-01' and date '9999-12-31'),
  verified_at timestamptz not null default clock_timestamp(),
  source_count integer not null check (source_count between 1 and 10000),
  ranking_rows jsonb not null check (jsonb_typeof(ranking_rows)='array' and jsonb_array_length(ranking_rows)=source_count)
);
alter table private.sapa_main_ranking_editions enable row level security;
revoke all on table private.sapa_main_ranking_editions from public,anon,authenticated,service_role;

create function public.get_public_sapa_main_ranking_edition(p_category text,p_take integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare snapshot jsonb;
begin
  if p_category is null or p_category not in ('men','women') or p_take is null or p_take not between 1 and 10000 then
    raise exception 'Choose a SAPA Main category and a limit between 1 and 10000' using errcode='22023';
  end if;
  select jsonb_build_object('category',e.category,'edition',to_char(e.edition,'YYYY-MM-DD'),
    'verifiedAt',to_char(e.verified_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'sourceCount',e.source_count,'rows',case when p_take>=e.source_count then e.ranking_rows
      else jsonb_path_query_array(e.ranking_rows,'$[0 to $last]',jsonb_build_object('last',p_take-1)) end)
  into snapshot from private.sapa_main_ranking_editions e where e.category=p_category;
  return snapshot;
end $$;

create function public.get_public_sapa_main_ranking_player(
  p_category text,p_edition text,p_provider_id text,p_participant_id text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare edition_date date; player_row jsonb;
begin
  if p_category is null or p_category not in ('men','women')
    or p_edition is null or p_edition !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or p_provider_id is null or p_provider_id !~ '^R[0-9]+$'
    or p_participant_id is null or p_participant_id !~ '^[1-9][0-9]{0,18}$'
    or (char_length(p_participant_id)=19 and p_participant_id>'9223372036854775807') then
    raise exception 'Choose an exact SAPA Main edition and player identities' using errcode='22023';
  end if;
  begin
    edition_date:=p_edition::date;
  exception when invalid_datetime_format or datetime_field_overflow then
    raise exception 'Choose a valid SAPA Main edition date' using errcode='22023';
  end;
  select jsonb_path_query_first(e.ranking_rows,'$[*] ? (@.providerId == $provider && @.participantId == $participant)',
    jsonb_build_object('provider',p_provider_id,'participant',p_participant_id))
  into player_row from private.sapa_main_ranking_editions e
  where e.category=p_category and e.edition=edition_date;
  return player_row;
end $$;

create function public.publish_sapa_main_ranking_edition(p_category text,p_edition date,p_source_count integer,p_rows jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare valid boolean; canonical_rows jsonb;
begin
  if p_category is null or p_category not in ('men','women') or p_edition is null
    or p_edition not between date '0001-01-01' and date '9999-12-31'
    or p_edition > (current_timestamp at time zone 'Africa/Johannesburg')::date
    or p_source_count is null or p_source_count not between 1 and 10000
    or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Provide a dated SAPA Main category and its complete ranking rows' using errcode='22023';
  end if;
  if jsonb_array_length(p_rows)<>p_source_count then
    raise exception 'The SAPA Main ranking rows do not match the full source count' using errcode='22023';
  end if;

  with fields as (
    select r.position,r.value, r.value->>'providerId' as provider_id,r.value->>'participantId' as participant_id,
      btrim(r.value->>'name') as player_name,
      case when jsonb_typeof(r.value->'rank')='number' then (r.value->>'rank')::numeric end as ranking_rank,
      case when jsonb_typeof(r.value->'points')='number' then (r.value->>'points')::numeric end as points,
      case when jsonb_typeof(r.value->'change')='number' then (r.value->>'change')::numeric end as ranking_change
    from jsonb_array_elements(p_rows) with ordinality r(value,position)
  ), ordered as (
    select f.*,lag(f.ranking_rank) over (order by f.position) as previous_rank from fields f
  )
  select bool_and(coalesce(
    jsonb_typeof(o.value->'providerId')='string' and o.provider_id ~ '^R[0-9]+$'
    and jsonb_typeof(o.value->'participantId')='string' and o.participant_id ~ '^[1-9][0-9]{0,18}$'
    and (char_length(o.participant_id)<19 or o.participant_id <= '9223372036854775807')
    and jsonb_typeof(o.value->'name')='string' and char_length(o.player_name)<=300 and o.player_name ~ '[^[:space:]]'
    and o.ranking_rank between 1 and 2147483647 and o.ranking_rank=trunc(o.ranking_rank)
    and (case when o.position=1 then o.ranking_rank=1 else o.ranking_rank>=o.previous_rank end)
    and o.points between 0 and '1.7976931348623157e308'::numeric
    and (jsonb_typeof(o.value->'change')='null' or (
      o.ranking_change between -2147483648 and 2147483647 and o.ranking_change=trunc(o.ranking_change)
    )),false)) and count(distinct o.participant_id)=p_source_count and count(distinct o.provider_id)=p_source_count,
    jsonb_agg(jsonb_build_object('providerId',o.provider_id,'participantId',o.participant_id,'name',o.player_name,
      'rank',o.ranking_rank,'points',o.points,'change',o.ranking_change) order by o.position)
  into valid,canonical_rows from ordered o;

  if not valid then
    raise exception 'The SAPA Main ranking rows have invalid identities, points or standings order' using errcode='22023';
  end if;

  -- The unique category key serializes competing publications. The age check
  -- is evaluated against the locked row, including first-publish races.
  insert into private.sapa_main_ranking_editions as current_edition(category,edition,source_count,ranking_rows)
  values(p_category,p_edition,p_source_count,canonical_rows)
  on conflict (category) do update set edition=excluded.edition,verified_at=clock_timestamp(),
    source_count=excluded.source_count,ranking_rows=excluded.ranking_rows
  where current_edition.edition<=excluded.edition;
  if not found then raise exception 'A newer SAPA Main ranking edition is already published' using errcode='40001'; end if;

  return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),'sourceCount',p_source_count);
end $$;

revoke all on function public.get_public_sapa_main_ranking_edition(text,integer),
  public.get_public_sapa_main_ranking_player(text,text,text,text),
  public.publish_sapa_main_ranking_edition(text,date,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.get_public_sapa_main_ranking_edition(text,integer),
  public.get_public_sapa_main_ranking_player(text,text,text,text) to anon,authenticated;
grant execute on function public.publish_sapa_main_ranking_edition(text,date,integer,jsonb) to service_role;
notify pgrst,'reload schema';
