-- A partial results page must never become the player's career record.
-- The normal header request does only indexed lookups. Match details are optional.
create function public.get_own_profile_career(p_include_matches boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := private.own_profile_actor();
  player_id bigint;
  provider_id text;
  saved jsonb;
  captured timestamptz;
  doubles text[];
  singles text[];
  summary jsonb;
  results jsonb;
begin
  select p.id, upper(btrim(p.rankedin_id)) into strict player_id, provider_id
  from public.players p join auth.users u on lower(btrim(p.email))=lower(btrim(u.email))
  where u.id=actor and p.approved and p.account_type='player';

  if not exists (
    select 1 from private.rankedin_player_claims c
    where c.rankedin_id=provider_id and c.player_ids=array[player_id]
  ) then return null; end if;

  select r.data,r.last_seen_at into strict saved,captured
  from private.rankedin_history_records r
  where r.kind='player' and r.record_key=provider_id
    and r.data->'player_ids'=jsonb_build_array(provider_id)
    and r.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$';

  doubles := regexp_match(saved->>'doubles_record','^([0-9]{1,7})\s*-\s*([0-9]{1,7})$');
  singles := regexp_match(saved->>'singles_record','^([0-9]{1,7})\s*-\s*([0-9]{1,7})$');
  if doubles is null or singles is null then return null; end if;
  summary := jsonb_build_object(
    'playerId',player_id::text,'rankedinId',provider_id,'savedAt',captured,
    'wins',doubles[1]::int+singles[1]::int,'losses',doubles[2]::int+singles[2]::int
  );
  if p_include_matches is not true then return summary; end if;

  -- Only played tournament results with an exact side and a published score.
  -- Never pass through an archive document or other players' identifiers.
  with fixtures as (
    select m.data d, e.data->>'name' event_name, e.data->>'starts_at' event_start,
      m.data->'first_players' @> jsonb_build_array(jsonb_build_object('id',provider_id)) on_first,
      m.data->'second_players' @> jsonb_build_array(jsonb_build_object('id',provider_id)) on_second
    from private.rankedin_history_records m
    join private.rankedin_history_records e on e.kind='event' and e.record_key=m.event_key
    where m.kind='match' and m.data ? 'player_ids' and m.data->'player_ids' ? provider_id
      and m.record_key='challenge:'||(m.data->>'challenge_id')
      and m.data->>'challenge_id' ~ '^[1-9][0-9]{0,18}$'
      and jsonb_typeof(m.data->'first_won')='boolean'
      and jsonb_typeof(m.data#>'{score,Score}')='array' and m.data#>'{score,Score}' <> '[]'::jsonb
      and nullif(btrim(e.data->>'name'),'') is not null
  )
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'ChallengeId',d->>'challenge_id',
    'Info',jsonb_build_object(
      'EventName',event_name,
      'Date',case when d->>'date' not like '0001-%' then d->>'date' end,
      'EventStartDate',event_start,
      'Court',d->>'court',
      'Challenger',jsonb_build_object('Name',d#>>'{first_players,0,name}','IsWinner',d->'first_won'),
      'Challenger1',jsonb_build_object('Name',d#>>'{first_players,1,name}'),
      'Challenged',jsonb_build_object('Name',d#>>'{second_players,0,name}','IsWinner',not (d->>'first_won')::boolean),
      'Challenged1',jsonb_build_object('Name',d#>>'{second_players,1,name}'),
      'IsWinner',on_first=(d->>'first_won')::boolean
    ),
    'Score',jsonb_build_object('Score',sets.scores,'IsSummary',d#>'{score,IsSummary}'='true'::jsonb)
  )) order by event_start desc,d->>'challenge_id') into results
  from fixtures
  cross join lateral (
    select jsonb_agg(jsonb_build_object('Score1',s->'Score1','Score2',s->'Score2') order by n) scores
    from jsonb_array_elements(case when jsonb_typeof(d#>'{score,Score}')='array' then d#>'{score,Score}' else '[]'::jsonb end)
      with ordinality as score(s,n)
    having count(*) between 1 and 20 and bool_and(coalesce(
      jsonb_typeof(s->'Score1')='number' and s->>'Score1' ~ '^[0-9]{1,5}$'
      and jsonb_typeof(s->'Score2')='number' and s->>'Score2' ~ '^[0-9]{1,5}$',false))
  ) sets
  where on_first <> on_second;
  return summary || jsonb_build_object('matches',coalesce(results,'[]'::jsonb));
exception when no_data_found or too_many_rows then
  return null;
end $$;

revoke all on function public.get_own_profile_career(boolean) from public,anon,authenticated,service_role;
grant execute on function public.get_own_profile_career(boolean) to authenticated;
notify pgrst,'reload schema';
