-- Load and call inside an operator transaction after deploying the identity
-- checks. Review the before-state receipt and rehearse with ROLLBACK.
create function pg_temp.repair_rankedin_player_link(
  player bigint,
  expected_id text,
  replacement_id text default null,
  replacement_url text default null
) returns jsonb language plpgsql as $$
declare
  previous public.players%rowtype;
  recovery jsonb;
  receipt_id bigint;
begin
  if expected_id is null or expected_id !~ '^R[0-9]{9}$'
      or (replacement_id is null) <> (replacement_url is null)
      or (replacement_id is not null and (replacement_id !~ '^R[0-9]{9}$' or replacement_id = expected_id)) then
    raise exception 'Invalid reviewed Rankedin correction';
  end if;

  select * into strict previous from public.players
    where id = player and approved and account_type = 'player' for update;

  if upper(btrim(previous.rankedin_id)) is distinct from expected_id then
    raise exception 'Player % no longer has the reviewed Rankedin link', player;
  end if;

  recovery := jsonb_build_object(
    'rankedin_id', previous.rankedin_id,
    'rankedin_profile_url', previous.rankedin_profile_url,
    'rankings', previous.rankings,
    'points', previous.points,
    'rank_label', previous.rank_label,
    'active_ranking_label', previous.active_ranking_label,
    'skill_rating', previous.skill_rating,
    'match_form', previous.match_form,
    'age', previous.age
  );
  insert into private.rankedin_reconciliation_receipts (action, player_id, before_state)
  values ('repair_link', player, recovery)
  returning id into receipt_id;

  -- Profile columns populated by the scraper and ranking jobs. The event
  -- points ledger, preferences, and records associated with the player stay intact.
  update public.players set
    rankedin_id = replacement_id,
    rankedin_profile_url = replacement_url,
    rankings = '[]'::jsonb,
    points = 0,
    rank_label = null,
    active_ranking_label = null,
    skill_rating = null,
    match_form = null,
    age = null
    where id = player;

  return jsonb_build_object(
    'receipt_id', receipt_id,
    'player_id', player,
    'replacement_id', replacement_id
  );
end;
$$;
