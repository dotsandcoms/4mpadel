-- Use the actual edition published from the paid composed tournament above.
do $$ begin
  if current_database()<>'fourm_prod_finish_fixture'
    or not exists(select from private.native_sapa_main_ranking_editions where category='men' and revision=1)
    or not exists(select from public.draws where event_id=940052 and scoring_rules#>>'{native_seed_edition,editionRevision}'='1') then
    raise exception 'Include only after the disposable composed owner seeding fixture';
  end if;
end $$;

savepoint platform_seeding_scenario;
select set_config('request.jwt.claims','{}',true) as claims \gset
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,is_visible,sapa_status)
values (940054,'Fictional platform seeded Open',current_date+1,current_date+1,'Fixture courts','fixture-platform-native-seed',true,false,'Gold');
insert into public.tournament_divisions(id,event_id,name,format,gender,license_required)
values(test_fixture.draw_object(254),940054,'Men Open','doubles','men',false);
insert into public.temporary_licenses(player_id,event_id) values (3008,940054);
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status)
select test_fixture.draw_object(22000+n),940054,test_fixture.draw_object(254),division,full_name,email,partner_name,partner_email,payment_status
from generate_series(1,4) n join public.event_registrations r on r.id=test_fixture.composed_paid_entry(n);
insert into public.tournament_access(event_id,user_id,capabilities) values
  (940054,test_fixture.actor(4),array['results']), (940054,test_fixture.actor(5),array['players','seeds','draws']);
insert into auth.sessions(id,user_id,not_after) values
  (test_fixture.session(16),test_fixture.actor(5),null),
  (test_fixture.session(17),test_fixture.actor(5),now()-interval '1 minute');

create function pg_temp.platform_seed_configuration() returns jsonb language sql immutable as $$
  select '{"format":"knockout","ranking_source":"fourm:sapa-main:men","seeded_team_count":2,"plate_mode":"none","sets_to_win":2}'::jsonb
$$;
create function pg_temp.platform_seed_order() returns jsonb language sql immutable as $$
  select to_jsonb(array(select test_fixture.draw_object(22000+n) from unnest(array[3,1,2,4]) n))
$$;
create function pg_temp.platform_seed_review(p_revision integer default 1) returns jsonb language sql as $$
  select public.tm_review_native_sapa_seeding(940054,test_fixture.draw_object(254),'fourm:sapa-main:men',p_revision,null)
$$;
create function pg_temp.platform_seed_confirm(p_token text,p_order jsonb default pg_temp.platform_seed_order()) returns void language sql as $$
  select public.tm_confirm_native_sapa_seeding(940054,test_fixture.draw_object(254),pg_temp.platform_seed_configuration(),p_order,1,p_token,null)
$$;
create function pg_temp.platform_seed_draft() returns jsonb language sql immutable as $$
  select jsonb_build_object('format','knockout','groups','[]'::jsonb,
    'entries',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(22100+n),
      'source_registration_id',test_fixture.draw_object(22000+n),'player_one_id',1,'seed_number',11,'seeding_value',99999) order by n)
      from generate_series(1,4) n),
    'matches',jsonb_build_array(
      jsonb_build_object('id',test_fixture.draw_object(22201),'stage','knockout','round_number',1,'bracket_position',1,
        'round_code','r2','round_label','Semifinals','entry_one_id',test_fixture.draw_object(22103),
        'entry_two_id',test_fixture.draw_object(22104),'winner_to_match_id',test_fixture.draw_object(22203),'winner_to_slot',1),
      jsonb_build_object('id',test_fixture.draw_object(22202),'stage','knockout','round_number',1,'bracket_position',2,
        'round_code','r2','round_label','Semifinals','entry_one_id',test_fixture.draw_object(22102),
        'entry_two_id',test_fixture.draw_object(22101),'winner_to_match_id',test_fixture.draw_object(22203),'winner_to_slot',2),
      jsonb_build_object('id',test_fixture.draw_object(22203),'stage','knockout','round_number',2,'bracket_position',1,
        'round_code','r1','round_label','Final')));
$$;
create function pg_temp.platform_seed_publish() returns void language sql as $$
  select public.tm_publish_draw(940054,(draw->>'id')::uuid,(draw->>'updated_at')::timestamptz)
  from jsonb_array_elements(public.tm_snapshot(940054)->'draws') draw where draw->>'draw_kind'='main'
$$;

create temp table platform_seed_decisions(label text primary key,payload jsonb not null);
grant select,insert on platform_seed_decisions to authenticated;

set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
select public.tm_confirm(940054,test_fixture.draw_object(254),'players','{}',0);
select test_fixture.expect_state($q$select public.tm_confirm(940054,test_fixture.draw_object(254),'format',pg_temp.platform_seed_configuration(),1)$q$,'22023');
select test_fixture.expect_state($q$select public.tm_confirm(940054,test_fixture.draw_object(254),'format',
  pg_temp.platform_seed_configuration()||'{"ranking_source":"active","native_seed_edition":{"editionRevision":1}}',1)$q$,'22023');
select test_fixture.expect_state($q$select public.tm_review_native_sapa_seeding(940052,test_fixture.draw_object(252),
  'fourm:sapa-main:men',3,null)$q$,'42501');
select test_fixture.expect_state('select pg_temp.platform_seed_review(0)','40001');
insert into platform_seed_decisions values ('first-edition',pg_temp.platform_seed_review());
do $$ begin
  assert (select payload->>'editionRevision'='1' and payload->>'category'='men'
    and jsonb_array_length(payload->'entries')=4 from platform_seed_decisions where label='first-edition');
  assert (select jsonb_agg((team->>'points')::integer order by team->>'registrationId')='[2000,1200,720,720]'::jsonb
    from platform_seed_decisions reference cross join lateral jsonb_array_elements(reference.payload->'entries') team
    where reference.label='first-edition');
end $$;
select test_fixture.claims(4,4) as claims \gset
select test_fixture.expect_state('select pg_temp.platform_seed_review()','42501');
select test_fixture.expect_state('select public.tm_save_draw(940054,test_fixture.draw_object(254),1,pg_temp.platform_seed_draft())','42501');
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state('select pg_temp.platform_seed_review()','42501');
select test_fixture.claims(5,17) as claims \gset
select test_fixture.expect_state('select pg_temp.platform_seed_review()','42501');
select test_fixture.claims(5,16) as claims \gset
select test_fixture.expect_state($q$select pg_temp.platform_seed_confirm(payload->>'reviewToken')
  from platform_seed_decisions where label='first-edition'$q$,'40001');
select test_fixture.claims(5,5) as claims \gset
select test_fixture.expect_state($q$select pg_temp.platform_seed_confirm(payload->>'reviewToken',
  to_jsonb(array[test_fixture.draw_object(22001),test_fixture.draw_object(22001),test_fixture.draw_object(22002),test_fixture.draw_object(22003)]))
  from platform_seed_decisions where label='first-edition'$q$,'22023');
reset role;

savepoint revoked_platform_seed_access;
update public.tournament_access set capabilities=array['draws'] where event_id=940054 and user_id=test_fixture.actor(5);
set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
select test_fixture.expect_state($q$select pg_temp.platform_seed_confirm(payload->>'reviewToken')
  from platform_seed_decisions where label='first-edition'$q$,'42501');
reset role;
rollback to savepoint revoked_platform_seed_access;

savepoint required_platform_seed_licence;
update public.tournament_divisions set license_required=true where id=test_fixture.draw_object(254);
delete from public.temporary_licenses where event_id=940054 and player_id=3008;
insert into public.temporary_licenses(player_id,event_id)
select n,940054 from generate_series(3001,3007) n;
set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
do $$
declare issue_detail text;
begin
  perform pg_temp.platform_seed_review();
  raise exception 'The optional licence review must not survive a required licence rule';
exception when sqlstate '40001' then
  get stacked diagnostics issue_detail = pg_exception_detail;
  assert issue_detail='TM_NATIVE_SEED_PLAYER_REVIEW_REQUIRED';
end $$;
do $$ begin
  perform public.tm_confirm(940054,test_fixture.draw_object(254),'players','{}',1);
  raise exception 'The required licence check must reject the unlicensed partner';
exception when raise_exception then
  assert sqlerrm like 'Licence check needs an exception: %operator-38@example.invalid%';
end $$;
reset role;
insert into public.temporary_licenses(player_id,event_id) values(3008,940054);
set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
select public.tm_confirm(940054,test_fixture.draw_object(254),'players','{}',1);
do $$ begin assert pg_temp.platform_seed_review(2)->>'editionRevision'='1'; end $$;
reset role;
rollback to savepoint required_platform_seed_licence;

set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
select public.review_admin_native_sapa_ranking_edition('men',current_date,array[test_fixture.draw_object(251)],
  'Second fictional official edition for platform review',8)->>'reviewToken' as platform_edition_two \gset
select public.confirm_admin_native_sapa_ranking_edition('men',current_date,:'platform_edition_two'::uuid,true);
select test_fixture.claims(5,5) as claims \gset
select test_fixture.expect_state($q$select pg_temp.platform_seed_confirm(payload->>'reviewToken')
  from platform_seed_decisions where label='first-edition'$q$,'40001');
insert into platform_seed_decisions values ('second-edition',pg_temp.platform_seed_review());
select pg_temp.platform_seed_confirm(payload->>'reviewToken') from platform_seed_decisions where label='second-edition';
select test_fixture.expect_state($q$select public.tm_confirm(940054,test_fixture.draw_object(254),'seeds',
  jsonb_build_object('seeds',pg_temp.platform_seed_order()),3)$q$,'22023');
reset role;

do $$ begin
  assert (select c.revision=3 and c.configuration->>'ranking_source'='fourm:sapa-main:men'
    and c.review->'seeds'=pg_temp.platform_seed_order()
    and c.review#>>'{native_seeding,editionRevision}'='2'
    and not (c.review->'native_seeding' ? 'reviewToken') and c.updated_by=test_fixture.actor(5)
    from public.tournament_confirmations c where c.event_id=940054 and c.division_id=test_fixture.draw_object(254));
end $$;

set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
select public.review_admin_native_sapa_ranking_edition('men',current_date,array[test_fixture.draw_object(251)],
  'Third fictional official edition after the seed freeze',8)->>'reviewToken' as platform_edition_three \gset
select public.confirm_admin_native_sapa_ranking_edition('men',current_date,:'platform_edition_three'::uuid,true);
select test_fixture.claims(5,5) as claims \gset
select public.tm_save_draw(940054,test_fixture.draw_object(254),3,pg_temp.platform_seed_draft());
reset role;

do $$ begin
  assert (select d.status='draft' and d.scoring_rules#>>'{native_seed_edition,editionRevision}'='2'
    and not (d.scoring_rules->'native_seed_edition' ?| array['entries','reviewToken'])
    from public.draws d where d.event_id=940054 and d.draw_kind='main');
  assert (select jsonb_agg(jsonb_build_array(e.player_one_id,e.player_two_id,e.seed_number,e.seeding_value) order by e.id)
    from public.draw_entries e join public.draws d on d.id=e.draw_id where d.event_id=940054 and d.draw_kind='main')
    ='[[3001,3002,2,2000],[3003,3004,null,1200],[3005,3006,1,720],[3007,3008,null,720]]'::jsonb;
end $$;

set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin assert not exists(select from public.draws where event_id=940054); end $$;
reset role;

set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
select test_fixture.expect_state('select pg_temp.platform_seed_publish()','P0001');
reset role;
update public.calendar set is_visible=true where id=940054;

savepoint tampered_platform_seed;
update public.draw_entries set seeding_value=99999 where id=test_fixture.draw_object(22101);
set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
select test_fixture.expect_state('select pg_temp.platform_seed_publish()','40001');
reset role;
rollback to savepoint tampered_platform_seed;

savepoint switch_platform_seed_to_legacy;
set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
select public.tm_confirm(940054,test_fixture.draw_object(254),'format',
  pg_temp.platform_seed_configuration()||'{"ranking_source":"active"}',3);
select test_fixture.expect_state('select pg_temp.platform_seed_publish()','40001');
reset role;
do $$ begin
  assert (select not c.review ? 'native_seeding' and c.seeds_confirmed_at is null and c.revision=4
    from public.tournament_confirmations c where c.event_id=940054 and c.division_id=test_fixture.draw_object(254));
end $$;
set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
select public.tm_confirm(940054,test_fixture.draw_object(254),'seeds',jsonb_build_object('seeds',pg_temp.platform_seed_order()),4);
select test_fixture.expect_state('select pg_temp.platform_seed_publish()','40001');
select public.tm_save_draw(940054,test_fixture.draw_object(254),5,pg_temp.platform_seed_draft());
reset role;
do $$ begin
  assert (select d.status='draft' and d.scoring_rules->>'ranking_source'='active'
    and d.scoring_rules->>'preparation_revision'='5' and not d.scoring_rules ? 'native_seed_edition'
    from public.draws d where d.event_id=940054 and d.draw_kind='main');
  assert (select count(*)=4 and bool_and(e.seeding_value is null)
    from public.draw_entries e join public.draws d on d.id=e.draw_id where d.event_id=940054 and d.draw_kind='main');
end $$;
rollback to savepoint switch_platform_seed_to_legacy;

set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
select pg_temp.platform_seed_publish();
reset role;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
  assert (select d.status='published' and d.scoring_rules#>>'{native_seed_edition,editionRevision}'='2'
    from public.draws d where d.event_id=940054 and d.draw_kind='main');
  assert (select count(*)=4 and bool_and(e.snapshot='{}')
    from public.draw_entries e join public.draws d on d.id=e.draw_id where d.event_id=940054 and d.draw_kind='main');
end $$;
reset role;

rollback to savepoint platform_seeding_scenario;
\echo Platform frozen seeding passed against the official edition, including published draw readback and legacy fallbacks.
