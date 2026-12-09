-- A completed protected checkout may carry an unpaid partner's registration
-- details alongside the payer's one fee. Only the fee cover represents money.
create function private.competition_handover_payment_metadata(p public.payments)
returns jsonb language sql stable set search_path='' as $$
  select case when exists (
    select from private.event_checkout_security_quotes q
    cross join lateral (select p.metadata#>'{covers,0}' as cover,
      p.metadata->'registration_rows' as cart_rows,
      lower(btrim(p.metadata->>'registrant_email')) as payer) cart
    join public.event_registrations owner on owner.event_id=p.event_id
      and owner.payment_status='paid' and owner.payment_method='paystack'
      and lower(btrim(owner.email))=cart.payer
    join public.tournament_divisions d on d.event_id=owner.event_id and d.id=owner.division_id
      and d.name=owner.division and d.is_active is distinct from false and d.cancelled_at is null
    join public.event_registrations partner on partner.event_id=owner.event_id
      and partner.division_id=d.id and partner.division=d.name and partner.payment_status='pending'
      and lower(btrim(partner.email))=lower(btrim(owner.partner_email))
      and lower(btrim(partner.partner_email))=cart.payer
      and lower(btrim(partner.email))<>cart.payer
    cross join lateral jsonb_array_elements(case when jsonb_typeof(cart.cart_rows)='array'
      then cart.cart_rows else '[]'::jsonb end) payer_row(data)
    cross join lateral jsonb_array_elements(case when jsonb_typeof(cart.cart_rows)='array'
      then cart.cart_rows else '[]'::jsonb end) partner_row(data)
    where p.payment_method='paystack' and p.payment_type='event_entry_fee' and p.status='success'
      and p.currency='ZAR' and p.is_test is false and p.reference ~ '^[A-Za-z0-9._=-]{1,100}$'
      and p.amount between 0.01 and 99999999.99 and p.amount=round(p.amount,2)
      and p.metadata->>'source'='manual_event' and p.metadata->'registrations_persisted'='true'::jsonb
      and coalesce(p.metadata->>'registration_review_required','false')='false'
      and coalesce(p.metadata->>'split_recorded','false')='false'
      and coalesce(p.metadata->>'organisation_paystack_required','false')='false'
      and coalesce(p.metadata->>'is_test','false')='false'
      and p.metadata->>'organisation_paystack' is null and p.metadata->>'parent_reference' is null
      and p.metadata->>'registration_id' is null and p.metadata->>'participant_id' is null
      and p.metadata->>'unallocated_credit_amount' is null and p.metadata->>'verified_entry_transfers' is null
      and q.payment_id=p.id and q.currency=p.currency and q.is_test is false
      and q.required_amount=p.amount and q.original_amount=p.amount
      and q.license_amount=0 and q.free_entries='[]'::jsonb
      and q.cart_hash=sha256(convert_to(private.checkout_cart(p)::text,'UTF8'))
      and jsonb_array_length(case when jsonb_typeof(p.metadata->'covers')='array'
        then p.metadata->'covers' else '[]'::jsonb end)=1
      and cart.cover->>'type'='entry' and cart.cover->>'division'=d.name
      and coalesce(cart.cover->>'division_id',d.id::text)=d.id::text
      and coalesce(cart.cover->>'event_id',p.event_id::text)=p.event_id::text
      and (cart.cover->>'registration_id' is null or cart.cover->>'registration_id'=owner.id::text)
      and lower(btrim(cart.cover->>'email'))=cart.payer
      and jsonb_array_length(case when jsonb_typeof(cart.cart_rows)='array' then cart.cart_rows else '[]'::jsonb end)=2
      and payer_row.data->>'event_id'=p.event_id::text and payer_row.data->>'division'=d.name
      and coalesce(payer_row.data->>'division_id',d.id::text)=d.id::text
      and lower(btrim(payer_row.data->>'email'))=cart.payer
      and lower(btrim(payer_row.data->>'partner_email'))=lower(btrim(partner.email))
      and partner_row.data->>'event_id'=p.event_id::text and partner_row.data->>'division'=d.name
      and coalesce(partner_row.data->>'division_id',d.id::text)=d.id::text
      and lower(btrim(partner_row.data->>'email'))=lower(btrim(partner.email))
      and lower(btrim(partner_row.data->>'partner_email'))=cart.payer
      and owner.status='registered' and owner.withdrawn_at is null and owner.refunded_at is null
      and coalesce(owner.refund_amount,0)=0 and owner.is_test is false
      and partner.status='registered' and partner.withdrawn_at is null and partner.refunded_at is null
      and coalesce(partner.refund_amount,0)=0 and partner.is_test is false
      and not exists(select from private.payment_paystack_splits split where split.payment_id=p.id or split.reference=p.reference)
      and not exists(select from private.verified_payment_entry_transfers transfer where transfer.payment_id=p.id)
      and not exists(select from public.payment_refunds refund where refund.payment_id=p.id
        or refund.event_registration_id in (owner.id,partner.id) or refund.paystack_reference=p.reference)
  ) then p.metadata-'registration_rows' else p.metadata end
$$;
revoke all on function private.competition_handover_payment_metadata(public.payments)
  from public,anon,authenticated,service_role;

create or replace function private.external_competition_handover_state(p_event bigint,p_provider text,p_roster jsonb)
returns text language plpgsql stable set search_path='' as $$
declare
  roster_mismatch boolean;
  payment_pending boolean;
  state text;
begin
  with native as materialized (
    select r.*,lower(btrim(r.email)) as owner_contact,lower(btrim(r.partner_email)) as partner_contact
    from public.event_registrations r
    where r.event_id=p_event and r.status='registered' and not coalesce(r.is_test,false)
  ), event_divisions as materialized (
    select d.id,d.name,d.rankedin_class_id,coalesce(d.is_active,true) and d.cancelled_at is null as available
    from public.tournament_divisions d where d.event_id=p_event
  ), division_labels as (
    select d.id,d.available,lower(btrim(d.name)) as label,false as ambiguous,false as verified_alias from event_divisions d
    union all
    select d.id,d.available,lower(btrim(n.division)),false,false from event_divisions d join native n on n.division_id=d.id
    union all
    select d.id,d.available,a.label,not a.unambiguous,true from event_divisions d
    cross join lateral private.competition_rankedin_division_alias(p_event,d.id,p_provider) a
  ), name_owners as (
    select id,available,label,bool_or(ambiguous) as ambiguous,bool_or(verified_alias) as verified_alias
    from division_labels where nullif(label,'') is not null group by id,available,label
  ), division_names as materialized (
    select n.*,
      count(*) over (partition by label)=1 and not bool_or(ambiguous) over (partition by label) as unambiguous
    from name_owners n
  ), source_entries as materialized (
    select d.id as division_id,c->>'classId' as class_id,e->>'entryId' as entry_id,
      e#>>'{players,0}' as player_a,e#>>'{players,1}' as player_b
    from jsonb_array_elements(p_roster->'classes') c
    join event_divisions d on btrim(d.rankedin_class_id)=c->>'classId' and d.available
    cross join lateral jsonb_array_elements(c->'entries') e
  ), mirrored as materialized (
    select e.division_id,lower(btrim(a.email)) contact_a,lower(btrim(b.email)) contact_b
    from source_entries e
    left join lateral (
      select saved.guest_player_id from private.event_roster_guest_decisions saved
      where saved.event_id=p_event and saved.provider_id=p_provider and saved.class_id=e.class_id and saved.entry_id=e.entry_id
      order by saved.revision desc limit 1
    ) g on e.player_a is null or e.player_b is null
    join public.players a on a.approved is true and a.account_type='player'
      and (case when e.player_a is null then a.id=g.guest_player_id else upper(btrim(a.rankedin_id))=e.player_a end)
    join public.players b on b.approved is true and b.account_type='player'
      and (case when e.player_b is null then b.id=g.guest_player_id else upper(btrim(b.rankedin_id))=e.player_b end)
  ), legacy as materialized (
    select p.*,coalesce(nullif(lower(btrim(p.email)),''),nullif(lower(btrim(owner.email)),'')) as owner_contact
    from public.tournament_participants p left join public.players owner on owner.id=p.profile_id
    where p.event_id=p_event and not coalesce(p.is_test,false)
  ), paid_links as materialized (
    select p.id as participant_id,n.id as registration_id,n.owner_contact,n.division_id,lower(btrim(n.division)) as division_name,
      names.verified_alias and names.label is distinct from lower(btrim(n.division)) as requires_receipt_binding
    from legacy p join native n on p.metadata->>'registration_id'=n.id::text
      and p.owner_contact=n.owner_contact and n.payment_status='paid'
    join division_names names on names.id=n.division_id and names.available and names.unambiguous
      and names.label=lower(btrim(p.class_name))
  ), payments as materialized (
    select p.*,p.status='success'
      and coalesce(p.metadata->>'source','') not in ('division_switch','native_entry_balance','native_club_league','native_club_league_fee')
      and nullif(p.metadata->>'native_club_fee_id','') is null
      and (case when jsonb_typeof(p.metadata->'verified_entry_transfers')='array'
        then jsonb_array_length(p.metadata->'verified_entry_transfers')=0 else true end)
      and (case
        when nullif(btrim(p.metadata->>'unallocated_credit_amount'),'') is null then true
        when btrim(p.metadata->>'unallocated_credit_amount') ~ '^[+-]?[0-9]{1,18}(\.[0-9]{1,12})?$' then
          not ((p.metadata->>'unallocated_credit_amount')::numeric>0
            and (p.metadata->>'unallocated_credit_amount')::numeric>=p.amount)
        else false end) as has_native_receipt_binding,
      private.competition_handover_payment_metadata(p) as receipt_metadata
    from public.payments p where p.event_id=p_event and p.payment_type='event_entry_fee'
      and not coalesce(p.is_test,false)
  )
  select exists (
    select from native n where not exists (
      select from mirrored m where m.division_id=n.division_id and
        ((m.contact_a=n.owner_contact and m.contact_b=n.partner_contact) or
          (m.contact_b=n.owner_contact and m.contact_a=n.partner_contact))
    )
  ) or exists (
    select from legacy p
    where coalesce(p.metadata->>'status','') not in ('withdrawn','cancelled','canceled')
      and p.metadata->>'withdrawn_at' is null and p.metadata->>'cancelled_at' is null
      and coalesce(p.metadata->>'withdrawn','')<>'true' and coalesce(p.metadata->>'cancelled','')<>'true'
      and not exists(select from native n
        join division_names names on names.id=n.division_id and names.available and names.unambiguous
          and names.label=lower(btrim(p.class_name))
        where p.owner_contact in (n.owner_contact,n.partner_contact))
  ), exists(select from private.event_checkout_holds h where h.event_id=p_event and h.state='active' and h.expires_at>clock_timestamp())
    or exists(select from legacy p where p.is_paid is true and not exists(select from paid_links l where l.participant_id=p.id))
    or exists(select from payments p where p.status in ('pending','processing','refund_pending')
      or (p.status in ('success','partially_refunded') and (
        case when nullif(p.metadata->>'participant_id','') is not null then not exists (
          select from paid_links l where l.participant_id::text=p.metadata->>'participant_id'
            and ((l.registration_id::text=p.metadata->>'registration_id'
                and (not l.requires_receipt_binding or p.has_native_receipt_binding))
              or (not l.requires_receipt_binding and nullif(p.metadata->>'registration_id','') is null and exists(
                select from private.host_division_move_checkout_contacts(p_event,p.metadata) contact
                where contact.event_key=p_event::text and contact.email=l.owner_contact
                  and (contact.division_key=l.division_id::text
                    or (contact.division_key is null and contact.division_name=l.division_name)))))
        )
        when nullif(p.metadata->>'registration_id','') is not null then not exists (
          select from native n where n.id::text=p.metadata->>'registration_id' and n.payment_status='paid'
        )
        else not exists (
          select from private.host_division_move_checkout_contacts(p_event,p.receipt_metadata) contact where contact.event_key=p_event::text
        ) or exists (
          select from private.host_division_move_checkout_contacts(p_event,p.receipt_metadata) contact
          where contact.event_key is distinct from p_event::text or not exists (
            select from native n where n.owner_contact=contact.email and n.payment_status='paid'
              and (n.division_id::text=contact.division_key
                or (contact.division_key is null and contact.division_name=lower(btrim(n.division))))
          )
        ) end
      ))),
    encode(sha256(convert_to((jsonb_build_array(
      'rankedin-external-handover-v1',p_event,p_provider,p_roster,
      (select jsonb_agg(to_jsonb(d) order by d.id) from public.tournament_divisions d where d.event_id=p_event),
      (select jsonb_agg(to_jsonb(n) order by n.id) from native n),
      (select jsonb_agg(to_jsonb(p) order by p.id) from legacy p),
      (select jsonb_agg(snapshot.data order by snapshot.data::text) from payments p
        cross join lateral (select to_jsonb(p)-array['has_native_receipt_binding','receipt_metadata'] as data) snapshot)
    ) || coalesce((select jsonb_build_array(jsonb_agg(to_jsonb(names) order by names.id,names.label))
      from division_names names where names.verified_alias having count(*)>0),'[]'::jsonb))::text,'UTF8')),'hex')
  into roster_mismatch,payment_pending,state;

  if payment_pending then
    raise exception 'Reconcile outstanding checkout or payment records for this event before moving it to 4M.'
      using errcode='40001',hint='registration_payment_review';
  end if;
  if roster_mismatch then
    raise exception 'Resolve the 4M entries that are outside the verified RankedIn pairs before moving this event.'
      using errcode='40001',hint='registration_roster_review';
  end if;
  return state;
end $$;

-- Confirm and consume the proof while local checkout/refund records are stable.
do $handover_lock$
declare
  original text:=pg_get_functiondef('private.confirm_admin_event_competition_handover(bigint,text,text,text)'::regprocedure);
  updated text;
  anchor constant text:=E'\n      public.players,public.event_registrations in share mode nowait;';
begin
  updated:=replace(original,anchor,E'\n      public.players,public.event_registrations,public.payment_refunds,\n      '
    ||'private.event_checkout_security_quotes,private.payment_paystack_splits,private.verified_payment_entry_transfers in share mode nowait;');
  if updated=original then raise exception 'Could not extend the external handover checkout locks.'; end if;
  execute updated;
end
$handover_lock$;
