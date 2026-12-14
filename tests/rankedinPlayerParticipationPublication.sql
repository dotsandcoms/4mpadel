\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_player_participation_publication_test'
    or exists(select from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use the empty disposable fourm_player_participation_publication_test database';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;

create table public.players (id bigint primary key,approved boolean,account_type text,rankedin_id text,listed boolean);
create view public.players_public as select id from public.players where approved and listed;
create table public.calendar (
  id bigint primary key,event_name text default 'Fixture event',slug text,is_manual boolean default false,
  is_league boolean default false,is_quick_event boolean default false,is_weekly boolean default false,
  rankedin_id text,rankedin_url text,start_date date default '2025-01-01',end_date date default '2025-02-01',
  is_visible boolean default true,event_status text default 'active',cancelled_at timestamptz,
  sanction_status text default 'approved',registration_access text default 'public'
);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261204100339_serve_verified_player_rankedin_participation.sql

-- Shared CI fixtures may create the service role before this database exists.
create policy fixture_worker on private.rankedin_history_jobs to service_role using (true) with check (true);
create policy fixture_worker on private.rankedin_history_records to service_role using (true) with check (true);

insert into public.players values
  (9007199254740993,true,'player',' r000000123 ',true),
  (2,false,'player','R000000123',false),
  (3,true,'player','R000000124',false),
  (4,true,'coach','R000000125',true),
  (5,true,'player','R000000126',true),
  (6,true,'player','R000000127',true),
  (8,true,'player','R000000128',true);
insert into private.rankedin_history_records(kind,record_key,data) values
  ('player','R000000123','{"player_ids":["R000000123"],"internal_id":"9007199254740995"}'),
  ('player','R000000124','{"player_ids":["R000000124"],"internal_id":"41"}'),
  ('player','R000000125','{"player_ids":["R000000125"],"internal_id":"42"}'),
  ('player','R000000126','{"player_ids":["R000000126"],"internal_id":"43"}'),
  ('player','R000000127','{"player_ids":["R000000127"],"internal_id":"44"}'),
  ('player','R000000128','{"player_ids":["R000000128"],"internal_id":"45"}'),
  ('participation','R000000126:tournament:100','{"player_ids":["R000000126"],"name":"Partial normalized archive"}');

create function pg_temp.save_participation(p_owner text,p_internal text,p_events jsonb) returns void language sql as $$
  insert into private.rankedin_history_records as saved(kind,record_key,data,last_seen_at)
  values ('player','published-player-participation:'||p_owner||':'||p_internal,
    jsonb_strip_nulls(jsonb_build_object('publication',jsonb_build_object(
      'version',1,'snapshotId','01234567-0123-4123-8123-0123456789ab','providerId',p_owner,'internalId',p_internal,
      'coverage','complete-provider-feed','capturedAt','2026-01-01T12:34:56.000Z','total',jsonb_array_length(p_events),
      'events',p_events,'privateOwnerEmail','private-fixture'))),'2026-01-01T12:34:56Z')
  on conflict (kind,record_key) do update set data=excluded.data
$$;

insert into public.calendar(id,rankedin_id,rankedin_url,is_league,is_visible,registration_access,sanction_status,event_status) values
  (101,'101','https://www.rankedin.com/en/tournament/101/public',false,true,'public','approved','active'),
  (103,'103',null,false,false,'public','approved','active'),
  (104,null,'/en/tournament/104/hidden',false,false,'public','approved','active'),
  (105,'105',null,false,true,'public','approved','live'),
  (106,null,null,false,true,'public','approved','completed'),
  (107,'107',null,false,true,'unlisted','approved','active'),
  (108,'108',null,false,true,'public','pending','active'),
  (109,'109',null,false,true,'public','approved','cancelled'),
  (113,'113',null,false,true,'public','approved','active'),
  (133,null,'https://www.rankedin.com/en/tournament/113/duplicate',false,true,'public','approved','active'),
  (114,'114','https://www.rankedin.com/en/tournament/115/conflicting',false,false,'public','approved','active'),
  (1166,null,'https://www.rankedin.com/en/tournament/1166/distinct',false,false,'public','approved','active'),
  (118,'118',null,true,false,'public','approved','active'),
  (119,'119','https://www.rankedin.com/en/clubleague/119/ended',true,true,'public','approved','active'),
  (120,'120',null,false,true,'public','approved','completed'),
  (123,'123','https://www.rankedin.com/en/teamleague/124/wrong-kind',false,false,'public','approved','active');
update public.calendar set cancelled_at=now(),event_status='active' where id=109;
update public.calendar set start_date=current_date+1,end_date=current_date+2 where id=120;
select pg_temp.save_participation('R000000123','9007199254740995','[
  {"providerId":"101","kind":"tournament","name":"Linked Past Open","startDate":"2025-01-10","endDate":null,"state":4,"email":"private-fixture","link":"private-fixture"},
  {"providerId":"102","kind":"teamleague","name":"External League","startDate":"2025-01-09","endDate":"2025-10-30","poolId":"71"},
  {"providerId":"103","kind":"clubleague","name":"External Club Season","startDate":"2025-01-08","state":4},
  {"providerId":"103","kind":"tournament","name":"Hidden tournament","startDate":"2025-01-08","state":4},
  {"providerId":"104","kind":"tournament","name":"Hidden URL","startDate":"2025-01-08","state":4},
  {"providerId":"105","kind":"tournament","name":"Live Calendar","startDate":"2025-01-08","state":4},
  {"providerId":"106","kind":"tournament","name":"Moved tournament","startDate":"2025-01-08","state":4},
  {"providerId":"106","kind":"teamleague","name":"Distinct team league","startDate":"2025-01-08","state":4},
  {"providerId":"107","kind":"tournament","name":"Unlisted tournament","startDate":"2025-01-08","state":4},
  {"providerId":"108","kind":"tournament","name":"Unapproved tournament","startDate":"2025-01-08","state":4},
  {"providerId":"109","kind":"tournament","name":"Cancelled Calendar","startDate":"2025-01-08","state":4},
  {"providerId":"110","kind":"teamleague","name":"Unknown end league","startDate":"2025-01-08","state":7},
  {"providerId":"111","kind":"teamleague","name":"Future end league","startDate":"2025-01-08","endDate":"9999-12-31"},
  {"providerId":"112","kind":"tournament","name":"Future Start","startDate":"9999-12-30","state":4},
  {"providerId":"113","kind":"tournament","name":"Duplicate Calendar link","startDate":"2025-01-08","state":4},
  {"providerId":"114","kind":"tournament","name":"Conflicting Calendar ID","startDate":"2025-01-08","state":4},
  {"providerId":"115","kind":"tournament","name":"Conflicting Calendar URL","startDate":"2025-01-08","state":4},
  {"providerId":"116","kind":"tournament","name":"Exact identifier only","startDate":"2025-01-07","state":4},
  {"providerId":"117","kind":"tournament","name":"Cancelled in provider","startDate":"2025-01-08","endDate":"2025-01-09","state":2},
  {"providerId":"118","kind":"clubleague","name":"Unresolved Calendar league","startDate":"2025-01-08","state":4},
  {"providerId":"119","kind":"clubleague","name":"Elapsed Calendar season","startDate":"2025-01-06"},
  {"providerId":"120","kind":"tournament","name":"Rescheduled into future","startDate":"2025-01-08","state":4},
  {"providerId":"121","kind":"teamleague","name":"Still active with passed end","startDate":"2025-01-08","endDate":"2025-04-08","state":3},
  {"providerId":"122","kind":"tournament","name":"Unknown status with passed end","startDate":"2025-01-08","endDate":"2025-01-09","state":99},
  {"providerId":"123","kind":"tournament","name":"Calendar ID with conflicting type","startDate":"2025-01-08","state":4},
  {"providerId":"124","kind":"teamleague","name":"Calendar URL with conflicting type","startDate":"2025-01-08","state":4}
]');
select pg_temp.save_participation('R000000124','41','[]');
select pg_temp.save_participation('R000000125','42','[]');
select pg_temp.save_participation('R000000127','44','[]');

do $$ begin
  assert to_regclass('private.event_competition_handovers') is null;
  assert to_regprocedure('private.admin_migration_event_link(text,text,boolean,boolean)') is null;
  assert public.get_public_player_rankedin_participation(9007199254740993,'R000000123')->'events'
    @> '[{"providerId":"106","kind":"tournament"}]';
end $$;
-- Install only the existing ledger contract to test compatibility on a handover deployment.
create table private.event_competition_handovers (
  event_id bigint primary key, provider_id text not null unique
);
alter table private.event_competition_handovers enable row level security;
revoke all on private.event_competition_handovers from public,anon,authenticated,service_role;
insert into private.event_competition_handovers values (106,'106');

-- Exercise the real worker output through the production lease and reader.
\set participation_capture `node tests/fixtures/build-rankedin-player-participation.mjs`
set local fixture.participation_capture=:'participation_capture';
set local role service_role;
do $$declare
  capture jsonb:=current_setting('fixture.participation_capture')::jsonb;
  page jsonb:=capture->'page';
  worker_job jsonb;
begin
  perform public.rankedin_history_seed(false,jsonb_build_array(capture->'target'));
  worker_job:=public.rankedin_history_claim();
  assert worker_job->>'key'='participation:R000000128:45';
  assert public.rankedin_history_finish(worker_job->>'key',(worker_job->>'lease_id')::uuid,
    page->>'state',(page->>'nextSeconds')::integer,page->'cursor',null,page->'records',page->'jobs');
end $$;
reset role;

do $$begin
  assert not has_table_privilege('anon','private.rankedin_history_records','SELECT');
  assert not has_table_privilege('authenticated','private.event_competition_handovers','SELECT');
  assert not has_function_privilege('authenticated','public.rankedin_history_finish(text,uuid,text,integer,jsonb,text,jsonb,jsonb)','EXECUTE');
  assert not has_function_privilege('service_role','public.get_public_player_rankedin_participation(bigint,text,integer,integer)','EXECUTE');
end $$;

set local role anon;
do $$declare first_page jsonb; second_page jsonb; all_rows jsonb; empty jsonb; begin
  first_page:=public.get_public_player_rankedin_participation(9007199254740993,'R000000123',0,2);
  second_page:=public.get_public_player_rankedin_participation(9007199254740993,'R000000123',2,2);
  all_rows:=public.get_public_player_rankedin_participation(9007199254740993,'R000000123');
  assert first_page->>'source'='archive' and first_page->>'coverage'='complete-provider-feed';
  assert first_page->'playerId'='"9007199254740993"'::jsonb and first_page->'providerPlayerId'='"9007199254740995"'::jsonb;
  assert first_page->>'rankedinId'='R000000123' and first_page->>'snapshotId'='01234567-0123-4123-8123-0123456789ab';
  assert first_page->>'projectionId'~'^[a-f0-9]{32}$' and first_page->'projectionId'=second_page->'projectionId';
  assert first_page->'snapshotId'=second_page->'snapshotId' and first_page->'updatedAt'=second_page->'updatedAt';
  assert first_page->'total'='6'::jsonb and first_page->'total'=second_page->'total';
  assert first_page->'events'='[
    {"providerId":"101","kind":"tournament","name":"Linked Past Open","startDate":"2025-01-10","endDate":null,"calendarId":"101"},
    {"providerId":"102","kind":"teamleague","name":"External League","startDate":"2025-01-09","endDate":"2025-10-30","poolId":"71"}
  ]'::jsonb;
  assert second_page->'events'='[
    {"providerId":"103","kind":"clubleague","name":"External Club Season","startDate":"2025-01-08","endDate":null},
    {"providerId":"106","kind":"teamleague","name":"Distinct team league","startDate":"2025-01-08","endDate":null}
  ]'::jsonb;
  assert jsonb_array_length(all_rows->'events')=6 and all_rows#>>'{events,4,providerId}'='116'
    and all_rows#>>'{events,5,calendarId}'='119' and all_rows::text not like '%private-fixture%';
  assert public.get_public_player_rankedin_participation(9007199254740993,'R000000123',2147483647,100)->'events'='[]'::jsonb;
  empty:=public.get_public_player_rankedin_participation(6,'R000000127');
  assert empty->'events'='[]'::jsonb and empty->'total'='0'::jsonb;
  assert public.get_public_player_rankedin_participation(8,'R000000128')->'events'='[
    {"providerId":"201","kind":"tournament","name":"Verified Open","startDate":"2025-10-04","endDate":null}
  ]'::jsonb;
  assert public.get_public_player_rankedin_participation(2,'R000000123') is null;
  assert public.get_public_player_rankedin_participation(3,'R000000124') is null;
  assert public.get_public_player_rankedin_participation(4,'R000000125') is null;
  assert public.get_public_player_rankedin_participation(5,'R000000126') is null;
  assert public.get_public_player_rankedin_participation(9007199254740993,'R000000124') is null;
  assert public.get_public_player_rankedin_participation(9007199254740993,'r000000123') is null;
  assert public.get_public_player_rankedin_participation(9007199254740993,'R000000123',-1,1) is null;
  assert public.get_public_player_rankedin_participation(9007199254740993,'R000000123',0,101) is null;
end $$;
reset role;

do $$declare before jsonb; after jsonb; begin
  before:=public.get_public_player_rankedin_participation(9007199254740993,'R000000123');
  -- A visibility change with the same returned count must invalidate paging.
  update public.calendar set is_visible=(id=104) where id in (101,104);
  after:=public.get_public_player_rankedin_participation(9007199254740993,'R000000123');
  assert after->'total'=before->'total' and after->'snapshotId'=before->'snapshotId';
  assert after->'projectionId'<>before->'projectionId' and after->'events' @> '[{"calendarId":"104"}]'::jsonb;
  insert into public.players values (7,true,'player','R000000123',false);
  assert public.get_public_player_rankedin_participation(9007199254740993,'R000000123') is null;
  delete from public.players where id=7;
  update private.rankedin_history_records set data='{"internal_id":"41"}' where record_key='R000000123';
  assert public.get_public_player_rankedin_participation(9007199254740993,'R000000123') is null;
end $$;

do $$declare original jsonb; invalid jsonb; begin
  perform pg_temp.save_participation('R000000126','43','[
    {"providerId":"128","kind":"tournament","name":"Past Open","startDate":"2025-01-01","state":4}
  ]');
  select data into original from private.rankedin_history_records where record_key='published-player-participation:R000000126:43';
  assert public.get_public_player_rankedin_participation(5,'R000000126')->'total'='1'::jsonb;
  for invalid in select value from jsonb_array_elements(jsonb_build_array(
    jsonb_set(original,'{publication,total}','0'),
    jsonb_set(original,'{publication,version}','2'),
    jsonb_set(original,'{publication,coverage}','"partial"'),
    jsonb_set(original,'{publication,snapshotId}','"broken"'),
    jsonb_set(original,'{publication,internalId}','"999"'),
    jsonb_set(original,'{publication,providerId}','"R000000199"'),
    jsonb_set(original,'{publication,events,0,providerId}','"9223372036854775808"'),
    jsonb_set(original,'{publication,events,0,startDate}','"2025-02-31"'),
    jsonb_set(original,'{publication,events,0,endDate}','"2024-12-31"'),
    jsonb_set(jsonb_set(original,'{publication,total}','2'),'{publication,events,1}',original#>'{publication,events,0}')
  )) loop
    update private.rankedin_history_records set data=invalid where record_key='published-player-participation:R000000126:43';
    assert public.get_public_player_rankedin_participation(5,'R000000126') is null;
  end loop;
end $$;
set local role authenticated;
do $$begin
  assert public.get_public_player_rankedin_participation(6,'R000000127')->'total'='0'::jsonb;
end $$;
reset role;
rollback;
