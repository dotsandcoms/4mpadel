-- Load this after the external handover fixtures and before the paid pair
-- engine. These trigger stand-ins use the guards already installed on native
-- registration functions in deployments with notifications enabled.
create temporary table fixture_paid_import_notifications(label text,registration_id uuid,actor text);

create function private.fixture_paid_import_deadline() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if TG_OP='INSERT' AND TG_RELID='public.event_registrations'::regclass
    AND NEW.status='registered' AND NEW.payment_status='pending'
    AND private.is_rankedin_transfer_registration(NEW.id,NEW.event_id,NEW.division_id)
  then return new; end if;
  if new.event_id=190 then raise exception 'Registration is closed' using errcode='23514'; end if;
  return new;
end $$;
create trigger enforce_registration_deadline before insert on public.event_registrations
for each row execute function private.fixture_paid_import_deadline();

create function private.fixture_paid_import_notifications() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if TG_OP='INSERT' AND TG_RELID='public.event_registrations'::regclass
    AND NEW.status='registered' AND NEW.payment_status='pending'
    AND private.is_rankedin_transfer_registration(NEW.id,NEW.event_id,NEW.division_id)
  then return new; end if;
  if new.event_id in (190,191) then
    insert into pg_temp.fixture_paid_import_notifications values (tg_name,new.id,new.email);
  end if;
  return new;
end $$;
create trigger notify_registration_change after insert on public.event_registrations
for each row execute function private.fixture_paid_import_notifications();
create trigger trigger_enqueue_partner after insert on public.event_registrations
for each row execute function private.fixture_paid_import_notifications();

create function private.convert_saved_registration_hold() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if TG_OP='INSERT' AND TG_RELID='public.event_registrations'::regclass
    AND NEW.status='registered' AND NEW.payment_status='pending'
    AND private.is_rankedin_transfer_registration(NEW.id,NEW.event_id,NEW.division_id)
  then return new; end if;
  if new.event_id in (190,191) then
    insert into pg_temp.fixture_paid_import_notifications values (tg_name,new.id,new.email);
  end if;
  return new;
end $$;
create trigger convert_saved_registration_hold after insert or update on public.event_registrations
for each row execute function private.convert_saved_registration_hold();

create function public.following_entry_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.event_id in (190,191) and new.payment_status='paid' then
    insert into pg_temp.fixture_paid_import_notifications values (tg_name,new.id,new.email);
  end if;
  return new;
end $$;
create trigger following_entry_changed after insert or update of payment_status,status,partner_email on public.event_registrations
for each row execute function public.following_entry_changed();

create function private.fixture_paid_import_activity() returns trigger
language plpgsql security definer set search_path='' as $$
declare log_actor text:=new.email;
begin
  if TG_OP='INSERT' AND TG_RELID='public.event_registrations'::regclass
    AND NEW.status='registered' AND NEW.payment_status='pending'
    AND private.is_rankedin_transfer_registration(NEW.id,NEW.event_id,NEW.division_id)
  then log_actor:=new.registered_by; end if;
  if new.event_id in (190,191) then
    insert into pg_temp.fixture_paid_import_notifications values (tg_name,new.id,log_actor);
  end if;
  return new;
end $$;
create trigger trg_event_registration_activity after insert on public.event_registrations
for each row execute function private.fixture_paid_import_activity();

-- The real partner trigger updates only the badge on the other registration.
-- This fixture also has an UPDATE-wide participant trigger, so it checks the
-- scoped bypass for installations where that badge can wake participant sync.
create function private.fixture_paid_import_partner_status() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.event_id in (190,191) and pg_trigger_depth()=1 then
    update public.event_registrations
    set partner_payment_status=new.payment_status
    where event_id=new.event_id and division_id=new.division_id and email=new.partner_email
      and partner_email=new.email and partner_payment_status is distinct from new.payment_status;
  end if;
  return new;
end $$;
create trigger fixture_paid_import_partner_status after insert on public.event_registrations
for each row execute function private.fixture_paid_import_partner_status();

\ir ../supabase/migrations/20261204084511_scope_paid_rankedin_import_triggers.sql

insert into public.calendar(id,event_name,slug,rankedin_id,is_manual) values
  (190,'Paid transfer trigger fixture','paid-transfer-trigger-fixture','8190',false),
  (191,'Ordinary paid registration fixture','ordinary-paid-registration-fixture',null,false);
insert into public.tournament_divisions(id,event_id,name,entry_limit) values
  (pg_temp.transfer_division(190),190,'Fixture Open',1),(pg_temp.transfer_division(191),191,'Fixture Open',2);
insert into public.tournament_participants(id,event_id,class_name,email,profile_id,is_paid,metadata) values
  ('c0000000-0000-4000-8000-000000000190',190,'Fixture Open','paid@fixture.invalid',1,true,'{"existing":"retain"}'),
  ('c0000000-0000-4000-8000-000000000191',190,'Fixture Open','pending@fixture.invalid',2,false,'{"existing":"retain"}'),
  ('c0000000-0000-4000-8000-000000000192',191,'Fixture Open','ordinary@fixture.invalid',3,false,'{"existing":"retain"}');
create temporary table fixture_paid_import_source as
select to_jsonb(p) snapshot from public.tournament_participants p where event_id=190;

do $$declare
  paid_id uuid:='b0000000-0000-4000-8000-000000000190';
  pending_id uuid:='b0000000-0000-4000-8000-000000000191';
  rejected_id uuid:='b0000000-0000-4000-8000-000000000192';
  div uuid:=pg_temp.transfer_division(190);
begin
  assert not has_function_privilege('authenticated','private.begin_rankedin_transfer_registrations(bigint,uuid,uuid,uuid)','execute');
  assert not has_function_privilege('service_role','private.begin_rankedin_transfer_registrations(bigint,uuid,uuid,uuid)','execute');
  perform private.begin_rankedin_transfer_registrations(190,div,paid_id,pending_id);
  begin
    insert into public.event_registrations(id,event_id,division_id,division,email,status,payment_status,payment_method)
    values (rejected_id,190,div,'Fixture Open','unmarked@fixture.invalid','registered','paid','manual');
    raise exception 'The late-registration check stopped working for unmarked registrations';
  exception when check_violation then
    assert sqlerrm='Registration is closed';
  end;
  insert into public.event_registrations(id,event_id,division_id,division,email,partner_email,status,payment_status,
    partner_payment_status,payment_method,registered_by)
  values
    (paid_id,190,div,'Fixture Open','paid@fixture.invalid','pending@fixture.invalid','registered','paid',
      'pending','manual','reviewer@fixture.invalid'),
    (pending_id,190,div,'Fixture Open','pending@fixture.invalid','paid@fixture.invalid','registered','pending',
      'pending',null,'reviewer@fixture.invalid');
  perform private.end_rankedin_transfer_registrations(paid_id);
  assert not exists(select from private.rankedin_transfer_registration_context);
  assert (select partner_payment_status from public.event_registrations where id=paid_id)='pending';
  assert (select partner_payment_status from public.event_registrations where id=pending_id)='paid';
  assert not exists(select from fixture_paid_import_notifications where label<>'trg_event_registration_activity');
  assert (select count(*) from fixture_paid_import_notifications
    where label='trg_event_registration_activity' and actor='reviewer@fixture.invalid')=2;
  assert not exists(
    (select to_jsonb(p) from public.tournament_participants p where event_id=190
      except select snapshot from fixture_paid_import_source)
    union all
    (select snapshot from fixture_paid_import_source
      except select to_jsonb(p) from public.tournament_participants p where event_id=190));

  perform private.begin_rankedin_transfer_registrations(190,div,rejected_id,gen_random_uuid());
  begin
    insert into public.event_registrations(id,event_id,division_id,division,email,status,payment_status,payment_method)
    values (rejected_id,190,div,'Fixture Open','over-capacity@fixture.invalid','registered','paid','manual');
    raise exception 'The division capacity check stopped working for marked registrations';
  exception when raise_exception then
    assert sqlerrm like 'Fixture Open is full%';
  end;
  perform private.end_rankedin_transfer_registrations(rejected_id);
end $$;

insert into public.event_registrations(id,event_id,division_id,division,email,status,payment_status,payment_method)
values ('b0000000-0000-4000-8000-000000000193',191,pg_temp.transfer_division(191),'Fixture Open',
  'ordinary@fixture.invalid','registered','paid','manual');
do $$begin
  assert (select count(*) from fixture_paid_import_notifications where registration_id='b0000000-0000-4000-8000-000000000193')=5;
  assert (select is_paid from public.tournament_participants where event_id=191 and email='ordinary@fixture.invalid');
end $$;

drop trigger enforce_registration_deadline on public.event_registrations;
drop trigger convert_saved_registration_hold on public.event_registrations;
drop trigger notify_registration_change on public.event_registrations;
drop trigger trigger_enqueue_partner on public.event_registrations;
drop trigger following_entry_changed on public.event_registrations;
drop trigger trg_event_registration_activity on public.event_registrations;
drop trigger fixture_paid_import_partner_status on public.event_registrations;
drop function private.fixture_paid_import_deadline(), private.fixture_paid_import_notifications(),
  private.convert_saved_registration_hold(), public.following_entry_changed(),
  private.fixture_paid_import_activity(), private.fixture_paid_import_partner_status();
select 'Verified exact paid transfer guards preserve capacity, participant records, normal notifications and partner badges' as result;
