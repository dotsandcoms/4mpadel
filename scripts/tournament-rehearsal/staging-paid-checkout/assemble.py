#!/usr/bin/env python3
"""Render the verified, fixture-scoped paid checkout SQL. Does not run psql."""

import argparse
from hashlib import sha256
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent
REPOSITORY = PACKAGE.parents[2]
SOURCES = {
    "integrity": (
        "mobile/supabase/migrations/20261111043810_verified_payment_and_registration_integrity.sql",
        "18816b67ceee77b6a8ea27f79fb86720e4619093bb5a3ada0b9e4e02355d0b32",
    ),
    "legacy_capacity": (
        "supabase/migrations/20261019050830_division_team_capacity.sql",
        "61be88b58f38120e04bd269f74be4d6d8570bce0b80ce85b3c9e9ff7f47a5393",
    ),
    "holds": (
        "supabase/migrations/20261117101743_paid_registration_checkout_holds.sql",
        "46b17407790b4ac15f7fb24c0c099107af40d5beed99f7a11727332e37e2648e",
    ),
    "pay_now": (
        "supabase/migrations/20261117105019_restore_existing_unpaid_entries_and_admin_access.sql",
        "6bab3cdfc580f1a2fce14f496acab19908c93e1442ab54dc859d45c236a7794a",
    ),
    "reserve": (
        "supabase/migrations/20261117133715_direct_link_manual_event_checkout.sql",
        "9e1ea0f894f9f3d056d9cab4f0484bd9675a7b863592a7ceb48521acdc229a0a",
    ),
    "references": (
        "supabase/migrations/20261119092755_native_paystack_reference_aliases.sql",
        "111a29bfefe3a32ebb4ebe03d3d1e4a48294ce5a0c5eee3a7dcc8c2a032201ad",
    ),
    "calendar_flag": (
        "supabase/migrations/20261127092020_isolate_organisation_paystack_checkout.sql",
        "3dda519587ecc527751fa686552513063cc2b9e9098e88d4180d12dfdacb31f2",
    ),
    "finalizer": (
        "supabase/migrations/20261130053942_verified_checkout_partner_entries.sql",
        "0dcd7c3e9216b9b852639c723649764fe4eb802329f997557454174eb87a5183",
    ),
}


def source(key):
    path, digest = SOURCES[key]
    raw = (REPOSITORY / path).read_bytes()
    if sha256(raw).hexdigest() != digest:
        raise ValueError(f"Reviewed checkout source changed: {path}")
    return raw.decode("utf-8")


def between(text, start, end):
    first = text.index(start)
    return text[first:text.index(end, first + len(start))].rstrip()


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Expected one reviewed checkout anchor: {old}")
    return text.replace(old, new)


def scoped_trigger(sql, function):
    first = sql.index(function)
    body = sql.index("\nbegin\n", first) + len("\nbegin\n")
    return sql[:body] + " if not private.is_staging_paid_checkout_event(new.event_id) then return new; end if;\n" + sql[body:]


def render():
    flag = "ALTER TABLE public.calendar ADD COLUMN paystack_subaccount_checkout boolean NOT NULL DEFAULT false;"
    if source("calendar_flag").splitlines().count(flag) != 1:
        raise ValueError("The exact false-default Staging routing flag was unavailable")

    integrity_source = source("integrity")
    integrity = between(integrity_source, "create function private.finance_event", "create function private.guard_player_server_fields")
    integrity = replace_once(
        integrity, "insert into private.security_release_state(id) values(true);",
        "insert into private.security_release_state(id,integrity_enabled) values(true,true);",
    )
    integrity = replace_once(
        integrity, " if not (select integrity_enabled from private.security_release_state where id) then return new; end if;\n new.metadata:=",
        """ if not private.is_staging_paid_checkout_event(new.event_id) then
  if new.metadata ? 'staging_payer_auth_id' then raise exception 'Use the enrolled Staging test tournament.' using errcode='42501'; end if;
  return new;
 end if;
 if not private.worker_write() then raise exception 'Use verified test checkout for this tournament.' using errcode='42501'; end if;
 perform private.require_staging_paid_checkout(new.event_id,new.player_id,new.is_test,new.metadata);
 if not (select integrity_enabled from private.security_release_state where id) then return new; end if;
 new.metadata:=""",
    )
    integrity = scoped_trigger(integrity, "create function private.guard_registration_integrity()")
    integrity = scoped_trigger(integrity, "create function private.sync_registration_partner_status()")
    verification = between(integrity_source, "create function public.payment_verification_context", "-- Maintain the legacy roster")
    verification = replace_once(
        verification, " if p.id is null then raise exception 'Checkout not found.' using errcode='22023'; end if;",
        """ if p.id is null or not private.is_staging_paid_checkout_event(p.event_id) then
  raise exception 'Checkout not found.' using errcode='22023';
 end if;
 perform private.require_staging_paid_checkout(p.event_id,p.player_id,p.is_test,p.metadata);""",
    )
    verification = replace_once(
        verification, " select * into q from private.event_checkout_security_quotes where payment_id=p.id;",
        """ select * into q from private.event_checkout_security_quotes where payment_id=p.id;
 if not found then raise exception 'The verified test checkout quote is missing.' using errcode='22023'; end if;""",
    )

    holds = between(source("holds"), "create table private.event_checkout_policy", "create function private.reserve_checkout_holds")
    reserve = between(source("reserve"), "create or replace function private.reserve_checkout_holds", "notify pgrst")
    reserve = replace_once(
        reserve, "  incoming:=jsonb_populate_record(null::public.event_registrations,item);",
        """  incoming:=jsonb_populate_record(null::public.event_registrations,item);
  if not private.is_staging_paid_checkout_event(incoming.event_id) then
   raise exception 'Choose the enrolled Staging tournament.' using errcode='42501';end if;""",
    )
    legacy = between(source("legacy_capacity"), "CREATE OR REPLACE FUNCTION private.reserve_division_places_before_payment()", "CREATE TRIGGER reserve_division_places_before_payment")
    legacy = replace_once(
        legacy, "BEGIN\n    IF NEW.status",
        """BEGIN
    -- A validated Staging receipt uses the separate private hold trigger.
    IF NEW.metadata ? 'staging_payer_auth_id' THEN RETURN NEW; END IF;
    IF NEW.status""",
    )
    pay_now = between(source("pay_now"), "create or replace function private.require_paid_online_registration", "-- A public roster")
    pay_now = scoped_trigger(pay_now, "create or replace function private.require_paid_online_registration")

    references = between(source("references"), "create table private.native_checkout_references", "notify pgrst")
    references = replace_once(
        references, "declare payment public.payments;\nbegin",
        """declare payment public.payments;
begin
    perform private.require_staging_paid_checkout(p_event_id,p_player_id,p_is_test,p_metadata);
    perform private.require_staging_paid_checkout_open(p_event_id,p_metadata);
    if p_gateway_reference is not distinct from p_app_reference
      or left(p_app_reference,16) is distinct from ('MOBILE-' || left(p_metadata->>'staging_payer_auth_id',8) || '-') then
      raise exception 'Choose a named receipt for the designated fictional payer.' using errcode='42501';
    end if;""",
    )
    references = replace_once(
        references,
        "    where reference = p_reference and payment_type = 'event_entry_fee' and metadata->>'source' = 'manual_event'",
        """    where reference = p_reference and payment_type = 'event_entry_fee' and metadata->>'source' = 'manual_event'
      and is_test is true and private.is_staging_paid_checkout_event(event_id)""",
    )
    references = references.replace(
        " where reference=private.native_checkout_gateway_reference(p_reference) and (",
        """ where reference=private.native_checkout_gateway_reference(p_reference)
  and is_test is true and private.is_staging_paid_checkout_event(event_id) and (""",
    )
    finalizer = between(source("finalizer"), "create or replace function public.finalize_paid_event_checkout", "revoke all on function")
    finalizer = replace_once(finalizer, "public.finalize_paid_event_checkout", "private.finalize_standard_event_checkout")

    return "\n\n".join([
        (PACKAGE / "guard.sql").read_text(),
        flag, (PACKAGE / "scope.sql").read_text(), integrity, verification, holds, reserve, legacy,
        pay_now, references, finalizer, (PACKAGE / "workers.sql").read_text(),
        (PACKAGE / "verify.sql").read_text(),
    ]) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New file for the verified Staging SQL")
    args = parser.parse_args()
    sql = render()
    with args.output.open("x", encoding="utf-8", newline="\n") as artifact:
        artifact.write(sql)


if __name__ == "__main__":
    main()
