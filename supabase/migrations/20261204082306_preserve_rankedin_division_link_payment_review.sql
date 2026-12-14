-- An operator-reviewed provider name can differ from the 4M entry label.
-- Use that name only while the same event and class are still linked.
create function private.competition_rankedin_division_alias(p_event bigint,p_division uuid,p_provider text)
returns table(label text,unambiguous boolean)
language sql stable set search_path='' as $$
  select lower(btrim(e.class_name)),e.class_name_unique
  from private.rankedin_division_link_evidence e
  join public.tournament_divisions d on d.id=e.division_id and d.event_id=e.event_id
    and btrim(d.rankedin_class_id)=e.class_id and coalesce(d.is_active,true) and d.cancelled_at is null
  where e.event_id=p_event and e.division_id=p_division
    and e.provider_id=private.admin_event_roster_provider(p_event)
    and (p_provider is null or e.provider_id=p_provider)
$$;
revoke all on function private.competition_rankedin_division_alias(bigint,uuid,text)
  from public,anon,authenticated,service_role;

-- A name collision can still indicate an existing charge. It must hold the
-- transfer for reconciliation even though it cannot prove any payment belongs
-- to the selected 4M registration.
create or replace function private.competition_roster_transfer_has_payment(p_event bigint,p_division uuid,p_name text,p_ids bigint[],p_emails text[])
returns boolean language sql stable set search_path='' as $$
  with matching_names as materialized (
    select lower(btrim(p_name)) as label
    union select a.label from private.competition_rankedin_division_alias(p_event,p_division,null) a
  ), legacy as materialized (
    select p.id,p.is_paid from public.tournament_participants p
    where p.event_id=p_event and not coalesce(p.is_test,false)
      and lower(btrim(p.class_name)) in (select label from matching_names)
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
              c.division_key=p_division::text or (c.division_key is null
                and (c.division_name is null or c.division_name in (select label from matching_names)))))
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
        else false end) as has_native_receipt_binding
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
          select from private.host_division_move_checkout_contacts(p_event,p.metadata) contact where contact.event_key=p_event::text
        ) or exists (
          select from private.host_division_move_checkout_contacts(p_event,p.metadata) contact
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
      (select jsonb_agg(to_jsonb(p)-'has_native_receipt_binding' order by (to_jsonb(p)-'has_native_receipt_binding')::text) from payments p)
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
