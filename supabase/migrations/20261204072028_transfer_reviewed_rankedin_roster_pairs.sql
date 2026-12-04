create table private.competition_roster_transfer_receipts (
  transfer_token text primary key check (transfer_token ~ '^[a-f0-9]{64}$'),
  event_id bigint not null check (event_id>0),
  provider_id text not null,
  actor_id uuid not null,
  session_id uuid not null,
  export_digest text check (export_digest ~ '^[a-f0-9]{64}$'),
  remaining integer not null check (remaining>=0),
  pairs jsonb not null check (jsonb_typeof(pairs)='array' and jsonb_array_length(pairs) between 1 and 4000),
  transferred_at timestamptz not null default clock_timestamp()
);
create index competition_roster_transfer_receipts_event on private.competition_roster_transfer_receipts(event_id,provider_id);
alter table private.competition_roster_transfer_receipts enable row level security;
revoke all on private.competition_roster_transfer_receipts from public,anon,authenticated,service_role;

-- Order-independent identity coverage for a trusted fresh source snapshot.
create function private.competition_roster_transfer_snapshot(p_roster jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare
  c jsonb;
  e jsonb;
  members text[];
  member text;
  all_members text[]:='{}';
  pairs integer:=0;
  snapshot jsonb;
begin
  if jsonb_typeof(p_roster) is distinct from 'object' or octet_length(p_roster::text)>1048576
    or p_roster-array['classes','totalPeople']<>'{}'::jsonb
    or jsonb_typeof(p_roster->'totalPeople') is distinct from 'number'
    or coalesce(p_roster->>'totalPeople','') !~ '^[1-9][0-9]{0,3}$'
    or jsonb_typeof(p_roster->'classes') is distinct from 'array' then
    raise exception 'Provide a complete RankedIn roster snapshot.' using errcode='22023';
  end if;
  if jsonb_array_length(p_roster->'classes') not between 1 and 24
    or exists(select from jsonb_array_elements(p_roster->'classes') item group by item->>'classId' having count(*)>1) then
    raise exception 'Provide unique RankedIn classes.' using errcode='22023';
  end if;

  for c in select value from jsonb_array_elements(p_roster->'classes') loop
    if jsonb_typeof(c->'classId') is distinct from 'string' or coalesce(c->>'classId','') !~ '^[1-9][0-9]{0,18}$'
      or (length(c->>'classId')=19 and (c->>'classId') collate "C">'9223372036854775807')
      or c-array['classId','totalEntries','entries']<>'{}'::jsonb
      or jsonb_typeof(c->'totalEntries') is distinct from 'number' or coalesce(c->>'totalEntries','') !~ '^(0|[1-9][0-9]{0,3})$'
      or jsonb_typeof(c->'entries') is distinct from 'array' then
      raise exception 'Invalid RankedIn class in the roster.' using errcode='22023';
    end if;
    pairs:=pairs+jsonb_array_length(c->'entries');
    if pairs>4000 or jsonb_array_length(c->'entries')<>(c->>'totalEntries')::integer
      or exists(select from jsonb_array_elements(c->'entries') item group by item->>'entryId' having count(*)>1) then
      raise exception 'Provide complete, unique RankedIn entries.' using errcode='22023';
    end if;
    members:='{}';
    for e in select value from jsonb_array_elements(c->'entries') loop
      if jsonb_typeof(e->'entryId') is distinct from 'string' or coalesce(e->>'entryId','') !~ '^[1-9][0-9]{0,18}$'
        or (length(e->>'entryId')=19 and (e->>'entryId') collate "C">'9223372036854775807')
        or e-array['entryId','players','guestProof','guestIdentity']<>'{}'::jsonb
        or not(e ?& array['guestProof','guestIdentity']) or jsonb_typeof(e->'players') is distinct from 'array' then
        raise exception 'Invalid RankedIn pair in the roster.' using errcode='22023';
      end if;
      if jsonb_array_length(e->'players')<>2 or e#>>'{players,0}' is not distinct from e#>>'{players,1}'
        or exists(select from jsonb_array_elements(e->'players') player where jsonb_typeof(player)<>'null'
          and (jsonb_typeof(player)<>'string' or player#>>'{}' !~ '^R[0-9]{9}$' or player#>>'{}'='R000000000'))
        or (case when e->'players' @> '[null]'::jsonb then
          jsonb_typeof(e->'guestProof') is distinct from 'string' or coalesce(e->>'guestProof','') !~ '^[a-f0-9]{64}$'
            or jsonb_typeof(e->'guestIdentity') is distinct from 'string' or coalesce(e->>'guestIdentity','') !~ '^[a-f0-9]{64}$'
        else e->>'guestProof' is not null or e->>'guestIdentity' is not null end) then
        raise exception 'Provide two exact RankedIn player slots for each entry.' using errcode='22023';
      end if;
      for member in select coalesce(player,'guest:'||(e->>'guestIdentity')) from jsonb_array_elements_text(e->'players') player loop
        if member=any(members) then raise exception 'A player appears more than once in a RankedIn class.' using errcode='22023'; end if;
        members:=array_append(members,member);
      end loop;
    end loop;
    all_members:=all_members||members;
  end loop;
  if pairs=0 or (select count(distinct player) from unnest(all_members) player)<>(p_roster->>'totalPeople')::integer then
    raise exception 'The RankedIn roster does not account for every player.' using errcode='22023';
  end if;
  select jsonb_build_object('totalPeople',p_roster->'totalPeople','classes',jsonb_agg(
    class.value||jsonb_build_object('entries',coalesce((select jsonb_agg(entry.value order by (entry.value->>'entryId')::bigint)
      from jsonb_array_elements(class.value->'entries') entry),'[]'::jsonb)) order by (class.value->>'classId')::bigint))
    into snapshot from jsonb_array_elements(p_roster->'classes') class;
  return snapshot;
end $$;

create function private.competition_roster_transfer_session(p_event bigint,p_actor uuid,p_session uuid,p_provider text,p_export_digest text)
returns void language plpgsql stable set search_path='' as $$
begin
  if private.admin_event_roster_guest_actor_active(p_actor,p_session) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or coalesce(p_provider,'') !~ '^[1-9][0-9]{0,18}$'
    or (length(p_provider)=19 and p_provider collate "C">'9223372036854775807')
    or (p_export_digest is not null and p_export_digest !~ '^[a-f0-9]{64}$') then
    raise exception 'Choose the exact event and RankedIn roster.' using errcode='22023';
  end if;
end $$;

-- A payer can have a receipt for a different division. Only use an event-wide
-- payer association when its payment provides no more precise division scope.
create function private.competition_roster_transfer_has_payment(p_event bigint,p_division uuid,p_name text,p_ids bigint[],p_emails text[])
returns boolean language sql stable set search_path='' as $$
  with legacy as materialized (
    select p.id,p.is_paid from public.tournament_participants p
    where p.event_id=p_event and not coalesce(p.is_test,false)
      and lower(btrim(p.class_name))=lower(btrim(p_name))
      and (p.profile_id=any(p_ids) or lower(btrim(p.email))=any(p_emails))
  )
  select exists(select from legacy where is_paid is true)
    or exists(
      select from public.payments p
      where p.event_id=p_event and p.payment_type='event_entry_fee' and not coalesce(p.is_test,false)
        and p.status in ('pending','processing','success','refunded','partially_refunded','refund_pending')
        and (
          p.metadata->>'participant_id' in (select id::text from legacy)
          or exists(select from private.host_division_move_checkout_contacts(p_event,p.metadata) c
            where c.event_key=p_event::text and c.email=any(p_emails) and (
              c.division_key=p_division::text or (c.division_key is null and (c.division_name is null or c.division_name=lower(btrim(p_name))))))
          or (
            (p.player_id=any(p_ids) or lower(btrim(p.metadata->>'registrant_email'))=any(p_emails))
            and coalesce(nullif(p.metadata->>'target_division_id',''),nullif(p.metadata->>'division_id',''),p_division::text)=p_division::text
            and nullif(p.metadata->>'participant_id','') is null
            and not exists(select from private.host_division_move_checkout_contacts(p_event,p.metadata) c
              where c.event_key=p_event::text and (c.division_key is not null or c.division_name is not null))
          )
        )
    )
$$;

create function private.competition_roster_transfer_plan(
  p_event bigint,p_actor uuid,p_session uuid,p_provider text,p_checked_at timestamptz,p_roster jsonb,p_export_digest text
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  event_review jsonb;
  snapshot jsonb;
  comparison jsonb;
  source_classes jsonb;
  plan jsonb;
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session,p_provider,p_export_digest);
  event_review:=private.event_competition_handover_review(p_event,p_actor);
  if p_checked_at is null or p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds'
    or event_review->>'state' is distinct from 'ready' or event_review->>'providerId' is distinct from p_provider
    or exists(select from public.calendar c where c.id=p_event and lower(c.event_status)='withdrawn') then
    raise exception 'The event or RankedIn roster changed. Review the transfer again.' using errcode='40001';
  end if;
  snapshot:=private.competition_roster_transfer_snapshot(p_roster);
  select jsonb_agg(jsonb_build_object('classId',c->>'classId','name',c->>'classId','teams',coalesce((
      select jsonb_agg(jsonb_build_object('entryId',e->>'entryId','players',jsonb_build_array(
        jsonb_build_object('providerId',e#>>'{players,0}'),jsonb_build_object('providerId',e#>>'{players,1}')))
        order by (e->>'entryId')::bigint) from jsonb_array_elements(c->'entries') e
    ),'[]'::jsonb)) order by (c->>'classId')::bigint)
  into source_classes from jsonb_array_elements(snapshot->'classes') c;
  comparison:=public.review_admin_event_roster_reconciliation(p_event,p_actor,p_session,p_provider,p_checked_at,source_classes);

  with reviewed as materialized (
    select c->>'classId' class_id,t->>'entryId' entry_id,(c->>'divisionId')::uuid division_id,t->>'status' native_status,
      (t#>>'{players,0,playerId}')::bigint player_a,(t#>>'{players,1,playerId}')::bigint player_b
    from jsonb_array_elements(comparison->'classes') c cross join lateral jsonb_array_elements(c->'teams') t
  ), entries as materialized (
    select r.*,e->>'guestProof' guest_proof,e->>'guestIdentity' guest_identity,
      e#>>'{players,0}' provider_a,e#>>'{players,1}' provider_b
    from jsonb_array_elements(snapshot->'classes') c cross join lateral jsonb_array_elements(c->'entries') e
    join reviewed r on r.class_id=c->>'classId' and r.entry_id=e->>'entryId'
  ), guest_decisions as materialized (
    select e.class_id,e.entry_id,e.provider_a,decision.*
    from entries e cross join lateral (
      select saved.id,saved.known_player_id,saved.guest_player_id,saved.local_key,saved.revision,saved.action,saved.source_proof,saved.known_provider_id
      from private.event_roster_guest_decisions saved
      where saved.event_id=p_event and saved.provider_id=p_provider and saved.class_id=e.class_id and saved.entry_id=e.entry_id
      order by saved.revision desc limit 1
    ) decision
    where e.division_id is not null and e.guest_proof is not null and decision.action='link'
      and decision.source_proof=e.guest_proof and decision.known_provider_id=coalesce(e.provider_a,e.provider_b)
  ), guest_bindings as materialized (
    select d.*,private.admin_event_roster_guest_target(p_event,d.class_id,d.known_provider_id) target from guest_decisions d
  ), resolved as materialized (
    select e.class_id,e.entry_id,e.division_id,e.guest_proof,e.guest_identity,e.provider_a,e.provider_b,
      g.id guest_link,g.local_key,g.revision guest_revision,
      coalesce(e.player_a,case when e.provider_a is null then g.guest_player_id end) player_a,
      coalesce(e.player_b,case when e.provider_b is null then g.guest_player_id end) player_b,
      case when e.guest_proof is not null then case when g.id is not null then 'existing' else 'blocked' end
        when e.native_status='matched' then 'existing'
        when e.native_status in ('missing_native_pair','conflicting_native_pair') then 'candidate'
        else 'blocked' end status
    from entries e left join guest_bindings g using(class_id,entry_id)
    where g.id is null or g.target->>'localKey'=g.local_key
      and g.target#>>'{knownPlayer,playerId}'=g.known_player_id::text and g.target#>>'{guestPlayer,playerId}'=g.guest_player_id::text
  ), identities as materialized (
    select r.class_id,r.entry_id,v.player_id,v.provider_key
    from resolved r cross join lateral (values
      (r.player_a,coalesce(r.provider_a,'guest:'||r.guest_identity)),(r.player_b,coalesce(r.provider_b,'guest:'||r.guest_identity))
    ) v(player_id,provider_key)
    where r.status<>'blocked' and v.player_id is not null
  ), conflicts as (
    select class_id,entry_id from identities i
    where exists(select from identities j where j.class_id=i.class_id and j.entry_id<>i.entry_id and j.player_id=i.player_id)
      or exists(select from identities j where j.provider_key=i.provider_key and j.player_id<>i.player_id)
  ), candidates as materialized (
    select e.*,d.name division_name,d.entry_limit,d.id chosen_division,
      private.admin_event_roster_guest_label(a.name,null) name_a,private.admin_event_roster_guest_label(b.name,null) name_b,
      lower(btrim(a.email)) email_a,lower(btrim(b.email)) email_b,
      case when r.entry_id is null or exists(select from conflicts duplicate where duplicate.class_id=e.class_id and duplicate.entry_id=e.entry_id)
        then 'blocked' else r.status end status,
      r.player_a resolved_a,r.player_b resolved_b,r.guest_link,r.local_key,r.guest_revision
    from entries e left join resolved r using(class_id,entry_id)
    left join public.tournament_divisions d on d.id=e.division_id and d.event_id=p_event
    left join public.players a on a.id=r.player_a
    left join public.players b on b.id=r.player_b
  ), available as materialized (
    select c.*,case when c.status<>'candidate' then c.status
      when c.name_a is null or c.name_b is null or c.email_a is null or c.email_b is null or c.email_a=c.email_b
        or private.canonical_entry_contact(c.email_a,p_event) is distinct from c.email_a
        or private.canonical_entry_contact(c.email_b,p_event) is distinct from c.email_b
        or coalesce(btrim(c.division_name),'')='' then 'blocked'
      when exists(select from public.draws d where d.event_id=p_event and d.division_id=c.chosen_division
          and d.status in ('published','in_progress','completed'))
        or exists(select from public.tournament_schedules s where s.event_id=p_event
          and (s.status='published' or s.published_revision is not null))
        or exists(select from public.tournament_finalisations f where f.event_id=p_event and f.division_id=c.chosen_division)
        then 'blocked'
      when exists(select from public.event_registrations native_entry
        where native_entry.event_id=p_event and (native_entry.division_id=c.chosen_division
          or lower(btrim(native_entry.division))=lower(btrim(c.division_name)))
          and (lower(btrim(native_entry.email)) in(c.email_a,c.email_b)
            or (native_entry.status is distinct from 'withdrawn' and lower(btrim(native_entry.partner_email)) in(c.email_a,c.email_b))))
        or exists(select from private.event_checkout_holds h
          where h.event_id=p_event and h.state='active' and h.expires_at>clock_timestamp()
            and (h.division_id=c.chosen_division or (h.division_id is null and lower(btrim(h.division))=lower(btrim(c.division_name))))
            and (private.canonical_entry_contact(h.email,p_event) in(c.email_a,c.email_b)
              or private.canonical_entry_contact(h.payload->>'partner_email',p_event) in(c.email_a,c.email_b)))
        or private.competition_roster_transfer_has_payment(p_event,c.chosen_division,c.division_name,
          array[c.resolved_a,c.resolved_b],array[c.email_a,c.email_b])
        or exists(select from private.competition_roster_transfer_receipts saved
          cross join lateral jsonb_array_elements(saved.pairs) pair
          where saved.event_id=p_event and saved.provider_id=p_provider
            and pair->>'classId'=c.class_id and pair->>'entryId'=c.entry_id) then 'blocked'
      else 'eligible' end decision
    from candidates c
  ), reserve_counts as materialized (
    select a.chosen_division,count(*) wanted,private.count_registration_places((
      select coalesce(jsonb_agg(place),'[]'::jsonb) from (
        select to_jsonb(r) place from public.event_registrations r
        where r.event_id=p_event and r.status is distinct from 'withdrawn'
          and (r.division_id=a.chosen_division or (r.division_id is null and lower(btrim(r.division))=lower(btrim(a.division_name))))
        union all
        select h.payload||jsonb_build_object('id',h.id,'status','checkout_hold','payment_status','pending',
          'email',private.canonical_entry_contact(h.email,p_event),
          'partner_email',private.canonical_entry_contact(h.payload->>'partner_email',p_event))
        from private.event_checkout_holds h where h.event_id=p_event and h.state='active'
          and h.expires_at>clock_timestamp()
          and (h.division_id=a.chosen_division
            or (h.division_id is null and lower(btrim(h.division))=lower(btrim(a.division_name))))
      ) seats
    )) occupied
    from available a where a.decision='eligible' and a.entry_limit>0 group by a.chosen_division,a.division_name
  ), final as (
    select a.*,reserves.occupied,case when reserves.wanted+reserves.occupied>a.entry_limit then 'blocked' else a.decision end outcome
    from available a left join reserve_counts reserves on reserves.chosen_division=a.chosen_division
  )
  select jsonb_build_object(
    'eventId',p_event::text,'providerId',p_provider,
    'transferToken',encode(sha256(convert_to(jsonb_build_array('rankedin-roster-transfer-v1',p_session,
      event_review->>'reviewToken',p_export_digest,snapshot,jsonb_agg(jsonb_build_array(
        f.class_id,f.entry_id,f.chosen_division,f.division_name,f.entry_limit,f.occupied,f.resolved_a,f.resolved_b,
        f.email_a,f.email_b,f.name_a,f.name_b,f.guest_link,f.local_key,f.guest_revision,f.outcome
      ) order by f.class_id::bigint,f.entry_id::bigint))::text,'UTF8')),'hex'),
    'existing',count(*) filter(where outcome='existing'),'blocked',count(*) filter(where outcome='blocked'),
    'entries',coalesce(jsonb_agg(jsonb_build_object('classId',f.class_id,'entryId',f.entry_id,'divisionName',f.division_name,
      'players',jsonb_build_array(f.name_a,f.name_b)) order by f.class_id::bigint,f.entry_id::bigint)
      filter(where outcome='eligible'),'[]'::jsonb),
    'registrations',coalesce(jsonb_agg(jsonb_build_object('classId',f.class_id,'entryId',f.entry_id,
      'divisionId',f.chosen_division,'divisionName',f.division_name,'firstName',f.name_a,'secondName',f.name_b,
      'firstEmail',f.email_a,'secondEmail',f.email_b) order by f.class_id::bigint,f.entry_id::bigint)
      filter(where outcome='eligible'),'[]'::jsonb)
  ) into plan from final f;
  return plan;
end $$;

create function public.review_admin_competition_roster_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_roster jsonb,p_export_digest text
) returns jsonb language sql stable security definer set search_path='' as $$
  select private.competition_roster_transfer_plan(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster,p_export_digest)
    -'registrations'
$$;

create function public.read_admin_competition_roster_transfer_receipt(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_transfer_token text,p_export_digest text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare receipt jsonb;
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,p_export_digest);
  if coalesce(p_transfer_token,'') !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the exact roster transfer before confirming it.' using errcode='22023';
  end if;
  select jsonb_build_object('eventId',r.event_id::text,'providerId',r.provider_id,
    'transferred',jsonb_array_length(r.pairs),'remaining',r.remaining) into receipt
  from private.competition_roster_transfer_receipts r
  where r.transfer_token=p_transfer_token and r.event_id=p_event and r.provider_id=p_expected_provider_id
    and r.actor_id=p_actor and r.session_id=p_session_id and r.export_digest is not distinct from p_export_digest;
  return receipt;
end $$;

create function public.apply_admin_competition_roster_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_roster jsonb,
  p_export_digest text,p_transfer_token text
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  receipt jsonb;
  plan jsonb;
  plan_pair jsonb;
  added jsonb:='[]';
  first_id uuid;
  second_id uuid;
  target_division_id uuid;
  actor_email text;
begin
  receipt:=public.read_admin_competition_roster_transfer_receipt(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_transfer_token,p_export_digest);
  if receipt is not null then return receipt; end if;
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  receipt:=public.read_admin_competition_roster_transfer_receipt(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_transfer_token,p_export_digest);
  if receipt is not null then return receipt; end if;

  -- Use the handover's lock order before checking the saved event and source.
  lock table public.rankedin_cache,public.rankedin_results_cache,private.rankedin_history_records in share mode nowait;
  perform 1 from public.calendar c where c.id=p_event for update nowait;
  perform pg_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||p_expected_provider_id,0));
  lock table public.tournament_divisions,public.players,public.draws,public.tournament_schedules,public.tournament_finalisations,
    private.event_checkout_holds,public.payments,public.tournament_participants in share mode nowait;
  lock table public.event_registrations in share row exclusive mode nowait;
  plan:=private.competition_roster_transfer_plan(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster,p_export_digest);
  if plan->>'transferToken' is distinct from p_transfer_token or jsonb_array_length(plan->'registrations')=0 then
    raise exception 'The available pairs changed. Review the roster transfer again.' using errcode='40001';
  end if;
  select lower(btrim(u.email)) into strict actor_email from auth.users u where u.id=p_actor;
  for plan_pair in select value from jsonb_array_elements(plan->'registrations') loop
    first_id:=gen_random_uuid();
    second_id:=gen_random_uuid();
    target_division_id:=(plan_pair->>'divisionId')::uuid;
    perform private.begin_rankedin_transfer_registrations(p_event,target_division_id,first_id,second_id);
    insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,
      payment_status,partner_payment_status,payment_method,status,registered_by,is_test)
    values
      (first_id,p_event,target_division_id,plan_pair->>'divisionName',plan_pair->>'firstName',plan_pair->>'firstEmail',plan_pair->>'secondName',plan_pair->>'secondEmail',
        'pending','pending',null,'registered',actor_email,false),
      (second_id,p_event,target_division_id,plan_pair->>'divisionName',plan_pair->>'secondName',plan_pair->>'secondEmail',plan_pair->>'firstName',plan_pair->>'firstEmail',
        'pending','pending',null,'registered',actor_email,false);
    perform private.end_rankedin_transfer_registrations(first_id);
    added:=added||jsonb_build_array(jsonb_build_object('classId',plan_pair->>'classId','entryId',plan_pair->>'entryId',
      'divisionId',target_division_id,'registrations',jsonb_build_array(first_id,second_id)));
  end loop;
  update public.tournament_confirmations c
  set players_confirmed_at=null,players_fingerprint=null,seeds_confirmed_at=null,revision=c.revision+1,updated_by=p_actor
  where c.event_id=p_event and c.division_id in(select (pair->>'divisionId')::uuid from jsonb_array_elements(added) pair);
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,p_export_digest);
  insert into private.competition_roster_transfer_receipts(transfer_token,event_id,provider_id,actor_id,session_id,export_digest,remaining,pairs)
  values(p_transfer_token,p_event,p_expected_provider_id,p_actor,p_session_id,p_export_digest,(plan->>'blocked')::integer,added);
  insert into public.tournament_audit(event_id,action,details,actor)
  values(p_event,'registration.rankedin_transfer',jsonb_build_object('pairs',jsonb_array_length(added),
    'providerId',p_expected_provider_id,'remaining',(plan->>'blocked')::integer),p_actor);
  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,
    'transferred',jsonb_array_length(added),'remaining',(plan->>'blocked')::integer);
exception when lock_not_available or unique_violation then
  raise exception 'The event entries changed or are being updated. Review the transfer again.' using errcode='40001';
end $$;

revoke all on function private.competition_roster_transfer_snapshot(jsonb),
  private.competition_roster_transfer_session(bigint,uuid,uuid,text,text),
  private.competition_roster_transfer_has_payment(bigint,uuid,text,bigint[],text[]),
  private.competition_roster_transfer_plan(bigint,uuid,uuid,text,timestamptz,jsonb,text),
  public.review_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text),
  public.read_admin_competition_roster_transfer_receipt(bigint,uuid,uuid,text,text,text),
  public.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text),
  public.read_admin_competition_roster_transfer_receipt(bigint,uuid,uuid,text,text,text),
  public.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text) to service_role;
notify pgrst,'reload schema';
