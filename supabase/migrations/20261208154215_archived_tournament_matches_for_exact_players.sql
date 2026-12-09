-- Use the reviewed public publication boundary from the historical event reader.
-- A tournament result is partial player history. The complete feed remains a separate API.
create function private.project_archived_tournament_score(p_score jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  with input as (
    select case when jsonb_typeof(p_score->'DetailedScoring')='array'
      then p_score->'DetailedScoring' else '[]'::jsonb end detailed
  ), sets as (
    select jsonb_agg(jsonb_build_object(
      'Score1',s.value->'FirstParticipantScore',
      'Score2',s.value->'SecondParticipantScore'
    ) order by s.ordinality) scores, count(*) valid_count
    from input
    cross join lateral jsonb_array_elements(input.detailed) with ordinality s
    where jsonb_typeof(s.value->'FirstParticipantScore')='number'
      and jsonb_typeof(s.value->'SecondParticipantScore')='number'
      and s.value->>'FirstParticipantScore' ~ '^[0-9]{1,9}$'
      and s.value->>'SecondParticipantScore' ~ '^[0-9]{1,9}$'
  )
  select case
    when sets.valid_count>0 and sets.valid_count=jsonb_array_length(input.detailed) then
      jsonb_build_object('Score',sets.scores,'IsSummary',false)
    when jsonb_typeof(p_score->'FirstParticipantScore')='number'
      and jsonb_typeof(p_score->'SecondParticipantScore')='number'
      and p_score->>'FirstParticipantScore' ~ '^[0-9]{1,9}$'
      and p_score->>'SecondParticipantScore' ~ '^[0-9]{1,9}$' then
      jsonb_build_object('Score',jsonb_build_array(jsonb_build_object(
        'Score1',p_score->'FirstParticipantScore','Score2',p_score->'SecondParticipantScore'
      )),'IsSummary',true)
  end
  from input cross join sets
$$;

revoke all on function private.project_archived_tournament_score(jsonb) from public,anon,authenticated,service_role;

create function public.get_public_player_archived_tournament_results(
  p_player_id bigint, p_rankedin_id text, p_offset integer default 0, p_limit integer default 100
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  provider_player text;
  projected jsonb;
  total integer;
begin
  if p_player_id is null or p_player_id<1 or p_rankedin_id is null or p_rankedin_id !~ '^R[0-9]{9}$'
    or p_offset is null or p_offset not between 0 and 10000 or p_limit is null or p_limit not between 1 and 100 then
    return null;
  end if;

  select identity.data->>'internal_id' into provider_player
  from public.players p
  join public.players_public shown on shown.id=p.id
  join private.rankedin_history_records identity on identity.kind='player' and identity.record_key=p_rankedin_id
    and identity.data->'player_ids'=jsonb_build_array(p_rankedin_id)
    and identity.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$'
    and pg_input_is_valid(identity.data->>'internal_id','bigint')
  where p.id=p_player_id and p.approved is true and p.account_type='player'
    and upper(btrim(p.rankedin_id))=p_rankedin_id
    and coalesce(upper(substring(p.rankedin_profile_url from
      '(?i)^https://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?player/(R[0-9]{9})(?:[/?#]|$)')),p_rankedin_id)=p_rankedin_id
    and not exists (
      select 1 from public.players other
      where other.id<>p.id and other.approved is true and other.account_type='player'
        and (upper(btrim(other.rankedin_id))=p_rankedin_id
          or upper(substring(other.rankedin_profile_url from
            '(?i)^https://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?player/(R[0-9]{9})(?:[/?#]|$)'))=p_rankedin_id)
    )
    and not exists (
      select 1 from private.rankedin_history_records other
      where other.kind='player' and other.record_key ~ '^R[0-9]{9}$' and other.record_key<>p_rankedin_id
        and other.data->>'internal_id'=identity.data->>'internal_id'
    );
  if provider_player is null then return null; end if;

  with archives as (
    select a.data->>'providerId' provider_id
    from private.rankedin_history_records a
    where a.kind='event' and a.record_key like 'published-tournament:%' and a.data->'version'='1'::jsonb
      and a.data->>'providerId' ~ '^[1-9][0-9]{0,18}$'
      and a.record_key='published-tournament:'||(a.data->>'providerId')
      and a.event_key='tournament:'||(a.data->>'providerId')
      and jsonb_typeof(a.data->'matches')='array'
      and jsonb_path_exists(a.data->'matches',
        '$[*] ? (@.Challenger.Player1Id == $id || @.Challenger.Player1Id == $canonical ||
                 @.Challenger.Player2Id == $id || @.Challenger.Player2Id == $canonical ||
                 @.Challenged.Player1Id == $id || @.Challenged.Player1Id == $canonical ||
                 @.Challenged.Player2Id == $id || @.Challenged.Player2Id == $canonical)',
        jsonb_build_object('id',provider_player::bigint,'canonical',provider_player))
  ), calendar_links as (
    select c.id, btrim(c.rankedin_id::text) stored_id, substring(c.rankedin_url from
      '(?i)^https?://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?tournament/([1-9][0-9]*)(?:[/?#]|$)') url_id
    from public.calendar c
  ), exact_links as (
    select a.provider_id,min(l.id) event_id
    from archives a
    join calendar_links l on a.provider_id=l.stored_id or a.provider_id=l.url_id
    group by a.provider_id
    having count(*)=1 and bool_and(l.url_id is null or l.stored_id is null
      or l.stored_id !~ '^[1-9][0-9]*$' or l.stored_id=l.url_id)
  ), publications as materialized (
    select c.id::text calendar_event_id,c.event_name,coalesce(c.start_date,c.end_date) event_day,
      public.get_rankedin_event_publication(c.id,l.provider_id,'matches') receipt
    from exact_links l join public.calendar c on c.id=l.event_id
  ), candidates as (
    select p.calendar_event_id,p.event_name,p.event_day,m.value match,
      array[m.value#>>'{Challenger,Player1Id}',m.value#>>'{Challenger,Player2Id}',
        m.value#>>'{Challenged,Player1Id}',m.value#>>'{Challenged,Player2Id}'] side_ids
    from publications p
    cross join lateral jsonb_array_elements(case when jsonb_typeof(p.receipt->'payload')='array'
      then p.receipt->'payload' else '[]'::jsonb end) m
    where p.receipt->>'source'='archive' and p.receipt->>'section'='matches'
      and p.receipt->'stale'='false'::jsonb and nullif(btrim(p.event_name),'') is not null
      and m.value->>'Id' ~ '^[1-9][0-9]{0,18}$' and pg_input_is_valid(m.value->>'Id','bigint')
      and m.value#>'{MatchResult,IsPlayed}'='true'::jsonb
      and m.value->'ShowResult' is distinct from 'false'::jsonb
      and m.value#>'{MatchResult,ShowResult}' is distinct from 'false'::jsonb
      and coalesce(nullif(m.value->'Cancellation','null'::jsonb),'false'::jsonb)='false'::jsonb
      and coalesce(nullif(m.value#>'{MatchResult,HasCancellation}','null'::jsonb),'false'::jsonb)='false'::jsonb
  ), exact_matches as (
    select calendar_event_id,event_name,event_day,match,array_position(side_ids,provider_player) player_side,
      count(*) over(partition by match->>'Id') identities,
      case when match->'ScheduleWithheld' is distinct from 'true'::jsonb
        and match->>'Date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})?)?$'
        and match->>'Date' not like '0001-%'
        and pg_input_is_valid(match->>'Date','timestamp with time zone')
        then match->>'Date' end played_at
    from candidates
    where cardinality(array_positions(side_ids,provider_player))=1
  ), match_rows as (
    select m.match->>'Id' match_id,m.event_day,m.played_at,
      jsonb_strip_nulls(jsonb_build_object(
        'MatchId',m.match->>'Id',
        'Info',jsonb_build_object(
          'EventName',m.event_name,'Date',m.played_at,'EventStartDate',to_char(m.event_day,'YYYY-MM-DD'),
          'ArchivedCalendarEventId',m.calendar_event_id,
          'Challenger',s.sides->0,'Challenger1',s.sides->1,'Challenged',s.sides->2,'Challenged1',s.sides->3,
          'IsWinner',case when jsonb_typeof(m.match#>'{MatchResult,IsFirstParticipantWinner}')='boolean'
            then (m.match#>'{MatchResult,IsFirstParticipantWinner}'='true'::jsonb)=(m.player_side<=2) end
        ),'Score',score.data
      )) row
    from exact_matches m
    cross join lateral (select private.project_archived_tournament_score(m.match#>'{MatchResult,Score}') data) score
    cross join lateral (
      select jsonb_agg(case when jsonb_typeof(p.name)='string' and nullif(btrim(p.name#>>'{}'),'') is not null
        then jsonb_strip_nulls(jsonb_build_object('Name',p.name,
          'RankedinId',case when p.position=m.player_side then p_rankedin_id end))
        end order by p.position) sides
      from (values (1,m.match#>'{Challenger,Name}'),(2,m.match#>'{Challenger,Player2Name}'),
        (3,m.match#>'{Challenged,Name}'),(4,m.match#>'{Challenged,Player2Name}')) p(position,name)
    ) s
    where m.identities=1 and score.data is not null
      and jsonb_typeof(s.sides->0)='object' and jsonb_typeof(s.sides->2)='object'
      and jsonb_typeof(s.sides->(m.player_side-1))='object'
  )
  select coalesce(jsonb_agg(row order by sort_day desc nulls last,match_id collate "C"),'[]'::jsonb)
    into projected
  from (
    select row,match_id,coalesce(
      case when played_at ~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then played_at::timestamptz
        else played_at::timestamp at time zone 'Africa/Johannesburg' end,
      event_day::timestamp at time zone 'Africa/Johannesburg') sort_day
    from match_rows order by sort_day desc nulls last,match_id collate "C" limit 10000
  ) verified;

  total:=jsonb_array_length(projected);
  return jsonb_build_object(
    'source','archive','coverage','published-tournament-results','playerId',p_player_id::text,
    'rankedinId',p_rankedin_id,'revision',md5(projected::text),'total',total,
    'matches',case when p_offset>=total then '[]'::jsonb
      else jsonb_path_query_array(projected,'$[$start to $last]',jsonb_build_object(
        'start',p_offset,'last',least(total-1,p_offset+p_limit-1))) end
  );
end $$;

revoke all on function public.get_public_player_archived_tournament_results(bigint,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_archived_tournament_results(bigint,text,integer,integer) to anon,authenticated;
notify pgrst,'reload schema';
