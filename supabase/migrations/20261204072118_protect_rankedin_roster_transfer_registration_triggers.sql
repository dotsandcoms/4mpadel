-- Transfer is an existing-entry migration. Scope the special INSERT behavior
-- to the exact native rows created by the reviewed service transaction.
create table private.rankedin_transfer_registration_context (
  transaction_id xid8 not null,
  event_id bigint not null,
  division_id uuid not null,
  first_registration_id uuid not null,
  second_registration_id uuid not null,
  primary key (transaction_id,first_registration_id),
  check (first_registration_id <> second_registration_id)
);
alter table private.rankedin_transfer_registration_context enable row level security;
revoke all on private.rankedin_transfer_registration_context from public,anon,authenticated,service_role;

create function private.begin_rankedin_transfer_registrations(
  p_event bigint,p_division uuid,p_first uuid,p_second uuid
) returns void language sql volatile set search_path='' as $$
  insert into private.rankedin_transfer_registration_context(
    transaction_id,event_id,division_id,first_registration_id,second_registration_id
  ) values (pg_current_xact_id(),p_event,p_division,p_first,p_second);
$$;

create function private.end_rankedin_transfer_registrations(p_first uuid)
returns void language sql volatile set search_path='' as $$
  delete from private.rankedin_transfer_registration_context
  where transaction_id=pg_current_xact_id_if_assigned() and first_registration_id=p_first;
$$;

create function private.is_rankedin_transfer_registration(p_registration uuid,p_event bigint,p_division uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select from private.rankedin_transfer_registration_context
    where transaction_id=pg_current_xact_id_if_assigned() and event_id=p_event and division_id=p_division
      and p_registration in (first_registration_id,second_registration_id)
  );
$$;

revoke all on function private.begin_rankedin_transfer_registrations(bigint,uuid,uuid,uuid),
  private.end_rankedin_transfer_registrations(uuid),
  private.is_rankedin_transfer_registration(uuid,bigint,uuid) from public,anon,authenticated,service_role;

-- The original deadline already allows signed-in platform admins to save late
-- provisional entries. The transfer runs as the service delegate of that admin.
-- Keep capacity, cancellation, payment integrity, activity and messaging
-- permissions in effect. The deferred partner notification sees both rows
-- because the pair is written in one statement.
do $transfer_triggers$
declare target record; definition text; patched text;
  marked_pending_insert text := $condition$
    TG_OP='INSERT' AND TG_RELID='public.event_registrations'::regclass
      AND NEW.status='registered' AND NEW.payment_status='pending'
      AND private.is_rankedin_transfer_registration(NEW.id,NEW.event_id,NEW.division_id)
  $condition$;
begin
  for target in
    select distinct p.oid::regprocedure as signature,p.prosecdef
    from pg_trigger t join pg_proc p on p.oid=t.tgfoid
    where t.tgrelid='public.event_registrations'::regclass and not t.tgisinternal
      and t.tgname in ('enforce_registration_deadline','convert_saved_registration_hold',
        'notify_registration_change','trigger_enqueue_partner')
  loop
    definition:=pg_get_functiondef(target.signature);
    -- An invoker legacy trigger can test the private marker only while running
    -- inside the transfer definer, which owns the helper. Ordinary invocations
    -- still run the original trigger, with its original privileges.
    patched:=regexp_replace(definition,'\mBEGIN\M',
      case when target.prosecdef then
        format('BEGIN%sIF %s THEN RETURN NEW; END IF;',E'\n  ',marked_pending_insert)
      else
        format('BEGIN%sIF current_user=%L THEN IF %s THEN RETURN NEW; END IF; END IF;',
          E'\n  ',current_user,marked_pending_insert)
      end,'i');
    if patched=definition then raise exception 'Could not scope roster transfer trigger %',target.signature; end if;
    execute patched;
  end loop;

  -- The service call carries the actual reviewed administrator in registered_by.
  -- Preserve ordinary activity logging and accurately attribute these inserts.
  if to_regprocedure('public.trg_log_event_registration_activity()') is not null then
    definition:=pg_get_functiondef('public.trg_log_event_registration_activity()'::regprocedure);
    patched:=regexp_replace(definition,'\mIF TG_OP = ''INSERT'' THEN',
      format('IF %s THEN v_email:=NEW.registered_by; v_role:=''ADMIN''; END IF;%sIF TG_OP = ''INSERT'' THEN',
        marked_pending_insert,E'\n    '),'i');
    if patched=definition then raise exception 'Could not attribute roster transfer registration activity'; end if;
    execute patched;
  end if;
end;
$transfer_triggers$;

-- Transferred pairs are pending in 4M while the organiser checks the original
-- payment records. Prevent a new Paystack checkout for these exact entries
-- until the competition handover is complete.
create function private.guard_rankedin_transfer_payment_initiation()
returns trigger language plpgsql security definer set search_path='' as $$
declare checkout_source text:=NEW.metadata->>'source';
begin
  if NEW.payment_type is distinct from 'event_entry_fee' or NEW.payment_method is distinct from 'paystack'
    or coalesce(NEW.status,'') not in ('pending','processing')
    or coalesce(checkout_source,'') not in ('manual_event','native_entry_balance','division_switch') then
    return NEW;
  end if;

  -- The preceding cancellation trigger serialises the manual-event and entry
  -- balance flows against Calendar. Use the same lock for a division switch.
  if checkout_source='division_switch' then
    perform 1 from public.calendar where id=NEW.event_id for update;
  end if;

  if exists (
    with checkout_entries as (
      select r.id,r.event_id,r.status,r.payment_status,r.is_test
      from private.host_division_move_checkout_contacts(NEW.event_id,NEW.metadata) contact
      join public.event_registrations r on r.event_id::text=contact.event_key
        and lower(btrim(r.email))=contact.email
        and (r.division_id::text=contact.division_key
          or (contact.division_key is null and lower(btrim(r.division))=contact.division_name))
      where checkout_source='manual_event'
      union all
      select r.id,r.event_id,r.status,r.payment_status,r.is_test
      from public.event_registrations r
      where checkout_source in ('native_entry_balance','division_switch')
        and r.event_id=NEW.event_id and r.id::text=NEW.metadata->>'registration_id'
    )
    select from checkout_entries entry
    join private.competition_roster_transfer_receipts transfer on transfer.event_id=entry.event_id
    cross join lateral jsonb_array_elements(transfer.pairs) pair
    where entry.status='registered' and entry.payment_status in ('pending','unpaid','failed')
      and coalesce(entry.is_test,false)=coalesce(NEW.is_test,false)
      and pair->'registrations' ? entry.id::text
      and not exists (select from private.event_competition_handovers h
        where h.event_id=transfer.event_id and h.provider_id=transfer.provider_id)
  ) then
    raise exception 'Contact the organiser to confirm payment for your transferred entry while the tournament is moving to 4M.'
      using errcode='23514';
  end if;
  return NEW;
end $$;

revoke all on function private.guard_rankedin_transfer_payment_initiation() from public,anon,authenticated,service_role;
create trigger guard_rankedin_transfer_payment_initiation before insert on public.payments
for each row execute function private.guard_rankedin_transfer_payment_initiation();

-- Enable transfer only once both registration and payment protections exist.
grant execute on function public.apply_admin_competition_roster_transfer(
  bigint,uuid,uuid,text,timestamptz,jsonb,text,text) to service_role;

notify pgrst,'reload schema';
