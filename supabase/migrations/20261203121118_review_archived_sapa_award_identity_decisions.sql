-- A reviewed decision belongs to an archived award slot, never to a player
-- profile or an installed provider link. Each later decision is a new audit row.
create table private.archived_sapa_award_identity_decisions (
  event_id bigint not null check (event_id>0),
  class_id text not null,
  entry_id text not null,
  side integer not null check (side in (1,2)),
  revision integer not null check (revision>0),
  action text not null check (action in ('assign','revoke')),
  player_id bigint,
  archive_provider_id text not null,
  provider_player_id text,
  profile_provider_id text,
  source_key text not null check (source_key ~ '^[a-f0-9]{64}$'),
  category text not null check (category in ('men','women')),
  edition date not null,
  proof_reference text not null check (char_length(proof_reference) between 1 and 200),
  actor_id uuid not null,
  review_token uuid not null unique,
  decided_at timestamptz not null,
  primary key (event_id,class_id,entry_id,side,revision),
  check ((action='assign' and player_id is not null and player_id>0) or (action='revoke' and player_id is null))
);
alter table private.archived_sapa_award_identity_decisions enable row level security;
revoke all on table private.archived_sapa_award_identity_decisions from public,anon,authenticated,service_role;

create table private.archived_sapa_award_identity_reviews (
  token uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  category text not null,
  edition date not null,
  event_id bigint not null,
  class_id text not null,
  entry_id text not null,
  side integer not null,
  action text not null,
  player_id bigint,
  proof_reference text not null,
  source_key text not null,
  expected_revision integer not null,
  fingerprint text not null,
  expires_at timestamptz not null,
  receipt jsonb
);
create index archived_sapa_award_identity_review_expiry on private.archived_sapa_award_identity_reviews(actor_id,expires_at)
  where receipt is null;
alter table private.archived_sapa_award_identity_reviews enable row level security;
revoke all on table private.archived_sapa_award_identity_reviews from public,anon,authenticated,service_role;

create or replace function private.latest_archived_sapa_award_identity(
  p_event bigint,p_class text,p_entry text,p_side integer
) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('decisionId',d.review_token,'revision',d.revision,'action',d.action,'category',d.category,
    'playerId',d.player_id::text,'sourceKey',d.source_key)
  from private.archived_sapa_award_identity_decisions d
  where d.event_id=p_event and d.class_id=p_class and d.entry_id=p_entry and d.side=p_side
  order by d.revision desc limit 1
$$;

-- Exact provider bindings in the same class are authoritative even when their
-- current 4M mapping is hidden or ambiguous.
create function private.archived_sapa_award_other_provider_slot(
  p_division jsonb,p_entry text,p_side integer,p_provider text
) returns boolean language sql immutable set search_path='' as $$
  select p_provider is not null and exists (
    select from jsonb_array_elements(case when jsonb_typeof(p_division->'rows')='array'
      then p_division->'rows' else '[]'::jsonb end) r(value)
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(r.value->'providerIds')='array'
      then r.value->'providerIds' else '[]'::jsonb end) with ordinality s(provider_id,side)
    where s.provider_id=p_provider and (r.value->>'entryId' is distinct from p_entry or s.side<>p_side)
  )
$$;

create or replace function private.active_archived_sapa_award_identity(
  p_event bigint,p_class text,p_entry text,p_side integer,p_source_key text
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  decision private.archived_sapa_award_identity_decisions;
  current_provider text;
  division jsonb;
begin
  select * into decision from private.archived_sapa_award_identity_decisions d
    where d.event_id=p_event and d.class_id=p_class and d.entry_id=p_entry and d.side=p_side
    order by d.revision desc limit 1;
  if not found or decision.action<>'assign' or decision.source_key is distinct from p_source_key then return null; end if;
  select nullif(upper(btrim(p.rankedin_id)),'') into current_provider from public.players p
    join private.native_sapa_main_public_players eligible on eligible.id=p.id where p.id=decision.player_id;
  if not found
    or (decision.profile_provider_id is not null and current_provider is distinct from decision.profile_provider_id)
    or (decision.provider_player_id is not null and current_provider is not null
      and current_provider<>decision.provider_player_id) then return null; end if;
  if current_provider is not null then
    select r.value into division from private.rankedin_history_records a
    cross join lateral jsonb_array_elements(case when jsonb_typeof(a.data#>'{rankingAwardEvidence,divisions}')='array'
      then a.data#>'{rankingAwardEvidence,divisions}' else '[]'::jsonb end) r(value)
    where a.kind='event' and a.record_key='published-tournament:'||decision.archive_provider_id
      and a.event_key='tournament:'||decision.archive_provider_id and r.value->>'classId'=p_class;
    if private.archived_sapa_award_other_provider_slot(division,p_entry,p_side,current_provider) then return null; end if;
  end if;
  return jsonb_build_object('decisionId',decision.review_token,'revision',decision.revision,'playerId',decision.player_id::text);
end $$;

create function private.review_archived_sapa_award_identity_state(
  p_category text,p_edition date,p_event bigint,p_class text,p_entry text,p_side integer,p_action text,
  p_player bigint,p_reference text,p_expected_source_key text,p_expected_revision integer
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  scope jsonb;
  slot jsonb;
  prior jsonb;
  player jsonb;
  current_provider text;
  slot_provider text;
  automatic_matches jsonb;
  fingerprint text;
begin
  scope:=private.verified_archived_sapa_award_identity_scope(p_category,p_edition,p_event,p_class);
  if scope->'context' is null then
    raise exception 'This archived tournament or class changed. Reload the award identity review.' using errcode='40001';
  end if;
  slot:=private.native_sapa_archive_award_identity_slot(p_category,p_edition,p_event,p_class,p_entry,p_side);
  prior:=private.latest_archived_sapa_award_identity(p_event,p_class,p_entry,p_side);
  if slot->>'sourceKey' is distinct from p_expected_source_key
    or coalesce((prior->>'revision')::integer,0) is distinct from p_expected_revision then
    raise exception 'This award slot or decision changed. Reload the award identity review.' using errcode='40001';
  end if;
  if prior->>'action'='assign' and prior->>'category' is distinct from p_category then
    raise exception 'Review the saved assignment in its SAPA Main category before changing it.' using errcode='22023';
  end if;
  slot_provider:=slot->>'providerId';
  if p_action='assign' then
    if slot->>'reason' is null or slot->>'reason' not in ('missing_provider_id','no_match','ambiguous_match') then
      raise exception 'The verified provider link already resolves this award slot.' using errcode='22023';
    end if;
    if prior->>'action'='assign' then
      raise exception 'Revoke the saved decision before assigning this award slot again.' using errcode='22023';
    end if;

    select jsonb_build_object('playerId',p.id::text,'name',eligible.name),nullif(upper(btrim(p.rankedin_id)),'')
    into player,current_provider from public.players p join private.native_sapa_main_public_players eligible on eligible.id=p.id
    where p.id=p_player;
    if not found then
      raise exception 'Choose an exact approved public 4M player.' using errcode='22023';
    end if;
    if (slot_provider is not null and current_provider is not null and slot_provider<>current_provider)
      or private.archived_sapa_award_other_provider_slot(scope->'divisionScope',p_entry,p_side,current_provider) then
      raise exception 'This 4M player has a provider identity that belongs to a different award slot.' using errcode='22023';
    end if;
    if exists (
      select from (
        select distinct on (d.entry_id,d.side) d.entry_id,d.side,d.action,d.player_id
        from private.archived_sapa_award_identity_decisions d where d.event_id=p_event and d.class_id=p_class
        order by d.entry_id,d.side,d.revision desc
      ) latest
      where latest.action='assign' and latest.player_id=p_player and (latest.entry_id,latest.side)<>(p_entry,p_side)
    ) then
      raise exception 'This 4M player already has a saved assignment in another slot in this class.' using errcode='22023';
    end if;
  elsif prior->>'action' is distinct from 'assign' then
    raise exception 'Choose a saved assignment to revoke.' using errcode='22023';
  end if;

  -- The review binds ambiguity and visibility at confirmation. The saved
  -- decision itself uses the independent archive proof key.
  if slot_provider is not null then
    select jsonb_agg(jsonb_build_array(p.id,(eligible.id is not null)) order by p.id) into automatic_matches
    from public.players p left join private.native_sapa_main_public_players eligible on eligible.id=p.id
    where upper(btrim(p.rankedin_id))=slot_provider and p.approved is true and p.account_type='player'
      and p.rankedin_id is not null;
  end if;
  fingerprint:=encode(sha256(convert_to(jsonb_build_array(p_expected_source_key,prior,slot->>'reason',
    automatic_matches,player,current_provider,scope->>'providerId')::text,'UTF8')),'hex');
  return jsonb_build_object('version',1,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'eventId',p_event::text,'divisionId','archive:'||p_class,'entryId',p_entry,'side',p_side,
    'action',p_action,'player',player,'reference',p_reference,'currentRevision',p_expected_revision,
    'sourceKey',p_expected_source_key,'position',slot->>'position','points',slot->'points',
    'fingerprint',fingerprint,'archiveProviderId',scope->>'providerId','providerPlayerId',slot_provider,
    'profileProviderId',current_provider);
end $$;

create function private.lock_archived_sapa_award_identity_scope(p_event bigint,p_class text,p_player bigint)
returns void language plpgsql volatile set search_path='' as $$
declare
  archive_key text;
begin
  -- Match the edition writer's locks before reading evidence. The class lock
  -- also makes concurrent assignments to different slots one decision at a time.
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  perform pg_advisory_xact_lock(hashtextextended('archived-sapa-identity:'||p_event||':'||p_class,0));
  begin
    perform c.id from public.calendar c where c.id=p_event for share nowait;
    select 'published-tournament:'||(link.value->>'providerId') into archive_key
      from public.calendar c cross join lateral
        (select private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event) value) link
      where c.id=p_event;
    perform r.record_key from private.rankedin_history_records r where r.kind='event' and r.record_key=archive_key for share nowait;
    perform p.id from public.players p where p.id=p_player or upper(btrim(p.rankedin_id)) in (
      select item.value#>>'{}' from private.rankedin_history_records r
      cross join lateral jsonb_path_query(r.data,'$.rankingAwardEvidence.divisions[*] ? (@.classId == $class).rows[*].providerIds[*]',
        jsonb_build_object('class',p_class)) item(value)
      where r.kind='event' and r.record_key=archive_key and jsonb_typeof(item.value)='string'
    ) order by p.id for share nowait;
  exception when lock_not_available then
    raise exception 'This award archive or player is being updated. Review the decision again.' using errcode='40001';
  end;
end $$;

create function public.review_admin_archived_sapa_award_identity(
  p_category text,p_edition date,p_event bigint,p_class text,p_entry text,p_side integer,
  p_action text,p_player_id text,p_reference text,p_expected_source_key text,p_expected_revision integer
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  reference text:=btrim(p_reference);
  state jsonb;
  review private.archived_sapa_award_identity_reviews;
begin
  if p_category is null or p_category not in ('men','women') or p_edition is null
    or p_event is null or p_event<=0 or p_side is null or p_side not in (1,2)
    or private.native_breakdown_exact_id(p_class) is distinct from true
    or private.native_breakdown_exact_id(p_entry) is distinct from true
    or p_action is null or p_action not in ('assign','revoke')
    or (p_action='assign' and private.native_breakdown_exact_id(p_player_id) is distinct from true)
    or (p_action='revoke' and p_player_id is not null)
    or p_expected_source_key is null or p_expected_source_key !~ '^[a-f0-9]{64}$'
    or p_expected_revision is null or p_expected_revision<0 then
    raise exception 'Choose an exact archived award slot and a valid reviewed decision.' using errcode='22023';
  end if;
  if reference is null or char_length(reference) not between 1 and 200 or reference !~ '[^[:space:]]'
    or reference ~ '[[:cntrl:]]' then
    raise exception 'Enter an official proof reference of up to 200 characters.' using errcode='22023';
  end if;
  state:=private.review_archived_sapa_award_identity_state(p_category,p_edition,p_event,p_class,p_entry,p_side,
    p_action,p_player_id::bigint,reference,p_expected_source_key,p_expected_revision);

  delete from private.archived_sapa_award_identity_reviews r where r.actor_id=actor
    and r.receipt is null and r.expires_at<=clock_timestamp();
  insert into private.archived_sapa_award_identity_reviews(actor_id,category,edition,event_id,class_id,entry_id,side,action,
    player_id,proof_reference,source_key,expected_revision,fingerprint,expires_at)
  values(actor,p_category,p_edition,p_event,p_class,p_entry,p_side,p_action,p_player_id::bigint,reference,
    p_expected_source_key,p_expected_revision,state->>'fingerprint',clock_timestamp()+interval '20 minutes')
  returning * into review;
  return (state-array['fingerprint','archiveProviderId','providerPlayerId','profileProviderId'])
    ||jsonb_build_object('reviewToken',review.token,
      'expiresAt',to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end $$;

create function public.confirm_admin_archived_sapa_award_identity(
  p_category text,p_edition date,p_event bigint,p_class text,p_entry text,p_side integer,p_review_token uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  review private.archived_sapa_award_identity_reviews;
  state jsonb;
  saved private.archived_sapa_award_identity_decisions;
  saved_receipt jsonb;
begin
  select * into review from private.archived_sapa_award_identity_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.category=p_category and r.edition=p_edition
    and r.event_id=p_event and r.class_id=p_class and r.entry_id=p_entry and r.side=p_side;
  if not found then
    raise exception 'This award identity review is unavailable. Review the exact slot again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  perform private.lock_archived_sapa_award_identity_scope(p_event,p_class,review.player_id);
  perform private.require_native_sapa_main_admin();
  select * into review from private.archived_sapa_award_identity_reviews r
    where r.token=p_review_token and r.actor_id=actor for update;
  if not found or (review.receipt is null and review.expires_at<=clock_timestamp()) then
    raise exception 'This award identity review expired. Review the exact slot again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  begin
    state:=private.review_archived_sapa_award_identity_state(p_category,p_edition,p_event,p_class,p_entry,p_side,
      review.action,review.player_id,review.proof_reference,review.source_key,review.expected_revision);
  exception when sqlstate '22023' then
    raise exception 'The award slot, selected player or previous decision changed. Review it again.' using errcode='40001';
  end;
  if state->>'fingerprint' is distinct from review.fingerprint then
    raise exception 'The award slot, selected player or previous decision changed. Review it again.' using errcode='40001';
  end if;
  insert into private.archived_sapa_award_identity_decisions(event_id,class_id,entry_id,side,revision,action,player_id,
    archive_provider_id,provider_player_id,profile_provider_id,source_key,category,edition,proof_reference,actor_id,review_token,decided_at)
  values(p_event,p_class,p_entry,p_side,review.expected_revision+1,review.action,review.player_id,
    state->>'archiveProviderId',state->>'providerPlayerId',state->>'profileProviderId',review.source_key,p_category,p_edition,
    review.proof_reference,actor,review.token,clock_timestamp())
  returning * into saved;
  saved_receipt:=jsonb_build_object('version',1,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'eventId',p_event::text,'divisionId','archive:'||p_class,'entryId',p_entry,'side',p_side,
    'action',saved.action,'playerId',saved.player_id::text,'revision',saved.revision,'sourceKey',saved.source_key,
    'decidedAt',to_char(saved.decided_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'reviewToken',saved.review_token);
  update private.archived_sapa_award_identity_reviews r set receipt=saved_receipt where r.token=p_review_token;
  return saved_receipt;
end $$;

revoke all on function private.latest_archived_sapa_award_identity(bigint,text,text,integer),
  private.archived_sapa_award_other_provider_slot(jsonb,text,integer,text),
  private.active_archived_sapa_award_identity(bigint,text,text,integer,text),
  private.review_archived_sapa_award_identity_state(text,date,bigint,text,text,integer,text,bigint,text,text,integer),
  private.lock_archived_sapa_award_identity_scope(bigint,text,bigint),
  public.review_admin_archived_sapa_award_identity(text,date,bigint,text,text,integer,text,text,text,text,integer),
  public.confirm_admin_archived_sapa_award_identity(text,date,bigint,text,text,integer,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_archived_sapa_award_identity(text,date,bigint,text,text,integer,text,text,text,text,integer),
  public.confirm_admin_archived_sapa_award_identity(text,date,bigint,text,text,integer,uuid) to authenticated;
notify pgrst,'reload schema';
