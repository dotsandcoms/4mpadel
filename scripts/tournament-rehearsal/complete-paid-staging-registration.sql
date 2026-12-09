\set ON_ERROR_STOP on
begin;
set local search_path = pg_catalog;
set local lock_timeout = '5s';
set local statement_timeout = '25s';

select coalesce((
    current_database() = 'postgres' and :'DBNAME' = 'postgres'
    and ((:'HOST' = 'db.cefmzkwabdqqoagxhekc.supabase.co' and :'USER' = 'postgres')
      or (:'HOST' ~ '^[a-z0-9-]+\.pooler\.supabase\.com$' and :'USER' = 'postgres.cefmzkwabdqqoagxhekc'))
  ) or (
    current_database() = 'fourm_staging_paid_checkout_test' and inet_server_addr() is null
    and current_setting('fourm.disposable_fixture',true) = 'on'
  ),false) as handoff_verified_target \gset

\if :handoff_verified_target
\else
do $$ begin raise exception 'Use the verified isolated 4M Staging database.' using errcode='55000'; end $$;
\endif

select set_config('fourm.paid_handoff_input', jsonb_build_object(
  'eventId', :'handoff_event_id', 'slug', :'handoff_slug', 'payerAuthId', :'handoff_payer_auth_id'
)::text,true) as handoff_input \gset

do $handoff$
declare
  input jsonb := current_setting('fourm.paid_handoff_input')::jsonb;
  fixture_event_id bigint;
  fixture public.calendar;
  division public.tournament_divisions;
  receipt public.payments;
  prefix text;
  fixture_payer_email text;
  fixture_partner_email text;
  fixture_organiser_email text;
  payer_user uuid;
  access_grant uuid;
  previous_paid_rows jsonb;
  previous_grant jsonb;
  previous_access_settings jsonb;
  division_count integer;
  existing_count integer;
  already_completed boolean;
  cutoff timestamptz := transaction_timestamp() - interval '1 second';
begin
  if not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or coalesce(input->>'eventId','') !~ '^[1-9][0-9]{8,9}$'
    or coalesce(input->>'slug','') !~ '^paid-rehearsal-[a-z0-9]+(-[a-z0-9]+)*-[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(input->>'payerAuthId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception 'Choose the exact enrolled fictional Staging tournament and payer.' using errcode='42501';
  end if;
  fixture_event_id := (input->>'eventId')::bigint;
  payer_user := (input->>'payerAuthId')::uuid;
  prefix := 'rehearsal-' || substr(input->>'slug',length('paid-rehearsal-')+1) || '-';
  fixture_payer_email := prefix || '001@example.test';
  fixture_partner_email := prefix || '002@example.test';
  fixture_organiser_email := prefix || 'organiser@example.test';

  if not private.is_staging_paid_checkout_event(fixture_event_id) then
    raise exception 'Choose the exact enrolled fictional Staging tournament and payer.' using errcode='42501';
  end if;
  select c.* into fixture from public.calendar c
    join public.organisations o on o.id=c.organisation_id
    where c.id=fixture_event_id and c.slug=input->>'slug' and c.event_name='Fictional paid tournament rehearsal'
      and c.is_manual is true and c.is_visible is true and c.is_weekly is false and c.is_quick_event is false
      and c.is_league is false and c.series_id is null and c.sanction_status='approved' and c.event_status='active'
      and c.payment_method='platform' and c.allow_payments is true and c.paystack_subaccount_checkout is false
      and c.weekly_payment_policy='pay_now' and c.registration_access in ('code','public')
      and nullif(btrim(to_jsonb(c)->>'rankedin_id'),'') is null
      and nullif(btrim(to_jsonb(c)->>'rankedin_url'),'') is null
      and o.status='approved' and o.slug=c.slug||'-host' and o.contact_email=fixture_organiser_email
      and exists(select from public.organisation_members m where m.organisation_id=o.id
        and m.user_email=fixture_organiser_email and m.role='owner')
    for update of c;

  if not found or not exists (select from auth.users u where u.id=payer_user and u.email=fixture_payer_email
    and u.email_confirmed_at is not null and u.deleted_at is null and u.is_anonymous is not true
    and (u.banned_until is null or u.banned_until<=now())) then
    raise exception 'Choose the exact enrolled fictional Staging tournament and payer.' using errcode='42501';
  end if;

  select count(*) into division_count from public.tournament_divisions d where d.event_id=fixture.id;
  select d.* into division from public.tournament_divisions d where d.event_id=fixture.id and d.name='Men Open'
    and d.format='doubles' and d.entry_limit=4 and d.is_active is true and d.license_required is true for update;
  if division_count<>1 or division.id is null or
    (select count(*) from generate_series(1,8) n join public.players p
      on p.email=prefix||lpad(n::text,3,'0')||'@example.test'
      and p.id=1200000000+((hashtextextended(fixture.slug,1)&9223372036854775807)%150000000)+n
      and p.name='Fictional paid rehearsal player '||lpad(n::text,3,'0')
      and p.approved is true)<>8 then
    raise exception 'The expected fictional pairs or the four-team division changed.' using errcode='55000';
  end if;

  -- The worker locks a receipt before the Calendar. Avoid waiting for that
  -- receipt while holding the Calendar lock and fail atomically on contention.
  perform 1 from public.payments p where p.event_id=fixture.id order by p.id for update nowait;
  if (select count(*) from public.payments p where p.event_id=fixture.id and p.status='success')<>1
    or exists(select from public.payments p where p.event_id=fixture.id
      and (p.is_test is distinct from true or coalesce(p.status,'') not in ('success','failed','abandoned','cancelled')))
    or exists(select from private.event_checkout_holds h where h.event_id=fixture.id and h.state='active' and h.expires_at>now()) then
    raise exception 'Reconcile the test payment and any open checkout attempts before continuing.' using errcode='55000';
  end if;

  select p.* into receipt from public.payments p
    join private.event_checkout_security_quotes q on q.payment_id=p.id
    join private.native_checkout_references reference on reference.payment_id=p.id
    join public.players payer_profile on payer_profile.id=p.player_id and payer_profile.email=fixture_payer_email
    where p.event_id=fixture.id and p.status='success' and p.is_test is true
      and p.payment_type='event_entry_fee' and p.payment_method='paystack' and p.currency='ZAR'
      and p.metadata->>'registrations_persisted'='true'
      and p.metadata->>'registration_review_required' is distinct from 'true'
      and p.metadata->>'staging_payer_auth_id'=payer_user::text
      and p.reference ~ '^MOBILE-[A-Z0-9][A-Z0-9-]{0,35}-[0-9]{23}$'
      and q.is_test is true and q.currency='ZAR' and q.license_amount=0
      and q.original_amount=p.amount and q.required_amount>0 and q.original_amount>=q.required_amount
      and q.cart_hash=sha256(convert_to(private.checkout_cart(p)::text,'UTF8'))
      and starts_with(reference.app_reference,'MOBILE-'||left(payer_user::text,8)||'-');

  if not found then
    raise exception 'Use the reconciled two-player test receipt for the designated payer.' using errcode='55000';
  end if;
  perform private.require_staging_paid_checkout(fixture.id,receipt.player_id,receipt.is_test,receipt.metadata);

  if (select array_agg(item->>'email' order by item->>'email')
        from jsonb_array_elements(receipt.metadata->'covers') item) is distinct from array[fixture_payer_email,fixture_partner_email]
    or (select count(*) from private.event_checkout_holds h
        where h.payment_id=receipt.id and h.event_id=fixture.id and h.division_id=division.id
          and h.owner_email=fixture_payer_email and h.email in (fixture_payer_email,fixture_partner_email) and h.state='converted')<>2
    or (select count(*) from private.event_checkout_holds h where h.payment_id=receipt.id)<>2 then
    raise exception 'The verified receipt must cover the two nominated players and their converted holds.' using errcode='55000';
  end if;

  select g.id,to_jsonb(g) into access_grant,previous_grant from public.event_access_grants g
    where g.id::text=receipt.metadata#>>'{registration_rows,0,access_grant_id}'
      and g.event_id=fixture.id and g.user_id=payer_user for share nowait;
  select to_jsonb(a) into previous_access_settings from public.event_access_settings a
    where a.event_id=fixture.id for share nowait;
  if access_grant is null
    or exists (select from jsonb_array_elements(receipt.metadata->'registration_rows') item
      where item->>'access_grant_id' is distinct from access_grant::text)
    or previous_access_settings is null
    or (select count(*) from public.event_registrations r where r.event_id=fixture.id and r.division_id=division.id
      and r.email in (fixture_payer_email,fixture_partner_email) and r.partner_email=case r.email when fixture_payer_email then fixture_partner_email else fixture_payer_email end
      and r.status='registered' and r.payment_status='paid' and r.partner_payment_status='paid' and r.is_test is true
      and r.registered_by=fixture_payer_email and r.payment_method='paystack' and r.access_grant_id=access_grant)<>2 then
    raise exception 'The two paid test registrations and their original code grant must be intact.' using errcode='55000';
  end if;

  select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.id) into previous_paid_rows
    from public.event_registrations r where r.event_id=fixture.id and r.email in (fixture_payer_email,fixture_partner_email);

  select count(*) into existing_count from public.event_registrations r where r.event_id=fixture.id;
  already_completed := fixture.registration_access='public';
  if already_completed then
    if not (fixture.registration_closes_at<=now() and division.entries_close_at<=now()
       and fixture.allow_payments_after_close is false) or existing_count<>8
       or (select count(*) from generate_series(3,8) n join public.event_registrations r
        on r.event_id=fixture.id and r.division_id=division.id
        and r.email=prefix||lpad(n::text,3,'0')||'@example.test'
        and r.partner_email=prefix||lpad((case when n%2=1 then n+1 else n-1 end)::text,3,'0')||'@example.test'
        and r.status='registered' and r.payment_status='comped' and r.partner_payment_status='comped'
        and r.is_test is true and r.registered_by=fixture_organiser_email and r.payment_method='manual')<>6 then
      raise exception 'The public rehearsal state does not match a completed registration handoff.' using errcode='55000';
    end if;
  else
    if existing_count<>2 or exists(select from public.draws d where d.event_id=fixture.id)
      or exists(select from pg_trigger t where t.tgrelid='public.event_registrations'::regclass
        and t.tgname='trigger_enqueue_partner' and t.tgenabled<>'D') then
      raise exception 'Handoff requires only the verified pair, no saved draw, and dormant partner notifications.' using errcode='55000';
    end if;

    -- Use the offline path only inside this transaction. Code settings and
    -- the original grant remain available as checkout evidence.
    update public.calendar set registration_access='public',
        registration_closes_at=greatest(fixture.registration_closes_at,transaction_timestamp()+interval '1 minute')
      where id=fixture.id;
    update public.tournament_divisions set entries_close_at=greatest(division.entries_close_at,transaction_timestamp()+interval '1 minute')
      where id=division.id;

    insert into public.event_registrations(event_id,division_id,division,email,full_name,partner_email,partner_name,
        status,payment_status,partner_payment_status,payment_method,is_test,registered_by)
      select fixture.id,division.id,division.name,p.email,p.name,teammate.email,teammate.name,
        'registered','comped','comped','manual',true,fixture_organiser_email
      from generate_series(3,8) n
      join public.players p on p.email=prefix||lpad(n::text,3,'0')||'@example.test'
      join public.players teammate on teammate.email=prefix||lpad((case when n%2=1 then n+1 else n-1 end)::text,3,'0')||'@example.test'
      order by n;
    if (select count(*) from public.event_registrations r where r.event_id=fixture.id and r.division_id=division.id
       and r.status='registered' and r.is_test is true and r.payment_status='comped' and r.partner_payment_status='comped'
       and r.payment_method='manual' and r.registered_by=fixture_organiser_email)<>6 then
      raise exception 'The six complimentary registrations did not match the fictional fixture.' using errcode='55000';
    end if;

    update public.tournament_divisions set entries_close_at=least(division.entries_close_at,cutoff) where id=division.id;
    update public.calendar set registration_closes_at=least(fixture.registration_closes_at,cutoff),
        allow_payments_after_close=false where id=fixture.id;
  end if;

  if not exists(select from public.calendar c join public.tournament_divisions d on d.event_id=c.id
    where c.id=fixture.id and d.id=division.id and c.registration_access='public'
      and c.registration_closes_at<=now() and d.entries_close_at<=now() and c.allow_payments_after_close is false
      and (to_jsonb(c)-array['registration_access','registration_closes_at','allow_payments_after_close','updated_at'])
        = (to_jsonb(fixture)-array['registration_access','registration_closes_at','allow_payments_after_close','updated_at'])
      and (to_jsonb(d)-array['entries_close_at','updated_at']) = (to_jsonb(division)-array['entries_close_at','updated_at'])) then
    raise exception 'The fixture did not close registration with its other event and division settings intact.' using errcode='55000';
  end if;
  if to_jsonb(receipt) is distinct from (select to_jsonb(p) from public.payments p where p.id=receipt.id)
    or previous_grant is distinct from (select to_jsonb(g) from public.event_access_grants g where g.id=access_grant)
    or previous_access_settings is distinct from (select to_jsonb(a) from public.event_access_settings a where a.event_id=fixture.id)
    or previous_paid_rows is distinct from (
      select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.id)
      from public.event_registrations r where r.event_id=fixture.id and r.email in (fixture_payer_email,fixture_partner_email)
    ) then
    raise exception 'The existing paid entries, receipt and code grant must be preserved.' using errcode='55000';
  end if;

  perform set_config('fourm.paid_handoff_receipt',jsonb_build_object(
    'eventId',fixture.id::text,'slug',fixture.slug,'paid',2,'comped',6,'teams',4,
    'registrationClosed',true,'publicReadback',true,'alreadyCompleted',already_completed
  )::text,true);
end
$handoff$;

select current_setting('fourm.paid_handoff_receipt') as paid_handoff_receipt \gset
commit;
select :'paid_handoff_receipt'::jsonb;
