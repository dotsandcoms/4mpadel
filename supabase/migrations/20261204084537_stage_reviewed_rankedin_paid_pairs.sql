-- Missing 4M pairs with one or two exact existing receipts use the same
-- capacity, source and registration transfer boundaries as unpaid pairs.
create function private.competition_rankedin_pending_pair_member(
  p_event bigint,p_division uuid,p_division_name text,p_class_name text,
  p_participant_id text,p_player_id bigint,p_email text
) returns jsonb language sql stable set search_path='' as $$
  with legacy as materialized (
    select p.*,btrim(p.rankedin_participant_id)=p_participant_id and p.profile_id=p_player_id
      and coalesce(nullif(lower(btrim(p.email)),''),p_email)=p_email
      and lower(btrim(p.class_name))=p_class_name and p.is_paid is false
      and (p.metadata is null or jsonb_typeof(p.metadata)='object')
      and p.metadata->>'registration_id' is null and p.metadata->>'manual_payment_id' is null
      and coalesce(lower(p.metadata->>'payment_method'),'') in ('','pending','unpaid')
      and coalesce(lower(p.metadata->>'status'),'') not in ('withdrawn','cancelled','canceled','refunded')
      and p.metadata->>'withdrawn_at' is null and p.metadata->>'cancelled_at' is null
      and coalesce(p.metadata->>'withdrawn','false')='false'
      and coalesce(p.metadata->>'cancelled','false')='false' as safe
    from public.tournament_participants p where p.event_id=p_event and not coalesce(p.is_test,false)
      and lower(btrim(p.class_name)) in (p_class_name,lower(btrim(p_division_name)))
      and (btrim(p.rankedin_participant_id)=p_participant_id or p.profile_id=p_player_id or lower(btrim(p.email))=p_email)
  )
  select case
    when private.competition_roster_transfer_has_payment(
      p_event,p_division,p_division_name,array[p_player_id],array[p_email]) then null
    when count(*)=0 then '{}'::jsonb
    when count(*)=1 and bool_and(safe) then (jsonb_agg(to_jsonb(legacy)-'safe'))->0
    else null end
  from legacy
$$;

create function private.competition_rankedin_paid_pair_plan(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,
  p_roster jsonb,p_members jsonb,p_registration_closed_at timestamptz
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
    raise exception 'The event or its RankedIn source changed. Review the paid pairs again.' using errcode='40001';
  end if;
  snapshot:=private.competition_roster_transfer_snapshot(p_roster);
  evidence:=private.competition_rankedin_receipt_member_snapshot(snapshot,p_members);

  with source_pairs as materialized (
    select c->>'classId' class_id,e->>'entryId' entry_id,e->'players' players
    from jsonb_array_elements(snapshot->'classes') c cross join lateral jsonb_array_elements(c->'entries') e
  ), imported_pairs as materialized (
    select m->>'classId' class_id,m->>'entryId' entry_id,lower(btrim(m->>'className')) class_name,
      m#>>'{players,0,providerPlayerId}' provider_a,m#>>'{players,1,providerPlayerId}' provider_b,
      m#>>'{players,0,participantId}' participant_a,m#>>'{players,1,participantId}' participant_b
    from jsonb_array_elements(evidence) m
  ), approved as materialized (
    select p.id,private.admin_event_roster_guest_label(p.name,null) name,
      upper(btrim(p.rankedin_id)) provider_player_id,lower(btrim(p.email)) email,
      count(*) over(partition by upper(btrim(p.rankedin_id))) provider_count,
      count(*) over(partition by lower(btrim(p.email))) email_count
    from public.players p where p.approved is true and p.account_type='player'
  ), scoped as materialized (
    select m.*,d.id division_id,d.name division_name,d.entry_limit,
      a.id player_a,a.name name_a,a.email email_a,b.id player_b,b.name name_b,b.email email_b
    from imported_pairs m
    join public.tournament_divisions d on d.event_id=p_event and btrim(d.rankedin_class_id)=m.class_id
      and private.competition_rankedin_receipt_division_scope(p_event,p_expected_provider_id,d.id,m.class_name) is not null
    join approved a on a.provider_player_id=m.provider_a and a.provider_count=1 and a.email_count=1
    join approved b on b.provider_player_id=m.provider_b and b.provider_count=1 and b.email_count=1
    where a.id<>b.id and a.email<>b.email and a.name is not null and b.name is not null
      and a.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and b.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and private.canonical_entry_contact(a.email,p_event)=a.email and private.canonical_entry_contact(b.email,p_event)=b.email
      and not exists(select from imported_pairs other
        where other.class_id<>m.class_id and other.class_name=m.class_name)
      and not exists(select from source_pairs other
        where (other.class_id,other.entry_id)<>(m.class_id,m.entry_id) and other.players ?| array[m.provider_a,m.provider_b]
          and (other.class_id=m.class_id or not exists(select from imported_pairs proven
            where proven.class_id=other.class_id and proven.entry_id=other.entry_id and proven.class_name<>m.class_name)))
      and not exists(select from public.event_registrations native
        where native.event_id=p_event
          and (native.division_id=d.id or lower(btrim(native.division))=lower(btrim(d.name)))
          and (lower(btrim(native.email)) in (a.email,b.email)
            or (native.status is distinct from 'withdrawn' and lower(btrim(native.partner_email)) in (a.email,b.email))))
      and not exists(select from private.event_checkout_holds h
        where h.event_id=p_event and h.state='active' and h.expires_at>clock_timestamp()
          and (h.division_id=d.id or (h.division_id is null and lower(btrim(h.division)) in (lower(btrim(d.name)),m.class_name)))
          and (private.canonical_entry_contact(h.email,p_event) in (a.email,b.email)
            or private.canonical_entry_contact(h.payload->>'partner_email',p_event) in (a.email,b.email)))
      and not exists(select from private.competition_roster_transfer_receipts transfer
        cross join lateral jsonb_array_elements(transfer.pairs) pair
        where transfer.event_id=p_event and transfer.provider_id=p_expected_provider_id
          and pair->>'classId'=m.class_id and pair->>'entryId'=m.entry_id)
      and not exists(select from public.draws draw where draw.event_id=p_event and draw.division_id=d.id
        and draw.status in ('published','in_progress','completed'))
      and not exists(select from public.tournament_schedules schedule where schedule.event_id=p_event
        and (schedule.status='published' or schedule.published_revision is not null))
      and not exists(select from public.tournament_finalisations finalisation where finalisation.event_id=p_event
        and finalisation.division_id=d.id)
  ), verified_payments as materialized (
    select s.*,
      private.competition_rankedin_manual_receipt_candidate(
        p_event,p_expected_provider_id,s.division_id,s.class_name,s.participant_a,s.player_a,s.email_a,null) paid_a,
      private.competition_rankedin_manual_receipt_candidate(
        p_event,p_expected_provider_id,s.division_id,s.class_name,s.participant_b,s.player_b,s.email_b,null) paid_b
    from scoped s
  ), pending as materialized (
    select s.*,case when paid_a is null then private.competition_rankedin_pending_pair_member(
      p_event,s.division_id,s.division_name,s.class_name,s.participant_a,s.player_a,s.email_a) end pending_a,
      case when paid_b is null then private.competition_rankedin_pending_pair_member(
      p_event,s.division_id,s.division_name,s.class_name,s.participant_b,s.player_b,s.email_b) end pending_b
    from verified_payments s where paid_a is not null or paid_b is not null
  ), candidates as materialized (
    select s.*
    from pending s where (s.paid_a is not null or s.pending_a is not null) and (s.paid_b is not null or s.pending_b is not null)
      and (s.paid_a is null or s.paid_b is null or (
        s.paid_a->>'receiptId' is distinct from s.paid_b->>'receiptId'
        and s.paid_a->>'participantId' is distinct from s.paid_b->>'participantId'))
  ), money_used as materialized (
    select s.class_id,s.entry_id,side.receipt->>'receiptId' receipt_id
    from candidates s cross join lateral (values(s.paid_a),(s.paid_b)) side(receipt)
    where side.receipt is not null
  ), unique_money as materialized (
    select s.* from candidates s where not exists(
      select from money_used a join money_used b using(receipt_id)
      where (a.class_id,a.entry_id)=(s.class_id,s.entry_id) and (a.class_id,a.entry_id)<>(b.class_id,b.entry_id))
  ), limited_divisions as (
    select distinct s.division_id,s.division_name from unique_money s where s.entry_limit>0
  ), capacity as materialized (
    select d.division_id,private.count_registration_places((
      select coalesce(jsonb_agg(record),'[]'::jsonb) from (
        select to_jsonb(r) record from public.event_registrations r
        where r.event_id=p_event and r.status is distinct from 'withdrawn'
          and (r.division_id=d.division_id or (r.division_id is null and lower(btrim(r.division))=lower(btrim(d.division_name))))
        union all
        select coalesce(h.payload,'{}'::jsonb)||jsonb_build_object('id',h.id,'status','checkout_hold','payment_status','pending',
          'email',private.canonical_entry_contact(h.email,p_event),
          'partner_email',private.canonical_entry_contact(h.payload->>'partner_email',p_event))
        from private.event_checkout_holds h where h.event_id=p_event and h.state='active' and h.expires_at>clock_timestamp()
          and (h.division_id=d.division_id or (h.division_id is null and lower(btrim(h.division))=lower(btrim(d.division_name))))
      ) reserved
    )) occupied from limited_divisions d
  ), ordered as (
    select s.*,coalesce(capacity.occupied,0) occupied,
      row_number() over(partition by s.division_id order by s.class_id::bigint,s.entry_id::bigint) division_position
    from unique_money s left join capacity using(division_id)
  ), available as (
    select *,row_number() over(order by class_id::bigint,entry_id::bigint) position from ordered
    where entry_limit is null or entry_limit<=0 or occupied+division_position<=entry_limit
  ), projected as (
    select position,to_jsonb(a)-'position' binding,
      jsonb_build_object('classId',a.class_id,'entryId',a.entry_id,'divisionName',a.division_name,
        'players',jsonb_build_array(a.name_a,a.name_b),'payments',(
          select jsonb_agg(case when side.receipt is null then '{"status":"pending"}'::jsonb
            else jsonb_build_object('status','paid','receiptReference',side.receipt->>'receiptReference',
              'amount',side.receipt->'amount','currency',side.receipt->>'currency') end order by side.slot)
          from (values(1,a.paid_a),(2,a.paid_b)) side(slot,receipt))) entry
    from available a
  )
  select jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,
    'reviewToken',encode(sha256(convert_to(jsonb_build_array('rankedin-paid-roster-review-v1',p_actor,p_session_id,
      event_review->>'reviewToken',snapshot,evidence,count(*),
      coalesce(jsonb_agg(binding order by position) filter(where position<=50),'[]'::jsonb))::text,'UTF8')),'hex'),
    'entries',coalesce(jsonb_agg(entry order by position) filter(where position<=50),'[]'::jsonb),
    'bindings',coalesce(jsonb_agg(binding order by position) filter(where position<=50),'[]'::jsonb),
    'available',count(*),'moreAvailable',count(*)>50)
  into result from projected;
  return result;
end $$;

-- Save the idempotency receipt under both the exact review and selected pairs.
create function private.competition_rankedin_paid_pair_transfer_key(p_review_token text,p_pairs jsonb)
returns text language plpgsql immutable set search_path='' as $$
declare pair jsonb;
begin
  if coalesce(p_review_token,'') !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_pairs) is distinct from 'array' or pg_column_size(p_pairs)>8192 then
    raise exception 'Use the exact reviewed paid pairs.' using errcode='22023';
  end if;
  if jsonb_array_length(p_pairs) not between 1 and 50 then
    raise exception 'Select up to 50 different paid pairs.' using errcode='22023';
  end if;
  for pair in select value from jsonb_array_elements(p_pairs) loop
    if jsonb_typeof(pair) is distinct from 'object' or pair-array['classId','entryId']<>'{}'::jsonb
      or jsonb_typeof(pair->'classId') is distinct from 'string'
      or jsonb_typeof(pair->'entryId') is distinct from 'string'
      or coalesce(pair->>'classId','') !~ '^[1-9][0-9]{0,18}$'
      or coalesce(pair->>'entryId','') !~ '^[1-9][0-9]{0,18}$'
      or (length(pair->>'classId')=19 and (pair->>'classId') collate "C">'9223372036854775807')
      or (length(pair->>'entryId')=19 and (pair->>'entryId') collate "C">'9223372036854775807') then
      raise exception 'Use the exact reviewed class and entry IDs.' using errcode='22023';
    end if;
  end loop;
  if exists(select from jsonb_array_elements(p_pairs) selected group by selected->>'classId',selected->>'entryId' having count(*)>1) then
    raise exception 'Select each paid pair once.' using errcode='22023';
  end if;
  return encode(sha256(convert_to(jsonb_build_array(
    'rankedin-paid-roster-apply-v1',p_review_token,(select jsonb_agg(value order by value->>'classId',value->>'entryId')
    from jsonb_array_elements(p_pairs)))::text,'UTF8')),'hex');
end $$;

create function public.review_admin_external_competition_paid_pair_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,
  p_roster jsonb,p_members jsonb,p_registration_closed_at timestamptz
) returns jsonb language sql stable security definer set search_path='' as $$
  select private.competition_rankedin_paid_pair_plan(p_event,p_actor,p_session_id,p_expected_provider_id,
    p_checked_at,p_roster,p_members,p_registration_closed_at)-array['bindings','available']
$$;

create function public.read_admin_external_competition_paid_pair_transfer_receipt(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_review_token text,p_pairs jsonb
) returns jsonb language sql stable security definer set search_path='' as $$
  select public.read_admin_competition_roster_transfer_receipt(
    p_event,p_actor,p_session_id,p_expected_provider_id,private.competition_rankedin_paid_pair_transfer_key(p_review_token,p_pairs),null)
$$;

-- Bind each original receipt and participant using the snapshots in the
-- reviewed plan. The pending player may have an exact unpaid imported row.
create function private.bind_staged_rankedin_paid_pair_member(p_event bigint,p_registration uuid,p_proof jsonb,p_pending jsonb)
returns void language plpgsql volatile set search_path='' as $$
declare
  original_participant jsonb:=coalesce(p_proof->'participant',p_pending);
  participant_row public.tournament_participants;
  payment_row public.payments;
  link jsonb:=jsonb_build_object('registration_id',p_registration);
begin
  if p_proof is not null then
    update public.payments p set metadata=p.metadata||link
      where p.id=(p_proof->>'receiptId')::uuid and p.event_id=p_event
        and to_jsonb(p)=p_proof->'payment' and p.metadata->>'registration_id' is null
      returning * into strict payment_row;
    if to_jsonb(payment_row)-array['metadata','updated_at'] is distinct from (p_proof->'payment')-array['metadata','updated_at']
      or payment_row.metadata is distinct from (p_proof#>'{payment,metadata}')||link then
      raise exception 'The original receipt would change. Review the pair again.' using errcode='40001';
    end if;
  end if;
  if original_participant->>'id' is not null then
    update public.tournament_participants p set metadata=coalesce(p.metadata,'{}'::jsonb)||link
      where p.id=(original_participant->>'id')::uuid and p.event_id=p_event
        and to_jsonb(p)=original_participant and p.metadata->>'registration_id' is null
      returning * into strict participant_row;
    if to_jsonb(participant_row)-array['metadata','updated_at'] is distinct from original_participant-array['metadata','updated_at']
      or participant_row.metadata is distinct from coalesce(nullif(original_participant->'metadata','null'::jsonb),'{}'::jsonb)||link then
      raise exception 'The original participant would change. Review the pair again.' using errcode='40001';
    end if;
  end if;
end $$;

create function public.apply_admin_external_competition_paid_pair_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,
  p_roster jsonb,p_members jsonb,p_registration_closed_at timestamptz,p_review_token text,p_pairs jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  transfer_key text;
  receipt jsonb;
  plan jsonb;
  staged jsonb:='[]'::jsonb;
  selected jsonb;
  item jsonb;
  first_id uuid;
  second_id uuid;
  target_division uuid;
  actor_email text;
  first_status text;
  second_status text;
  still_available integer;
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,null);
  transfer_key:=private.competition_rankedin_paid_pair_transfer_key(p_review_token,p_pairs);
  receipt:=public.read_admin_competition_roster_transfer_receipt(p_event,p_actor,p_session_id,p_expected_provider_id,transfer_key,null);
  if receipt is not null then return receipt; end if;
  if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0)) then
    raise exception 'The event is being updated. Review the paid pairs again.' using errcode='40001';
  end if;
  receipt:=public.read_admin_competition_roster_transfer_receipt(p_event,p_actor,p_session_id,p_expected_provider_id,transfer_key,null);
  if receipt is not null then return receipt; end if;
  lock table public.rankedin_cache,public.rankedin_results_cache,private.rankedin_history_records in share mode nowait;
  perform 1 from public.calendar c where c.id=p_event for update nowait;
  if not pg_try_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||p_expected_provider_id,0)) then
    raise exception 'The RankedIn tournament is being updated. Review the paid pairs again.' using errcode='40001';
  end if;
  lock table public.tournament_divisions,public.players,public.draws,public.tournament_schedules,
    public.tournament_finalisations,public.draw_player_reviews,private.event_checkout_holds in share mode nowait;
  lock table public.payments,public.tournament_participants in share row exclusive mode nowait;
  lock table public.event_registrations,public.tournament_confirmations in share row exclusive mode nowait;
  lock table public.payment_refunds,private.event_checkout_security_quotes,private.verified_payment_entry_transfers in share mode nowait;
  plan:=private.competition_rankedin_paid_pair_plan(p_event,p_actor,p_session_id,p_expected_provider_id,
    p_checked_at,p_roster,p_members,p_registration_closed_at);
  if plan->>'reviewToken' is distinct from p_review_token then
    raise exception 'The roster or receipts changed. Review the paid pairs again.' using errcode='40001';
  end if;
  select coalesce(jsonb_agg(b.value order by b.ordinality),'[]'::jsonb) into selected
  from jsonb_array_elements(plan->'bindings') with ordinality b
  join jsonb_array_elements(p_pairs) chosen on chosen->>'classId'=b.value->>'class_id'
    and chosen->>'entryId'=b.value->>'entry_id';
  if jsonb_array_length(selected)<>jsonb_array_length(p_pairs) then
    raise exception 'Select only paid pairs from this review.' using errcode='22023';
  end if;
  select lower(btrim(u.email)) into strict actor_email from auth.users u where u.id=p_actor;
  for item in select value from jsonb_array_elements(selected) loop
    first_id:=gen_random_uuid();
    second_id:=gen_random_uuid();
    target_division:=(item->>'division_id')::uuid;
    first_status:=case when jsonb_typeof(item->'paid_a')='object' then 'paid' else 'pending' end;
    second_status:=case when jsonb_typeof(item->'paid_b')='object' then 'paid' else 'pending' end;
    perform private.begin_rankedin_transfer_registrations(p_event,target_division,first_id,second_id);
    insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,
      payment_status,partner_payment_status,payment_method,status,registered_by,is_test)
    values
      (first_id,p_event,target_division,item->>'division_name',item->>'name_a',item->>'email_a',item->>'name_b',item->>'email_b',
        first_status,second_status,case when first_status='paid' then 'manual' end,'registered',actor_email,false),
      (second_id,p_event,target_division,item->>'division_name',item->>'name_b',item->>'email_b',item->>'name_a',item->>'email_a',
        second_status,first_status,case when second_status='paid' then 'manual' end,'registered',actor_email,false);
    perform private.end_rankedin_transfer_registrations(first_id);

    if not exists(select from public.event_registrations a join public.event_registrations b on b.id=second_id
      where a.id=first_id and a.event_id=p_event and b.event_id=p_event and a.division_id=target_division and b.division_id=target_division
        and a.status='registered' and b.status='registered' and a.email=item->>'email_a' and b.email=item->>'email_b'
        and a.partner_email=b.email and b.partner_email=a.email and a.payment_status=first_status and b.payment_status=second_status
        and a.partner_payment_status=second_status and b.partner_payment_status=first_status) then
      raise exception 'The paid pair did not save as reviewed.' using errcode='40001';
    end if;
    perform private.bind_staged_rankedin_paid_pair_member(p_event,first_id,nullif(item->'paid_a','null'::jsonb),nullif(item->'pending_a','null'::jsonb));
    perform private.bind_staged_rankedin_paid_pair_member(p_event,second_id,nullif(item->'paid_b','null'::jsonb),nullif(item->'pending_b','null'::jsonb));
    staged:=staged||jsonb_build_array(jsonb_build_object('classId',item->>'class_id','entryId',item->>'entry_id',
      'divisionId',target_division,'registrations',jsonb_build_array(first_id,second_id),
      'receipts',jsonb_strip_nulls(jsonb_build_object('first',item#>>'{paid_a,receiptId}','second',item#>>'{paid_b,receiptId}'))));
  end loop;
  update public.tournament_confirmations c
    set players_confirmed_at=null,players_fingerprint=null,seeds_confirmed_at=null,revision=c.revision+1,updated_by=p_actor
    where c.event_id=p_event and c.division_id in (select (pair->>'divisionId')::uuid from jsonb_array_elements(staged) pair);
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,null);
  still_available:=(plan->>'available')::integer-jsonb_array_length(staged);
  insert into private.competition_roster_transfer_receipts(transfer_token,event_id,provider_id,actor_id,session_id,remaining,pairs)
    values(transfer_key,p_event,p_expected_provider_id,p_actor,p_session_id,still_available,staged);
  insert into public.tournament_audit(event_id,action,details,actor)
    values(p_event,'registration.rankedin_paid_transfer',jsonb_build_object('providerId',p_expected_provider_id,'pairs',staged),p_actor);
  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,
    'transferred',jsonb_array_length(staged),'remaining',still_available);
exception when lock_not_available or no_data_found or unique_violation then
  raise exception 'The entries or payments are being updated. Review the paid pairs again.' using errcode='40001';
end $$;

revoke all on function private.competition_rankedin_pending_pair_member(bigint,uuid,text,text,text,bigint,text),
  private.competition_rankedin_paid_pair_plan(bigint,uuid,uuid,text,timestamptz,jsonb,jsonb,timestamptz),
  private.competition_rankedin_paid_pair_transfer_key(text,jsonb),
  private.bind_staged_rankedin_paid_pair_member(bigint,uuid,jsonb,jsonb),
  public.review_admin_external_competition_paid_pair_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,jsonb,timestamptz),
  public.read_admin_external_competition_paid_pair_transfer_receipt(bigint,uuid,uuid,text,text,jsonb),
  public.apply_admin_external_competition_paid_pair_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,jsonb,timestamptz,text,jsonb)
from public,anon,authenticated,service_role;
grant execute on function public.review_admin_external_competition_paid_pair_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,jsonb,timestamptz),
  public.read_admin_external_competition_paid_pair_transfer_receipt(bigint,uuid,uuid,text,text,jsonb),
  public.apply_admin_external_competition_paid_pair_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,jsonb,timestamptz,text,jsonb)
to service_role;
notify pgrst,'reload schema';
