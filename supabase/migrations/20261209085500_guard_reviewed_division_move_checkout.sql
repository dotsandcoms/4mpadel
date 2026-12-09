-- A pending entry carrying a reviewed payment must settle through a balance
-- checkout. Older clients can still try to create an ordinary full-fee cart.
begin;
set local lock_timeout = '3s';

create function private.guard_reviewed_division_move_checkout()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    if new.payment_type is distinct from 'event_entry_fee'
        or new.payment_method is distinct from 'paystack'
        or new.metadata->>'source' is distinct from 'manual_event'
        or coalesce(new.status,'') not in ('pending','processing') then
        return new;
    end if;

    -- Match the move's Calendar lock before reading the roster or transfer
    -- ledger. A cart can include multiple related event dates.
    perform 1 from public.calendar event
    where event.id in (
        select new.event_id
        union
        select case when contact.event_key ~ '^[1-9][0-9]{0,18}$'
            and (length(contact.event_key) < 19 or contact.event_key <= '9223372036854775807')
            then contact.event_key::bigint end
        from private.host_division_move_checkout_contacts(new.event_id,new.metadata) contact
    )
    order by event.id for update;

    if exists (
        select from private.host_division_move_checkout_contacts(new.event_id,new.metadata) contact
        join public.event_registrations entry on entry.event_id::text = contact.event_key
            and lower(btrim(entry.email)) = contact.email
            -- An old cover can be priced by division name even when it also
            -- carries an inconsistent ID. Guard either exact representation.
            and (contact.division_key = entry.division_id::text
                or contact.division_name = lower(btrim(entry.division)))
        join private.verified_payment_entry_transfers transfer on transfer.registration_id = entry.id
            and transfer.event_id = entry.event_id and transfer.division_id = entry.division_id
        join private.reviewed_division_move_amounts credit on credit.payment_id = transfer.payment_id
            and credit.registration_id = transfer.registration_id
        join public.payments original on original.id = transfer.payment_id and original.event_id = entry.event_id
            and coalesce(original.is_test,false) = coalesce(entry.is_test,false)
        where entry.status = 'registered' and entry.payment_status in ('pending','unpaid','failed')
            and coalesce(entry.is_test,false) = coalesce(new.is_test,false)
    ) then
        -- A later price edit or refund does not establish an entitlement to
        -- charge the full fee again while the moved registration is pending.
        raise exception 'This entry has an earlier payment. Check the outstanding balance with the organiser before paying.'
            using errcode = '23514';
    end if;
    return new;
end $$;

revoke all on function private.guard_reviewed_division_move_checkout()
    from public,anon,authenticated,service_role;
create trigger guard_reviewed_division_move_checkout before insert on public.payments
for each row execute function private.guard_reviewed_division_move_checkout();

commit;
