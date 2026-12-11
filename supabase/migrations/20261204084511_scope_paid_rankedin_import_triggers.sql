-- An audited historical payment can be staged as paid. Keep the same exact
-- transaction, registration, event and division marker used for pending rows.
-- The transfer writes reciprocal rows together, so the deferred single-row
-- partner notification still sees the other registration.
do $paid_transfer_triggers$
declare
  target record;
  definition text;
  patched text;
  pending_guard text := $pattern$(NEW\.status='registered'[[:space:]]+AND[[:space:]]+)NEW\.payment_status='pending'([[:space:]]+AND[[:space:]]+private\.is_rankedin_transfer_registration\(NEW\.id,NEW\.event_id,NEW\.division_id\))$pattern$;
  paid_guard text := $replacement$\1(NEW.payment_status='pending' OR (NEW.payment_status='paid' AND NEW.payment_method='manual'))\2$replacement$;
  marked_insert text := $condition$
    TG_OP='INSERT' AND TG_RELID='public.event_registrations'::regclass
      AND NEW.status='registered' AND NEW.payment_status='paid' AND NEW.payment_method='manual'
      AND private.is_rankedin_transfer_registration(NEW.id,NEW.event_id,NEW.division_id)
  $condition$;
begin
  for target in
    select distinct p.oid::regprocedure as signature
    from pg_trigger t join pg_proc p on p.oid=t.tgfoid
    where t.tgrelid='public.event_registrations'::regclass and not t.tgisinternal
      and t.tgname in ('enforce_registration_deadline','convert_saved_registration_hold',
        'notify_registration_change','trigger_enqueue_partner','trg_event_registration_activity',
        'sync_verified_registration_participant')
  loop
    definition:=pg_get_functiondef(target.signature);
    patched:=regexp_replace(definition,pending_guard,paid_guard);
    if patched=definition then
      raise exception 'Could not extend the exact RankedIn transfer guard on %',target.signature;
    end if;

    -- The badge sync may update a paired row before a staged receipt exists.
    -- Leave imported participants and existing checkout holds in place.
    if target.signature in (to_regprocedure('private.sync_verified_registration_participant()'),
      to_regprocedure('private.convert_saved_registration_hold()')) then
      patched:=regexp_replace(patched,'\mBEGIN\M',$body$BEGIN
  IF TG_OP='UPDATE' AND TG_RELID='public.event_registrations'::regclass AND pg_trigger_depth()>1
    AND NEW.partner_payment_status IS DISTINCT FROM OLD.partner_payment_status
    AND to_jsonb(NEW)-array['partner_payment_status','updated_at']
      IS NOT DISTINCT FROM to_jsonb(OLD)-array['partner_payment_status','updated_at']
    AND private.is_rankedin_transfer_registration(NEW.id,NEW.event_id,NEW.division_id)
  THEN RETURN NEW; END IF;
$body$,'i');
    end if;
    execute patched;
  end loop;

  -- Native paid registrations normally publish a new following activity.
  -- A staged historical entry should not appear as a new announcement.
  if to_regprocedure('public.following_entry_changed()') is not null then
    definition:=pg_get_functiondef('public.following_entry_changed()'::regprocedure);
    patched:=regexp_replace(definition,'\mBEGIN\M',
      format('BEGIN%sIF %s THEN RETURN NEW; END IF;',E'\n  ',marked_insert),'i');
    if patched=definition then raise exception 'Could not scope following activity for a paid RankedIn transfer'; end if;
    execute patched;
  end if;
end
$paid_transfer_triggers$;
