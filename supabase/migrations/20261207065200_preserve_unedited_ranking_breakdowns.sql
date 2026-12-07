-- Replace the exact submitted players' breakdowns within one standings revision.
-- Keep complete-edition publication available to existing callers.
create function private.native_breakdown_update_review(p_review jsonb,p_rows jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  ranking_category text:=p_review->>'category';
  ranking_revision integer:=(p_review->>'editionRevision')::integer;
  next_revision integer:=(p_review->>'revision')::integer;
  retained_players integer;
  retained_rows integer;
begin
  with changed as materialized (
    select distinct (item->>'playerId')::bigint player_id from jsonb_array_elements(p_rows) item
  )
  select count(distinct r.player_id),count(*) into retained_players,retained_rows
  from private.native_ranking_breakdown_rows r
  where r.category=ranking_category and r.edition_revision=ranking_revision and r.revision=next_revision-1
    and not exists (select from changed c where c.player_id=r.player_id);

  if retained_rows+(p_review->>'rowCount')::integer>25000 then
    raise exception 'The updated edition would contain more than 25,000 ranking results.' using errcode='22023';
  end if;

  return p_review||jsonb_build_object('retainedPlayerCount',retained_players,'retainedRowCount',retained_rows,
    'reviewKey',encode(sha256(convert_to(jsonb_build_array('update-player-breakdowns',p_review->>'reviewKey',
      retained_players,retained_rows)::text,'UTF8')),'hex'));
end $$;

create function private.publish_native_ranking_breakdown(
  p_category text,p_edition_revision integer,p_reference text,p_rows jsonb,p_review_key text,p_preserve_others boolean
) returns jsonb language plpgsql volatile set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  edition private.native_sapa_main_ranking_editions;
  saved private.native_ranking_breakdown_publications;
  reference text:=btrim(p_reference);
  normalized jsonb;
  payload_key text;
  review jsonb;
begin
  if p_review_key is null or p_review_key !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the breakdown before publishing it.' using errcode='22023';
  end if;
  normalized:=private.native_breakdown_input(reference,p_rows);
  payload_key:=encode(sha256(convert_to(jsonb_build_array(reference,normalized)::text,'UTF8')),'hex');

  -- Share the edition publisher's category lock so a reviewed breakdown
  -- cannot race publication of a newer standings revision.
  perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0));
  edition:=private.native_breakdown_edition(p_category,p_edition_revision);
  select * into saved from private.native_ranking_breakdown_publications r
    where r.category=p_category and r.edition_revision=p_edition_revision order by r.revision desc limit 1;
  if saved.review_key=p_review_key and saved.payload_key=payload_key and saved.publisher_id=actor then
    return private.native_breakdown_receipt(saved,edition.edition);
  end if;

  perform c.id from public.calendar c where c.id in (
    select (r.value->>'eventId')::bigint from jsonb_array_elements(normalized) r(value)
  ) order by c.id for share;
  perform d.id from public.tournament_divisions d join (
    select distinct (r.value->>'eventId')::bigint event_id,
      case when private.native_breakdown_is_uuid(r.value->>'divisionId') then (r.value->>'divisionId')::uuid end division_id
    from jsonb_array_elements(normalized) r(value)
  ) submitted on submitted.event_id=d.event_id and submitted.division_id=d.id
  order by d.id for share of d;
  perform p.id from public.players p where p.id in (
    select (r.value->>'playerId')::bigint from jsonb_array_elements(normalized) r(value)
  ) order by p.id for share;
  begin
    review:=private.build_native_breakdown_review(edition,reference,normalized,actor);
    if p_preserve_others then
      review:=private.native_breakdown_update_review(review,normalized);
    end if;
  exception when sqlstate '22023' then
    raise exception 'The result rows or their eligibility changed. Review the breakdown again.' using errcode='40001';
  end;
  if review->>'reviewKey' is distinct from p_review_key then
    raise exception 'The reviewed breakdown changed. Review it again before publishing.' using errcode='40001';
  end if;

  insert into private.native_ranking_breakdown_publications(category,edition_revision,revision,reference,
    player_count,row_count,publisher_id,payload_key,review_key)
  values(p_category,p_edition_revision,(review->>'revision')::integer,reference,
    (review->>'playerCount')::integer+coalesce((review->>'retainedPlayerCount')::integer,0),
    (review->>'rowCount')::integer+coalesce((review->>'retainedRowCount')::integer,0),actor,payload_key,p_review_key)
  returning * into saved;
  insert into private.native_ranking_breakdown_rows(category,edition_revision,revision,player_id,event_id,
    division_id,points,placement,counted,reviewed_event)
  select p_category,p_edition_revision,saved.revision,(r.value->>'playerId')::bigint,
    (r.value->>'eventId')::bigint,r.value->>'divisionId',(r.value->>'points')::numeric,r.value->>'position',
    (r.value->>'counted')::boolean,r.value-array['playerId','playerName','rankingPoints','eventId','divisionId','points','position','counted']
  from jsonb_array_elements(review->'rows') r(value);
  if (review->>'retainedRowCount')::integer>0 then
    -- Keep the exact prior evidence, including verified archived award metadata.
    -- Every public reader still revalidates this evidence before showing it.
    with changed as materialized (
      select distinct (item->>'playerId')::bigint player_id from jsonb_array_elements(normalized) item
    )
    insert into private.native_ranking_breakdown_rows(category,edition_revision,revision,player_id,event_id,
      division_id,points,placement,counted,reviewed_event)
    select r.category,r.edition_revision,saved.revision,r.player_id,r.event_id,r.division_id,r.points,
      r.placement,r.counted,r.reviewed_event
    from private.native_ranking_breakdown_rows r
    where r.category=p_category and r.edition_revision=p_edition_revision and r.revision=saved.revision-1
      and not exists (select from changed c where c.player_id=r.player_id);
  end if;
  return private.native_breakdown_receipt(saved,edition.edition);
end $$;

create or replace function public.publish_native_ranking_breakdown(
  p_category text,p_edition_revision integer,p_reference text,p_rows jsonb,p_review_key text
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.publish_native_ranking_breakdown(p_category,p_edition_revision,p_reference,p_rows,p_review_key,false)
$$;

create function public.review_native_ranking_breakdown_update(
  p_category text,p_edition_revision integer,p_reference text,p_rows jsonb
) returns jsonb language sql stable security definer set search_path='' as $$
  select private.native_breakdown_update_review(
    public.review_native_ranking_breakdown(p_category,p_edition_revision,p_reference,p_rows),p_rows)
$$;

create function public.publish_native_ranking_breakdown_update(
  p_category text,p_edition_revision integer,p_reference text,p_rows jsonb,p_review_key text
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.publish_native_ranking_breakdown(p_category,p_edition_revision,p_reference,p_rows,p_review_key,true)
$$;

revoke all on function private.native_breakdown_update_review(jsonb,jsonb),
  private.publish_native_ranking_breakdown(text,integer,text,jsonb,text,boolean),
  public.review_native_ranking_breakdown_update(text,integer,text,jsonb),
  public.publish_native_ranking_breakdown_update(text,integer,text,jsonb,text)
  from public,anon,authenticated,service_role;
grant execute on function public.review_native_ranking_breakdown_update(text,integer,text,jsonb),
  public.publish_native_ranking_breakdown_update(text,integer,text,jsonb,text) to authenticated;
notify pgrst,'reload schema';
