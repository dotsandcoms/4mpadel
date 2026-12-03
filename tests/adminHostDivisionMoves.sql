\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database() not in ('fourm_admin_host_division_moves_test','fourm_host_division_move_receipts_test',
    'fourm_host_division_move_balance_test')
    or to_regclass('public.calendar') is not null then
    raise exception 'Use an explicitly named empty disposable host division move or receipt test database.';
  end if;
end $$;
\ir adminVerifiedPaidReplacement.sql

create extension dblink;
create table public.organisations(id uuid primary key,status text);
create table public.organisation_members(organisation_id uuid,user_email text,role text);
alter table public.calendar add column if not exists organisation_id uuid,add column if not exists event_name text default 'Fixture Open',
  add column if not exists is_manual boolean default true,add column if not exists is_league boolean default false,
  add column if not exists rankedin_id text,add column if not exists rankedin_url text,add column if not exists cancelled_at timestamptz,
  add column if not exists max_players integer,add column if not exists max_teams_capacity integer;
alter table public.tournament_divisions add column if not exists is_active boolean default true,
  add column if not exists cancelled_at timestamptz;
alter table public.players add column if not exists approved boolean default true,add column if not exists account_type text default 'player';
alter table public.draws add column scoring_rules jsonb default '{}',add column updated_at timestamptz default now(),
  add column generated_at timestamptz,add column published_at timestamptz,add column completed_at timestamptz;
create table public.draw_matches(id uuid primary key default gen_random_uuid(),draw_id uuid,event_id bigint,
  status text default 'pending',entry_one_id uuid,entry_two_id uuid,winner_entry_id uuid,result_type text,
  scheduled_start timestamptz,scheduled_end timestamptz);
create table public.draw_match_sets(match_id uuid,set_number integer);
create table public.tournament_draws(id uuid primary key default gen_random_uuid(),division_id uuid,metadata jsonb);
create table public.tournament_matches(id uuid primary key default gen_random_uuid(),division_id uuid,
  scheduled_time timestamptz,score text,winner_reg_id uuid,status text,team_1_reg_id uuid,team_2_reg_id uuid);
create table public.tournament_finalisations(event_id bigint,division_id uuid);
create table public.tournament_schedules(event_id bigint primary key,status text,fixtures jsonb,published_assignments jsonb);
create table private.host_rotation_draft_schedules(draw_id uuid,bookings jsonb);
create table private.native_team_leagues(event_id bigint primary key);
create table private.native_club_leagues(event_id bigint primary key);
create table public.tournament_participants(id uuid primary key default gen_random_uuid(),event_id bigint,full_name text,email text,
  class_name text,profile_id bigint,is_paid boolean,is_test boolean,last_synced_at timestamptz,metadata jsonb);
create table private.payment_paystack_splits(payment_id uuid,reference text);
create table private.event_checkout_holds(event_id bigint,email text,payment_id uuid,state text,expires_at timestamptz,division_id uuid);
create table public.rankedin_results_cache(event_id bigint,rankedin_id text,has_draw boolean,has_results boolean);
create function private.admin_migration_event_link(text,text,boolean,boolean) returns jsonb language sql stable as $$
  select jsonb_build_object('providerId',$1,'conflict',false)
$$;
create function private.event_handover_has_provider_publication(bigint,text) returns boolean language sql stable as $$
  select exists(select 1 from public.rankedin_results_cache where event_id=$1 and rankedin_id=$2 and (has_draw or has_results))
$$;
create or replace function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.uid() is not null and auth.email()<>'expired@example.invalid'
$$;
create or replace function public.can_manage_event(event_id bigint) returns boolean language sql stable as $$
  select auth.email()='admin@example.com' and $1=101 or exists (
    select 1 from public.calendar c join public.organisation_members m on m.organisation_id=c.organisation_id
    where c.id=$1 and lower(btrim(m.user_email))=lower(btrim(auth.email())) and m.role in ('owner','admin'))
$$;
\ir ../supabase/migrations/20261203100600_review_host_division_moves.sql
\ir ../supabase/migrations/20261203100700_host_division_move_receipts.sql
\ir ../supabase/migrations/20261203100800_host_division_move_emails.sql
\ir ../supabase/migrations/20261203100900_protect_host_division_move_checkout.sql
revoke all on public.payments from authenticated;

create function pg_temp.move_actor(p_email text) returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',md5(p_email)::uuid,
    'email',p_email||'@example.invalid','role','authenticated')::text,false)::text
$$;
create function pg_temp.host_review(p_event bigint,p_entries uuid[],p_target uuid,
  p_organisation uuid default md5('host')::uuid) returns jsonb language sql as $$
  select public.review_host_division_move(p_event,p_organisation,p_entries,p_target)
$$;
create function pg_temp.host_confirm(p_event bigint,p_entries uuid[],p_target uuid,p_token text) returns jsonb language sql as $$
  select public.confirm_host_division_move(p_event,md5('host')::uuid,p_entries,p_target,p_token)
$$;

insert into public.organisations values(md5('host')::uuid,'approved'),(md5('foreign')::uuid,'approved'),(md5('pending')::uuid,'pending');
insert into public.organisation_members values
  (md5('host')::uuid,'owner@example.invalid','owner'),(md5('host')::uuid,'coadmin@example.invalid','admin'),
  (md5('host')::uuid,'staff@example.invalid','staff'),(md5('host')::uuid,'expired@example.invalid','owner'),
  (md5('foreign')::uuid,'foreign@example.invalid','owner'),(md5('pending')::uuid,'owner@example.invalid','owner');
insert into public.calendar(id,organisation_id) select n,md5('host')::uuid from generate_series(201,208) n;
insert into public.calendar(id,organisation_id) values
  (9007199254740995,md5('host')::uuid),(211,md5('foreign')::uuid),(212,md5('pending')::uuid);
update public.calendar set is_quick_event=true,max_players=16 where id=202;
update public.calendar set is_weekly=true,max_teams_capacity=12 where id=203;
update public.calendar set is_manual=true,event_name='Fixture Open' where id>=201;
update public.calendar set rankedin_id='9472' where id=206;
insert into public.rankedin_results_cache values(206,'9472',true,false);
insert into private.native_team_leagues values(207);
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit)
select md5(id::text||'-source')::uuid,id,'Open',300,12 from public.calendar where id>=201
union all
select md5(id::text||'-target')::uuid,id,'Advanced',case when id=201 then 450 else 300 end,12 from public.calendar where id>=201;
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit) values(md5('201-unrelated')::uuid,201,'Mixed',300,12);
insert into public.draws(id,event_id,division_id,status,generated_at) values
  (md5('201-draft')::uuid,201,md5('201-source')::uuid,'draft',clock_timestamp()),
  (md5('201-unrelated-draw')::uuid,201,md5('201-unrelated')::uuid,'published',clock_timestamp());
insert into public.event_registrations(id,event_id,email,full_name,division,division_id,partner_email,partner_name,registered_by,payment_status)
values
  (md5('player-a')::uuid,201,'player-a@example.invalid','Player A','Open',md5('201-source')::uuid,'player-b@example.invalid','Player B','player-a@example.invalid','paid'),
  (md5('player-b')::uuid,201,'player-b@example.invalid','Player B','Open',md5('201-source')::uuid,'player-a@example.invalid','Player A','player-b@example.invalid','paid'),
  (md5('old-solo')::uuid,202,'old-solo@example.invalid','Legacy Solo','Open',null,null,null,'old-solo@example.invalid','pending');
insert into public.event_registrations(id,event_id,email,full_name,division,division_id,registered_by,payment_status)
select md5('player-'||id::text)::uuid,id,'entrant-'||id||'@example.invalid','Entrant '||id,'Open',
  md5(id::text||'-source')::uuid,'entrant-'||id||'@example.invalid','pending' from public.calendar where id>=203 and id<>208;
insert into public.event_registrations(id,event_id,email,full_name,division,division_id,partner_email,partner_name,registered_by,payment_status)
values
  (md5('mixed-a')::uuid,208,'mixed-a@example.invalid','Mixed A','Open',md5('208-source')::uuid,'mixed-b@example.invalid','Mixed B','mixed-a@example.invalid','pending'),
  (md5('mixed-b')::uuid,208,'mixed-b@example.invalid','Mixed B','Open',null,'mixed-a@example.invalid','Mixed A','mixed-b@example.invalid','pending');

-- Synthetic receipts exercise the installed immutable Paystack transfer and
-- compatible historical cover projection without any provider requests.
update private.security_release_state set integrity_enabled=false;
insert into public.payments(id,event_id,amount,status,payment_type,payment_method,reference,metadata) values
  (md5('verified-payer')::uuid,201,300,'success','event_entry_fee','paystack','FixtureHostQuoted',
    jsonb_build_object('source','manual_event','registrant_email','player-a@example.invalid','covers',
      jsonb_build_array(jsonb_build_object('type','entry','email','player-a@example.invalid','division','Open',
        'division_id',md5('201-source')::uuid)), 'division_entry_fees','{"Open":300}'::jsonb)),
  (md5('legacy-payer')::uuid,201,420,'success','event_entry_fee','eft','FixtureHistoricalEft',
    '{"covers":[{"type":"entry","email":"player-b@example.invalid","division":"Open"},{"type":"license","email":"player-b@example.invalid"}],"division_entry_fees":{"Open":300}}');
insert into private.event_checkout_security_quotes
select p.id,sha256(convert_to(private.checkout_cart(p)::text,'UTF8')),amount,amount,'ZAR',false,'[]',0,'[]'
from public.payments p where id=md5('verified-payer')::uuid;
update private.security_release_state set integrity_enabled=true;
insert into public.tournament_participants(event_id,full_name,email,class_name,is_paid,is_test,metadata)
values (201,'Player A','player-a@example.invalid','Open',true,false,jsonb_build_object('registration_id',md5('player-a')::uuid)),
  (201,'Player B','player-b@example.invalid','Open',true,false,'{}');

do $$begin
  assert not has_function_privilege('anon','public.review_host_division_move(bigint,uuid,uuid[],uuid)','EXECUTE');
  assert not has_function_privilege('service_role','public.confirm_host_division_move(bigint,uuid,uuid[],uuid,text)','EXECUTE');
  assert not has_function_privilege('authenticated','private.host_division_move_actor(bigint,uuid,boolean)','EXECUTE');
  assert not has_table_privilege('authenticated','public.payments','SELECT');
  assert not has_table_privilege('authenticated','private.host_division_move_emails','SELECT');
  assert not has_table_privilege('authenticated','private.host_division_move_balance_reviews','SELECT');
end $$;
set role authenticated;
select pg_temp.move_actor('staff');
select pg_temp.must_fail($$select pg_temp.host_review(201,array[md5('player-a')::uuid],md5('201-target')::uuid)$$,'owner or administrator');
select pg_temp.move_actor('expired');
select pg_temp.must_fail($$select pg_temp.host_review(201,array[md5('player-a')::uuid],md5('201-target')::uuid)$$,'active organiser');
select pg_temp.move_actor('foreign');
select pg_temp.must_fail($$select pg_temp.host_review(201,array[md5('player-a')::uuid],md5('201-target')::uuid,md5('foreign')::uuid)$$,'outside the reviewed organisation');
select pg_temp.move_actor('owner');
select pg_temp.must_fail($$select pg_temp.host_review(212,array[md5('player-212')::uuid],md5('212-target')::uuid,md5('pending')::uuid)$$,'approved host organisation');
select pg_temp.must_fail($$select pg_temp.host_review(201,array[md5('player-a')::uuid],md5('201-target')::uuid)$$,'reciprocal team');
select pg_temp.must_fail($$select pg_temp.host_review(201,array[md5('player-a')::uuid,md5('player-a')::uuid],md5('201-target')::uuid)$$,'both registrations');
select pg_temp.must_fail($$select pg_temp.host_review(206,array[md5('player-206')::uuid],md5('206-target')::uuid)$$,'published competition records');
select pg_temp.must_fail($$select pg_temp.host_review(207,array[md5('player-207')::uuid],md5('207-target')::uuid)$$,'active 4M tournament');

select pg_temp.host_review(201,array[md5('player-b')::uuid,md5('player-a')::uuid],md5('201-target')::uuid)
  as initial_host_move \gset
do $$declare edited jsonb:=pg_temp.host_review(201,array[md5('player-b')::uuid,md5('player-a')::uuid],md5('201-target')::uuid);
begin
  assert edited @> '{"eventId":"201","source":{"name":"Open","feeCents":30000},"target":{"name":"Advanced","feeCents":45000},"entries":[{"name":"Player B","paymentStatus":"paid","nextPaymentStatus":"pending"},{"name":"Player A","paymentStatus":"paid","nextPaymentStatus":"pending"}]}';
  assert edited#>>'{entries,0,id}'=md5('player-b')::uuid::text;
  assert edited::text not like '%@example.invalid%' and (edited->>'reviewToken')~'^[a-f0-9]{64}$';
end $$;
select pg_temp.move_actor('coadmin');
select pg_temp.must_fail(format(
  $$select pg_temp.host_confirm(201,array[md5('player-b')::uuid,md5('player-a')::uuid],md5('201-target')::uuid,%L)$$,
  :'initial_host_move'::jsonb->>'reviewToken'),'reviewed entries, divisions, or fees changed');
reset role;
update public.tournament_divisions set entry_fee=451 where id=md5('201-target')::uuid;
set role authenticated;
select pg_temp.move_actor('owner');
select pg_temp.must_fail(format(
  $$select pg_temp.host_confirm(201,array[md5('player-b')::uuid,md5('player-a')::uuid],md5('201-target')::uuid,%L)$$,
  :'initial_host_move'::jsonb->>'reviewToken'),'reviewed entries, divisions, or fees changed');
reset role;
update public.tournament_divisions set entry_fee=450 where id=md5('201-target')::uuid;
set role authenticated;
select pg_temp.host_review(201,array[md5('player-b')::uuid,md5('player-a')::uuid],md5('201-target')::uuid) as reviewed_host_pair \gset
select pg_temp.host_confirm(201,array[md5('player-b')::uuid,md5('player-a')::uuid],md5('201-target')::uuid,
  :'reviewed_host_pair'::jsonb->>'reviewToken') as confirmed_host_pair \gset
select (:'confirmed_host_pair'::jsonb=:'reviewed_host_pair'::jsonb||'{"moved":true}'::jsonb) as exact_receipt \gset
\if :exact_receipt
\else
  \echo The confirmed host pair receipt changed its reviewed scope.
  \quit 1
\endif
select public.get_host_division_move_notices(201,md5('host')::uuid,:'reviewed_host_pair'::jsonb->>'reviewToken') as saved_move_notices \gset
select (:'saved_move_notices'::jsonb @> '{"eventId":"201","pending":2,"accepted":0,"notices":[{"to":"player-a@example.invalid","fromDivision":"Open","toDivision":"Advanced","paymentPending":true},{"to":"player-b@example.invalid","fromDivision":"Open","toDivision":"Advanced","paymentPending":true}]}') as exact_notices \gset
\if :exact_notices
\else
  \echo The saved host move notices did not belong to the exact moved pair.
  \quit 1
\endif
reset role;
do $$begin
  assert (select count(*)=2 and bool_and(payment_status='pending') from public.event_registrations
    where event_id=201 and id in (md5('player-b')::uuid,md5('player-a')::uuid) and division_id=md5('201-target')::uuid);
  assert (select count(*)=2 and bool_and(not is_paid) from public.tournament_participants where event_id=201 and class_name='Advanced');
  assert (select count(*)=2 from private.host_division_move_balance_reviews where event_id=201 and target_division_id=md5('201-target')::uuid);
  assert (select amount=300 and metadata#>>'{covers,0,division}'='Open'
      and metadata#>>'{verified_entry_transfers,0,division}'='Advanced'
    from public.payments where id=md5('verified-payer')::uuid);
  assert (select amount=420 and metadata#>>'{covers,0,division}'='Advanced'
      and (metadata#>>'{division_entry_fees,Advanced}')::numeric=300 and metadata#>>'{covers,1,type}'='license'
    from public.payments where id=md5('legacy-payer')::uuid);
  assert (select scoring_rules->'host_division_move_roster_stale'='true'::jsonb from public.draws where id=md5('201-draft')::uuid);
  perform pg_temp.must_fail($q$update public.draws set status='published',published_at=now()
    where id=md5('201-draft')::uuid$q$,'Regenerate this draft');
end $$;
update public.draws set generated_at=clock_timestamp(),scoring_rules='{}' where id=md5('201-draft')::uuid;
update public.draws set status='published',published_at=now() where id=md5('201-draft')::uuid;

set role authenticated;
select pg_temp.host_review(202,array[md5('old-solo')::uuid],md5('202-target')::uuid)->>'reviewToken' as quick_token \gset
select pg_temp.host_confirm(202,array[md5('old-solo')::uuid],md5('202-target')::uuid,:'quick_token');
select pg_temp.host_review(203,array[md5('player-203')::uuid],md5('203-target')::uuid)->>'reviewToken' as weekly_token \gset
select pg_temp.host_confirm(203,array[md5('player-203')::uuid],md5('203-target')::uuid,:'weekly_token');
select pg_temp.host_review(203,array[md5('player-203')::uuid],md5('203-source')::uuid)->>'reviewToken' as move_back_token \gset
select pg_temp.host_confirm(203,array[md5('player-203')::uuid],md5('203-source')::uuid,:'move_back_token');
select pg_temp.must_fail(format(
  $$select pg_temp.host_confirm(203,array[md5('player-203')::uuid],md5('203-target')::uuid,%L)$$,:'weekly_token'),
  'reviewed entries, divisions, or fees changed');
select pg_temp.host_review(9007199254740995,array[md5('player-9007199254740995')::uuid],
  md5('9007199254740995-target')::uuid)->>'eventId' as exact_bigint \gset
select pg_temp.host_review(208,array[md5('mixed-b')::uuid,md5('mixed-a')::uuid],md5('208-target')::uuid)->>'reviewToken' as mixed_token \gset
select pg_temp.host_confirm(208,array[md5('mixed-b')::uuid,md5('mixed-a')::uuid],md5('208-target')::uuid,:'mixed_token');
reset role;
select (:'exact_bigint'='9007199254740995') as exact_identifier \gset
\if :exact_identifier
\else
  \echo The reviewed division move lost its exact Calendar event ID.
  \quit 1
\endif
do $$begin
  assert (select division_id=md5('202-target')::uuid and partner_email is null from public.event_registrations where id=md5('old-solo')::uuid);
  assert (select division_id=md5('203-source')::uuid from public.event_registrations where id=md5('player-203')::uuid);
  assert (select count(*)=2 and bool_and(partner_email is not null) from public.event_registrations
    where event_id=208 and division_id=md5('208-target')::uuid);
end $$;

insert into public.draws(id,event_id,division_id,status,generated_at) values
  (md5('204-draft')::uuid,204,md5('204-target')::uuid,'draft',now());
insert into public.draw_matches(id,draw_id) values(md5('204-fixture')::uuid,md5('204-draft')::uuid);
insert into public.tournament_schedules values(204,'draft','[]',jsonb_build_object(md5('204-fixture')::uuid::text,'reserved'));
insert into public.tournament_draws(division_id,metadata) values(md5('205-source')::uuid,'{}');
set role authenticated;
select pg_temp.must_fail($$select pg_temp.host_review(204,array[md5('player-204')::uuid],md5('204-target')::uuid)$$,'published timetable');
select pg_temp.must_fail($$select pg_temp.host_review(205,array[md5('player-205')::uuid],md5('205-target')::uuid)$$,'published draw');
reset role;
delete from public.tournament_schedules where event_id=204;
set role authenticated;
select pg_temp.host_review(204,array[md5('player-204')::uuid],md5('204-target')::uuid)->>'reviewToken' as race_token \gset
reset role;

-- A direct legacy publish bypasses the newer advisory lock but still shares
-- the affected draw row. The organiser transaction sees the committed publish.
select set_config('fixture.host_move_race_token',:'race_token',false);
do $$declare
  conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
    split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  waiter integer; blocked boolean:=false;
begin
  perform dblink_connect('move_publisher',conn);
  perform dblink_connect('move_waiter',conn);
  select pid into waiter from dblink('move_waiter','select pg_backend_pid()') d(pid integer);
  perform dblink_exec('move_publisher','begin');
  perform dblink_exec('move_publisher',$q$update public.draws set status='published',published_at=now()
    where id=md5('204-draft')::uuid$q$);
  perform dblink_exec('move_waiter','set role authenticated');
  perform dblink_exec('move_waiter',format('set request.jwt.claims=%L',
    jsonb_build_object('sub',md5('owner')::uuid,'email','owner@example.invalid','role','authenticated')::text));
  assert dblink_send_query('move_waiter',format($q$do $inner$begin
    begin
      perform public.confirm_host_division_move(204,md5('host')::uuid,array[md5('player-204')::uuid],md5('204-target')::uuid,%L);
    exception when serialization_failure then
      if sqlerrm like '%%published draw%%' then return; end if;
      raise;
    end;
    raise exception 'Move was allowed after publication.';
  end $inner$;$q$,current_setting('fixture.host_move_race_token')))=1;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(waiter))>0 then blocked:=true;exit;end if;
    perform pg_sleep(.01);
  end loop;
  assert blocked,'Move should wait for the concurrent draw publication row.';
  perform dblink_exec('move_publisher','commit');
  perform result from dblink_get_result('move_waiter') result(value text);
  perform dblink_disconnect('move_publisher');
  perform dblink_disconnect('move_waiter');
end $$;
do $$begin
  assert (select division_id=md5('204-source')::uuid from public.event_registrations where id=md5('player-204')::uuid);
end $$;

select :'saved_move_notices'::jsonb#>>'{notices,0,id}' as accepted_notice \gset
set role service_role;
select public.record_host_division_move_email(:'accepted_notice','fixture-provider-receipt')
  and public.record_host_division_move_email(:'accepted_notice','fixture-provider-receipt')
  and not public.record_host_division_move_email(:'accepted_notice','different-receipt') as exact_email_receipt \gset
reset role;
\if :exact_email_receipt
\else
  \echo A provider acceptance was not safely recorded for the exact notice.
  \quit 1
\endif
set role authenticated;
select pg_temp.move_actor('owner');
select public.get_host_division_move_notices(201,md5('host')::uuid,:'reviewed_host_pair'::jsonb->>'reviewToken')
  @> '{"accepted":1,"pending":1}' as email_retry \gset
\if :email_retry
\else
  \echo Expected one email to remain for independent retry.
  \quit 1
\endif
select pg_temp.move_actor('foreign');
select pg_temp.must_fail(format($q$select public.get_host_division_move_notices(201,md5('host')::uuid,%L)$q$,
  :'reviewed_host_pair'::jsonb->>'reviewToken'),'Current owner or administrator access');
reset role;

begin;
update private.security_release_state set integrity_enabled=false;
select pg_temp.must_fail($q$insert into public.payments(event_id,reference,amount,status,payment_type,payment_method,metadata)
  values(201,'FixtureFullFeeMustNotCharge',450,'processing','event_entry_fee','paystack',
    '{"source":"manual_event","covers":[{"type":"entry","email":" PLAYER-A@EXAMPLE.INVALID ","division":"Advanced"}]}')$q$,
  'reconcile only the outstanding difference');
update public.event_registrations set division='Mixed',division_id=md5('201-unrelated')::uuid,payment_status='failed'
  where id=md5('player-b')::uuid;
select pg_temp.must_fail($q$insert into public.payments(event_id,reference,amount,status,payment_type,payment_method,metadata)
  values(201,'FixtureUnresolvedCreditFollowsEntry',300,'processing','event_entry_fee','paystack',
    '{"source":"manual_event","registration_rows":[{"email":"player-b@example.invalid","division":"Mixed"}]}')$q$,
  'reconcile only the outstanding difference');
insert into public.payments(event_id,reference,amount,status,payment_type,payment_method,metadata)
  values(201,'UnrelatedFixtureEntry',450,'processing','event_entry_fee','paystack',
    '{"source":"manual_event","covers":[{"type":"entry","email":"unrelated@example.invalid","division":"Advanced"}]}'),
  (203,'StartedFixtureEntryBalance',50,'processing','event_entry_fee','paystack',
    jsonb_build_object('source','native_entry_balance','registration_id',md5('player-203')::uuid));
set local role authenticated;
select pg_temp.move_actor('owner');
select pg_temp.host_review(203,array[md5('player-203')::uuid],md5('203-target')::uuid)->>'reviewToken' as open_checkout_token \gset
select pg_temp.must_fail(format($q$select pg_temp.host_confirm(203,array[md5('player-203')::uuid],md5('203-target')::uuid,%L)$q$,
  :'open_checkout_token'),'An affected player has an open payment');
rollback;

\echo Approved organiser division move checks passed.
