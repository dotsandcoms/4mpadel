create function private.verified_rankedin_ranking_date(p_value text)
returns date language plpgsql immutable strict set search_path='' as $$
begin
  if p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return null; end if;
  return p_value::date;
exception when datetime_field_overflow or invalid_datetime_format then return null;
end $$;

create function private.public_player_ranking_result_rows(p_rows jsonb)
returns jsonb language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'date',r.value->'date','name',r.value->'name','class',r.value->'class','place',r.value->'place',
    'event_type',r.value->'event_type','points',r.value->'points','eventId',r.value->'eventId'
  )) order by r.position),'[]'::jsonb)
  from jsonb_array_elements(p_rows) with ordinality r(value,position)
  where jsonb_typeof(r.value->'date')='string' and private.verified_rankedin_ranking_date(r.value->>'date') is not null
    and jsonb_typeof(r.value->'name')='string' and r.value->>'name' ~ '[^[:space:]]'
    and char_length(r.value->>'name')<=300
    and jsonb_typeof(r.value->'class')='string' and jsonb_typeof(r.value->'place')='string'
    and char_length(r.value->>'class')<=300 and char_length(r.value->>'place')<=50
    and r.value->>'event_type' in ('tournament','team league')
    and (case when jsonb_typeof(r.value->'points')='number'
      then (r.value->>'points')::numeric between 0 and '1.7976931348623157e308'::numeric else false end)
    and (not (r.value ? 'eventId') or (jsonb_typeof(r.value->'eventId')='string'
      and r.value->>'eventId' ~ '^[1-9][0-9]{0,18}$'
      and (char_length(r.value->>'eventId')<19 or r.value->>'eventId'<='9223372036854775807')))
  having count(*)=jsonb_array_length(p_rows)
$$;
revoke all on function private.verified_rankedin_ranking_date(text),private.public_player_ranking_result_rows(jsonb)
  from public,anon,authenticated,service_role;

-- Read the latest verified scope for a linked public player, or the exact
-- current SAPA Main edition for a player reached through its leaderboard.
create function public.get_public_player_ranking_results(
  p_provider_id text,p_participant_id text,p_organisation_id text,p_age_group integer,p_ranking_type integer,p_player_id bigint default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  linked_profiles bigint; public_profiles bigint; linked_id bigint;
  main_category text; main_edition text; main_row jsonb; snapshot jsonb;
  today date:=(current_timestamp at time zone 'Africa/Johannesburg')::date; edition_text text; edition_date date;
  key_prefix text; first_key text; last_key text;
  best_count integer; all_count integer; best_rows jsonb; all_rows jsonb; archive_rank numeric; archive_points numeric;
begin
  if p_provider_id is null or p_provider_id !~ '^R[0-9]{9}$'
    or p_participant_id is null or p_participant_id !~ '^[1-9][0-9]{0,18}$'
    or (char_length(p_participant_id)=19 and p_participant_id>'9223372036854775807')
    or p_organisation_id is null or p_organisation_id !~ '^[1-9][0-9]{0,18}$'
    or (char_length(p_organisation_id)=19 and p_organisation_id>'9223372036854775807')
    or p_age_group is null or p_age_group<1 or p_ranking_type is null or p_ranking_type<1
    or p_player_id<1 then return null; end if;

  select count(*),count(listed.id),min(p.id) into linked_profiles,public_profiles,linked_id
  from public.players p left join public.players_public listed on listed.id=p.id
  where p.approved is true and p.account_type='player' and upper(btrim(p.rankedin_id))=p_provider_id;
  if linked_profiles>1 or linked_profiles<>public_profiles then return null; end if;
  if p_player_id is not null and linked_id is distinct from p_player_id then return null; end if;

  key_prefix:='published-player-points:'||p_provider_id||':'||p_participant_id||':'||p_age_group||':';
  if p_player_id is null then
    if p_organisation_id<>'15809' then return null; end if;
    main_category:=case
      when p_age_group=82 and p_ranking_type=3 then 'men'
      when p_age_group=83 and p_ranking_type=4 then 'women'
    end;
    if main_category is null then return null; end if;
    select to_char(e.edition,'YYYY-MM-DD'),jsonb_path_query_first(e.ranking_rows,
      '$[*] ? (@.providerId == $provider && @.participantId == $participant)',
      jsonb_build_object('provider',p_provider_id,'participant',p_participant_id))
    into main_edition,main_row from private.sapa_main_ranking_editions e where e.category=main_category;
    if main_row is null then return null; end if;
    first_key:=key_prefix||main_edition;
    last_key:=first_key;
  else
    first_key:=key_prefix||'0001-01-01';
    last_key:=key_prefix||to_char(today,'YYYY-MM-DD');
  end if;

  select scoped.publication into snapshot
  from private.rankedin_history_records r
  cross join lateral (select r.data->'publication' as publication) scoped
  where r.kind='ranking' and r.record_key between first_key and last_key
    and r.record_key=key_prefix||(scoped.publication->>'edition')
    and scoped.publication->'version'='1'::jsonb
    and scoped.publication->>'coverage'='complete-provider-feed'
    and scoped.publication->'providerId'=to_jsonb(p_provider_id)
    and scoped.publication->'participantId'=to_jsonb(p_participant_id)
    and scoped.publication->'organisationId'=to_jsonb(p_organisation_id)
    and scoped.publication->'ageGroup'=to_jsonb(p_age_group)
    and scoped.publication->'rankingType'=to_jsonb(p_ranking_type)
  order by r.record_key desc limit 1;

  edition_text:=snapshot->>'edition';
  edition_date:=private.verified_rankedin_ranking_date(edition_text);
  if jsonb_typeof(snapshot->'edition') is distinct from 'string' or edition_date is null
    or jsonb_typeof(snapshot->'rank') is distinct from 'number' or jsonb_typeof(snapshot->'points') is distinct from 'number'
    or jsonb_typeof(snapshot->'best8') is distinct from 'array' or jsonb_typeof(snapshot->'allResults') is distinct from 'array'
  then return null; end if;
  if edition_date>today or (main_row is not null and (
    main_row->'rank' is distinct from snapshot->'rank' or main_row->'points' is distinct from snapshot->'points'
  )) then return null; end if;
  archive_rank:=(snapshot->>'rank')::numeric;
  archive_points:=(snapshot->>'points')::numeric;
  best_count:=jsonb_array_length(snapshot->'best8');
  all_count:=jsonb_array_length(snapshot->'allResults');
  if archive_rank not between 1 and 2147483647 or archive_rank<>trunc(archive_rank)
    or archive_points not between 0 and '1.7976931348623157e308'::numeric
    or best_count>all_count or all_count>10000 or snapshot->'bestCount' is distinct from to_jsonb(best_count)
    or snapshot->'allCount' is distinct from to_jsonb(all_count) then return null; end if;

  best_rows:=private.public_player_ranking_result_rows(snapshot->'best8');
  all_rows:=private.public_player_ranking_result_rows(snapshot->'allResults');
  if best_rows is null or all_rows is null or exists (
    select value from jsonb_array_elements(best_rows) except all select value from jsonb_array_elements(all_rows)
  ) or (
    select abs(coalesce(sum((r.value->>'points')::numeric),0)-archive_points)>greatest(archive_points,1)*0.000000001
    from jsonb_array_elements(best_rows) r(value)
  ) then return null; end if;

  return jsonb_build_object('version',1,'coverage','complete-provider-feed','providerId',p_provider_id,
    'participantId',p_participant_id,'organisationId',p_organisation_id,'ageGroup',p_age_group,'rankingType',p_ranking_type,
    'edition',edition_text,'rank',archive_rank,'points',archive_points,'bestCount',best_count,'allCount',all_count,
    'best8',best_rows,'allResults',all_rows);
end $$;

revoke all on function public.get_public_player_ranking_results(text,text,text,integer,integer,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_ranking_results(text,text,text,integer,integer,bigint) to anon,authenticated;
notify pgrst,'reload schema';
