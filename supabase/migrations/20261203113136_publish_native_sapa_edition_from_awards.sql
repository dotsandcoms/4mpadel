-- Keep reviewed award-based cutover proof and the two publication receipts
-- together without changing either existing reviewed CSV publication contract.
create table private.native_sapa_award_edition_reviews (
  token uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  category text not null check (category in ('men','women')),
  edition date not null,
  selected_divisions uuid[] not null,
  reference text not null,
  counted_limit integer not null check (counted_limit=8),
  plan_hash text not null,
  expires_at timestamptz not null,
  published_at timestamptz,
  source_evidence jsonb,
  receipt jsonb,
  check ((receipt is null)=(published_at is null) and (receipt is null)=(source_evidence is null))
);
create index native_sapa_award_edition_reviews_expiry
  on private.native_sapa_award_edition_reviews(actor_id,category,expires_at) where published_at is null;
alter table private.native_sapa_award_edition_reviews enable row level security;
revoke all on table private.native_sapa_award_edition_reviews from public,anon,authenticated,service_role;

create function private.native_sapa_award_edition_baseline(p_category text,p_standings jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  prior_native private.native_sapa_main_ranking_editions;
  prior_archive private.sapa_main_ranking_editions;
  source text;
  prior_date date;
  prior_count integer;
  mapped_ids jsonb;
  unavailable_count integer;
  removed_count integer;
  added_count integer;
  source_key text;
begin
  select * into prior_native from private.native_sapa_main_ranking_editions r
    where r.category=p_category order by r.revision desc limit 1;
  if found then
    source:='fourm';
    prior_date:=prior_native.edition;
    prior_count:=prior_native.source_count;
    source_key:=prior_native.payload_key;
    select coalesce(jsonb_agg(r.player_id::text order by r.player_id),'[]'::jsonb) into mapped_ids
      from private.native_sapa_main_ranking_rows r
      where r.category=p_category and r.revision=prior_native.revision;
  else
    select * into prior_archive from private.sapa_main_ranking_editions a where a.category=p_category;
    if found then
      source:='archive';
      prior_date:=prior_archive.edition;
      prior_count:=prior_archive.source_count;
      source_key:=encode(sha256(convert_to(prior_archive.ranking_rows::text,'UTF8')),'hex');
      -- An ambiguous provider ID provides no verified 4M roster comparison,
      -- even when only one of the approved profiles is currently visible.
      with approved_ids as (
        select upper(btrim(p.rankedin_id)) provider_id,min(p.id) player_id,count(*) matches
        from public.players p join (
          select e.value->>'providerId' id from jsonb_array_elements(prior_archive.ranking_rows) e(value)
        ) archived on archived.id=upper(btrim(p.rankedin_id))
        where p.approved is true and p.account_type='player' group by upper(btrim(p.rankedin_id))
      )
      select coalesce(jsonb_agg(a.player_id::text order by a.player_id),'[]'::jsonb) into mapped_ids
      from approved_ids a join private.native_sapa_main_public_players p on p.id=a.player_id
      where a.matches=1;
    else
      source:='unavailable';
    end if;
  end if;

  if source<>'unavailable' then
    unavailable_count:=prior_count-jsonb_array_length(mapped_ids);
    with previous as materialized (select value id from jsonb_array_elements_text(mapped_ids)),
      proposed as materialized (select r.value->>'playerId' id from jsonb_array_elements(p_standings) r(value))
    select (select count(*) from previous p where not exists(select from proposed n where n.id=p.id)),
      case when unavailable_count=0 then
        (select count(*) from proposed n where not exists(select from previous p where p.id=n.id))
      end
    into removed_count,added_count;
  end if;
  return jsonb_build_object('baseline',jsonb_build_object('source',source,'edition',to_char(prior_date,'YYYY-MM-DD'),
      'playerCount',prior_count,'unmappedPlayerCount',unavailable_count),
    'removedPlayerCount',removed_count,'addedPlayerCount',added_count,
    'baselineEvidence',jsonb_build_array(source_key,mapped_ids));
end $$;

create function private.native_sapa_award_edition_plan(
  p_category text,p_edition date,p_division_ids uuid[],p_reference text,p_counted_limit integer,p_actor uuid
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  plan jsonb;
  standings jsonb;
  results jsonb;
  source_key text;
  standings_review jsonb;
  baseline jsonb;
begin
  plan:=private.plan_admin_native_sapa_ranking_edition(p_category,p_edition,p_division_ids,p_counted_limit);
  standings:=plan->'standings';
  results:=private.native_breakdown_input(p_reference,plan->'results');

  source_key:=private.native_sapa_main_ranking_payload_key(p_category,p_edition,p_reference,standings);
  standings_review:=private.native_sapa_main_ranking_review(p_category,p_edition,p_reference,standings,source_key,p_actor);
  if exists (
    with standing_ids as (select r.value->>'playerId' id from jsonb_array_elements(standings) r(value)),
      result_ids as (select distinct r.value->>'playerId' id from jsonb_array_elements(results) r(value))
    select from standing_ids s full outer join result_ids r using(id) where s.id is null or r.id is null
  ) then
    raise exception 'Every player in the proposed standings needs a complete result history.' using errcode='22023';
  end if;
  baseline:=private.native_sapa_award_edition_baseline(p_category,standings);

  return jsonb_build_object('version',1,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'divisionIds',to_jsonb(p_division_ids),'reference',p_reference,'countedLimit',p_counted_limit,
    'baseRevision',standings_review->'revision','nextRevision',(standings_review->>'revision')::integer+1,
    'standingCount',standings_review->'sourceCount','resultCount',jsonb_array_length(results),
    'divisions',plan->'divisions','standings',standings_review->'rows',
    'tieBreaks',coalesce(plan->'tieBreaks','[]'::jsonb),
    'results',results,'standingsPayloadKey',source_key,'standingsReviewKey',standings_review->>'reviewKey',
    'sourceEvidence',coalesce(plan->'evidence','[]'::jsonb))||baseline;
end $$;

create function private.lock_native_sapa_award_edition_sources(p_division_ids uuid[])
returns void language plpgsql volatile set search_path='' as $$
declare
  event_ids bigint[];
  event_id bigint;
  division_id uuid;
begin
  select array_agg(s.event_id order by s.event_id) into event_ids
  from (select distinct v.event_id from public.tournament_divisions v where v.id=any(p_division_ids)) s;
  -- Acquire whole-event advisory locks in a common order, before narrower
  -- draw and row locks used by scoring and the native award transaction.
  foreach event_id in array coalesce(event_ids,'{}'::bigint[]) loop
    perform pg_advisory_xact_lock(hashtextextended('tm:'||event_id,0));
  end loop;
  for division_id in select v.id from public.tournament_divisions v where v.id=any(p_division_ids) order by v.id loop
    perform pg_advisory_xact_lock(hashtextextended(division_id::text,0));
  end loop;
  perform c.id from public.calendar c where c.id=any(event_ids) order by c.id for share;
  perform v.id from public.tournament_divisions v where v.id=any(p_division_ids) order by v.id for update;

  -- The installed plate scorer may hold a draw while waiting on its division.
  begin
    perform d.id from public.draws d where d.division_id=any(p_division_ids) order by d.id for update nowait;
  exception when lock_not_available then
    raise exception 'A selected draw is being edited. Wait for it to finish and review the SAPA edition again.'
      using errcode='40001';
  end;
  perform m.id from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.division_id=any(p_division_ids) order by m.id for update of m;
  perform s.id from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
    join public.draws d on d.id=m.draw_id where d.division_id=any(p_division_ids) order by s.id for share of s;
  perform e.id from public.draw_entries e join public.draws d on d.id=e.draw_id
    where d.division_id=any(p_division_ids) order by e.id for share of e;
  perform s.id from public.draw_standings s join public.draws d on d.id=s.draw_id
    where d.division_id=any(p_division_ids) order by s.id for share of s;
  perform f.division_id from public.tournament_finalisations f where f.division_id=any(p_division_ids)
    order by f.division_id for share;
  -- Also freeze the foreign-key targets of possible reversal rows in other
  -- divisions while comparing and publishing this exact award source.
  begin
    perform a.id from public.player_ranking_points a where a.division_id=any(p_division_ids) and a.event_id=any(event_ids)
      order by a.id for update nowait;
  exception when lock_not_available then
    raise exception 'Saved awards are being edited. Wait for the edit to finish and review the SAPA edition again.'
      using errcode='40001';
  end;
  perform p.id from public.players p where p.id in (
    select a.player_id from public.player_ranking_points a
    where a.division_id=any(p_division_ids) and a.event_id=any(event_ids)
  ) order by p.id for share;
end $$;

create function public.review_admin_native_sapa_ranking_edition(
  p_category text,p_edition date,p_division_ids uuid[],p_reference text,p_counted_limit integer
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  reference text:=btrim(p_reference);
  plan jsonb;
  review private.native_sapa_award_edition_reviews;
begin
  if p_category is null or p_category not in ('men','women') or p_edition is null
    or p_edition not between date '0001-01-01' and (now() at time zone 'Africa/Johannesburg')::date
    or p_counted_limit is distinct from 8 then
    raise exception 'Choose a current SAPA Main edition using the approved Best 8 tournament policy.' using errcode='22023';
  end if;
  if reference is null or char_length(reference) not between 1 and 200 or reference !~ '[^[:space:]]'
    or reference ~ '[[:cntrl:]]' then
    raise exception 'Enter an approved policy reference of up to 200 characters.' using errcode='22023';
  end if;

  plan:=private.native_sapa_award_edition_plan(p_category,p_edition,p_division_ids,reference,p_counted_limit,actor);
  delete from private.native_sapa_award_edition_reviews r
    where r.actor_id=actor and r.category=p_category and r.published_at is null and r.expires_at<=clock_timestamp();
  insert into private.native_sapa_award_edition_reviews(actor_id,category,edition,selected_divisions,reference,
    counted_limit,plan_hash,expires_at)
  values(actor,p_category,p_edition,p_division_ids,reference,p_counted_limit,
    encode(sha256(convert_to(plan::text,'UTF8')),'hex'),clock_timestamp()+interval '20 minutes')
  returning * into review;
  return (plan-array['results','standingsPayloadKey','standingsReviewKey','sourceEvidence','baselineEvidence'])
    ||jsonb_build_object('reviewToken',review.token,'expiresAt',
      to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end $$;

create function public.confirm_admin_native_sapa_ranking_edition(
  p_category text,p_edition date,p_review_token uuid,p_confirm_complete boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  review private.native_sapa_award_edition_reviews;
  saved private.native_sapa_main_ranking_editions;
  plan jsonb;
  breakdown_review jsonb;
  breakdown_receipt jsonb;
  saved_receipt jsonb;
begin
  if p_category is null or p_category not in ('men','women') or p_edition is null or p_review_token is null
    or p_confirm_complete is distinct from true then
    raise exception 'Review the edition and confirm this is the complete event selection for its standings and results.'
      using errcode='22023';
  end if;
  select * into review from private.native_sapa_award_edition_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.category=p_category and r.edition=p_edition;
  if not found then
    raise exception 'This ranking review is unavailable. Review the current SAPA edition again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  -- Both existing CSV tools use this same category lock.
  perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0));
  perform private.require_native_sapa_main_admin();
  select * into review from private.native_sapa_award_edition_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.category=p_category and r.edition=p_edition for update;
  if not found or (review.receipt is null and review.expires_at<=clock_timestamp()) then
    raise exception 'This ranking review expired. Review the current SAPA edition again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  if not exists(select from private.native_sapa_main_ranking_editions e where e.category=p_category) then
    -- The parallel imported-edition worker does not take the native lock.
    lock table private.sapa_main_ranking_editions in share mode;
  end if;
  perform private.lock_native_sapa_award_edition_sources(review.selected_divisions);
  perform private.require_native_sapa_main_admin();
  if review.expires_at<=clock_timestamp() then
    raise exception 'This ranking review expired. Review the current SAPA edition again.' using errcode='40001';
  end if;
  begin
    plan:=private.native_sapa_award_edition_plan(p_category,p_edition,review.selected_divisions,
      review.reference,review.counted_limit,actor);
  exception when sqlstate '22023' then
    raise exception 'The selected divisions, awards, or current standing changed. Review the SAPA edition again.' using errcode='40001';
  end;
  if encode(sha256(convert_to(plan::text,'UTF8')),'hex') is distinct from review.plan_hash then
    raise exception 'The selected divisions, awards, or current standing changed. Review the SAPA edition again.' using errcode='40001';
  end if;

  -- A new award-source review always owns its results in a distinct edition
  -- revision, including when a correction leaves the standings totals unchanged.
  insert into private.native_sapa_main_ranking_editions(category,revision,edition,reference,source_count,
    publisher_id,payload_key,review_key)
  values(p_category,(plan->>'nextRevision')::integer,p_edition,review.reference,(plan->>'standingCount')::integer,
    actor,plan->>'standingsPayloadKey',plan->>'standingsReviewKey')
  returning * into saved;
  insert into private.native_sapa_main_ranking_rows(category,revision,position,player_id,reviewed_name,ranking_rank,points,ranking_change)
  select p_category,saved.revision,r.position,(r.value->>'playerId')::bigint,r.value->>'name',
    (r.value->>'rank')::integer,(r.value->>'points')::numeric,(r.value->>'change')::integer
  from jsonb_array_elements(plan->'standings') with ordinality r(value,position);

  -- Reuse the existing exact-edition history validation and writer. A failure
  -- here rolls back the standings, receipt, and all associated result rows.
  breakdown_review:=private.build_native_breakdown_review(saved,review.reference,plan->'results',actor);
  breakdown_receipt:=public.publish_native_ranking_breakdown(
    p_category,saved.revision,review.reference,plan->'results',breakdown_review->>'reviewKey');
  if breakdown_receipt->'playerCount' is distinct from plan->'standingCount'
    or breakdown_receipt->'rowCount' is distinct from plan->'resultCount'
    or (breakdown_receipt->>'editionRevision')::integer is distinct from saved.revision then
    raise exception 'The standings and result breakdown could not be published together.' using errcode='40001';
  end if;

  saved_receipt:=jsonb_build_object('version',1,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'editionRevision',saved.revision,'breakdownRevision',breakdown_receipt->'revision','reference',review.reference,
    'divisionCount',cardinality(review.selected_divisions),'standingCount',plan->'standingCount',
    'resultCount',plan->'resultCount','publishedAt',breakdown_receipt->>'publishedAt','reviewToken',review.token);
  update private.native_sapa_award_edition_reviews r set published_at=saved.published_at,receipt=saved_receipt,
    source_evidence=jsonb_build_object('awards',plan->'sourceEvidence','priorEdition',plan->'baseline',
      'newlyIdentifiedPlayers',plan->'addedPlayerCount','omittedIdentifiedPlayers',plan->'removedPlayerCount')
    where r.token=review.token;
  return saved_receipt;
end $$;

revoke all on function private.native_sapa_award_edition_baseline(text,jsonb),
  private.native_sapa_award_edition_plan(text,date,uuid[],text,integer,uuid),
  private.lock_native_sapa_award_edition_sources(uuid[]),
  public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer),
  public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer),
  public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean) to authenticated;
notify pgrst,'reload schema';
