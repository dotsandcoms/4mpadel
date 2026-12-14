-- Aggregate evidence for approved publicly listed 4M players. Run with psql
-- and a read-only database operator. This report does not run a capture.
\set ON_ERROR_STOP on

select to_regprocedure('public.get_public_player_rankedin_match_history(bigint,text,integer,integer)') is not null as player_archive_reader,
  to_regprocedure('public.get_public_player_completed_matches(bigint)') is not null as player_completed_reader,
  to_regprocedure('public.get_public_player_native_matches(bigint)') is not null as player_native_reader,
  (select count(*) = 2 from pg_attribute a where a.attrelid = to_regclass('public.player_matches')
    and a.attnum > 0 and not a.attisdropped
    and ((a.attname = 'rankedin_id' and a.atttypid in ('text'::regtype,'varchar'::regtype))
      or (a.attname = 'past_matches' and a.atttypid = 'jsonb'::regtype))) as player_legacy_cache,
  exists (select from pg_attribute a where a.attrelid=to_regclass('public.player_matches')
    and a.attname='past_matches_updated_at' and not a.attisdropped
    and a.atttypid='timestamptz'::regtype) as player_legacy_cache_timestamp,
  exists (select from pg_class c where c.oid=to_regclass('private.rankedin_history_records')
    and has_schema_privilege(current_user,c.relnamespace,'USAGE') and has_table_privilege(current_user,c.oid,'SELECT')
    and not row_security_active(c.oid)) as player_archive_inventory
\gset

\set read_player_archive 'null::jsonb'
\if :player_archive_reader
    \set read_player_archive 'public.get_public_player_rankedin_match_history(p.id,p.provider_id,10000,1)'
\endif
\set read_archive_index 'select null::text kind,null::text record_key,null::text event_key,null::jsonb data,null::timestamptz last_seen_at where false'
\if :player_archive_inventory
    \set read_archive_index 'select kind,record_key,event_key,data,last_seen_at from private.rankedin_history_records where kind in (''player'',''event'',''participation'',''match'')'
\endif
\set read_player_completed 'null::jsonb'
\set read_player_legacy_native 'false'
\if :player_completed_reader
    \set read_player_completed 'public.get_public_player_completed_matches(p.id)'
\elif :player_native_reader
    \set read_player_legacy_native 'exists(select from public.get_public_player_native_matches(p.id))'
\endif
\set read_player_cache 'select null::text rankedin_id,null::jsonb past_matches,null::timestamptz past_matches_updated_at where false'
\if :player_legacy_cache
    \set read_player_cache 'select rankedin_id,past_matches,null::timestamptz past_matches_updated_at from public.player_matches'
  \if :player_legacy_cache_timestamp
    \set read_player_cache 'select rankedin_id,past_matches,past_matches_updated_at from public.player_matches'
  \endif
\endif

with capabilities as (
  select :'player_archive_reader'::boolean archive_reader, :'player_legacy_cache'::boolean legacy_cache,
    :'player_legacy_cache'::boolean and :'player_legacy_cache_timestamp'::boolean cache_timestamps,
    :'player_completed_reader'::boolean or :'player_native_reader'::boolean native_reader
), approved as materialized (
  select p.id, nullif(upper(btrim(p.rankedin_id)),'') provider_id,
    nullif(btrim(p.rankedin_profile_url),'') profile_url,
    upper(substring(p.rankedin_profile_url from
      '(?i)^https://(?:www\.)?rankedin\.com/(?:[a-z]{2}/)?player/(R[0-9]{9})(?:[/?#]|$)')) url_provider_id,
    exists(select from public.players_public visible where visible.id=p.id) listed
  from public.players p where p.approved is true and p.account_type='player'
), canonical_claims as (
  -- A hidden approved player can still make the public player's claim ambiguous.
  select provider_id,count(*) owners,count(*) filter(where not listed) hidden_owners
  from approved where provider_id ~ '^R[0-9]{9}$' group by provider_id
), url_claims as (
  select url_provider_id,count(*) owners from approved where url_provider_id is not null group by url_provider_id
), players as materialized (
  select p.*,
    case when p.provider_id is null then 'missing'
      when c.owners is null then 'invalid'
      when c.owners > 1 then 'duplicate'
      else 'unique' end canonical_status,
    coalesce(c.hidden_owners>0,false) hidden_duplicate,
    p.provider_id is null and p.profile_url is null no_recorded_link,
    p.provider_id is null and p.url_provider_id is not null url_only,
    p.provider_id is null and p.url_provider_id is not null and
      (u.owners>1 or coalesce(candidate.owners,0)>0) ambiguous_url_only,
    coalesce(p.provider_id ~ '^R[0-9]{9}$' and p.url_provider_id<>p.provider_id,false) url_conflict
  from approved p left join canonical_claims c on c.provider_id=p.provider_id
  left join canonical_claims candidate on candidate.provider_id=p.url_provider_id
  left join url_claims u on u.url_provider_id=p.url_provider_id
  where p.listed and p.id>0
), linked_receipts as materialized (
  -- An exhausted archive page still validates the entire saved publication.
  select p.id,p.provider_id,p.url_conflict,case when not p.url_conflict then :read_player_archive end receipt
  from players p where p.canonical_status='unique'
), linked as materialized (
  select p.*,case when p.receipt->>'source'='archive' and p.receipt->>'coverage'='complete-provider-feed'
    and p.receipt->>'playerId'=p.id::text and p.receipt->>'rankedinId'=p.provider_id
    and jsonb_typeof(p.receipt->'total')='number' and p.receipt->>'total' ~ '^[0-9]{1,5}$'
    then (p.receipt->>'total')::integer end verified_matches
  from linked_receipts p
), cache_source as (
  :read_player_cache
), legacy as (
  select m.rankedin_id,bool_or(stats.usable>0 and stats.usable=stats.total) complete_legacy_page,
    sum(stats.usable) usable_rows,
    max(m.past_matches_updated_at) filter(where stats.usable>0 and m.past_matches_updated_at<=now()) last_refresh
  from cache_source m join linked p on p.provider_id=m.rankedin_id and not p.url_conflict
  cross join lateral (
    select count(*) total,count(*) filter (
      where jsonb_typeof(item.value#>'{Info,EventName}')='string'
        and lower(regexp_replace(item.value#>>'{Info,EventName}', '^[[:space:]]+|[[:space:]]+$', '', 'g')) not in ('','eventname')
    ) usable
    from jsonb_array_elements(case when jsonb_typeof(m.past_matches)='array' then m.past_matches else '[]'::jsonb end) item(value)
  ) stats
  where stats.usable>0
  group by m.rankedin_id
), match_counts as (
  select count(*) filter(where p.verified_matches>0) verified_complete,
    count(*) filter(where p.verified_matches=0) verified_zero,
    count(*) filter(where not p.url_conflict and p.verified_matches is null) unresolved,
    count(*) filter(where l.complete_legacy_page) legacy_page_evidence,
    count(*) filter(where not l.complete_legacy_page) partial_legacy_page_evidence,
    count(*) filter(where l.complete_legacy_page and p.verified_matches is null) legacy_page_only,
    count(*) filter(where not l.complete_legacy_page and p.verified_matches is null) partial_legacy_page_only,
    coalesce(sum(l.usable_rows),0) usable_legacy_rows,
    count(*) filter(where l.last_refresh>=now()-interval '7 days') cache_refreshed_last_7_days,
    max(l.last_refresh) last_cache_past_refresh
  from linked p left join legacy l on l.rankedin_id=p.provider_id
), native_receipts as materialized (
  select p.id,:read_player_completed as receipt,:read_player_legacy_native as legacy_native
  from players p where p.no_recorded_link
), native_counts as (
  select count(*) filter(where p.legacy_native or (
    p.receipt->>'playerId'=p.id::text and jsonb_typeof(p.receipt->'matches')='array'
    and p.receipt->'matches'<>'[]'::jsonb)) native_public_results
  from native_receipts p
), archive_index as materialized (
  :read_archive_index
), edition_inventory as (
  select jsonb_build_object(
    'providerIdentityRecords',count(*) filter(where kind='player' and record_key ~ '^R[0-9]{9}$'),
    'latestProviderIdentity',max(last_seen_at) filter(where kind='player' and record_key ~ '^R[0-9]{9}$'),
    'playerMatchEditions',count(*) filter(where kind='player' and record_key like 'published-player-matches:%'),
    'playerParticipationEditions',count(*) filter(where kind='player' and record_key like 'published-player-participation:%'),
    'tournamentEditions',count(*) filter(where kind='event' and record_key like 'published-tournament:%')
  ) stored_editions
  from archive_index
), stored_identity_claims as materialized (
  -- Raw records guide capture review independently of the public archive receipts above.
  select data->>'internal_id' internal_id,min(record_key) provider_id,count(*) claims
  from archive_index
  where kind='player' and record_key~'^R[0-9]{9}$' and data->'player_ids'=jsonb_build_array(record_key)
    and jsonb_typeof(data->'internal_id')='string' and data->>'internal_id'~'^[1-9][0-9]{0,18}$'
    and pg_input_is_valid(data->>'internal_id','bigint')
  group by data->>'internal_id'
), eligible_archive_links as materialized (
  select p.provider_id,i.internal_id,m.record_key is not null has_match_edition,t.record_key is not null has_participation_edition
  from linked p
  left join stored_identity_claims i on i.provider_id=p.provider_id and i.claims=1
  left join archive_index m on m.kind='player' and m.record_key='published-player-matches:'||p.provider_id||':'||i.internal_id
  left join archive_index t on t.kind='player' and t.record_key='published-player-participation:'||p.provider_id||':'||i.internal_id
  where not p.url_conflict
), normalized_participation as materialized (
  select r.record_key,r.event_key,p.provider_id,r.last_seen_at
  from archive_index r
  left join eligible_archive_links p on p.provider_id=split_part(r.record_key,':',1)
    and r.record_key=p.provider_id||':'||r.event_key
    and r.data->'player_ids'=jsonb_build_array(p.provider_id)
  where r.kind='participation'
), tournament_matches as materialized (
  select r.*,jsonb_typeof(r.data->'first_won')='boolean' known_winner,
    (case when jsonb_typeof(r.data->'first_players')='array' then jsonb_array_length(r.data->'first_players')>0 else false end)
    and (case when jsonb_typeof(r.data->'second_players')='array' then jsonb_array_length(r.data->'second_players')>0 else false end) has_both_sides,
    jsonb_array_length(s.sets)>0 and not exists (
      select from jsonb_array_elements(s.sets) score
      cross join (values ('Score1'), ('Score2')) v(field)
      where jsonb_typeof(score->v.field) is distinct from 'number' or score->>v.field!~'^[0-9]+$'
        or score->v.field>'9007199254740991'::jsonb
    ) scored
  from archive_index r
  cross join lateral (select case when jsonb_typeof(r.data#>'{score,Score}')='array'
    then r.data#>'{score,Score}' else '[]'::jsonb end sets) s
  where r.kind='match' and r.event_key~'^tournament:[1-9][0-9]{0,18}$'
), scored_match_sides as materialized (
  -- The record's merged player_ids can include a feed owner without an exact match side.
  select m.record_key,c.provider_id,
    i.claims is null or (i.claims=1 and (side.player->>'id' is null or side.player->>'id'=i.provider_id)) consistent
  from tournament_matches m cross join (values ('first_players'), ('second_players')) v(field)
  cross join lateral jsonb_array_elements(case when jsonb_typeof(m.data->v.field)='array'
    then m.data->v.field else '[]'::jsonb end) side(player)
  left join stored_identity_claims i on i.internal_id=side.player->>'internal_id'
  cross join lateral (values (side.player->>'id'),
    (case when i.claims=1 and side.player->>'id' is distinct from i.provider_id then i.provider_id end)) c(provider_id)
  where m.scored and m.known_winner and m.has_both_sides and m.data->>'challenge_id'~'^[1-9][0-9]{0,18}$'
    and m.record_key='challenge:'||(m.data->>'challenge_id')
    and c.provider_id is not null
), scored_player_matches as materialized (
  select s.record_key,s.provider_id
  from scored_match_sides s join eligible_archive_links p using (provider_id)
  group by s.record_key,s.provider_id
  having count(*)=1 and bool_and(s.consistent)
), normalized_inventory as (
  select jsonb_build_object(
    'tournamentMatchRecords',(select count(*) from tournament_matches),
    'scoredTournamentMatchRecords',(select count(*) from tournament_matches where scored and known_winner),
    'latestScoredTournamentMatch',(select max(last_seen_at) from tournament_matches where scored and known_winner),
    'participationRecords',(select count(*) from normalized_participation),
    'latestParticipationRecord',(select max(last_seen_at) from normalized_participation),
    'linkedParticipation',(select jsonb_build_object('records',count(*) filter(where provider_id is not null),
      'events',count(distinct event_key) filter(where provider_id is not null),'players',count(distinct provider_id)) from normalized_participation),
    'linkedScoredTournamentMatches',(select jsonb_build_object('matches',count(distinct record_key),
      'playerMatches',count(*),'players',count(distinct provider_id)) from scored_player_matches),
    'captureCohorts',(select jsonb_build_object(
      'withoutUniqueStoredIdentity',count(*) filter(where p.internal_id is null),
      'withUniqueStoredIdentity',count(*) filter(where p.internal_id is not null),
      'withIdentityMissingStoredMatchEdition',count(*) filter(where p.internal_id is not null and not p.has_match_edition),
      'withIdentityMissingStoredParticipationEdition',count(*) filter(where p.internal_id is not null and not p.has_participation_edition),
      'withIdentityAndSavedScoresMissingStoredMatchEdition',count(*) filter(where p.internal_id is not null and not p.has_match_edition
        and exists(select from scored_player_matches m where m.provider_id=p.provider_id))
    ) from eligible_archive_links p)
  ) stored_evidence
), population as (
  select count(*) total,
    count(*) filter(where canonical_status='unique') canonical_unique,
    count(*) filter(where canonical_status='duplicate') canonical_duplicate,
    count(*) filter(where canonical_status='duplicate' and hidden_duplicate) canonical_duplicate_with_hidden_claimant,
    count(*) filter(where canonical_status='invalid') canonical_invalid,
    count(*) filter(where canonical_status='missing') canonical_missing,
    count(*) filter(where no_recorded_link) no_recorded_link,
    count(*) filter(where url_only and not ambiguous_url_only) url_only_candidate,
    count(*) filter(where ambiguous_url_only) url_only_ambiguous,
    count(*) filter(where url_conflict) conflicting_url,
    count(*) filter(where canonical_status='unique' and url_conflict) unique_with_url_conflict,
    count(*) filter(where profile_url is not null and url_provider_id is null) invalid_url
  from players
)
select jsonb_build_object(
  'readers',jsonb_build_object('verifiedMatchArchive',c.archive_reader,'legacyMatchCache',c.legacy_cache,
    'legacyPastRefreshTimestamps',c.cache_timestamps,'nativeTournamentResults',c.native_reader),
  'storedRankedInEditions',case when :'player_archive_inventory'::boolean then i.stored_editions end,
  'storedRankedInEvidence',case when :'player_archive_inventory'::boolean then e.stored_evidence end,
  'publicPlayers',p.total,
  'canonicalIds',jsonb_build_object('unique',p.canonical_unique,'duplicate',p.canonical_duplicate,
    'duplicateWithHiddenClaimant',p.canonical_duplicate_with_hidden_claimant,'invalid',p.canonical_invalid,'missing',p.canonical_missing),
  'storedLinks',jsonb_build_object('urlOnlyCandidate',p.url_only_candidate,'urlOnlyAmbiguous',p.url_only_ambiguous,
    'conflictingUrl',p.conflicting_url,'invalidUrl',p.invalid_url,'neitherIdNorUrl',p.no_recorded_link,
    'noLinkWithPublishedNativeResults',case when c.native_reader then n.native_public_results end),
  'rankedInMatchCoverage',jsonb_build_object('eligible',p.canonical_unique-p.unique_with_url_conflict,
    'withheldForUrlConflict',p.unique_with_url_conflict,
    'verifiedComplete',case when c.archive_reader then m.verified_complete end,
    'verifiedZero',case when c.archive_reader then m.verified_zero end,
    'unresolved',case when c.archive_reader then m.unresolved end,
    'notAssessed',case when not c.archive_reader then p.canonical_unique-p.unique_with_url_conflict else 0 end,
    'legacyCachePages',case when c.legacy_cache then m.legacy_page_evidence end,
    'partialLegacyCachePages',case when c.legacy_cache then m.partial_legacy_page_evidence end,
    'usableLegacyCacheRows',case when c.legacy_cache then m.usable_legacy_rows end,
    'legacyOnly',case when c.legacy_cache and c.archive_reader then m.legacy_page_only end,
    'partialLegacyOnly',case when c.legacy_cache and c.archive_reader then m.partial_legacy_page_only end,
    'cacheRefreshedLast7Days',case when c.cache_timestamps then m.cache_refreshed_last_7_days end,
    'lastCachePastRefresh',case when c.cache_timestamps then m.last_cache_past_refresh end)
) as player_history_coverage
from population p cross join capabilities c cross join native_counts n cross join match_counts m
cross join edition_inventory i cross join normalized_inventory e
\if :{?capture_player_history_coverage}
  \gset
\else
  \g
\endif
