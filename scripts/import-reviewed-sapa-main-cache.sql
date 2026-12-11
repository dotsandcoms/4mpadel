-- Run in a transaction after installing the saved-edition migration.
-- psql -X -1 -v sapa_category=women -v sapa_edition=YYYY-MM-DD \
--   -v sapa_cache_md5=reviewed-md5 -f import-reviewed-sapa-main-cache.sql
\set ON_ERROR_STOP on
select set_config('fourm.sapa_import_category', :'sapa_category', true) as sapa_import_category,
  set_config('fourm.sapa_import_edition', :'sapa_edition', true) as sapa_import_edition,
  set_config('fourm.sapa_import_cache_md5', :'sapa_cache_md5', true) as sapa_import_cache_md5 \gset

do $$
declare
  category text:=current_setting('fourm.sapa_import_category');
  edition text:=current_setting('fourm.sapa_import_edition');
  expected text:=current_setting('fourm.sapa_import_cache_md5');
  match_type integer;
  age_group integer;
  source_payload jsonb;
  source_count integer;
  ranking_rows jsonb;
begin
  if category='men' then match_type:=3; age_group:=82;
  elsif category='women' then match_type:=4; age_group:=83;
  else raise exception 'Choose a SAPA Main category' using errcode='22023';
  end if;
  if edition !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or expected !~ '^[a-f0-9]{32}$' then
    raise exception 'Supply the reviewed edition date and source digest' using errcode='22023';
  end if;

  select c.payload into source_payload from public.rankedin_cache c
  where c.url='https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType='||match_type
    ||'&ageGroup='||age_group||'&weekFromNow=0&language=en&skip=0&take=1000'
  for share;
  if md5(source_payload::text) is distinct from expected then
    raise exception 'The saved SAPA Main source changed or is unavailable. Review it again before importing' using errcode='40001';
  end if;
  if jsonb_typeof(source_payload->'Payload') is distinct from 'array' then
    raise exception 'The cached leaderboard has no verified ranking rows' using errcode='22023';
  end if;
  source_count:=jsonb_array_length(source_payload->'Payload');
  if source_count not between 1 and 1000 or source_payload->'TotalCount' is distinct from to_jsonb(source_count)
    or source_payload->'HasMore'='true'::jsonb or source_payload->'hasMore'='true'::jsonb then
    raise exception 'The saved page does not cover the entire SAPA Main edition' using errcode='22023';
  end if;

  select jsonb_agg(jsonb_build_object('providerId',upper(btrim(row->>'RankedinId')),
    'participantId',row#>>'{Participant,Id}','name',row->'Name','rank',row->'Standing',
    'points',row#>'{ParticipantPoints,Points}','change',case when row->'HasPreviousWeekEntries'='false'::jsonb
      then null else row->'StandingDiff' end) order by position)
  into ranking_rows from jsonb_array_elements(source_payload->'Payload') with ordinality page(row,position)
  where row#>>'{ParticipantPoints,RankingDate}' ~ ('^'||edition||'(T00:00:00(\.0+)?Z?)?$')
    and row#>'{Participant,OrganisationRankingId}'='15809'::jsonb
    and row#>'{Participant,MatchTypeId}'=to_jsonb(match_type)
    and row#>'{ParticipantPoints,AgeGroup}'=to_jsonb(age_group)
    and jsonb_typeof(row#>'{Participant,Id}')='number'
    and case when row#>>'{Participant,Id}' ~ '^[1-9][0-9]{0,15}$'
      then (row#>>'{Participant,Id}')::numeric<=9007199254740991 else false end
    and row#>'{ParticipantPoints,RankingParticipantId}'=row#>'{Participant,Id}';
  if jsonb_array_length(ranking_rows) is distinct from source_count then
    raise exception 'The saved rankings contain a different date, category or participant identity' using errcode='22023';
  end if;
  perform public.publish_sapa_main_ranking_edition(category,edition::date,source_count,ranking_rows);
end $$;
