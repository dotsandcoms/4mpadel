-- Promote valid held partner entries together with the payer's verified registration.
create or replace function public.finalize_paid_event_checkout(p_payment_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare p public.payments; item jsonb; incoming public.event_registrations; old_row public.event_registrations;
 saved public.event_registrations; h private.event_checkout_holds; paid boolean; free boolean;
 saved_rows jsonb:='[]'; reason text; activated timestamptz; target uuid;
 payer text; partner_pending boolean;
begin
 if not private.worker_write() then raise exception 'Verified payment worker required.' using errcode='42501';end if;
 select * into p from public.payments where id=p_payment_id for update;
 if p.status is distinct from 'success' or p.metadata->>'source' is distinct from 'manual_event' then raise exception 'Verify payment before confirming registration.';end if;
 if coalesce((p.metadata->>'registrations_persisted')::boolean,false) then return jsonb_build_object('savedRows','[]'::jsonb,'persisted',false);end if;
 if coalesce((p.metadata->>'registration_review_required')::boolean,false) then
  return jsonb_build_object('savedRows','[]'::jsonb,'persisted',false,'needsReview',true);end if;
 payer:=lower(trim(p.metadata->>'registrant_email'));
 select activated_at into activated from private.event_checkout_policy where id;
 perform 1 from public.calendar where id in(select distinct (value->>'event_id')::bigint
  from jsonb_array_elements(coalesce(p.metadata->'registration_rows','[]')) union select p.event_id) order by id for update;
 for item in select value from jsonb_array_elements(coalesce(p.metadata->'covers','[]')) where value->>'type'='entry' loop
  if not exists(select 1 from jsonb_array_elements(coalesce(p.metadata->'registration_rows','[]')) r
    where coalesce(nullif(r->>'event_id','')::bigint,p.event_id)=coalesce(nullif(item->>'event_id','')::bigint,p.event_id)
      and lower(trim(r->>'email'))=lower(trim(item->>'email')) and r->>'division'=item->>'division')
   and not exists(select 1 from public.event_registrations r where r.event_id=coalesce(nullif(item->>'event_id','')::bigint,p.event_id)
    and r.status='registered' and lower(trim(r.email))=lower(trim(item->>'email')) and r.division=item->>'division') then reason:='registration_changed';exit;end if;
 end loop;
 -- Validate the complete cart before writing even its first registration.
 for item in select value from jsonb_array_elements(coalesce(p.metadata->'registration_rows','[]')) loop
  incoming:=jsonb_populate_record(null::public.event_registrations,item);
  select exists(select 1 from jsonb_array_elements(coalesce(p.metadata->'covers','[]')) c where c->>'type'='entry'
    and coalesce((c->>'event_id')::bigint,p.event_id)=incoming.event_id and lower(trim(c->>'email'))=lower(trim(incoming.email)) and c->>'division'=incoming.division) into paid;
  select exists(select 1 from jsonb_array_elements(coalesce(p.metadata->'server_free_entries','[]')) r
    where (r->>'event_id')::bigint=incoming.event_id and lower(trim(r->>'email'))=lower(trim(incoming.email)) and r->>'division'=incoming.division) into free;
  if not paid and not free then continue;end if;
  if exists(select 1 from public.event_registrations r where r.event_id=incoming.event_id and lower(trim(r.email))=lower(trim(incoming.email))
    and r.status is distinct from 'withdrawn' and (r.division_id=incoming.division_id or r.division=incoming.division)) then continue;end if;
  select * into h from private.event_checkout_holds where payment_id=p.id and event_id=incoming.event_id
   and lower(private.canonical_entry_contact(email,event_id))=lower(trim(incoming.email))
   and (division_id=incoming.division_id or division=incoming.division);
  if (h.id is not null and (h.state is distinct from 'active' or h.expires_at<=clock_timestamp())) or (h.id is null and p.created_at>=activated) then
   reason:='checkout_expired_or_cancelled';exit;end if;
 end loop;
 if reason is null then
  begin
   for target in select distinct division_id from private.event_checkout_holds where payment_id=p.id and state='active' loop
    perform private.assert_checkout_hold_capacity(p.event_id,target);
   end loop;
  exception when others then reason:='capacity_changed';end;
 end if;
 if reason is not null then
  -- Keep the verified money in the ledger, flag it for finance review, and
  -- never overbook or send an entry confirmation for a late payment.
  update public.payments set metadata=metadata||jsonb_build_object('registration_review_required',true,'registration_review_reason',reason) where id=p.id;
  update private.event_checkout_holds set state='expired' where payment_id=p.id and state='active';
  return jsonb_build_object('savedRows','[]'::jsonb,'persisted',false,'needsReview',true);
 end if;
 for item in select value from jsonb_array_elements(coalesce(p.metadata->'registration_rows','[]')) loop
  incoming:=jsonb_populate_record(null::public.event_registrations,item);
  select * into old_row from public.event_registrations r where r.event_id=incoming.event_id and lower(trim(r.email))=lower(trim(incoming.email))
   and r.status is distinct from 'withdrawn' and (r.division_id=incoming.division_id or r.division=incoming.division)
   order by (r.payment_status='paid') desc,r.created_at desc limit 1;
  select exists(select 1 from jsonb_array_elements(coalesce(p.metadata->'covers','[]')) c where c->>'type'='entry'
    and coalesce((c->>'event_id')::bigint,p.event_id)=incoming.event_id and lower(trim(c->>'email'))=lower(trim(incoming.email)) and c->>'division'=incoming.division) into paid;
  select exists(select 1 from jsonb_array_elements(coalesce(p.metadata->'server_free_entries','[]')) r
    where (r->>'event_id')::bigint=incoming.event_id and lower(trim(r->>'email'))=lower(trim(incoming.email)) and r->>'division'=incoming.division) into free;
  partner_pending:=false;
  if not paid and not free and coalesce(old_row.payment_status,'') not in('paid','comped','complimentary','waived') then
   -- Only convert a valid held partner for the same team as the payer's
   -- covered entry. An unpaid row cannot authenticate itself or reserve a
   -- new place after this checkout's hold has expired.
   if old_row.id is not null
    or lower(trim(incoming.email)) is not distinct from payer
    or lower(trim(incoming.partner_email)) is distinct from payer
    or lower(trim(incoming.registered_by)) is distinct from payer
    or not exists(select 1 from public.players player
      where lower(trim(player.email))=lower(trim(incoming.email)))
    or not exists(select 1 from private.event_checkout_holds held
      where held.payment_id=p.id and held.event_id=incoming.event_id
       and lower(private.canonical_entry_contact(held.email,held.event_id))=lower(trim(incoming.email))
       and held.division=incoming.division and (incoming.division_id is null or held.division_id=incoming.division_id)
       and held.state='active' and held.expires_at>clock_timestamp())
    or exists(select 1 from public.event_registrations other
      where other.event_id=incoming.event_id and other.status is distinct from 'withdrawn'
       and (other.division_id=incoming.division_id or other.division=incoming.division)
       and lower(trim(other.partner_email))=lower(trim(incoming.email)) and lower(trim(other.email))<>payer)
    or not exists(
      select 1 from (
       select value as own from jsonb_array_elements(coalesce(p.metadata->'registration_rows','[]'))
       union all
       select to_jsonb(existing) from public.event_registrations existing
       where existing.event_id=incoming.event_id and existing.status='registered'
        and lower(trim(existing.email))=payer
      ) paired
      where (own->>'event_id')::bigint=incoming.event_id
       and own->>'division'=incoming.division
       and (incoming.division_id is null or nullif(own->>'division_id','') is null or (own->>'division_id')::uuid=incoming.division_id)
       and lower(trim(own->>'email'))=payer and lower(trim(own->>'partner_email'))=lower(trim(incoming.email))
       and (exists(select 1 from jsonb_array_elements(coalesce(p.metadata->'covers','[]')) cover
         where cover->>'type'='entry' and lower(trim(cover->>'email'))=payer
          and cover->>'division'=incoming.division
          and coalesce(nullif(cover->>'event_id','')::bigint,p.event_id)=incoming.event_id)
        or exists(select 1 from jsonb_array_elements(coalesce(p.metadata->'server_free_entries','[]')) covered
         where lower(trim(covered->>'email'))=payer and covered->>'division'=incoming.division
          and (covered->>'event_id')::bigint=incoming.event_id))
    ) then continue;end if;
   partner_pending:=true;
  end if;
  if old_row.id is not null then
   update public.event_registrations set partner_name=incoming.partner_name,partner_email=incoming.partner_email,
    division=case when paid or free then incoming.division else old_row.division end,division_id=coalesce(incoming.division_id,old_row.division_id),
    payment_status=case when paid or free then 'paid' else old_row.payment_status end,
    payment_method=case when old_row.payment_status='paid' then old_row.payment_method when free then 'free' else 'paystack' end,
    status='registered',tshirt_size=coalesce(incoming.tshirt_size,old_row.tshirt_size),
    tshirt_sponsor_name=coalesce(incoming.tshirt_sponsor_name,old_row.tshirt_sponsor_name),tshirt_logo_url=coalesce(incoming.tshirt_logo_url,old_row.tshirt_logo_url)
    where id=old_row.id returning * into saved;
  else
   update public.event_registrations set division='__archived__/'||id::text,division_id=null
    where event_id=incoming.event_id and lower(trim(email))=lower(trim(incoming.email)) and division=incoming.division and status='withdrawn';
   insert into public.event_registrations(event_id,division_id,division,full_name,email,phone,partner_name,partner_email,
    payment_status,payment_method,status,registered_by,is_test,tshirt_size,tshirt_sponsor_name,tshirt_logo_url,access_grant_id)
   values(incoming.event_id,incoming.division_id,incoming.division,incoming.full_name,lower(trim(incoming.email)),incoming.phone,incoming.partner_name,incoming.partner_email,
    case when partner_pending then 'pending' else 'paid' end,
    case when partner_pending then 'platform' when free then 'free' else 'paystack' end,
    'registered',payer,p.is_test,incoming.tshirt_size,incoming.tshirt_sponsor_name,incoming.tshirt_logo_url,incoming.access_grant_id)
   returning * into saved;
  end if;
  saved_rows:=saved_rows||jsonb_build_array(to_jsonb(saved));
 end loop;
 -- Payment-only carts also confirm their covered entries before any bundled
 -- licence trigger runs. This is part of the same atomic registration step.
 for item in select value from jsonb_array_elements(coalesce(p.metadata->'covers','[]')) where value->>'type'='entry' loop
  update public.event_registrations r set payment_status='paid',payment_method=case when r.payment_status='paid' then r.payment_method else 'paystack' end
   where r.event_id=coalesce(nullif(item->>'event_id','')::bigint,p.event_id) and lower(trim(r.email))=lower(trim(item->>'email'))
    and r.division=item->>'division' and r.status='registered';
 end loop;
 for item in select value from jsonb_array_elements(coalesce(p.metadata->'solo_link_updates','[]')) loop
  update public.event_registrations r set partner_name=item->>'partner_name',partner_email=item->>'partner_email'
   where r.id=(item->>'id')::uuid and r.status='registered'
    and exists(select 1 from public.event_registrations peer where peer.event_id=r.event_id and peer.status='registered'
     and lower(trim(peer.email))=lower(trim(item->>'partner_email')) and (peer.division_id=r.division_id or peer.division=r.division)
     and (r.payment_status in('paid','comped','complimentary','waived')
      or (r.payment_status in('pending','unpaid','failed') and nullif(trim(r.partner_email),'') is null
       and lower(trim(peer.email))=payer and lower(trim(peer.partner_email))=lower(trim(r.email))
       and peer.payment_status='paid'
       and exists(select 1 from jsonb_array_elements(coalesce(p.metadata->'covers','[]')) cover
        where cover->>'type'='entry' and lower(trim(cover->>'email'))=payer and cover->>'division'=peer.division
         and coalesce(nullif(cover->>'event_id','')::bigint,p.event_id)=peer.event_id))));
 end loop;
 update private.event_checkout_holds held set state=case when exists(select 1 from public.event_registrations r
  where r.event_id=held.event_id and lower(trim(r.email))=lower(private.canonical_entry_contact(held.email,held.event_id)) and r.status='registered'
   and (r.division_id=held.division_id or r.division=held.division)) then 'converted' else 'released' end
  where held.payment_id=p.id;
 update public.payments set metadata=metadata||jsonb_build_object('registrations_persisted',true) where id=p.id;
 return jsonb_build_object('savedRows',saved_rows,'persisted',true);
end $$;
revoke all on function public.finalize_paid_event_checkout(uuid) from public,anon,authenticated,service_role;
grant execute on function public.finalize_paid_event_checkout(uuid) to service_role;
