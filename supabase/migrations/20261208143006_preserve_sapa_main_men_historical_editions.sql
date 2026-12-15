-- Private historical preservation only. Applying this DDL does not import any rows.
create table private.sapa_main_men_historical_editions (
  edition date primary key check (edition in (date '2026-10-26',date '2026-11-09')),
  source_cache_key text not null,
  source_cache_digest text not null check (source_cache_digest ~ '^[a-f0-9]{32}$'),
  source_cached_at timestamptz not null,
  source_count integer not null check (
    (edition=date '2026-10-26' and source_count=1392) or (edition=date '2026-11-09' and source_count=1424)
  ),
  ranking_rows jsonb not null check (jsonb_typeof(ranking_rows)='array' and jsonb_array_length(ranking_rows)=source_count),
  archived_at timestamptz not null default clock_timestamp()
);
alter table private.sapa_main_men_historical_editions enable row level security;
revoke all on table private.sapa_main_men_historical_editions from public,anon,authenticated,service_role;

create function private.archive_reviewed_sapa_main_men_edition(p_edition date,p_source_digest text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  source_key text:='https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=3&ageGroup=82&weekFromNow=0&language=en&skip=0&take=2000';
  source_at timestamptz;
  source_payload jsonb;
  edition_date text:=to_char(p_edition,'YYYY-MM-DD');
  expected_count integer;
  valid_rows boolean;
  ranking_rows jsonb;
  archived_now boolean;
begin
  if p_source_digest is null or p_source_digest !~ '^[a-f0-9]{32}$' then
    raise exception 'Supply the reviewed digest of the saved ranking edition' using errcode='22023';
  end if;
  case p_edition
    when date '2026-10-26' then
      source_key:=source_key||'&_4m_cache_version=2';
      expected_count:=1392;
    when date '2026-11-09' then expected_count:=1424;
    else raise exception 'Choose one of the two reviewed historical Men''s editions' using errcode='22023';
  end case;

  select c.updated_at,c.payload into source_at,source_payload
  from public.rankedin_cache c where c.url=source_key for share;
  if source_at is null or md5(source_payload::text) is distinct from p_source_digest then
    raise exception 'The reviewed saved ranking changed or is unavailable' using errcode='40001';
  end if;
  if jsonb_typeof(source_payload->'Payload') is distinct from 'array' then
    raise exception 'The saved ranking rows are unavailable' using errcode='22023';
  end if;
  if source_payload->'TotalCount' is distinct from to_jsonb(expected_count)
    or jsonb_array_length(source_payload->'Payload')<>expected_count
    or source_payload->'HasMore'='true'::jsonb or source_payload->'hasMore'='true'::jsonb then
    raise exception 'The saved ranking page does not cover the complete historical edition' using errcode='22023';
  end if;

  with fields as (
    select page.position,page.item,
      upper(btrim(page.item->>'RankedinId')) as provider_id,page.item#>>'{Participant,Id}' as participant_id,
      btrim(page.item->>'Name') as player_name,
      case when jsonb_typeof(page.item->'Standing')='number' then (page.item->>'Standing')::numeric end as standing,
      case when jsonb_typeof(page.item#>'{ParticipantPoints,Points}')='number' then (page.item#>>'{ParticipantPoints,Points}')::numeric end as points,
      case when page.item->'HasPreviousWeekEntries' is distinct from 'false'::jsonb
        and jsonb_typeof(page.item->'StandingDiff')='number' then (page.item->>'StandingDiff')::numeric end as standing_change
    from jsonb_array_elements(source_payload->'Payload') with ordinality page(item,position)
  ), ordered as (
    select f.*,lag(f.standing) over (order by f.position) as previous_standing from fields f
  )
  select bool_and(coalesce(
    jsonb_typeof(r.item->'RankedinId')='string' and r.provider_id ~ '^R[0-9]+$'
    and jsonb_typeof(r.item#>'{Participant,Id}')='number'
    and (case when r.participant_id ~ '^[1-9][0-9]{0,15}$' then r.participant_id::numeric<=9007199254740991 else false end)
    and r.item#>'{ParticipantPoints,RankingParticipantId}'=r.item#>'{Participant,Id}'
    and jsonb_typeof(r.item->'Name')='string' and char_length(r.player_name)<=300 and r.player_name ~ '[^[:space:]]'
    and r.item#>'{Participant,OrganisationRankingId}'='15809'::jsonb and r.item#>'{Participant,MatchTypeId}'='3'::jsonb
    and r.item#>'{ParticipantPoints,AgeGroup}'='82'::jsonb
    and r.item#>>'{ParticipantPoints,RankingDate}' ~ ('^'||edition_date||'(T00:00:00(\.0+)?Z?)?$')
    and r.standing between 1 and 2147483647 and r.standing=trunc(r.standing)
    and (case when r.position=1 then r.standing=1 else r.standing>=r.previous_standing end)
    and r.points between 0 and '1.7976931348623157e308'::numeric
    and (r.item->'HasPreviousWeekEntries'='false'::jsonb or jsonb_typeof(r.item->'StandingDiff')='null'
      or (r.standing_change between -2147483648 and 2147483647 and r.standing_change=trunc(r.standing_change))),false))
    and count(distinct r.provider_id)=expected_count and count(distinct r.participant_id)=expected_count,
    jsonb_agg(jsonb_build_object('providerId',r.provider_id,'participantId',r.participant_id,'name',r.player_name,
      'rank',r.standing,'points',r.points,'change',r.standing_change) order by r.position)
  into valid_rows,ranking_rows from ordered r;

  if valid_rows is distinct from true then
    raise exception 'The saved ranking rows contain inconsistent date, scope, identity, points or order' using errcode='22023';
  end if;

  insert into private.sapa_main_men_historical_editions(edition,source_cache_key,source_cache_digest,source_cached_at,source_count,ranking_rows)
  values(p_edition,source_key,p_source_digest,source_at,expected_count,ranking_rows)
  on conflict (edition) do nothing;
  archived_now:=found;
  if not archived_now and not exists (select 1 from private.sapa_main_men_historical_editions e where e.edition=p_edition
    and e.source_cache_key=source_key and e.source_cache_digest=p_source_digest and e.source_count=expected_count) then
    raise exception 'A different source has already been preserved for this edition' using errcode='40001';
  end if;
  return jsonb_build_object('edition',edition_date,'sourceCount',expected_count,'archived',archived_now);
end $$;
revoke all on function private.archive_reviewed_sapa_main_men_edition(date,text) from public,anon,authenticated,service_role;
