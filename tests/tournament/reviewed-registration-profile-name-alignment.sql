-- A closed fictional paid roster enters the same 4M draw pipeline after a
-- display-name correction. All fixture changes roll back before the normal
-- composed checkout, draw, scoring and award regression continues.
\if :{?registration_profile_alignment_migration}
\else
\set registration_profile_alignment_migration supabase/migrations/20261210111926_reviewed_registration_profile_name_alignment.sql
\endif
-- The composed fixture already has the paid checkout predecessor. Supply only
-- the existing refund and protected event-activity contracts it does not install.
create function private.admin_module(p_tab text)
returns boolean language sql stable security definer set search_path='' as $$
  select private.permission_actor_active() and (
    public.is_super_admin(auth.email()) or exists (
      select from public.admin_sidebar_permissions a where lower(a.email)=lower(auth.email())
        and (a.role='super_admin' or p_tab=any(a.allowed_tabs))
    )
  )
$$;
revoke all on function private.admin_module(text) from public,anon,authenticated,service_role;
alter table public.event_registrations add column refunded_at timestamptz,
  add column refund_amount numeric default 0;
create table public.payment_refunds(
  id uuid primary key default gen_random_uuid(),
  payment_id uuid references public.payments(id),
  event_registration_id uuid references public.event_registrations(id),
  amount numeric,
  status text,
  metadata jsonb default '{}'
);
create table public.event_activity_log(
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null references public.calendar(id),
  actor_email text,
  actor_role text not null,
  action text not null,
  category text not null,
  summary text not null,
  details jsonb default '{}'
);
create function public._insert_event_activity(p_event_id bigint,p_actor_email text,p_actor_role text,
  p_action text,p_category text,p_summary text,p_details jsonb default '{}')
returns uuid language sql security definer set search_path='' as $$
  insert into public.event_activity_log(event_id,actor_email,actor_role,action,category,summary,details)
  values(p_event_id,nullif(p_actor_email,''),coalesce(nullif(p_actor_role,''),'SYSTEM'),p_action,
    coalesce(nullif(p_category,''),'SYSTEM'),p_summary,coalesce(p_details,'{}'))
  returning id
$$;
alter table public.payment_refunds enable row level security;
alter table public.event_activity_log enable row level security;
revoke all on public.payment_refunds,public.event_activity_log from public,anon,authenticated,service_role;
revoke all on function public._insert_event_activity(bigint,text,text,text,text,text,jsonb)
  from public,anon,authenticated,service_role;
\ir ../../supabase/migrations/20261204083431_calendar_handover_payment_transfer_ledger.sql
create function private.convert_saved_registration_hold() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.status='registered' then
  update private.event_checkout_holds set state='converted' where event_id=new.event_id and email=lower(trim(new.email))
   and (division_id=new.division_id or division=new.division) and state='active';
 end if;
 return new;
end $$;
revoke all on function private.convert_saved_registration_hold() from public,anon,authenticated,service_role;
create trigger convert_saved_registration_hold after insert or update on public.event_registrations for each row execute function private.convert_saved_registration_hold();
\i :registration_profile_alignment_migration

do $$ begin
  assert current_database()='fourm_prod_finish_fixture';
  assert has_function_privilege('authenticated',
    'public.admin_align_registration_profile_name(bigint,uuid,bigint,text,jsonb)','execute');
  assert not has_function_privilege('anon',
    'public.admin_align_registration_profile_name(bigint,uuid,bigint,text,jsonb)','execute');
end $$;

savepoint registration_profile_alignment;
select test_fixture.claims(6,6) as claims \gset
update public.players set name=case id
  when 3002 then 'Corrected paid entrant'
  when 3004 then 'Corrected complimentary entrant' end
where id in (3002,3004);

-- Simulate a historical import where a single paid or complimentary entry
-- holds both team members and the second payment badge is stored on that row.
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_visible,
  payment_method,allow_payments,registration_closes_at)
values (940057,'Fictional legacy entry-name correction',current_date,current_date,'Fixture courts','fictional-legacy-name-alignment',
  true,test_fixture.draw_object(101),true,'platform',true,now()+interval '1 hour');
insert into public.tournament_divisions(id,event_id,name,format,gender,entry_fee,license_required)
values (test_fixture.draw_object(267),940057,'Legacy Paid','doubles','men',100,false),
       (test_fixture.draw_object(268),940057,'Legacy Comped','doubles','men',100,false);
-- The original older row predates this trigger. Do not change application
-- trigger behavior for the RPC under test.
alter table public.event_registrations disable trigger guard_registration_integrity;
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,partner_email,partner_name,
  payment_status,partner_payment_status,payment_method,registered_by,pay_token,phone,tshirt_size)
values (test_fixture.draw_object(26801),940057,test_fixture.draw_object(267),'Legacy Paid',
  'operator-32@example.invalid','Legacy receipt display name','operator-31@example.invalid','Legacy paid partner label',
  'paid','paid','paystack','operator-31@example.invalid',test_fixture.draw_object(26811),'0110000001','M'),
       (test_fixture.draw_object(26802),940057,test_fixture.draw_object(268),'Legacy Comped',
  'operator-34@example.invalid','Legacy complimentary display name','operator-33@example.invalid','Legacy comped partner label',
  'comped','comped','manual','operator-33@example.invalid',test_fixture.draw_object(26812),'0110000002','S');
alter table public.event_registrations enable trigger guard_registration_integrity;
update public.calendar set registration_closes_at=now()-interval '1 day' where id=940057;
insert into public.payments(id,player_id,event_id,amount,status,payment_type,payment_method,reference,metadata)
values (test_fixture.draw_object(26901),3001,940057,200,'success','event_entry_fee','paystack','fixture-legacy-name-receipt',
  jsonb_build_object('registration_id',test_fixture.draw_object(26801),'email','operator-31@example.invalid',
    'original_trx',jsonb_build_object('metadata',jsonb_build_object('covers',jsonb_build_array(
      jsonb_build_object('type','entry','email','operator-32@example.invalid','division','Legacy Paid'),
      jsonb_build_object('type','license','email','operator-32@example.invalid'))))));

insert into private.verified_payment_entry_transfers(payment_id,registration_id,cover_position,event_id,division_id,division,email)
values (test_fixture.draw_object(26901),test_fixture.draw_object(26801),1,940057,test_fixture.draw_object(267),
  'Legacy Paid','operator-32@example.invalid');
create temp table name_alignment_transfers_before as
select to_jsonb(t) snapshot,t.xmin::text row_version from private.verified_payment_entry_transfers t;

create temp table registration_name_alignment_inputs(id uuid primary key, event_id bigint, player_id bigint, expected jsonb);
grant select on registration_name_alignment_inputs to authenticated;
insert into registration_name_alignment_inputs
select r.id,r.event_id,p.id,jsonb_build_object('entry_name',r.full_name,'entry_email',r.email,
  'profile_name',p.name,'profile_email',p.email,'division',r.division,'division_id',r.division_id)
from public.event_registrations r join public.players p on p.email=r.email
where (r.event_id=940051 and p.id=3002) or (r.event_id=940057 and p.id in (3002,3004));

create temp table name_alignment_roster_before as
select r.id,to_jsonb(r) snapshot,r.xmin::text row_version from public.event_registrations r
where r.event_id in (940051,940057);
create temp table name_alignment_payment_before as
select to_jsonb(p) snapshot,p.xmin::text row_version from public.payments p where p.event_id in (940051,940057);
create temp table name_alignment_quotes_before as
select to_jsonb(q) snapshot,q.xmin::text row_version from private.event_checkout_security_quotes q
join public.payments p on p.id=q.payment_id where p.event_id=940051;
-- An expired checkout is still stored as active until routine cleanup.
update private.event_checkout_holds set state='active',expires_at=now()-interval '1 minute'
where event_id=940051 and email='operator-32@example.invalid';
create temp table name_alignment_holds_before as
select to_jsonb(h) snapshot,h.xmin::text row_version from private.event_checkout_holds h where h.event_id=940051;

create function pg_temp.align_fixture_registration(p_email text,p_event bigint,p_scope text default 'org:83000000-0000-4000-8000-000000000101',
    p_patch jsonb default '{}'::jsonb,p_override_player bigint default null)
returns jsonb language sql as $$
  select public.admin_align_registration_profile_name(i.event_id,i.id,coalesce(p_override_player,i.player_id),p_scope,i.expected||p_patch)
  from registration_name_alignment_inputs i
  where i.event_id=p_event and i.expected->>'entry_email'=p_email
$$;

set local role authenticated;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051)$q$,'42501');
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration(
  'operator-32@example.invalid',940051,'org:83000000-0000-4000-8000-000000000102')$q$,'42501');
select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051)$q$,'42501');
select test_fixture.claims(1,9) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051)$q$,'42501');
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051,
  p_patch=>'{"profile_name":"Stale reviewed name"}')$q$,'40001');
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051,
  p_patch=>'{"entry_name":"Stale registration name"}')$q$,'40001');
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051,
  p_override_player=>3003)$q$,'22023');

reset role;
savepoint alignment_active_checkout;
update private.event_checkout_holds set state='active',expires_at=now()+interval '10 minutes'
where event_id=940051 and email='operator-32@example.invalid';
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051)$q$,'40001');
rollback to savepoint alignment_active_checkout;
release savepoint alignment_active_checkout;

-- Older pending receipts can identify their payment without a cart. Only
-- the exact entrant and division should reserve this registration update.
savepoint alignment_legacy_pending_receipt;
select test_fixture.claims(6,6) as claims \gset
insert into public.payments(id,event_id,amount,status,payment_type,payment_method,reference,metadata)
values (test_fixture.draw_object(26903),940057,100,'pending','event_entry_fee','paystack',
  'fixture-name-legacy-pending',jsonb_build_object('registrant_email','operator-32@example.invalid','division','Legacy Paid'));
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940057)$q$,'40001');
reset role;
select test_fixture.claims(6,6) as claims \gset
update public.payments set metadata=jsonb_set(metadata,'{division}','"Legacy Comped"')
where reference='fixture-name-legacy-pending';
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ begin
  assert pg_temp.align_fixture_registration('operator-32@example.invalid',940057)->>'full_name'='Corrected paid entrant';
end $$;
rollback to savepoint alignment_legacy_pending_receipt;
release savepoint alignment_legacy_pending_receipt;

-- A real exact-email cover is not sufficient if an incomplete legacy
-- receipt would assign a different share after losing its old name match.
savepoint alignment_legacy_receipt_amount;
select test_fixture.claims(6,6) as claims \gset
insert into public.payments(id,event_id,amount,status,payment_type,payment_method,reference,metadata)
values (test_fixture.draw_object(26904),940057,200,'success','event_entry_fee','paystack','fixture-name-legacy-priced',
  jsonb_build_object('covers',jsonb_build_array(
    jsonb_build_object('type','entry','email','operator-32@example.invalid','division','Legacy Paid'),
    jsonb_build_object('type','entry','email','operator-31@example.invalid','division','Legacy Paid')),
    'line_items',jsonb_build_array(
      jsonb_build_object('label','Other entrant — Legacy Paid','amount',80),
      jsonb_build_object('label','Legacy receipt display name — Legacy Paid','amount',120))));
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940057)$q$,'40001');
reset role;
select test_fixture.claims(6,6) as claims \gset
update public.payments set metadata=metadata||jsonb_build_object('registration_rows',jsonb_build_array(
  jsonb_build_object('email','operator-32@example.invalid','division','Legacy Paid','full_name','Legacy receipt display name')))
where reference='fixture-name-legacy-priced';
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ begin
  assert pg_temp.align_fixture_registration('operator-32@example.invalid',940057)->>'full_name'='Corrected paid entrant';
end $$;
rollback to savepoint alignment_legacy_receipt_amount;
release savepoint alignment_legacy_receipt_amount;

savepoint alignment_pending_refund;
insert into public.payment_refunds(payment_id,event_registration_id,amount,status)
select p.id,test_fixture.composed_paid_entry(1),100,'pending'
from public.payments p where p.reference='fixture-combined-payment-31';
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051)$q$,'40001');
rollback to savepoint alignment_pending_refund;
release savepoint alignment_pending_refund;

savepoint alignment_duplicate_profile;
insert into public.players(id,name,email,approved) values
  (940057,'Fictional duplicate profile',' OPERATOR-32@example.invalid ',false);
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051)$q$,'22023');
rollback to savepoint alignment_duplicate_profile;
release savepoint alignment_duplicate_profile;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940051,'confirm',jsonb_build_object(
  'p_kind','players','p_division',test_fixture.draw_object(251),'p_payload','{}'::jsonb,'p_expected',0));
do $$ declare aligned jsonb:=pg_temp.align_fixture_registration('operator-32@example.invalid',940051); begin
  assert aligned->>'event_id'='940051' and aligned->>'player_id'='3002' and aligned->>'full_name'='Corrected paid entrant',
    aligned::text;
end $$;

-- The existing platform dialog also uses the all-4M scope.
select test_fixture.claims(6,6) as claims \gset
do $$ begin
  assert pg_temp.align_fixture_registration('operator-32@example.invalid',940057,'all')->>'full_name'='Corrected paid entrant';
  assert pg_temp.align_fixture_registration('operator-34@example.invalid',940057,'all')->>'full_name'='Corrected complimentary entrant';
end $$;
reset role;

do $name_and_finance_evidence$
declare changed_count integer;
begin
  select count(*) into changed_count from name_alignment_roster_before b join public.event_registrations r on r.id=b.id
  where to_jsonb(r)-'updated_at' is distinct from b.snapshot-'updated_at';
  assert changed_count=4;
  assert not exists(select from name_alignment_roster_before b join public.event_registrations r on r.id=b.id
    where to_jsonb(r)=b.snapshot and r.xmin::text is distinct from b.row_version);
  assert (select count(*)=3 from public.event_activity_log where event_id in (940051,940057));
  assert (select count(*)=0 from public.payment_refunds);
  assert (select count(*)=10 from public.event_registrations where event_id in (940051,940057));
  assert not exists (select from name_alignment_roster_before b join public.event_registrations r on r.id=b.id
    where (to_jsonb(r)-array['full_name','partner_name','updated_at'])
          is distinct from (b.snapshot-array['full_name','partner_name','updated_at']));
  assert (select full_name='Corrected paid entrant' and partner_name='Combined player 3001' and payment_status='paid'
    from public.event_registrations where event_id=940051 and email='operator-32@example.invalid');
  assert (select full_name='Combined player 3001' and partner_name='Corrected paid entrant' and payment_status='paid'
    from public.event_registrations where event_id=940051 and email='operator-31@example.invalid');
  assert (select full_name='Corrected paid entrant' and partner_name='Legacy paid partner label'
    and payment_status='paid' and partner_payment_status='paid'
    from public.event_registrations where id=test_fixture.draw_object(26801));
  assert (select full_name='Corrected complimentary entrant' and partner_name='Legacy comped partner label'
    and payment_status='comped' and partner_payment_status='comped'
    from public.event_registrations where id=test_fixture.draw_object(26802));
end
$name_and_finance_evidence$;

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true) as claims \gset
do $$ declare receipt_id uuid; begin
  select id into strict receipt_id from public.payments where reference='fixture-combined-payment-31';
  assert (public.finalize_paid_event_checkout(receipt_id)->>'persisted')::boolean=false;
end $$;
reset role;
do $immutable_checkout$
begin
  assert (select jsonb_agg(jsonb_build_array(to_jsonb(p),p.xmin::text) order by p.id)
    from public.payments p where p.event_id in (940051,940057))=
    (select jsonb_agg(jsonb_build_array(b.snapshot,b.row_version) order by b.snapshot->>'id')
    from name_alignment_payment_before b);
  assert (select jsonb_agg(jsonb_build_array(to_jsonb(q),q.xmin::text) order by q.payment_id)
    from private.event_checkout_security_quotes q join public.payments p on p.id=q.payment_id where p.event_id=940051)=
    (select jsonb_agg(jsonb_build_array(b.snapshot,b.row_version) order by b.snapshot->>'payment_id')
    from name_alignment_quotes_before b);
  assert (select jsonb_agg(jsonb_build_array(to_jsonb(h),h.xmin::text) order by h.id)
    from private.event_checkout_holds h where h.event_id=940051)=
    (select jsonb_agg(jsonb_build_array(b.snapshot,b.row_version) order by b.snapshot->>'id')
    from name_alignment_holds_before b);
  assert (select h.state='active' and h.expires_at<clock_timestamp() from private.event_checkout_holds h
    where h.event_id=940051 and h.email='operator-32@example.invalid');
  assert (select jsonb_agg(jsonb_build_array(to_jsonb(t),t.xmin::text) order by t.payment_id,t.registration_id)
    from private.verified_payment_entry_transfers t)=
    (select jsonb_agg(jsonb_build_array(b.snapshot,b.row_version) order by b.snapshot->>'payment_id',b.snapshot->>'registration_id')
    from name_alignment_transfers_before b);
  assert (select full_name='Corrected paid entrant' from public.event_registrations
    where event_id=940051 and email='operator-32@example.invalid');
end
$immutable_checkout$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $fresh_name_draw$
declare
  org uuid:=test_fixture.draw_object(101);
  division uuid:=test_fixture.draw_object(251);
  current_review jsonb:=public.tm_host_draw_preparation(org,940051,'snapshot')->'confirmations'->0;
  revision integer:=(current_review->>'revision')::integer;
  aligned_draw_id uuid;
  saved jsonb;
begin
  assert (current_review->>'players_valid')::boolean=false, current_review::text;
  perform public.tm_host_draw_preparation(org,940051,'confirm',jsonb_build_object(
    'p_kind','players','p_division',division,'p_payload','{}'::jsonb,'p_expected',revision));
  perform public.tm_host_draw_preparation(org,940051,'confirm',jsonb_build_object(
    'p_kind','format_and_seeds','p_division',division,'p_expected',revision+1,'p_payload',jsonb_build_object(
    'configuration','{"format":"group_knockout","groups":2,"advancers":2,"ranking_source":"active","sets_to_win":2,"seeded_team_count":2,"plate_mode":"none"}'::jsonb,
    'seeds',(select jsonb_agg(test_fixture.composed_paid_entry(n) order by n) from generate_series(1,4) n))));
  aligned_draw_id:=(public.tm_host_draw_preparation(org,940051,'save_draw',jsonb_build_object(
    'p_division',division,'p_expected',revision+3,'p_draw_token',null,'p_draw',test_fixture.composed_group_draft()))->>'drawId')::uuid;
  assert (select e.player_one_id=3001 and e.player_two_id=3002 and e.player_two_name='Corrected paid entrant'
    and e.snapshot='{}'::jsonb from public.draw_entries e
    where e.draw_id=aligned_draw_id and e.source_registration_id=test_fixture.composed_paid_entry(1));
  saved:=(select item from jsonb_array_elements(public.tm_host_draw_preparation(org,940051,'snapshot')->'draws') item
    where item->>'id'=aligned_draw_id::text);
  assert public.tm_host_draw_preparation(org,940051,'publish_draw',jsonb_build_object('p_draw',aligned_draw_id,
    'p_expected',saved->>'updated_at','p_draw_token',saved->>'_review_token'))->>'drawId'=aligned_draw_id::text;
end
$fresh_name_draw$;

reset role;
select test_fixture.claims(6,6) as claims \gset
update public.players set name='Proposed name after publication' where id=3002;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$select pg_temp.align_fixture_registration('operator-32@example.invalid',940051,
  p_patch=>'{"entry_name":"Corrected paid entrant","profile_name":"Proposed name after publication"}')$q$,'22023');
reset role;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
  assert exists(select from public.draw_entries e join public.draws d on d.id=e.draw_id
    where d.event_id=940051 and d.status='published' and e.player_two_id=3002
      and e.player_two_name='Corrected paid entrant' and e.snapshot='{}'::jsonb);
end $$;
reset role;
rollback to savepoint registration_profile_alignment;
release savepoint registration_profile_alignment;
reset role;
\echo Reviewed registration name alignment preserved verified receipts and legacy paid and comped partner badges through a fresh 4M draw.
