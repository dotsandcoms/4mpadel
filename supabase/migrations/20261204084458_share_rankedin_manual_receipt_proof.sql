-- Require the current exact source and the uniquely mapped division before
-- treating a title as evidence for an imported entry or its receipt.
create function private.competition_rankedin_receipt_division_scope(
  p_event bigint,p_provider text,p_division uuid,p_class_name text
) returns text language sql stable set search_path='' as $$
  select lower(btrim(d.name))
  from public.tournament_divisions d
  join public.calendar c on c.id=d.event_id and c.is_manual is not true
  left join lateral private.competition_rankedin_division_alias(p_event,d.id,p_provider) alias on true
  where d.id=p_division and d.event_id=p_event
    and d.is_active is distinct from false and d.cancelled_at is null
    and nullif(btrim(d.name),'') is not null
    and private.admin_event_roster_provider(p_event)=p_provider
    and btrim(d.rankedin_class_id) ~ '^[1-9][0-9]{0,18}$'
    and not exists(select from public.tournament_divisions duplicate
      where duplicate.event_id=p_event and duplicate.id<>d.id
        and (btrim(duplicate.rankedin_class_id)=btrim(d.rankedin_class_id)
          or lower(btrim(duplicate.name))=lower(btrim(p_class_name))))
    and (alias.label=lower(btrim(p_class_name)) and alias.unambiguous
      or alias.label is null and lower(btrim(d.name))=lower(btrim(p_class_name)))
$$;

-- This proof carries one whole, previously issued single-participant manual
-- receipt. Both callers retain responsibility for actor, source pair, timings,
-- capacity and locks. A null registration denotes a not-yet-staged player.
create function private.competition_rankedin_manual_receipt_candidate(
  p_event bigint,p_provider text,p_division uuid,p_class_name text,p_participant_id text,
  p_player_id bigint,p_email text,p_registration_id uuid default null
) returns jsonb language sql stable set search_path='' as $$
  with scope as materialized (
    select lower(btrim(p_class_name)) class_name,
      private.competition_rankedin_receipt_division_scope(p_event,p_provider,p_division,p_class_name) division_name,
      lower(btrim(p_email)) email
  ), candidates as (
    select p.id receipt_id,legacy.id participant_id,p.reference,p.amount,p.currency,
      to_jsonb(p) payment,to_jsonb(legacy) participant
    from scope s
    join public.players owner on owner.id=p_player_id and owner.approved is true and owner.account_type='player'
      and lower(btrim(owner.email))=s.email
    join public.tournament_participants legacy on legacy.event_id=p_event and legacy.is_paid is true
      and not coalesce(legacy.is_test,false)
      and btrim(legacy.rankedin_participant_id)=p_participant_id and legacy.profile_id=owner.id
      and lower(btrim(legacy.class_name))=s.class_name
      and coalesce(nullif(lower(btrim(legacy.email)),''),s.email)=s.email
    join public.payments p on p.event_id=p_event and p.metadata->>'participant_id'=legacy.id::text
      and p.payment_type='event_entry_fee' and p.payment_method='manual' and p.status='success' and p.currency='ZAR'
      and p.amount>0 and p.amount<90071992547409::numeric and round(p.amount,2)=p.amount and not coalesce(p.is_test,false)
      and (p.player_id is null or p.player_id=owner.id)
    where s.division_name is not null
      and p_participant_id ~ '^[1-9][0-9]{0,18}$'
      and (length(p_participant_id)<19 or p_participant_id collate "C"<='9223372036854775807')
      and s.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and private.canonical_entry_contact(s.email,p_event)=s.email
      and (p_registration_id is null or exists(select from public.event_registrations r
        where r.id=p_registration_id and r.event_id=p_event and r.division_id=p_division
          and lower(btrim(r.email))=s.email and r.status='registered'
          and r.payment_status='paid' and r.payment_method in ('manual','cash','eft')
          and not coalesce(r.is_test,false) and r.withdrawn_at is null and r.refunded_at is null
          and coalesce(r.refund_amount,0)=0))
      and p.reference ~* '^MANUAL-RANKEDIN-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      and jsonb_typeof(p.metadata)='object' and p.metadata->>'source'='admin_rankedin_payment'
      and p.metadata->>'recorded_by' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      and p.metadata-array['source','participant_id','registration_id','note','recorded_by']='{}'::jsonb
      and coalesce(p.metadata->>'note','') !~* '\mT[0-9]{10,}\M'
      and jsonb_typeof(legacy.metadata)='object' and legacy.metadata->>'payment_method'='manual'
      and legacy.metadata->>'manual_payment_id'=p.id::text
      and coalesce(lower(legacy.metadata->>'status'),'') not in ('withdrawn','cancelled','canceled')
      and legacy.metadata->>'withdrawn_at' is null and legacy.metadata->>'cancelled_at' is null
      and coalesce(legacy.metadata->>'withdrawn','false')='false'
      and coalesce(legacy.metadata->>'cancelled','false')='false'
      and coalesce(legacy.metadata->>'manual_unpaid','false')='false'
      and (p.metadata->>'registration_id' is null or p.metadata->>'registration_id'=p_registration_id::text)
      and (legacy.metadata->>'registration_id' is null or legacy.metadata->>'registration_id'=p_registration_id::text)
      and (p.metadata->>'registration_id' is null or legacy.metadata->>'registration_id' is null)
      and not exists(select from public.tournament_participants duplicate
        where duplicate.id<>legacy.id and duplicate.event_id=p_event and not coalesce(duplicate.is_test,false)
          and (duplicate.metadata->>'registration_id'=p_registration_id::text
            or duplicate.metadata->>'manual_payment_id'=p.id::text
            or (btrim(duplicate.rankedin_participant_id)=p_participant_id
              and lower(btrim(duplicate.class_name))=s.class_name)))
      and not exists(select from private.event_checkout_holds h
        where h.event_id=p_event and h.state='active' and h.expires_at>clock_timestamp()
          and (h.division_id=p_division or (h.division_id is null and lower(btrim(h.division)) in (s.division_name,s.class_name)))
          and (private.canonical_entry_contact(h.email,p_event)=s.email
            or private.canonical_entry_contact(h.payload->>'partner_email',p_event)=s.email))
      and not exists(select from public.payment_refunds refund
        where refund.payment_id=p.id or refund.event_registration_id=p_registration_id or refund.paystack_reference=p.reference)
      and not exists(select from private.event_checkout_security_quotes quote where quote.payment_id=p.id)
      and not exists(select from private.verified_payment_entry_transfers transfer
        where transfer.payment_id=p.id or transfer.registration_id=p_registration_id)
      and not exists(
        select from public.payments other where other.id<>p.id and (
          other.reference=p.reference or (other.event_id=p_event and other.payment_type='event_entry_fee'
            and not coalesce(other.is_test,false) and coalesce(other.status,'') not in ('failed','cancelled','canceled','abandoned')
            and (
              other.metadata->>'participant_id'=legacy.id::text
              or other.metadata->>'registration_id'=p_registration_id::text
              or exists(select from private.host_division_move_checkout_contacts(p_event,other.metadata) contact
                where contact.event_key=p_event::text and contact.email=s.email
                  and (contact.division_key=p_division::text or (contact.division_key is null
                    and (contact.division_name is null or contact.division_name in (s.class_name,s.division_name)))))
              or ((other.player_id=owner.id or lower(btrim(other.metadata->>'registrant_email'))=s.email)
                and other.metadata->>'participant_id' is null
                and other.metadata->>'registration_id' is null
                and coalesce(nullif(other.metadata->>'target_division_id',''),nullif(other.metadata->>'division_id',''),p_division::text)=p_division::text
                and not exists(select from private.host_division_move_checkout_contacts(p_event,other.metadata) scoped
                  where scoped.event_key=p_event::text and (scoped.division_key is not null or scoped.division_name is not null)))
            )
          )
        ))
  ), checked as (
    select *,count(*) over () matches from candidates
  )
  select jsonb_build_object('receiptId',receipt_id,'participantId',participant_id,'receiptReference',reference,
    'amount',amount,'currency',currency,'payment',payment,'participant',participant)
  from checked where matches=1
$$;

-- Reuse the same exact provider member snapshot in both receipt workflows.
create function private.competition_rankedin_receipt_member_snapshot(p_snapshot jsonb,p_members jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  member jsonb;
  person jsonb;
  evidence jsonb;
begin
  if jsonb_typeof(p_members) is distinct from 'array' or octet_length(p_members::text)>1048576 then
    raise exception 'Use the verified RankedIn pair members.' using errcode='22023';
  end if;
  if jsonb_array_length(p_members)>2000 then
    raise exception 'Use the verified RankedIn pair members.' using errcode='22023';
  end if;
  for member in select value from jsonb_array_elements(p_members) loop
    if jsonb_typeof(member) is distinct from 'object'
      or member-array['classId','entryId','className','players']<>'{}'::jsonb
      or jsonb_typeof(member->'classId') is distinct from 'string'
      or jsonb_typeof(member->'entryId') is distinct from 'string'
      or jsonb_typeof(member->'className') is distinct from 'string'
      or char_length(member->>'className') not between 1 and 200
      or member->>'className' is distinct from btrim(member->>'className')
      or member->>'className' ~ '[[:cntrl:]]'
      or jsonb_typeof(member->'players') is distinct from 'array' then
      raise exception 'Use the verified RankedIn pair members.' using errcode='22023';
    end if;
    if jsonb_array_length(member->'players')<>2
      or member#>>'{players,0,participantId}' is not distinct from member#>>'{players,1,participantId}' then
      raise exception 'Provide two distinct members of the verified pair.' using errcode='22023';
    end if;
    for person in select value from jsonb_array_elements(member->'players') loop
      if jsonb_typeof(person) is distinct from 'object'
        or person-array['providerPlayerId','participantId']<>'{}'::jsonb
        or jsonb_typeof(person->'providerPlayerId') is distinct from 'string'
        or jsonb_typeof(person->'participantId') is distinct from 'string'
        or coalesce(person->>'participantId','') !~ '^[1-9][0-9]{0,18}$'
        or (length(person->>'participantId')=19 and (person->>'participantId') collate "C">'9223372036854775807') then
        raise exception 'Use the exact RankedIn pair identities.' using errcode='22023';
      end if;
    end loop;
  end loop;

  select coalesce(jsonb_agg(value order by value->>'classId',value->>'entryId'),'[]'::jsonb) into evidence
  from jsonb_array_elements(p_members);
  if exists(select from jsonb_array_elements(evidence) m group by m->>'classId',m->>'entryId' having count(*)>1)
    or exists(select from jsonb_array_elements(evidence) m group by m->>'classId' having count(distinct m->>'className')>1)
    or exists(
      select from jsonb_array_elements(evidence) m where not exists(
        select from jsonb_array_elements(p_snapshot->'classes') c
        cross join lateral jsonb_array_elements(c->'entries') e
        where c->>'classId'=m->>'classId' and e->>'entryId'=m->>'entryId' and e->>'guestProof' is null
          and e#>>'{players,0}'=m#>>'{players,0,providerPlayerId}'
          and e#>>'{players,1}'=m#>>'{players,1,providerPlayerId}'))
    or exists(
      select from jsonb_array_elements(evidence) m cross join lateral jsonb_array_elements(m->'players') player
      group by player->>'participantId' having count(distinct player->>'providerPlayerId')>1)
    or exists(
      select from jsonb_array_elements(evidence) m cross join lateral jsonb_array_elements(m->'players') player
      group by player->>'providerPlayerId' having count(distinct player->>'participantId')>1) then
    raise exception 'The member evidence does not match the verified RankedIn roster.' using errcode='22023';
  end if;

  return evidence;
end $$;

create or replace function private.competition_rankedin_receipt_link_plan(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,
  p_checked_at timestamptz,p_roster jsonb,p_members jsonb,p_registration_closed_at timestamptz
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  event_review jsonb;
  snapshot jsonb;
  evidence jsonb;
  result jsonb;
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,null);
  perform private.require_competition_transfer_registration_source(p_event,true);
  perform private.require_external_competition_handover_closure(p_checked_at,p_registration_closed_at);
  event_review:=private.event_competition_handover_review(p_event,p_actor);
  if event_review->>'state' is distinct from 'ready'
    or event_review->>'providerId' is distinct from p_expected_provider_id
    or exists(select from public.calendar where id=p_event and lower(event_status)='withdrawn') then
    raise exception 'The event or its RankedIn source changed. Review the receipts again.' using errcode='40001';
  end if;
  snapshot:=private.competition_roster_transfer_snapshot(p_roster);
  evidence:=private.competition_rankedin_receipt_member_snapshot(snapshot,p_members);

  with source_pairs as materialized (
    select c->>'classId' class_id,e->>'entryId' entry_id,e->'players' players
    from jsonb_array_elements(snapshot->'classes') c cross join lateral jsonb_array_elements(c->'entries') e
  ), verified_members as materialized (
    select m->>'classId' class_id,m->>'entryId' entry_id,lower(btrim(m->>'className')) class_name,
      slot.player->>'providerPlayerId' owner_provider_id,slot.player->>'participantId' participant_id,
      m->'players'->(2-slot.ordinality::integer)->>'providerPlayerId' partner_provider_id
    from jsonb_array_elements(evidence) m
    cross join lateral jsonb_array_elements(m->'players') with ordinality slot(player,ordinality)
  ), approved as materialized (
    select p.id,p.name,upper(btrim(p.rankedin_id)) provider_player_id,lower(btrim(p.email)) email,
      count(*) over(partition by upper(btrim(p.rankedin_id))) provider_count,
      count(*) over(partition by lower(btrim(p.email))) email_count
    from public.players p where p.approved is true and p.account_type='player'
  ), divisions as materialized (
    select d.*,count(*) over(partition by btrim(d.rankedin_class_id)) class_links
    from public.tournament_divisions d where d.event_id=p_event
  ), owned as materialized (
    select m.class_id,m.entry_id,m.class_name,m.participant_id,
      d.id division_id,d.name division_name,r.id registration_id,p.id owner_id,p.email owner_email,
      private.admin_event_roster_guest_label(p.name,null) player_name,to_jsonb(r) registration_snapshot
    from verified_members m
    join divisions d on d.class_links=1 and btrim(d.rankedin_class_id)=m.class_id
      and d.is_active is distinct from false and d.cancelled_at is null
    join approved p on p.provider_player_id=m.owner_provider_id and p.provider_count=1 and p.email_count=1
    join approved partner on partner.provider_player_id=m.partner_provider_id
      and partner.provider_count=1 and partner.email_count=1 and partner.id<>p.id
    join public.event_registrations r on r.event_id=p_event and r.division_id=d.id
      and lower(btrim(r.email))=p.email and lower(btrim(r.partner_email))=partner.email
      and lower(btrim(r.division))=lower(btrim(d.name)) and r.status='registered'
      and r.payment_status='paid' and r.payment_method in ('manual','cash','eft')
      and not coalesce(r.is_test,false) and r.withdrawn_at is null and r.refunded_at is null
      and coalesce(r.refund_amount,0)=0
    where p.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and partner.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and p.email<>partner.email and nullif(btrim(r.partner_name),'') is not null
      and private.canonical_entry_contact(p.email,p_event)=p.email
      and private.canonical_entry_contact(partner.email,p_event)=partner.email
      and not exists(select from verified_members duplicate
        where duplicate.class_id<>m.class_id and duplicate.class_name=m.class_name)
      and not exists(select from source_pairs other
        where other.class_id<>m.class_id and other.players ? m.owner_provider_id
          and not exists(select from verified_members counterpart
            where counterpart.class_id=other.class_id and counterpart.entry_id=other.entry_id
              and counterpart.owner_provider_id=m.owner_provider_id and counterpart.class_name<>m.class_name))
      and not exists(select from public.event_registrations other
        where other.id<>r.id and other.event_id=p_event and other.status='registered'
          and not coalesce(other.is_test,false)
          and (other.division_id=d.id or (other.division_id is null and lower(btrim(other.division))=lower(btrim(d.name))))
          and (lower(btrim(other.email)) in (p.email,partner.email)
            or lower(btrim(other.partner_email)) in (p.email,partner.email))
          and ((lower(btrim(other.email)),lower(btrim(other.partner_email))) is distinct from (partner.email,p.email)
            or other.division_id is distinct from d.id))
      and not exists(select from private.event_checkout_holds h
        where h.event_id=p_event and h.state='active' and h.expires_at>clock_timestamp()
          and (h.division_id=d.id or (h.division_id is null and lower(btrim(h.division)) in (lower(btrim(d.name)),m.class_name)))
          and (private.canonical_entry_contact(h.email,p_event) in (p.email,partner.email)
            or private.canonical_entry_contact(h.payload->>'partner_email',p_event) in (p.email,partner.email)))
  ), receipts as materialized (
    select o.*,(verified.proof->>'receiptId')::uuid receipt_id,verified.proof->>'receiptReference' reference,
      (verified.proof->>'amount')::numeric amount,verified.proof->>'currency' currency,
      (verified.proof->>'participantId')::uuid participant_row_id,
      verified.proof->'payment' payment_snapshot,verified.proof->'participant' participant_snapshot
    from owned o
    cross join lateral private.competition_rankedin_manual_receipt_candidate(
      p_event,p_expected_provider_id,o.division_id,o.class_name,o.participant_id,o.owner_id,o.owner_email,o.registration_id) verified(proof)
    where o.player_name is not null and verified.proof is not null
  ), ordered as (
    select *,row_number() over(order by receipt_id) position
    from receipts candidate
    where not exists(select from receipts duplicate where duplicate.receipt_id<>candidate.receipt_id
      and (duplicate.registration_id=candidate.registration_id or duplicate.participant_row_id=candidate.participant_row_id))
  ), links as (
    select position,jsonb_build_object('receiptId',receipt_id,'receiptReference',reference,'playerName',player_name,
      'divisionName',division_name,'amount',amount,'currency',currency) summary,
      jsonb_build_object('receiptId',receipt_id,'participantId',participant_row_id,'registrationId',registration_id,
        'classId',class_id,'entryId',entry_id,'payment',payment_snapshot,
        'participant',participant_snapshot,'registration',registration_snapshot) binding
    from ordered
  )
  select jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,
    'reviewToken',encode(sha256(convert_to(jsonb_build_array(
      'rankedin-receipt-links-v1',p_actor,p_session_id,event_review->>'reviewToken',snapshot,evidence,
      coalesce(jsonb_agg(binding order by position) filter(where position<=100),'[]'::jsonb))::text,'UTF8')),'hex'),
    'links',coalesce(jsonb_agg(summary order by position) filter(where position<=100),'[]'::jsonb),
    'bindings',coalesce(jsonb_agg(binding order by position) filter(where position<=100),'[]'::jsonb),'moreAvailable',count(*)>100)
  into result from links;
  return result;
end $$;

revoke all on function private.competition_rankedin_receipt_division_scope(bigint,text,uuid,text),
  private.competition_rankedin_manual_receipt_candidate(bigint,text,uuid,text,text,bigint,text,uuid),
  private.competition_rankedin_receipt_member_snapshot(jsonb,jsonb),
  private.competition_rankedin_receipt_link_plan(bigint,uuid,uuid,text,timestamptz,jsonb,jsonb,timestamptz)
from public,anon,authenticated,service_role;
