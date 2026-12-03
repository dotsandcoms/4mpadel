-- New Admin signs the exact server-computed award plan. The installed ledger
-- privileges and notification triggers remain compatible with older clients.
create table private.admin_native_ranking_award_reviews (
  token uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  event_id bigint not null,
  division_id uuid not null,
  draw_id uuid not null,
  overrides jsonb not null,
  plan_hash text not null,
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  receipt jsonb,
  check ((receipt is null)=(confirmed_at is null))
);
create index admin_native_ranking_award_review_expiry
  on private.admin_native_ranking_award_reviews(actor_id,event_id,division_id,draw_id,expires_at)
  where confirmed_at is null;
alter table private.admin_native_ranking_award_reviews enable row level security;
revoke all on table private.admin_native_ranking_award_reviews from public,anon,authenticated,service_role;

create function private.admin_native_ranking_award_snapshot(
  p_event bigint,p_division uuid,p_draw uuid,p_overrides jsonb
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  draw_record public.draws;
  finalisation public.tournament_finalisations;
  fingerprint text;
  ledger_hash text;
  plan jsonb;
begin
  select d.* into draw_record
  from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
  join public.calendar c on c.id=d.event_id
  where d.id=p_draw and d.event_id=p_event and d.division_id=p_division
    and d.draw_kind='main' and d.format in ('knockout','group_knockout')
    and v.is_active is distinct from false and v.cancelled_at is null
    and c.is_manual is true and c.cancelled_at is null
    and lower(coalesce(c.event_status,'')) not in ('cancelled','canceled','withdrawn');
  if not found then
    raise exception 'Choose the current main knockout draw for this exact 4M event and division.'
      using errcode='22023';
  end if;

  -- Legacy native completion records completion on the draw itself. When
  -- Tournament Manager has a finalisation, its results must still match.
  select * into finalisation from public.tournament_finalisations f where f.division_id=p_division;
  fingerprint:=public.tm_result_fingerprint(p_division);
  if draw_record.status is distinct from 'completed' or draw_record.completed_at is null
    or exists(select from public.draws d where d.event_id=p_event and d.division_id=p_division
      and (d.status<>'completed' or (d.format='group_knockout' and not exists (
        select from public.draw_matches m where m.draw_id=d.id and m.stage='knockout'))))
    or exists(select from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.event_id=p_event and d.division_id=p_division and m.status not in ('completed','walkover','retired','cancelled'))
    or exists(select from public.draw_standings s join public.draws d on d.id=s.draw_id
      where d.event_id=p_event and d.division_id=p_division and s.requires_manual_resolution)
    or not exists(select from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout'
      and m.entry_one_id is not null and m.entry_two_id is not null)
    or (finalisation.division_id is not null and
      (finalisation.event_id is distinct from p_event or finalisation.fingerprint is distinct from fingerprint)) then
    return jsonb_build_object('eventId',p_event::text,'divisionId',p_division::text,'drawId',p_draw::text,
      'state','blocked','issue','Resolve and finalise every draw and tied group in this division before reviewing ranking points.',
      'rows','[]'::jsonb,'existing','[]'::jsonb,'rules','[]'::jsonb,'awards','[]'::jsonb);
  end if;

  plan:=private.plan_admin_native_ranking_awards(p_draw,p_overrides);
  if plan->>'eventId' is distinct from p_event::text or plan->>'divisionId' is distinct from p_division::text
    or plan->>'drawId' is distinct from p_draw::text then
    raise exception 'The award plan could not verify its event, division and draw.' using errcode='40001';
  end if;
  select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(a) order by a.player_id),'[]')::text,'UTF8')),'hex')
    into ledger_hash from public.player_ranking_points a where a.event_id=p_event and a.division_id=p_division;
  return plan||jsonb_build_object('completionEvidence',jsonb_build_array(fingerprint,draw_record.completed_at,
    draw_record.updated_at,finalisation.finalised_at,finalisation.fingerprint,ledger_hash),
    'requiresFinalisation',finalisation.division_id is null);
end $$;

create function private.lock_admin_native_ranking_award_scope(
  p_event bigint,p_division uuid
) returns void language plpgsql volatile set search_path='' as $$
declare
  tier uuid;
begin
  -- Both namespaces are already used by Tournament Manager and the older
  -- division editors. Acquire them before the Calendar and competition rows.
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  perform pg_advisory_xact_lock(hashtextextended(p_division::text,0));
  perform c.id from public.calendar c where c.id=p_event for share;
  select v.ranking_tier_id into tier from public.tournament_divisions v
    where v.id=p_division and v.event_id=p_event for update;
  if not found then return; end if;

  -- Lock the division's existing draws, including linked consolation draws:
  -- Tournament Manager's finalisation fingerprint spans the division. The
  -- installed plate scorer can hold a draw while waiting for the division.
  begin
    perform d.id from public.draws d where d.event_id=p_event and d.division_id=p_division
      order by d.id for update nowait;
  exception when lock_not_available then
    raise exception 'A draw in this division is being edited. Wait for the edit to finish and review the awards again.'
      using errcode='40001';
  end;
  perform m.id from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id=p_event and d.division_id=p_division order by m.id for update of m;
  perform e.id from public.draw_entries e join public.draws d on d.id=e.draw_id
    where d.event_id=p_event and d.division_id=p_division order by e.id for share of e;
  perform s.id from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
    join public.draws d on d.id=m.draw_id where d.event_id=p_event and d.division_id=p_division
    order by s.id for share of s;
  perform s.id from public.draw_standings s join public.draws d on d.id=s.draw_id
    where d.event_id=p_event and d.division_id=p_division order by s.id for share of s;
  perform f.division_id from public.tournament_finalisations f where f.division_id=p_division for share;
  perform p.id from public.players p where p.id in (
    select player_id
    from public.draw_entries e join public.draws d on d.id=e.draw_id
    cross join lateral (values(e.player_one_id),(e.player_two_id)) sides(player_id)
    where d.event_id=p_event and d.division_id=p_division
  ) order by p.id for share;

  -- The tier's FK lock prevents new rules from joining this tier mid-award.
  -- Lock its existing rules too, including rows that could switch category.
  perform t.id from public.ranking_tiers t where t.id=tier for update;
  perform r.id from public.ranking_points_table r where r.tier_id=tier order by r.id for share;
  perform a.id from public.player_ranking_points a where a.event_id=p_event and a.division_id=p_division
    order by a.id for share;
end $$;

create function public.review_admin_native_ranking_awards(
  p_event bigint,p_division uuid,p_draw uuid,p_overrides jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  plan jsonb;
  review private.admin_native_ranking_award_reviews;
begin
  if p_event is null or p_event<1 or p_division is null or p_draw is null
    or jsonb_typeof(p_overrides) is distinct from 'object' then
    raise exception 'Choose an exact event, division and draw with valid placement selections.' using errcode='22023';
  end if;
  plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,p_overrides);
  if plan->>'state'='ready' then
    if jsonb_typeof(plan->'awards') is distinct from 'array' or jsonb_array_length(plan->'awards')<1 then
      raise exception 'The current review has no verified player awards.' using errcode='40001';
    end if;
    delete from private.admin_native_ranking_award_reviews r where r.actor_id=actor
      and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw
      and r.confirmed_at is null and r.expires_at<=clock_timestamp();

    insert into private.admin_native_ranking_award_reviews(actor_id,event_id,division_id,draw_id,overrides,plan_hash,expires_at)
    values(actor,p_event,p_division,p_draw,p_overrides,
      encode(sha256(convert_to(plan::text,'UTF8')),'hex'),
      clock_timestamp()+interval '20 minutes')
    returning * into review;
  end if;
  return (plan-array['awards','evidence','completionEvidence','requiresFinalisation'])||jsonb_build_object(
    'version',1,'reviewToken',review.token,
    'expiresAt',to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end $$;

create function public.confirm_admin_native_ranking_awards(
  p_event bigint,p_division uuid,p_draw uuid,p_review_token uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  review private.admin_native_ranking_award_reviews;
  plan jsonb;
  awards jsonb;
  awarded_at timestamptz;
  recorded_count integer;
  saved_receipt jsonb;
begin
  if p_event is null or p_event<1 or p_division is null or p_draw is null or p_review_token is null then
    raise exception 'Review the exact knockout awards before recording them.' using errcode='22023';
  end if;
  select * into review from private.admin_native_ranking_award_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw;
  if not found then
    raise exception 'This award review is unavailable. Review the current draw again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  perform private.lock_admin_native_ranking_award_scope(p_event,p_division);
  perform private.require_native_sapa_main_admin();
  select * into review from private.admin_native_ranking_award_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw for update;
  if not found or (review.receipt is null and clock_timestamp()>=review.expires_at) then
    raise exception 'This award review expired. Review the current draw again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  begin
    plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,review.overrides);
  exception when sqlstate '22023' then
    raise exception 'The reviewed placements, rules or award ledger changed. Review the draw again.' using errcode='40001';
  end;
  if plan->>'state' is distinct from 'ready'
    or encode(sha256(convert_to(plan::text,'UTF8')),'hex') is distinct from review.plan_hash then
    raise exception 'The reviewed placements, rules or award ledger changed. Review the draw again.' using errcode='40001';
  end if;
  awards:=plan->'awards';
  awarded_at:=clock_timestamp();

  if plan->'requiresFinalisation'='true'::jsonb then
    -- The legacy Event Manager marks individual draws complete but does not
    -- create the checkpoint required by the public event points sheet.
    insert into public.tournament_finalisations(division_id,event_id,fingerprint,finalised_by,finalised_at)
    values(p_division,p_event,plan#>>'{completionEvidence,0}',actor,awarded_at)
    on conflict (division_id) do nothing;
    if not found then
      raise exception 'The division finalisation changed. Review the current awards again.' using errcode='40001';
    end if;
  end if;

  with recorded as (
    insert into public.player_ranking_points(player_id,event_id,division_id,points_table_id,round_code,
      points,event_date,date_awarded,config_snapshot)
    select a.player_id,p_event,p_division,a.points_table_id,a.round_code,a.points,a.event_date,
      (awarded_at at time zone 'UTC')::date,
      a.config_snapshot||jsonb_build_object(
        'awarded_at',to_char(awarded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
    from jsonb_populate_recordset(null::public.player_ranking_points,awards) a
    where a.event_id=p_event and a.division_id=p_division and a.config_snapshot->>'draw_id'=p_draw::text
    order by a.player_id
    on conflict (event_id,division_id,player_id) do nothing
    returning id,player_id,points,round_code
  )
  select count(*),jsonb_agg(jsonb_build_object('id',id::text,'playerId',player_id::text,
    'points',points,'roundCode',round_code) order by player_id)
  into recorded_count,saved_receipt from recorded;
  if recorded_count<>jsonb_array_length(awards) then
    raise exception 'The award ledger changed during confirmation. Review the current awards again.' using errcode='40001';
  end if;
  saved_receipt:=jsonb_build_object('version',1,'eventId',p_event::text,'divisionId',p_division::text,
    'drawId',p_draw::text,'reviewToken',review.token,'awardCount',recorded_count,'awards',saved_receipt,
    'confirmedAt',to_char(awarded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  update private.admin_native_ranking_award_reviews r set confirmed_at=awarded_at,receipt=saved_receipt
    where r.token=p_review_token;
  return saved_receipt;
end $$;

revoke all on function private.admin_native_ranking_award_snapshot(bigint,uuid,uuid,jsonb),
  private.lock_admin_native_ranking_award_scope(bigint,uuid),
  public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb),
  public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb),
  public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid) to authenticated;
notify pgrst,'reload schema';
