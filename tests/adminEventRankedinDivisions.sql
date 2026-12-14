alter table public.tournament_divisions add column entry_fee numeric default 0,add column sort_order integer default 0,add column format text;
alter table public.draws add column published_at timestamptz,add column completed_at timestamptz;
\ir ../supabase/migrations/20261204080714_prepare_rankedin_tournament_divisions.sql
\ir ../supabase/migrations/20261204082102_link_existing_rankedin_tournament_divisions.sql

insert into public.calendar(id,event_name,slug,rankedin_id,is_manual,entry_fee,registration_closes_at,allow_payments_after_close)
values (70,'Division preparation','division-preparation','8070',false,350,clock_timestamp()+interval '4 days',true),
  (71,'Empty division list','empty-division-list','8071',false,435,clock_timestamp()+interval '4 days',true),
  (72,'Published native competition','native-published','8072',false,350,null,false),
  (73,'Published provider competition','provider-published','8073',false,350,null,false),
  (74,'Ambiguous provider source','ambiguous-source','8074',false,350,null,false),
  (75,'Already being played','played','8075',false,350,null,false),
  (76,'Native published schedule','native-scheduled','8076',false,350,null,false),
  (77,'Native final results','native-results','8077',false,350,null,false),
  (78,'Native rotating partnership','native-rotating','8078',false,350,null,false),
  (79,'Duplicate provider link','duplicate-provider-link',null,false,350,null,false),
  (80,'Legacy rotating partnership','legacy-rotating','8080',false,350,null,false);
update public.calendar set start_date=(clock_timestamp() at time zone 'Africa/Johannesburg')::date where id=75;
update public.calendar set rankedin_url='https://www.rankedin.com/en/tournament/8074/duplicate' where id=79;

-- Use stable identifiers for links and verify differences at the row level.
insert into public.tournament_divisions(id,event_id,name,rankedin_class_id,is_active,entry_fee,entries_close_at,sort_order)
select ('a0000000-0000-4000-8000-'||lpad((700+d.ordinality)::text,12,'0'))::uuid,70,
  d.name,d.class_id,d.active,350+d.ordinality,clock_timestamp()+interval '4 days',d.ordinality
from (values (1,'Open — 4M','701',true),(2,'mixed pairs',null,true),(3,'Juniors','799',true),(4,'Doubles',null,false),
  (5,'Vets',null,true),(6,'VETS',null,true),(7,'Old Split','710',false),(8,'Legacy One','711',true),(9,'Legacy Two',' 711 ',true)
) d(ordinality,name,class_id,active);
insert into public.draws(event_id,division_id,status,format,published_at) values
  (72,'a0000000-0000-4000-8000-000000000701','archived','knockout',clock_timestamp()),
  (78,'a0000000-0000-4000-8000-000000000778','draft','americano',null);
insert into public.tournament_divisions(id,event_id,name,format) values
  ('a0000000-0000-4000-8000-000000000778',78,'Rotating',null),
  ('a0000000-0000-4000-8000-000000000780',80,'Rotating','Mexicano');
insert into public.rankedin_results_cache(event_id,rankedin_id,has_draw,has_results) values(73,'8073',true,false);
insert into public.tournament_schedules(event_id,status,published_revision) values(76,'draft',2);
insert into public.tournament_finalisations(event_id,division_id) values(77,'a0000000-0000-4000-8000-000000000701');
insert into public.event_registrations(id,event_id,division_id,email,division,status,payment_status,is_test)
values('b0000000-0000-4000-8000-000000000702',70,'a0000000-0000-4000-8000-000000000702',
  'division-entry@fixture.invalid','mixed pairs','registered','paid',false);
insert into public.payments(event_id,amount,receipt,status) values(70,750,'division-preparation-receipt','success');
create temporary table division_preparation_original as
select d.id,to_jsonb(d)-'rankedin_class_id' as data,d.rankedin_class_id from public.tournament_divisions d where d.event_id=70;
create temporary table division_preparation_original_events as select * from public.calendar where id in (70,71);
create temporary table division_preparation_original_entries as select * from public.event_registrations;
create temporary table division_preparation_original_payments as select * from public.payments;
create temporary table division_preparation_original_participants as select * from public.tournament_participants;

create function pg_temp.division_setup_classes() returns jsonb language sql immutable as $$
  select '[{"classId":"701","name":"Open"},{"classId":"702","name":"Mixed Pairs"},
    {"classId":"703","name":"Ladies’ Advance"},{"classId":"704","name":"Juniors"},
    {"classId":"705","name":"Doubles"},{"classId":"706","name":"Vets"},{"classId":"707","name":"Singles"},
    {"classId":"708","name":"SINGLES"},{"classId":"709","name":"Another Open"},{"classId":"710","name":"Old Split"},
    {"classId":"711","name":"Legacy One"}]'::jsonb
$$;
create function pg_temp.division_setup_review(p_event bigint default 70,p_classes jsonb default pg_temp.division_setup_classes(),
  p_actor integer default 1,p_session integer default 1,p_checked timestamptz default clock_timestamp(),p_provider text default null)
returns jsonb language sql as $$
  select public.review_admin_event_rankedin_divisions(p_event,pg_temp.actor_id(p_actor),pg_temp.session_id(p_session),
    coalesce(p_provider,(p_event+8000)::text),p_checked,p_classes)
$$;
create function pg_temp.division_setup_apply(p_selected text[],p_event bigint default 70,
  p_classes jsonb default pg_temp.division_setup_classes(),p_token text default current_setting('fixture.division_setup_token'),
  p_session integer default 1)
returns jsonb language sql as $$
  select public.apply_admin_event_rankedin_divisions(p_event,pg_temp.actor_id(),pg_temp.session_id(p_session),(p_event+8000)::text,
    clock_timestamp(),p_classes,p_token,p_selected)
$$;

set role authenticated;
select set_config('fixture.actor',pg_temp.actor_id()::text,false),set_config('fixture.session',pg_temp.session_id()::text,false),
  set_config('fixture.email','platform-a@fixture.invalid',false);
do $$begin
  assert public.review_admin_event_roster_source(71)='{"eventId":"71","providerId":"8071"}'::jsonb;
  assert not has_function_privilege('anon','public.review_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb)','execute');
  assert not has_function_privilege('authenticated','public.apply_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[])','execute');
end $$;
select pg_temp.expect_error($q$select pg_temp.division_setup_review()$q$,'42501');
reset role;

set role service_role;
select pg_temp.expect_error($q$select pg_temp.division_setup_review(p_actor=>3,p_session=>3)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(p_actor=>4,p_session=>4)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(p_provider=>'8071')$q$,'40001','division_setup_ineligible');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(p_checked=>clock_timestamp()-interval '3 minutes')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(p_classes=>'[{"classId":702,"name":"Mixed"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(p_classes=>'[{"classId":"9223372036854775808","name":"Mixed"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(p_classes=>'[{"classId":"702","name":"Mixed"},{"classId":"702","name":"Doubles"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(72)$q$,'40001','division_setup_ineligible');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(73)$q$,'40001','division_setup_ineligible');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(74)$q$,'40001','division_setup_ineligible');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(75)$q$,'40001','division_setup_ineligible');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(76)$q$,'40001','division_setup_ineligible');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(77)$q$,'40001','division_setup_ineligible');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(78)$q$,'40001','division_setup_ineligible');
select pg_temp.expect_error($q$select pg_temp.division_setup_review(80)$q$,'40001','division_setup_ineligible');
do $$declare reviewed jsonb:=pg_temp.division_setup_review();
begin
  assert reviewed->>'eventId'='70' and reviewed->>'providerId'='8070';
  assert (select array_agg(c->>'status' order by c->>'classId') from jsonb_array_elements(reviewed->'classes') c)
    =array['mapped','link','create','blocked','blocked','blocked','blocked','blocked','create','blocked','blocked'];
  assert reviewed#>>'{classes,0,divisionName}'='Open — 4M';
  assert reviewed#>>'{classes,1,divisionId}'='a0000000-0000-4000-8000-000000000702';
  assert reviewed#>>'{classes,2,divisionId}' is null;
  assert (select bool_and(c->>'reason' is not null and c->>'divisionId' is null and c->>'divisionName' is null)
    from jsonb_array_elements(reviewed->'classes') c where c->>'status'='blocked');
  assert reviewed=pg_temp.division_setup_review(p_classes=>(select jsonb_agg(value order by value->>'classId' desc)
      from jsonb_array_elements(pg_temp.division_setup_classes())));
  perform set_config('fixture.division_setup_token',reviewed->>'reviewToken',false);
end $$;
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702','704'])$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702','702'])$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702','777'])$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702'],p_session=>11)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702'],p_classes=>jsonb_set(pg_temp.division_setup_classes(),'{1,name}','"New provider name"'))$q$,'40001');
reset role;

select dblink_connect('division_setup_writer',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),current_setting('unix_socket_directories')));
select dblink_exec('division_setup_writer','begin');
select dblink_exec('division_setup_writer',$$update public.tournament_divisions set entry_fee=999 where event_id=70 and sort_order=2$$);
set role service_role;
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702','703'])$q$,'40001');
reset role;
select dblink_exec('division_setup_writer','commit');
select dblink_disconnect('division_setup_writer');
set role service_role;
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702','703'])$q$,'40001');
reset role;
update public.tournament_divisions set entry_fee=352 where event_id=70 and sort_order=2;

insert into public.tournament_schedules(event_id,status,published_revision) values(70,'published',1);
set role service_role;
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702','703'])$q$,'40001','division_setup_ineligible');
reset role;
delete from public.tournament_schedules where event_id=70;

set role service_role;
do $$declare
  receipt jsonb;
  after_review jsonb;
  empty_classes jsonb:='[{"classId":"712","name":"Junior Open"}]';
begin
  receipt:=pg_temp.division_setup_apply(array['703','702']);
  assert receipt->>'eventId'='70' and receipt->>'remaining'='1';
  assert receipt#>>'{saved,0,action}'='link' and receipt#>>'{saved,1,action}'='create';
  assert receipt#>>'{saved,0,divisionId}'='a0000000-0000-4000-8000-000000000702';
  assert receipt#>>'{saved,1,divisionName}'='Ladies’ Advance';
  after_review:=pg_temp.division_setup_review();
  assert after_review#>>'{classes,1,status}'='mapped' and after_review#>>'{classes,2,status}'='mapped';
  assert after_review#>>'{classes,8,status}'='create';
  assert pg_temp.division_setup_apply(array['712'],71,empty_classes,
    pg_temp.division_setup_review(71,empty_classes)->>'reviewToken')->>'remaining'='0';
end $$;
select pg_temp.expect_error($q$select pg_temp.division_setup_apply(array['702','703'])$q$,'40001');
reset role;
do $$begin
  assert not exists(select from division_preparation_original b left join public.tournament_divisions d on d.id=b.id
    where to_jsonb(d)-'rankedin_class_id' is distinct from b.data
      or d.rankedin_class_id is distinct from case when d.sort_order=2 then '702' else b.rankedin_class_id end);
  assert (select count(*) from public.tournament_divisions where event_id=70)=10;
  assert (select name='Ladies’ Advance' and entries_close_at<=clock_timestamp() and entry_fee is null and is_active and sort_order=10
    from public.tournament_divisions where event_id=70 and rankedin_class_id='703');
  assert (select name='Junior Open' and sort_order=0 and entries_close_at<=clock_timestamp()
    from public.tournament_divisions where event_id=71 and rankedin_class_id='712');
  assert (select count(*) from public.tournament_audit where action='division.rankedin_setup' and event_id in (70,71))=2;
  assert (select actor=pg_temp.actor_id() and details#>>'{divisions,0,classId}'='702' and details#>>'{divisions,1,classId}'='703'
    from public.tournament_audit where action='division.rankedin_setup' and event_id=70);
  assert not exists(select * from division_preparation_original_events except select * from public.calendar where id in (70,71));
  assert not exists((select * from division_preparation_original_entries except select * from public.event_registrations)
    union all (select * from public.event_registrations except select * from division_preparation_original_entries));
  assert not exists((select * from division_preparation_original_payments except select * from public.payments)
    union all (select * from public.payments except select * from division_preparation_original_payments));
  assert not exists((select * from division_preparation_original_participants except select * from public.tournament_participants)
    union all (select * from public.tournament_participants except select * from division_preparation_original_participants));
end $$;
select 'Verified reviewed class mapping and closed division creation without changing entries or payments' as result;

-- Follow the newly prepared division through the existing reviewed transfer and
-- handover using a fictional closed RankedIn registration.
create function pg_temp.prepared_division_roster() returns jsonb language sql immutable as $$
  select '{"totalPeople":2,"classes":[{"classId":"712","totalEntries":1,"entries":[
    {"entryId":"93","players":["R000000001","R000000002"],"guestProof":null,"guestIdentity":null}
  ]}]}'::jsonb
$$;
set role authenticated;
do $$declare review jsonb:=public.review_admin_event_competition_handover(71);
begin
  assert review->>'state'='ready' and review->>'registrationSource'='rankedin', review::text;
  perform set_config('fixture.prepared_division_handover',review->>'reviewToken',false);
end $$;
reset role;

set role service_role;
do $$declare
  checked_at timestamptz:=clock_timestamp();
  review jsonb;
  roster jsonb:=pg_temp.prepared_division_roster();
  receipt jsonb;
begin
  review:=public.review_admin_external_competition_roster_transfer(
    71,pg_temp.actor_id(),pg_temp.session_id(),'8071',checked_at,roster,null,checked_at);
  assert review->>'blocked'='0' and jsonb_array_length(review->'entries')=1, review::text;
  receipt:=public.apply_admin_external_competition_roster_transfer(
    71,pg_temp.actor_id(),pg_temp.session_id(),'8071',checked_at,roster,null,review->>'transferToken',checked_at);
  assert receipt='{"eventId":"71","providerId":"8071","transferred":1,"remaining":0}'::jsonb, receipt::text;
  perform pg_temp.external_clearance(71,current_setting('fixture.prepared_division_handover'),roster);
end $$;
reset role;
set role authenticated;
do $$declare receipt jsonb;
begin
  receipt:=public.confirm_admin_event_competition_handover(71,current_setting('fixture.prepared_division_handover'));
  assert receipt->>'state'='complete' and receipt->>'registrationSource'='rankedin', receipt::text;
end $$;
reset role;
do $$begin
  assert (select is_manual and rankedin_id is null and registration_closes_at<=clock_timestamp()
    from public.calendar where id=71);
  assert exists(select from public.event_registrations r join public.tournament_divisions d on d.id=r.division_id
    where r.event_id=71 and d.event_id=71 and d.rankedin_class_id='712' and d.name='Junior Open'
      and r.email='player1@fixture.invalid' and r.partner_email='player2@fixture.invalid'
      and r.status='registered' and r.payment_status='pending');
end $$;
select 'Verified a newly prepared division accepts a reviewed pair and completes native tournament handover' as result;

insert into public.calendar(id,event_name,slug,rankedin_id,is_manual,entry_fee,registration_closes_at)
values (81,'Explicit link','explicit-link','8081',false,350,clock_timestamp()+interval '4 days'),
  (82,'Ambiguous labels','ambiguous-labels','8082',false,350,clock_timestamp()+interval '4 days'),
  (83,'Long list','long-list','8083',false,350,clock_timestamp()+interval '4 days');
insert into public.tournament_divisions(id,event_id,name,rankedin_class_id,is_active,entry_fee,entries_close_at,sort_order)
values ('a0000000-0000-4000-8000-000000000811',81,'Local junior pairs',null,true,375,clock_timestamp()+interval '4 days',4),
  ('a0000000-0000-4000-8000-000000000821',82,'Local mixed',null,true,null,null,0),
  ('a0000000-0000-4000-8000-000000000822',82,'Second local mixed',null,true,null,null,1),
  ('a0000000-0000-4000-8000-000000000823',82,'Disabled mixed',null,false,null,null,2),
  ('a0000000-0000-4000-8000-000000000824',82,'Mapped mixed','824',true,null,null,3),
  ('a0000000-0000-4000-8000-000000000825',82,'',null,true,null,null,4),
  ('a0000000-0000-4000-8000-000000000826',82,'Mixed'||chr(10)||'Control',null,true,null,null,5),
  ('a0000000-0000-4000-8000-000000000827',82,'Canceled mixed',null,true,null,null,6);
update public.tournament_divisions set cancelled_at=clock_timestamp() where id='a0000000-0000-4000-8000-000000000827';
insert into public.tournament_divisions(event_id,name,sort_order)
select 83,'Native field '||g,g from generate_series(1,65) g;
create temporary table explicit_link_original as
select id,to_jsonb(d)-'rankedin_class_id' as data from public.tournament_divisions d
where event_id=81;
create function pg_temp.explicit_setup_classes(p_event integer) returns jsonb language sql immutable as $$
  select case p_event
    when 81 then '[{"classId":"812","name":"RankedIn Junior Doubles"}]'::jsonb
    when 82 then '[{"classId":"821","name":"Local Mixed"},{"classId":"822","name":"Verified Mixed"},
      {"classId":"823","name":"VERIFIED MIXED"},{"classId":"824","name":"Mapped Class"}]'::jsonb
    else '[{"classId":"830","name":"All fields"}]'::jsonb end
$$;
create function pg_temp.apply_explicit_division_setup(p_event integer,p_selected text[],p_choices jsonb,
  p_token text default current_setting('fixture.explicit_division_setup'),p_session integer default 1)
returns jsonb language sql as $$
  select public.apply_admin_event_rankedin_divisions(p_event,pg_temp.actor_id(),pg_temp.session_id(p_session),
    (p_event+8000)::text,clock_timestamp(),pg_temp.explicit_setup_classes(p_event),p_token,p_selected,p_choices)
$$;
do $$declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(r,'private.rankedin_division_link_evidence','select,insert,update,delete');
    assert has_function_privilege(r,
      'public.apply_admin_event_rankedin_divisions(bigint,uuid,uuid,text,timestamptz,jsonb,text,text[],jsonb)','execute')
      =(r='service_role');
  end loop;
end $$;

set role service_role;
do $$declare review jsonb;
begin
  review:=pg_temp.division_setup_review(82,pg_temp.explicit_setup_classes(82));
  assert review->'availableDivisions'='[
    {"divisionId":"a0000000-0000-4000-8000-000000000821","divisionName":"Local mixed"},
    {"divisionId":"a0000000-0000-4000-8000-000000000822","divisionName":"Second local mixed"}]'::jsonb,review::text;
  assert review->'availableDivisionsTruncated'='false'::jsonb;
  assert review#>>'{classes,0,status}'='link' and review#>'{classes,0,canLinkExisting}'='true'::jsonb;
  assert review#>>'{classes,1,status}'='blocked' and review#>'{classes,1,canLinkExisting}'='true'::jsonb;
  assert review#>>'{classes,3,status}'='mapped' and review#>'{classes,3,canLinkExisting}'='false'::jsonb;
  perform set_config('fixture.explicit_division_setup',review->>'reviewToken',false);
  review:=pg_temp.division_setup_review(83,pg_temp.explicit_setup_classes(83));
  assert review->'availableDivisionsTruncated'='true'::jsonb and jsonb_array_length(review->'availableDivisions')=64;
  assert review#>>'{availableDivisions,0,divisionName}'='Native field 1'
    and review#>>'{availableDivisions,63,divisionName}'='Native field 64';
end $$;
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['822'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000811"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['822'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000823"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['822'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000824"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['822'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000827"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['824'],
  '[{"classId":"824","divisionId":"a0000000-0000-4000-8000-000000000822"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['821','822'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000821"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['822','823'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000822"},
    {"classId":"823","divisionId":"A0000000-0000-4000-8000-000000000822"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['823'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000822"}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['822'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000822"}]',p_session=>11)$q$,'40001');
reset role;
update public.tournament_divisions set entry_fee=333 where id='a0000000-0000-4000-8000-000000000822';
set role service_role;
select pg_temp.expect_error($q$select pg_temp.apply_explicit_division_setup(82,array['822'],
  '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000822"}]')$q$,'40001');
do $$declare review jsonb;
  receipt jsonb;
begin
  review:=pg_temp.division_setup_review(82,pg_temp.explicit_setup_classes(82));
  receipt:=pg_temp.apply_explicit_division_setup(82,array['822'],
    '[{"classId":"822","divisionId":"a0000000-0000-4000-8000-000000000821"}]',review->>'reviewToken');
  assert receipt#>>'{saved,0,divisionName}'='Local mixed' and receipt->>'remaining'='0',receipt::text;
  review:=pg_temp.division_setup_review(82,pg_temp.explicit_setup_classes(82));
  assert review#>>'{classes,1,status}'='mapped' and review#>>'{classes,0,status}'='blocked',review::text;

  review:=pg_temp.division_setup_review(81,pg_temp.explicit_setup_classes(81));
  assert review#>>'{classes,0,status}'='create' and review#>'{classes,0,canLinkExisting}'='true'::jsonb;
  receipt:=pg_temp.apply_explicit_division_setup(81,array['812'],
    '[{"classId":"812","divisionId":"a0000000-0000-4000-8000-000000000811"}]',review->>'reviewToken');
  assert receipt='{"eventId":"81","providerId":"8081","saved":[{"classId":"812","action":"link",
    "divisionId":"a0000000-0000-4000-8000-000000000811","divisionName":"Local junior pairs"}],"remaining":0}'::jsonb,receipt::text;
end $$;
reset role;
do $$begin
  assert not exists(select from explicit_link_original b left join public.tournament_divisions d on d.id=b.id
    where to_jsonb(d)-'rankedin_class_id' is distinct from b.data or d.rankedin_class_id is distinct from '812');
  assert (select count(*) from public.tournament_divisions where event_id=81)=1;
  assert exists(select from private.rankedin_division_link_evidence where event_id=81 and provider_id='8081'
    and division_id='a0000000-0000-4000-8000-000000000811' and class_id='812' and class_name='RankedIn Junior Doubles'
    and class_name_unique);
  assert exists(select from private.rankedin_division_link_evidence where event_id=82 and class_id='822' and not class_name_unique);
  assert not exists(select from private.rankedin_division_link_evidence where event_id in (70,71));
end $$;

-- Exercise the renamed exact link through reviewed roster transfer and handover.
create function pg_temp.explicit_division_roster() returns jsonb language sql immutable as $$
  select jsonb_set(pg_temp.prepared_division_roster(),'{classes,0,classId}','"812"')
$$;
set role authenticated;
do $$declare review jsonb:=public.review_admin_event_competition_handover(81);
begin
  assert review->>'state'='ready',review::text;
  perform set_config('fixture.explicit_division_handover',review->>'reviewToken',false);
end $$;
reset role;
set role service_role;
do $$declare
  checked_at timestamptz:=clock_timestamp();
  roster jsonb:=pg_temp.explicit_division_roster();
  review jsonb;
  receipt jsonb;
begin
  review:=public.review_admin_external_competition_roster_transfer(
    81,pg_temp.actor_id(),pg_temp.session_id(),'8081',checked_at,roster,null,checked_at);
  assert review->>'blocked'='0' and jsonb_array_length(review->'entries')=1,review::text;
  receipt:=public.apply_admin_external_competition_roster_transfer(
    81,pg_temp.actor_id(),pg_temp.session_id(),'8081',checked_at,roster,null,review->>'transferToken',checked_at);
  assert receipt='{"eventId":"81","providerId":"8081","transferred":1,"remaining":0}'::jsonb,receipt::text;
  perform pg_temp.external_clearance(81,current_setting('fixture.explicit_division_handover'),roster);
end $$;
reset role;
set role authenticated;
do $$declare receipt jsonb;
begin
  receipt:=public.confirm_admin_event_competition_handover(81,current_setting('fixture.explicit_division_handover'));
  assert receipt->>'state'='complete' and receipt->>'registrationSource'='rankedin',receipt::text;
end $$;
reset role;
do $$begin
  assert exists(select from public.event_registrations r join public.tournament_divisions d on d.id=r.division_id
    where r.event_id=81 and d.event_id=81 and d.id='a0000000-0000-4000-8000-000000000811'
      and d.rankedin_class_id='812' and d.name='Local junior pairs' and d.entry_fee=375
      and r.email='player1@fixture.invalid' and r.partner_email='player2@fixture.invalid');
end $$;
select 'Verified a differently named existing division retains its identity through reviewed handover' as result;
