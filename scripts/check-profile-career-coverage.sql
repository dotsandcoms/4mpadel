-- Read-only pre-shutdown check. Requires private archive access. No player identifiers are returned.
-- Mirrors the saved total and score requirements of get_own_profile_career.
-- Matching counts alone cannot establish freshness, correct attribution or completeness.
with eligible as (
  select p.id, c.rankedin_id, r.last_seen_at, r.data,
    regexp_match(r.data->>'doubles_record','^([0-9]{1,7})\s*-\s*([0-9]{1,7})$') as d,
    regexp_match(r.data->>'singles_record','^([0-9]{1,7})\s*-\s*([0-9]{1,7})$') as s
  from public.players p
  join private.rankedin_player_claims c on c.rankedin_id=upper(btrim(p.rankedin_id)) and c.player_ids=array[p.id::bigint]
  left join private.rankedin_history_records r on r.kind='player' and r.record_key=c.rankedin_id
    and r.data->'player_ids'=jsonb_build_array(c.rankedin_id)
    and r.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$'
  where p.approved and p.account_type='player'
), matches as (
  select m.record_key, link.rid,
    (m.data->'first_players' @> jsonb_build_array(jsonb_build_object('id',link.rid)))=(m.data->>'first_won')::boolean as won
  from private.rankedin_history_records m
  join private.rankedin_history_records e on e.kind='event' and e.record_key=m.event_key
  cross join lateral jsonb_array_elements_text(m.data->'player_ids') link(rid)
  where m.kind='match' and m.record_key='challenge:'||(m.data->>'challenge_id')
    and m.data->>'challenge_id' ~ '^[1-9][0-9]{0,18}$'
    and jsonb_typeof(m.data->'first_won')='boolean'
    and jsonb_typeof(m.data#>'{score,Score}')='array' and m.data#>'{score,Score}' <> '[]'::jsonb
    and (select count(*) between 1 and 20 and bool_and(coalesce(
      jsonb_typeof(x->'Score1')='number' and x->>'Score1' ~ '^[0-9]{1,5}$'
      and jsonb_typeof(x->'Score2')='number' and x->>'Score2' ~ '^[0-9]{1,5}$',false))
        from jsonb_array_elements(case when jsonb_typeof(m.data#>'{score,Score}')='array' then m.data#>'{score,Score}' else '[]'::jsonb end) x)
    and nullif(btrim(e.data->>'name'),'') is not null
    and ((m.data->'first_players' @> jsonb_build_array(jsonb_build_object('id',link.rid))) <>
      (m.data->'second_players' @> jsonb_build_array(jsonb_build_object('id',link.rid))))
), summary as (
  select a.id,a.last_seen_at,a.d[1]::int+a.s[1]::int as wins,a.d[2]::int+a.s[2]::int as losses,a.d[1]::int+a.d[2]::int+a.s[1]::int+a.s[2]::int as played,
    coalesce(b.matches,0) as results,coalesce(b.won,0) as won,coalesce(b.lost,0) as lost
  from eligible a left join (select rid,count(distinct record_key) as matches, count(distinct record_key) filter(where won) as won,count(distinct record_key) filter(where not won) as lost from matches group by 1) b on b.rid=a.rankedin_id
)
select (select count(*) from public.players p where p.approved and p.account_type='player' and nullif(btrim(p.rankedin_id),'') is not null) linked,
  count(*) eligible,count(played) career_saved,
  count(*) filter(where wins=won and losses=lost) as exact_win_loss_counts,
  count(*) filter(where results=played and (won<>wins or lost<>losses)) as count_matches_but_winner_mismatch,
  sum(played) as career_appearances, sum(results) as scored_appearances,
  sum(greatest(played-results,0)) filter(where played>results) as shortfall,
  count(*) filter(where last_seen_at < date_trunc('month',current_date)) before_current_month,
  count(*) filter(where results<played) fewer_scored_results,
  count(*) filter(where results>played) more_scored_results,
  count(*) filter(where results=played and played>0) matching_nonzero,
  count(*) filter(where results=played and played=0) matching_zero from summary;
