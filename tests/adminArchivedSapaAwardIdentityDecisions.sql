\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_admin_archived_sapa_award_identity_decisions_test'
    or exists(select from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use the empty disposable fourm_admin_archived_sapa_award_identity_decisions_test database';
  end if;
end $$;
set client_min_messages to warning;
\ir tournament/schema.sql
alter table public.calendar add column cancelled_at timestamptz,add column sapa_status text default 'Gold',
  add column registration_access text default 'public',add column sanction_status text default 'approved',
  add column rankedin_id text,add column rankedin_url text,add column is_league boolean default false,
  add column is_quick_event boolean default false,add column is_weekly boolean default false;
alter table public.tournament_divisions add column cancelled_at timestamptz;
alter table public.players add column approved boolean default true,add column account_type text default 'player',
  add column rankedin_id text,add column visible boolean default true;
create view public.players_public as select id,name,approved,account_type from public.players where approved and visible;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select public.account_is_active() and current_setting('fixture.identity_session',true) is distinct from 'expired'
$$;
create function public.is_super_admin(p_email text) returns boolean language sql stable as $$
  select auth.uid() in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')
    and lower(auth.email())=lower(p_email)
$$;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201150504_serve_verified_historical_tournament_rosters.sql
\ir ../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql
\ir ../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261203072346_native_sapa_main_rankings.sql
\ir ../supabase/migrations/20261203082646_native_circuit_ranking_editions.sql
\ir ../supabase/migrations/20261203104104_native_player_ranking_breakdowns.sql
\ir ../supabase/migrations/20261203115003_resolve_archived_sapa_award_divisions.sql
\ir ../supabase/migrations/20261203121022_reviewable_archived_sapa_award_identity_sources.sql
\ir ../supabase/migrations/20261203121118_review_archived_sapa_award_identity_decisions.sql
create extension dblink;

create function pg_temp.identity_event() returns bigint language sql immutable as $$ select 922337203685477581::bigint $$;
create function pg_temp.identity_actor(p_actor integer,p_state text default 'active')
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-00000000000'||p_actor,false);
  perform set_config('fixture.identity_session',p_state,false);
end $$;
create function pg_temp.expect_error(p_query text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then if sqlstate=p_state then return; end if; raise;
  end;
  raise exception 'Expected % for %',p_state,p_query;
end $$;
create function pg_temp.identity_slot(p_entry text,p_side integer) returns jsonb language sql as $$
  select private.native_sapa_archive_award_identity_slot('men',current_date-1,pg_temp.identity_event(),'5001',p_entry,p_side)
$$;
create function pg_temp.identity_review(p_entry text,p_side integer,p_action text,p_player text,p_reference text,
  p_key text,p_revision integer) returns jsonb language sql as $$
  select public.review_admin_archived_sapa_award_identity('men',current_date-1,pg_temp.identity_event(),'5001',
    p_entry,p_side,p_action,p_player,p_reference,p_key,p_revision)
$$;
create function pg_temp.identity_confirm(p_entry text,p_side integer,p_token text) returns jsonb language sql as $$
  select public.confirm_admin_archived_sapa_award_identity('men',current_date-1,pg_temp.identity_event(),'5001',
    p_entry,p_side,p_token::uuid)
$$;
create function pg_temp.identity_confirm_sql(p_entry text,p_side integer,p_token text) returns text language sql as $$
  select format('select public.confirm_admin_archived_sapa_award_identity(%L,%L,%L,%L,%L,%L,%L)',
    'men',current_date-1,pg_temp.identity_event(),'5001',p_entry,p_side,p_token)
$$;
create function pg_temp.identity_assign(p_entry text,p_side integer,p_player text,p_key text,p_revision integer default 0)
returns jsonb language sql as $$
  select pg_temp.identity_review(p_entry,p_side,'assign',p_player,'Official fixture proof',p_key,p_revision)
$$;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000000001','platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000002','other-platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000003','organiser@fixture.invalid');
insert into public.players(id,name,email,rankedin_id,visible) values
  (9223372036854775807,'Public player no provider','one@fixture.invalid',null,true),
  (100,'Ordinary exact public player','public@fixture.invalid','R000000001',true),
  (101,'First ambiguous player','ambiguous-one@fixture.invalid','R000000002',true),
  (102,'Second ambiguous player','ambiguous-two@fixture.invalid','R000000002',false),
  (104,'Private ordinary player','private@fixture.invalid','R000000004',false),
  (201,'Known wrong player provider','wrong@fixture.invalid','R000000099',true),
  (202,'Unlinked race target','race-one@fixture.invalid',null,true),
  (203,'Unlinked alternative target','race-two@fixture.invalid',null,true),
  (204,'Unlinked stale target','stale@fixture.invalid',null,true),
  (205,'Unlinked eligible target','eligible@fixture.invalid',null,true),
  (206,'Unlinked superseded target','superseded@fixture.invalid',null,true);
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status,rankedin_id)
values(pg_temp.identity_event(),'Archived award identity fixtures',current_date-12,current_date-10,false,'completed','83123');
insert into private.rankedin_history_records(kind,record_key,event_key,data) values
('event','published-tournament:83123','tournament:83123','{
  "version":1,"providerId":"83123","classes":[{"Id":"5001","Name":"Men Open","IsPublished":true,"TournamentDraws":[{"Stage":1,"Strength":0}]}],
  "matches":[{"Id":"501","ShowResult":true,"MatchResult":{"IsPlayed":true}}],
  "draws":[{"classId":"5001","stage":1,"strength":0,"payload":[{"BaseType":"Elimination"}]}],"winners":[],
  "pointsStatus":"verified","rankingAwardEvidenceStatus":"verified","rankingAwardEvidence":{
    "version":1,"providerId":"83123","rankingId":15809,"divisions":[{"classId":"5001","entryType":"doubles",
      "category":"men","sourceScope":{"matchType":3,"ageGroup":82},"rows":[
        {"entryId":"7001","position":"1","points":180.115,"providerIds":[null,"R000000001"]},
        {"entryId":"7002","position":"2","points":145,"providerIds":["R000000002",null]},
        {"entryId":"7003","position":"3","points":103,"providerIds":["R000000003","R000000004"]},
        {"entryId":"7004","position":"4","points":105,"providerIds":[null,null]},
        {"entryId":"7005","position":"5","points":106,"providerIds":["R000000005",null]},
        {"entryId":"7006","position":"6","points":110,"providerIds":[null,null]}
    ]}]}}');
select pg_temp.identity_slot('7001',1)->>'sourceKey' first_key \gset
select pg_temp.identity_slot('7001',2)->>'sourceKey' public_key \gset
select pg_temp.identity_slot('7002',1)->>'sourceKey' ambiguous_key \gset
select pg_temp.identity_slot('7002',2)->>'sourceKey' missing_key \gset
select pg_temp.identity_slot('7003',1)->>'sourceKey' known_key \gset
select pg_temp.identity_slot('7003',2)->>'sourceKey' hidden_key \gset
select pg_temp.identity_slot('7004',1)->>'sourceKey' race_left_key \gset
select pg_temp.identity_slot('7004',2)->>'sourceKey' race_right_key \gset
select pg_temp.identity_slot('7005',1)->>'sourceKey' superseded_key \gset
select pg_temp.identity_slot('7006',1)->>'sourceKey' race_same_key \gset
select pg_temp.identity_slot('7006',2)->>'sourceKey' profile_pin_key \gset

do $$declare role_name text;
begin
  assert pg_temp.identity_slot('7001',2)->>'reason'='public_match';
  assert pg_temp.identity_slot('7003',2)->>'reason'='hidden_match';
  assert pg_temp.identity_slot('7002',1)->>'reason'='ambiguous_match';
  assert pg_temp.identity_slot('7003',1)->>'reason'='no_match';
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(role_name,'private.archived_sapa_award_identity_decisions','SELECT, INSERT, UPDATE, DELETE, TRUNCATE');
    assert not has_table_privilege(role_name,'private.archived_sapa_award_identity_reviews','SELECT, INSERT, UPDATE, DELETE, TRUNCATE');
    assert has_function_privilege(role_name,
      'public.review_admin_archived_sapa_award_identity(text,date,bigint,text,text,integer,text,text,text,text,integer)','EXECUTE')
      =(role_name='authenticated');
    assert has_function_privilege(role_name,
      'public.confirm_admin_archived_sapa_award_identity(text,date,bigint,text,text,integer,uuid)','EXECUTE')
      =(role_name='authenticated');
  end loop;
end $$;

set role authenticated;
select pg_temp.identity_actor(3);
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7001'',1,''205'',%L)',:'first_key'),'42501');
select pg_temp.identity_actor(1,'expired');
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7001'',1,''205'',%L)',:'first_key'),'42501');
select pg_temp.identity_actor(1);
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7001'',2,''205'',%L)',:'public_key'),'22023');
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7003'',2,''205'',%L)',:'hidden_key'),'22023');
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7003'',1,''201'',%L)',:'known_key'),'22023');
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7001'',1,''100'',%L)',:'first_key'),'22023');
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7001'',1,''104'',%L)',:'first_key'),'22023');
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7001'',1,''0205'',%L)',:'first_key'),'22023');
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7001'',1,''205'',%L,1)',:'first_key'),'40001');
select pg_temp.expect_error(format('select pg_temp.identity_review(''7001'',1,''assign'',''205'',%L,%L,0)',
  repeat('x',201),:'first_key'),'22023');
select pg_temp.expect_error(format('select pg_temp.identity_review(''7001'',1,''assign'',''205'',%L,%L,0)',
  E'Official\nproof',:'first_key'),'22023');
select pg_temp.identity_assign('7002',1,'101',:'ambiguous_key')->>'reviewToken' ambiguous_token \gset
select pg_temp.identity_assign('7002',2,'204',:'missing_key')->>'reviewToken' stale_profile_token \gset
select pg_temp.identity_assign('7003',1,'205',:'known_key')->>'reviewToken' stale_archive_token \gset
select pg_temp.identity_assign('7001',1,'205',:'first_key')->>'reviewToken' expiry_token \gset
select pg_temp.identity_review('7001',1,'assign','9223372036854775807',repeat('a',200),:'first_key',0)->>'reviewToken' first_token \gset
select pg_temp.identity_actor(2);
select pg_temp.expect_error(pg_temp.identity_confirm_sql('7001',1,:'first_token'),'40001');
select pg_temp.identity_actor(1);
select pg_temp.expect_error(pg_temp.identity_confirm_sql('7001',2,:'first_token'),'40001');
reset role;

update private.archived_sapa_award_identity_reviews set expires_at=clock_timestamp()-interval '1 minute'
  where token=:'expiry_token'::uuid;
update public.players set rankedin_id='R000000098' where id=204;
update private.rankedin_history_records set data=jsonb_set(data,'{rankingAwardEvidence,divisions,0,rows,2,points}','104')
  where record_key='published-tournament:83123';
set role authenticated;
select pg_temp.expect_error(pg_temp.identity_confirm_sql('7001',1,:'expiry_token'),'40001');
select pg_temp.expect_error(pg_temp.identity_confirm_sql('7002',2,:'stale_profile_token'),'40001');
select pg_temp.expect_error(pg_temp.identity_confirm_sql('7003',1,:'stale_archive_token'),'40001');
reset role;
update private.rankedin_history_records set data=jsonb_set(data,'{rankingAwardEvidence,divisions,0,rows,2,points}','103')
  where record_key='published-tournament:83123';
set role authenticated;
select pg_temp.identity_confirm('7002',1,:'ambiguous_token');
select pg_temp.identity_confirm('7001',1,:'first_token') first_receipt \gset
select pg_temp.identity_confirm('7001',1,:'first_token') repeated_receipt \gset
select set_config('fixture.first_receipt',:'first_receipt',false);
select set_config('fixture.repeated_receipt',:'repeated_receipt',false);
select pg_temp.expect_error(format('select pg_temp.identity_assign(''7004'',1,''9223372036854775807'',%L)',:'race_left_key'),'22023');
select pg_temp.identity_assign('7005',1,'206',:'superseded_key')->>'reviewToken' superseded_token \gset
select pg_temp.identity_confirm('7005',1,:'superseded_token');
reset role;
do $$declare first_receipt jsonb:=current_setting('fixture.first_receipt')::jsonb;
begin
  assert first_receipt=current_setting('fixture.repeated_receipt')::jsonb;
  assert first_receipt->>'eventId'=pg_temp.identity_event()::text and first_receipt->>'divisionId'='archive:5001';
  assert first_receipt->>'entryId'='7001' and first_receipt->'side'='1' and first_receipt->'revision'='1';
  assert first_receipt->>'playerId'='9223372036854775807' and first_receipt->>'action'='assign';
  assert not(first_receipt ? 'proofReference');
  assert char_length((select d.proof_reference from private.archived_sapa_award_identity_decisions d
    where d.entry_id='7001' and side=1 and revision=1))=200;
  assert pg_temp.identity_slot('7002',1)->>'effectivePlayerId'='101';
end $$;

-- The archive slot and 4M profile can have independent provider evidence.
begin;
set role authenticated;
select pg_temp.identity_assign('7006',2,'204',:'profile_pin_key')->>'reviewToken' profile_pin_token \gset
select pg_temp.identity_confirm('7006',2,:'profile_pin_token');
reset role;
do $$begin
  assert pg_temp.identity_slot('7006',2)->>'effectivePlayerId'='204';
  assert exists(select from private.archived_sapa_award_identity_decisions d where d.entry_id='7006' and d.side=2
    and d.provider_player_id is null and d.profile_provider_id='R000000098');
end $$;
update public.players set rankedin_id='R000000097' where id=204;
do $$begin assert pg_temp.identity_slot('7006',2)->'effectivePlayerId'='null'; end $$;
update public.players set rankedin_id=null where id=204;
do $$begin assert pg_temp.identity_slot('7006',2)->'effectivePlayerId'='null'; end $$;
update public.players set rankedin_id='R000000098' where id=204;
do $$begin assert pg_temp.identity_slot('7006',2)->>'effectivePlayerId'='204'; end $$;
update public.players set rankedin_id='R000000097' where id=9223372036854775807;
do $$begin assert pg_temp.identity_slot('7001',1)->>'effectivePlayerId'='9223372036854775807'; end $$;
update public.players set rankedin_id='R000000099' where id=206;
do $$begin assert pg_temp.identity_slot('7005',1)->'effectivePlayerId'='null'; end $$;
rollback;

insert into public.players(id,name,email,rankedin_id,visible)
values(110,'New ordinary verified player','ordinary@fixture.invalid','R000000005',true);
do $$begin
  assert pg_temp.identity_slot('7005',1)->>'reason'='public_match';
  assert pg_temp.identity_slot('7005',1)->>'effectivePlayerId'='110';
end $$;
select pg_temp.identity_slot('7005',1)->>'sourceKey' superseded_current_key \gset
set role authenticated;
select pg_temp.identity_review('7005',1,'revoke',null,'Official revocation fixture',:'superseded_current_key',1)->>'reviewToken' superseded_revoke \gset
select pg_temp.identity_confirm('7005',1,:'superseded_revoke');
select pg_temp.identity_review('7001',1,'revoke',null,'Corrected proof fixture',:'first_key',1)->>'reviewToken' first_revoke \gset
select pg_temp.identity_confirm('7001',1,:'first_revoke') first_revocation_receipt \gset
select pg_temp.identity_confirm('7001',1,:'first_revoke') repeated_revocation_receipt \gset
select set_config('fixture.first_revocation_receipt',:'first_revocation_receipt',false);
select set_config('fixture.repeated_revocation_receipt',:'repeated_revocation_receipt',false);
select pg_temp.identity_confirm('7001',1,:'first_token') original_after_revoke \gset
select set_config('fixture.original_after_revoke',:'original_after_revoke',false);
reset role;
do $$declare revocation jsonb:=current_setting('fixture.first_revocation_receipt')::jsonb;
begin
  assert revocation=current_setting('fixture.repeated_revocation_receipt')::jsonb;
  assert revocation->'playerId'='null' and revocation->>'action'='revoke' and revocation->'revision'='2';
  assert current_setting('fixture.original_after_revoke')::jsonb=current_setting('fixture.first_receipt')::jsonb;
  assert pg_temp.identity_slot('7005',1)->>'effectivePlayerId'='110';
  assert pg_temp.identity_slot('7001',1)->'effectivePlayerId'='null';
  assert private.latest_archived_sapa_award_identity(pg_temp.identity_event(),'5001','7001',1)->'revision'='2';
  assert (select count(*) from private.archived_sapa_award_identity_decisions d where d.entry_id='7001' and side=1)=2;
  assert (select rankedin_id from public.players where id=9223372036854775807) is null;
end $$;

create function pg_temp.await_identity_lock(p_connection text,p_pid integer) returns void language plpgsql as $$
declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists(select from pg_locks where pid=p_pid and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy(p_connection)=0 then
      raise exception 'The competing decision did not wait for the exact archive event lock.';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
select dblink_connect('identity_race',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select dblink_exec('identity_race','set statement_timeout=''12s''');
select dblink_exec('identity_race','set role authenticated');
select dblink_exec('identity_race','set request.jwt.claim.sub=''00000000-0000-4000-8000-000000000001''');
select pid as concurrent_pid from dblink('identity_race','select pg_backend_pid()') remote(pid integer) \gset
set role authenticated;
select pg_temp.identity_assign('7006',1,'203',:'race_same_key')->>'reviewToken' winning_same_token \gset
select pg_temp.identity_assign('7006',1,'205',:'race_same_key')->>'reviewToken' losing_same_token \gset
begin;
select pg_temp.identity_confirm('7006',1,:'winning_same_token');
select dblink_send_query('identity_race',pg_temp.identity_confirm_sql('7006',1,:'losing_same_token'));
reset role;
select pg_temp.await_identity_lock('identity_race',:'concurrent_pid'::integer);
commit;
select * from dblink_get_result('identity_race',false) as rejected(receipt jsonb);
do $$begin assert dblink_error_message('identity_race') like '%slot or decision changed%'; end $$;
select * from dblink_get_result('identity_race',false) as drained(receipt jsonb);
set role authenticated;
select pg_temp.identity_assign('7004',1,'202',:'race_left_key')->>'reviewToken' winning_other_token \gset
select pg_temp.identity_assign('7004',2,'202',:'race_right_key')->>'reviewToken' losing_other_token \gset
begin;
select pg_temp.identity_confirm('7004',1,:'winning_other_token');
select dblink_send_query('identity_race',pg_temp.identity_confirm_sql('7004',2,:'losing_other_token'));
reset role;
select pg_temp.await_identity_lock('identity_race',:'concurrent_pid'::integer);
commit;
select * from dblink_get_result('identity_race',false) as rejected(receipt jsonb);
do $$begin
  assert dblink_error_message('identity_race') like '%selected player or previous decision changed%';
  assert (select count(*) from private.archived_sapa_award_identity_decisions d where d.entry_id='7004')=1;
  assert (select count(*) from private.archived_sapa_award_identity_decisions d where d.entry_id='7006')=1;
end $$;
select dblink_disconnect('identity_race');
