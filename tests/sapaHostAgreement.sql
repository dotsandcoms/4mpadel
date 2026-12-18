-- Continues tests/sapaLifecycle.sql from the repository root. Read the same
-- document the browser submits, including punctuation and paragraph breaks.
reset role;
\set host_document `node --input-type=module -e "import {agreementText} from './supabase/functions/_shared/sapa-host-agreement.js'; console.log(Buffer.from(agreementText).toString('base64'))"`
select set_config('test.host_document',convert_from(decode(:'host_document','base64'),'UTF8'),true) is not null;
create function auth.jwt() returns jsonb language sql as $$
  select jsonb_build_object('role',current_setting('test.actor'))
$$;
alter table public.organisations add column name text default 'Grand Tour', add column contact_email text default 'owner@example.org';
alter table public.calendar add column organiser_email text;
insert into public.organisation_members select id,'owner@example.org','owner' from public.organisations;
insert into public.organisation_members select id,'admin@example.org','admin' from public.organisations;
\ir ../supabase/migrations/20261218080537_sapa_host_agreement.sql
alter table public.calendar add column registration_access text default 'public',
  add column allow_payments_after_close boolean default true;
alter table public.tournament_divisions add column entries_close_at timestamptz;
alter table public.event_registrations add column division_id uuid, add column division text, add column email text;
create function public.account_is_active() returns boolean language sql as $$select true$$;
\ir ../supabase/migrations/20261019111524_super_admin_late_registration_override.sql
\ir ../supabase/migrations/20261217185331_division_late_payments.sql
-- Older pending offers did not carry a listing preference or an email job.
update public.calendar set start_date=current_date+30,event_status='active' where id=7;
set local test.actor='host';
\ir ../supabase/migrations/20261218091524_sapa_pending_calendar.sql

do $$ begin
  assert not exists(select from private.sapa_host_emails);
  assert (select is_visible and sapa_rules_status='pending' and sanction_status='draft' from public.calendar where id=7);
  assert (select not is_visible from public.calendar where id=6);
  assert not exists(select from private.sapa_event_decisions where host_agreement is not null);
  assert not has_table_privilege('authenticated','private.sapa_host_emails','select');
  assert not has_table_privilege('service_role','private.sapa_host_emails','insert');
  assert not has_function_privilege('authenticated','private.decide_sapa_event(bigint,uuid,text,text)','execute');
  assert not has_function_privilege('authenticated','public.sapa_host_email_jobs(text,jsonb)','execute');
  assert not has_function_privilege('anon','public.decide_sapa_event(bigint,uuid,text,text,text,boolean)','execute');
end $$;

set local role authenticated;
set local test.actor='sapa';
insert into public.calendar(id,event_name,sapa_status,organiser_email,sapa_rules_status,is_visible,start_date,end_date) values
 (71,'Grand Open','Super Gold','Admin@example.org','pending',true,'2027-04-09','2027-04-12'),
 (72,'Draft','Gold',null,'draft',false,'2027-04-09','2027-04-12'),
 (73,'Major Open','Major',null,'pending',true,'2027-04-09','2027-04-12'),
 (74,'Cancelled','Gold',null,'pending',true,'2027-04-09','2027-04-12');
update public.calendar set sapa_rules_status='pending' where id=71;
update public.calendar set sapa_rules_status='pending',organiser_email='owner@example.org' where id=71;
update public.calendar set sapa_rules_status='pending',organiser_email='admin@example.org' where id=71;
update public.calendar set event_status='cancelled' where id=74;
-- Use an otherwise payable event to isolate the host agreement check.
update public.calendar set allow_payments_after_close=true where id=71;
do $$ begin
  begin
    update public.calendar set organiser_email='stranger@example.org',sapa_rules_status='pending' where id=72;
    raise exception 'unrelated recipient accepted';
  exception when raise_exception then assert sqlerrm like 'Use the email address%'; end;
end $$;
reset role;
do $$ begin
  assert (select count(*)=5 from private.sapa_host_emails);
  assert (select count(*)=3 from private.sapa_host_emails where event_id=71);
  assert (select is_visible and sapa_rules_status='pending' and sanction_status='draft' from public.calendar where id=71);
  assert (select not is_visible and sapa_rules_status='draft' from public.calendar where id=72);
  assert (select not is_visible and event_status='cancelled' from public.calendar where id=74);
  begin
    perform private.assert_registration_deadline(71,null,null,'test@example.org');
    raise exception 'entry allowed while acceptance pending';
  exception when raise_exception then assert sqlerrm like 'Registration requires%'; end;
  begin
    perform public.assert_event_registration_payments_open('[{"event_id":71}]');
    raise exception 'checkout allowed while acceptance pending';
  exception when raise_exception then assert sqlerrm like 'Registration requires%'; end;
end $$;
set local role service_role;
set local test.actor='service_role';
do $$
declare batch jsonb; job jsonb; claim jsonb;
begin
  batch := public.sapa_host_email_jobs('claim');
  assert jsonb_array_length(batch)=2;
  assert public.sapa_host_email_jobs('claim')='[]';
  for job in select * from jsonb_array_elements(batch) loop
    claim := job || (job->'details') || '{"payload":"email body"}';
    if job#>>'{details,summary,id}'='71' then
      assert job#>>'{details,email}'='admin@example.org';
      assert public.sapa_host_email_jobs('prepare',claim)='true';
      assert public.sapa_host_email_jobs('sent',claim||'{"providerId":"fixture"}')='true';
      assert public.sapa_host_email_jobs('prepare',claim) is null;
    else
      assert job#>>'{details,email}'='owner@example.org';
      assert public.sapa_host_email_jobs('prepare',claim||'{"email":"stranger@example.org"}') is null;
    end if;
  end loop;
end $$;

set local role authenticated;
set local test.actor='host';
do $$
declare k uuid; agreement text:=current_setting('test.host_document');
begin
  select sapa_review_key into k from public.calendar where id=71;
  begin
    perform public.decide_sapa_event(71,k,'accept');
    raise exception 'stale client accepted';
  exception when raise_exception then assert sqlerrm like 'Refresh the host agreement%'; end;
  begin
    perform public.decide_sapa_event(71,k,'accept',null,agreement,false);
    raise exception 'unchecked terms accepted';
  exception when raise_exception then assert sqlerrm like 'Refresh the host agreement%'; end;
  begin
    perform public.decide_sapa_event(71,k,'accept',null,'altered',true);
    raise exception 'altered agreement accepted';
  exception when raise_exception then assert sqlerrm like 'Refresh the host agreement%'; end;
  update public.calendar set sapa_rules_status='accepted',sanction_status='approved',is_visible=false where id=71;
  assert (select is_visible and sapa_rules_status='pending' and sanction_status='draft' from public.calendar where id=71);
  perform public.decide_sapa_event(71,k,'accept',null,agreement,true);
  assert (select is_visible and sanction_status='approved' and rules_regs='Rules' from public.calendar where id=71);
  perform public.assert_event_registration_payments_open('[{"event_id":71}]');
  insert into public.event_registrations(event_id,status) values(71,'registered');
  perform public.decide_sapa_event(71,(select sapa_review_key from public.calendar where id=71),'proceed');
  perform public.decide_sapa_event(73,(select sapa_review_key from public.calendar where id=73),'decline','Unavailable',agreement,false);
  assert (select not is_visible and sapa_rules_status='declined' from public.calendar where id=73);
end $$;
reset role;
do $$ begin
  assert (select host_agreement=current_setting('test.host_document') and host_offer->>'confirmed'='true'
    and rules='Rules' from private.sapa_event_decisions where event_id=71 and action='accept');
  assert (select count(*)=1 from private.sapa_host_emails where state='sent');
  assert (select count(*)=4 from private.sapa_host_emails where state='held');
end $$;
