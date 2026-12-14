-- Guest decisions are scoped to one roster entry. Registrations, profiles and provider evidence remain separate.
create table private.event_roster_guest_decisions (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null check (event_id>0),
  provider_id text not null,
  class_id text not null,
  entry_id text not null,
  revision integer not null check (revision>0),
  action text not null check (action in ('link','revoke')),
  known_provider_id text not null,
  known_player_id bigint not null,
  guest_player_id bigint not null check (guest_player_id<>known_player_id),
  registration_id uuid not null,
  source_proof text not null check (source_proof ~ '^[a-f0-9]{64}$'),
  local_key text not null check (local_key ~ '^[a-f0-9]{64}$'),
  provider_checked_at timestamptz not null,
  source_basis text not null default 'live_roster' check (source_basis in ('live_roster','saved_link')),
  supersedes_decision_id uuid references private.event_roster_guest_decisions(id),
  evidence_kind text not null check (evidence_kind in ('registration_record','organiser_confirmation','original_event_record')),
  evidence_reference text not null check (char_length(evidence_reference) between 4 and 120),
  actor_id uuid not null,
  session_id uuid not null,
  review_token uuid not null unique,
  decided_at timestamptz not null default clock_timestamp(),
  unique(event_id,provider_id,class_id,entry_id,revision),
  check ((action='link' and source_basis='live_roster' and supersedes_decision_id is null)
    or (action='revoke' and supersedes_decision_id is not null))
);

create table private.event_roster_guest_reviews (
  token uuid primary key default gen_random_uuid(),
  event_id bigint not null,
  provider_id text not null,
  class_id text not null,
  entry_id text not null,
  intended_action text not null check (intended_action in ('link','revoke','saved_revoke')),
  known_provider_id text not null,
  source_proof text not null,
  local_key text,
  expected_decision_id uuid,
  actor_id uuid not null,
  session_id uuid not null,
  expires_at timestamptz not null
);
create index event_roster_guest_review_expiry on private.event_roster_guest_reviews(event_id,expires_at);
alter table private.event_roster_guest_decisions enable row level security;
alter table private.event_roster_guest_reviews enable row level security;
revoke all on table private.event_roster_guest_decisions,private.event_roster_guest_reviews from public,anon,authenticated,service_role;

create function private.admin_event_roster_guest_actor_active(p_actor uuid,p_session_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select from auth.users u join auth.sessions s on s.user_id=u.id where u.id=p_actor
    and s.id=p_session_id and (s.not_after is null or s.not_after>clock_timestamp()) and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<clock_timestamp()) and not coalesce(u.is_anonymous,false)
    and public.is_super_admin(u.email) is true)
$$;

create function private.admin_event_roster_guest_label(p_value text,p_fallback text)
returns text language sql immutable set search_path='' as $$
  select case when char_length(btrim(p_value)) between 1 and 200 and p_value !~ '[[:cntrl:]@]'
    and p_value !~* '://|mailto:|tel:' then btrim(p_value) else p_fallback end
$$;

create function private.admin_event_roster_guest_evidence_valid(p_token text,p_kind text,p_reference text)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(p_token ~ '^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$'
    and p_kind in ('registration_record','organiser_confirmation','original_event_record')
    and p_reference ~ '^[A-Za-z0-9][A-Za-z0-9 ._:/#-]{3,119}$'
    and p_reference !~* '://|mailto:|tel:' and p_reference !~ '^[0-9][0-9 .-]{6,}$',false)
$$;

create function private.admin_event_roster_guest_target(p_event bigint,p_class_id text,p_known_provider_id text)
returns jsonb language sql stable set search_path='' as $$
  with division as (
    select (array_agg(v.id))[1] id,(array_agg(v.name))[1] name from public.tournament_divisions v
    where v.event_id=p_event and btrim(v.rankedin_class_id)=p_class_id
    having count(*)=1 and bool_and(coalesce(v.is_active,true) and v.cancelled_at is null)
  ), approved as materialized (
    select p.id,private.admin_event_roster_guest_label(p.name,'Player #'||p.id::text) name,
      nullif(lower(btrim(p.email)),'') email,nullif(upper(btrim(p.rankedin_id)),'') provider,
      count(*) over(partition by nullif(lower(btrim(p.email)),'')) email_owners,
      count(*) over(partition by nullif(upper(btrim(p.rankedin_id)),'')) provider_owners
    from public.players p where p.approved is true and p.account_type='player'
  ), known as (
    select * from approved where provider=p_known_provider_id and provider_owners=1 and email_owners=1
  ), native as materialized (
    select r.id,r.created_at,nullif(lower(btrim(r.email)),'') owner_email,nullif(lower(btrim(r.partner_email)),'') partner_email,
      nullif(btrim(r.partner_name),'') partner_name
    from public.event_registrations r join division d on d.id=r.division_id
    where r.event_id=p_event and r.status='registered' and not coalesce(r.is_test,false)
  ), pairs as (
    select least(r.owner_email,r.partner_email) email_a,greatest(r.owner_email,r.partner_email) email_b,
      (array_agg(r.id order by r.partner_name is null,r.created_at nulls last,r.id))[1] registration_id,
      jsonb_agg(jsonb_build_array(r.id,r.owner_email,r.partner_email,r.partner_name) order by r.id) pair_rows
    from known k join native r on k.email in (r.owner_email,r.partner_email)
    where r.owner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and r.partner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' and r.owner_email<>r.partner_email
    group by least(r.owner_email,r.partner_email),greatest(r.owner_email,r.partner_email)
    having count(*)=count(distinct r.owner_email) and bool_or(r.partner_name is not null)
  ), exact_pair as (
    select p.*,k.id known_id,k.name known_name,guest.id guest_id,guest.name guest_name,guest.provider guest_provider
    from pairs p cross join known k
    join approved guest on guest.email=case when p.email_a=k.email then p.email_b else p.email_a end
      and guest.email_owners=1 and (guest.provider is null or guest.provider_owners=1)
    where not exists (
      select from native r where (r.owner_email in (p.email_a,p.email_b) or r.partner_email in (p.email_a,p.email_b))
        -- Draw preparation absorbs an unpaired signup once its player belongs to a complete pair.
        and (r.partner_email is not null or r.partner_name is not null)
        and (r.owner_email is null or r.partner_email is null or least(r.owner_email,r.partner_email)<>p.email_a
          or greatest(r.owner_email,r.partner_email)<>p.email_b)
    )
  )
  select coalesce((select jsonb_build_object('divisionName',d.name,'reason',
    case when p.registration_id is null then 'local_pair_unavailable' end,
    'registrationId',p.registration_id::text,
    'knownPlayer',case when p.known_id is not null then jsonb_build_object('playerId',p.known_id::text,'name',p.known_name) end,
    'guestPlayer',case when p.guest_id is not null then jsonb_build_object('playerId',p.guest_id::text,'name',p.guest_name) end,
    'localKey',case when p.registration_id is not null then encode(sha256(convert_to(jsonb_build_array(
      d.id,p.registration_id,p.known_id,p.guest_id,p.guest_provider,p.pair_rows)::text,'UTF8')),'hex') end)
    from division d left join exact_pair p on (select count(*) from exact_pair)=1),
    '{"reason":"division_unavailable"}'::jsonb)
$$;

create function public.review_admin_event_roster_guest(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_class_id text,p_entry_id text,
  p_known_provider_id text,p_source_proof text,p_checked_at timestamptz,p_action text default 'review',
  p_review_token text default null,p_evidence_kind text default null,p_evidence_reference text default null
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  prior private.event_roster_guest_decisions;
  review private.event_roster_guest_reviews;
  target jsonb;
  duplicate_assignment boolean;
  state text;
  reason text;
  allowed_action text;
  reference text:=btrim(p_evidence_reference);
  target_key text;
begin
  if private.admin_event_roster_guest_actor_active(p_actor,p_session_id) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or p_checked_at is null
    or coalesce(p_known_provider_id,'') !~ '^R[0-9]{9}$' or p_known_provider_id='R000000000'
    or coalesce(p_source_proof,'') !~ '^[a-f0-9]{64}$' or p_action is null or p_action not in ('review','link','revoke')
    or exists(select from unnest(array[p_expected_provider_id,p_class_id,p_entry_id]) id
      where id is null or id !~ '^[1-9][0-9]{0,18}$' or (length(id)=19 and id collate "C">'9223372036854775807')) then
    raise exception 'Provide the exact RankedIn guest roster entry.' using errcode='22023';
  end if;
  if p_action='review' then
    if p_review_token is not null or p_evidence_kind is not null or p_evidence_reference is not null then
      raise exception 'Review the exact guest entry before submitting a decision.' using errcode='22023';
    end if;
  elsif not private.admin_event_roster_guest_evidence_valid(p_review_token,p_evidence_kind,reference) then
    raise exception 'Provide a review token and a neutral evidence reference.' using errcode='22023';
  end if;
  if p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'The RankedIn source or guest review changed. Review the roster again.' using errcode='40001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  if p_action<>'review' then
    -- Hold the exact event and provider source stable, including new competing registrations or links.
    perform 1 from public.calendar c where c.id=p_event for share nowait;
    perform pg_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||p_expected_provider_id,0));
    lock table public.tournament_divisions,public.players,public.event_registrations in share mode nowait;
  end if;
  if private.admin_event_roster_guest_actor_active(p_actor,p_session_id) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if private.admin_event_roster_provider(p_event) is distinct from p_expected_provider_id
    or p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'The RankedIn source or guest review changed. Review the roster again.' using errcode='40001';
  end if;

  target:=private.admin_event_roster_guest_target(p_event,p_class_id,p_known_provider_id);
  target_key:=target->>'localKey';
  select d.* into prior from private.event_roster_guest_decisions d where d.event_id=p_event and d.provider_id=p_expected_provider_id
    and d.class_id=p_class_id and d.entry_id=p_entry_id order by d.revision desc limit 1;
  select exists(select from (
    select distinct on (d.entry_id) d.action,d.guest_player_id
    from private.event_roster_guest_decisions d where d.event_id=p_event and d.provider_id=p_expected_provider_id
      and d.class_id=p_class_id and d.entry_id<>p_entry_id order by d.entry_id,d.revision desc
  ) latest where latest.action='link' and latest.guest_player_id=(target#>>'{guestPlayer,playerId}')::bigint)
  into duplicate_assignment;

  if p_action<>'review' then
    select r.* into review from private.event_roster_guest_reviews r where r.token=p_review_token::uuid
      and r.event_id=p_event and r.provider_id=p_expected_provider_id and r.class_id=p_class_id and r.entry_id=p_entry_id
      and r.actor_id=p_actor and r.session_id=p_session_id and r.known_provider_id=p_known_provider_id
      and r.intended_action=p_action and r.source_proof=p_source_proof and r.local_key is not distinct from target_key
      and r.expected_decision_id is not distinct from prior.id and r.expires_at>clock_timestamp();
    if not found or (p_action='link' and (target_key is null or prior.action='link' or duplicate_assignment))
      or (p_action='revoke' and prior.action is distinct from 'link')
      or p_checked_at<=clock_timestamp()-interval '2 minutes' then
      raise exception 'The RankedIn source or guest review changed. Review the roster again.' using errcode='40001';
    end if;

    delete from private.event_roster_guest_reviews r where r.token=review.token;
    insert into private.event_roster_guest_decisions(event_id,provider_id,class_id,entry_id,revision,action,known_provider_id,
      known_player_id,guest_player_id,registration_id,source_proof,local_key,provider_checked_at,evidence_kind,evidence_reference,
      actor_id,session_id,review_token,supersedes_decision_id)
    values (p_event,p_expected_provider_id,p_class_id,p_entry_id,coalesce(prior.revision,0)+1,p_action,p_known_provider_id,
      case when p_action='link' then (target#>>'{knownPlayer,playerId}')::bigint else prior.known_player_id end,
      case when p_action='link' then (target#>>'{guestPlayer,playerId}')::bigint else prior.guest_player_id end,
      case when p_action='link' then (target->>'registrationId')::uuid else prior.registration_id end,
      p_source_proof,case when p_action='link' then target_key else prior.local_key end,p_checked_at,p_evidence_kind,reference,
      p_actor,p_session_id,review.token,case when p_action='revoke' then prior.id end) returning * into prior;
  end if;

  if prior.action='link' then
    allowed_action:='revoke';
    if prior.source_proof=p_source_proof and prior.known_provider_id=p_known_provider_id
      and prior.local_key=target_key and not duplicate_assignment then state:='linked';
    else state:='blocked'; reason:='assignment_changed'; end if;
  elsif target_key is null or duplicate_assignment then
    state:='blocked';
    reason:=case when duplicate_assignment then 'player_already_assigned' else target->>'reason' end;
  else
    state:='ready'; allowed_action:='link';
  end if;

  delete from private.event_roster_guest_reviews r where r.event_id=p_event and r.expires_at<=clock_timestamp();
  review:=null;
  if allowed_action is not null then
    insert into private.event_roster_guest_reviews(event_id,provider_id,class_id,entry_id,intended_action,known_provider_id,
      source_proof,local_key,expected_decision_id,actor_id,session_id,expires_at)
    values (p_event,p_expected_provider_id,p_class_id,p_entry_id,allowed_action,p_known_provider_id,p_source_proof,target_key,
      prior.id,p_actor,p_session_id,least(p_checked_at,clock_timestamp())+interval '2 minutes') returning * into review;
  end if;

  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,'classId',p_class_id,'entryId',p_entry_id,
    'state',state,'reason',reason,'allowedAction',allowed_action,'decisionId',case when prior.action='link' then prior.id end,
    'evidenceKind',case when prior.action='link' then prior.evidence_kind end,'reviewToken',review.token,
    'expiresAt',to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'registrationId',target->>'registrationId','divisionName',target->>'divisionName',
    'knownPlayer',target->'knownPlayer','guestPlayer',target->'guestPlayer');
exception when lock_not_available then
  raise exception 'The local roster is being updated. Review this guest again.' using errcode='40001';
end $$;

create function private.admin_event_roster_saved_guest_labels(p_decision private.event_roster_guest_decisions)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'knownName',private.admin_event_roster_guest_label((select p.name from public.players p where p.id=p_decision.known_player_id
      and p.approved is true and p.account_type='player'),'Player #'||p_decision.known_player_id::text),
    'guestName',private.admin_event_roster_guest_label((select p.name from public.players p where p.id=p_decision.guest_player_id
      and p.approved is true and p.account_type='player'),'Player #'||p_decision.guest_player_id::text),
    'divisionName',private.admin_event_roster_guest_label((select min(d.name) from public.tournament_divisions d
      where d.event_id=p_decision.event_id and btrim(d.rankedin_class_id)=p_decision.class_id having count(*)=1),
      'RankedIn class #'||p_decision.class_id))
$$;

create function public.list_admin_event_roster_guest_links(p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare links jsonb;
begin
  if private.admin_event_roster_guest_actor_active(p_actor,p_session_id) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or coalesce(p_expected_provider_id,'') !~ '^[1-9][0-9]{0,18}$'
    or (length(p_expected_provider_id)=19 and p_expected_provider_id collate "C">'9223372036854775807') then
    raise exception 'Provide the exact Calendar and RankedIn tournament.' using errcode='22023';
  end if;
  if private.admin_event_roster_provider(p_event) is distinct from p_expected_provider_id then
    raise exception 'The RankedIn source changed. Review the roster again.' using errcode='40001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('decisionId',d.id,'classId',d.class_id,'entryId',d.entry_id)
    ||private.admin_event_roster_saved_guest_labels(d) order by d.class_id::bigint,d.entry_id::bigint),'[]'::jsonb) into links
  from (
    select distinct on (a.class_id,a.entry_id) a.* from private.event_roster_guest_decisions a where a.event_id=p_event
      and a.provider_id=p_expected_provider_id order by a.class_id,a.entry_id,a.revision desc
  ) latest join private.event_roster_guest_decisions d on d.id=latest.id where d.action='link';
  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,'links',links);
end $$;

-- A saved-link removal revokes only a specific latest decision. The historical
-- source observation is carried into the audit with its original timestamp.
create function public.review_admin_saved_roster_guest(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_decision_id uuid,p_action text default 'review',
  p_review_token text default null,p_evidence_kind text default null,p_evidence_reference text default null
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  decision private.event_roster_guest_decisions;
  review private.event_roster_guest_reviews;
  labels jsonb;
  reference text:=btrim(p_evidence_reference);
begin
  if private.admin_event_roster_guest_actor_active(p_actor,p_session_id) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or p_decision_id is null or p_action is null or p_action not in ('review','revoke')
    or coalesce(p_expected_provider_id,'') !~ '^[1-9][0-9]{0,18}$'
    or (length(p_expected_provider_id)=19 and p_expected_provider_id collate "C">'9223372036854775807') then
    raise exception 'Provide an exact saved guest link.' using errcode='22023';
  end if;
  if p_action='review' then
    if p_review_token is not null or p_evidence_kind is not null or p_evidence_reference is not null then
      raise exception 'Review the saved guest link before submitting a decision.' using errcode='22023';
    end if;
  elsif not private.admin_event_roster_guest_evidence_valid(p_review_token,p_evidence_kind,reference) then
    raise exception 'Provide a review token and a neutral evidence reference.' using errcode='22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  if p_action='revoke' then
    perform 1 from public.calendar c where c.id=p_event for share nowait;
    perform pg_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||p_expected_provider_id,0));
  end if;
  if private.admin_event_roster_guest_actor_active(p_actor,p_session_id) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if private.admin_event_roster_provider(p_event) is distinct from p_expected_provider_id then
    raise exception 'The RankedIn source changed. Review the roster again.' using errcode='40001';
  end if;

  select d.* into decision from private.event_roster_guest_decisions d where d.id=p_decision_id
    and d.event_id=p_event and d.provider_id=p_expected_provider_id and d.action='link'
    and not exists(select from private.event_roster_guest_decisions newer where newer.event_id=d.event_id
      and newer.provider_id=d.provider_id and newer.class_id=d.class_id and newer.entry_id=d.entry_id and newer.revision>d.revision);
  if not found then raise exception 'This saved guest link changed. Review the recorded links again.' using errcode='40001'; end if;

  if p_action='review' then
    delete from private.event_roster_guest_reviews r where r.event_id=p_event and r.expires_at<=clock_timestamp();
    insert into private.event_roster_guest_reviews(event_id,provider_id,class_id,entry_id,intended_action,known_provider_id,
      source_proof,local_key,expected_decision_id,actor_id,session_id,expires_at)
    values (p_event,p_expected_provider_id,decision.class_id,decision.entry_id,'saved_revoke',decision.known_provider_id,
      decision.source_proof,decision.local_key,decision.id,p_actor,p_session_id,clock_timestamp()+interval '2 minutes')
    returning * into review;
  else
    delete from private.event_roster_guest_reviews r where r.token=p_review_token::uuid and r.event_id=p_event
      and r.provider_id=p_expected_provider_id and r.class_id=decision.class_id and r.entry_id=decision.entry_id
      and r.actor_id=p_actor and r.session_id=p_session_id and r.intended_action='saved_revoke'
      and r.expected_decision_id=decision.id and r.expires_at>clock_timestamp() returning * into review;
    if not found then raise exception 'This saved guest link review changed. Review the recorded links again.' using errcode='40001'; end if;

    insert into private.event_roster_guest_decisions(event_id,provider_id,class_id,entry_id,revision,action,known_provider_id,
      known_player_id,guest_player_id,registration_id,source_proof,local_key,provider_checked_at,source_basis,supersedes_decision_id,
      evidence_kind,evidence_reference,actor_id,session_id,review_token)
    values (decision.event_id,decision.provider_id,decision.class_id,decision.entry_id,decision.revision+1,'revoke',
      decision.known_provider_id,decision.known_player_id,decision.guest_player_id,decision.registration_id,decision.source_proof,
      decision.local_key,decision.provider_checked_at,'saved_link',decision.id,p_evidence_kind,reference,p_actor,p_session_id,review.token);
    review:=null;
  end if;

  labels:=private.admin_event_roster_saved_guest_labels(decision);
  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,'classId',decision.class_id,'entryId',decision.entry_id,
    'state',case when p_action='review' then 'linked' else 'blocked' end,
    'reason',case when p_action='revoke' then 'assignment_removed' end,
    'allowedAction',case when p_action='review' then 'revoke' end,
    'decisionId',case when p_action='review' then decision.id end,
    'evidenceKind',case when p_action='review' then decision.evidence_kind end,'reviewToken',review.token,
    'expiresAt',to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'registrationId',decision.registration_id,'divisionName',labels->>'divisionName',
    'knownPlayer',jsonb_build_object('playerId',decision.known_player_id::text,'name',labels->>'knownName'),
    'guestPlayer',jsonb_build_object('playerId',decision.guest_player_id::text,'name',labels->>'guestName'));
exception when lock_not_available then
  raise exception 'The local roster is being updated. Review this guest again.' using errcode='40001';
end $$;

revoke all on function private.admin_event_roster_guest_actor_active(uuid,uuid),private.admin_event_roster_guest_label(text,text),
  private.admin_event_roster_guest_evidence_valid(text,text,text),private.admin_event_roster_guest_target(bigint,text,text),
  private.admin_event_roster_saved_guest_labels(private.event_roster_guest_decisions),
  public.review_admin_event_roster_guest(bigint,uuid,uuid,text,text,text,text,text,timestamptz,text,text,text,text),
  public.list_admin_event_roster_guest_links(bigint,uuid,uuid,text),
  public.review_admin_saved_roster_guest(bigint,uuid,uuid,text,uuid,text,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_event_roster_guest(bigint,uuid,uuid,text,text,text,text,text,timestamptz,text,text,text,text),
  public.list_admin_event_roster_guest_links(bigint,uuid,uuid,text),
  public.review_admin_saved_roster_guest(bigint,uuid,uuid,text,uuid,text,text,text,text)
  to service_role;
notify pgrst,'reload schema';
