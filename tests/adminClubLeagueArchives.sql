\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_admin_club_league_archives_test'
    or exists(select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use the empty disposable fourm_admin_club_league_archives_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
grant usage on schema auth to authenticated;
create function auth.email() returns text language sql stable as $$ select current_setting('club_archive.email',true) $$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() in ('super@fixture.invalid','host@fixture.invalid')
$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('super@fixture.invalid','expired@fixture.invalid')
$$;
create table public.calendar (
  id bigint primary key,event_name text,start_date date default current_date-14,end_date date default current_date-4,
  rankedin_id text,rankedin_url text,is_manual boolean default false,is_league boolean default true,
  is_quick_event boolean default false,is_visible boolean default true,event_status text default 'active',
  registration_access text default 'public',sanction_status text default 'approved',sapa_status text default 'None'
);
create table public.tournament_divisions(id bigint primary key,event_id bigint,is_active boolean,cancelled_at timestamptz);
create table public.draws(id bigint primary key,event_id bigint,division_id bigint,format text,status text,scoring_rules jsonb);
create table public.draw_entries(id bigint primary key,draw_id bigint,status text,player_one_name text);
create table public.draw_matches(id bigint primary key,draw_id bigint,status text,result_type text,
  entry_one_id bigint,entry_two_id bigint,americano_fixture_key text,scheduled_start timestamptz,court_name text);
create table public.tournament_schedules(event_id bigint primary key,published_revision integer,published_assignments jsonb);
create table public.event_registrations_public(event_id bigint,division_id bigint,status text,full_name text);
create function private.public_fixture_timestamp(p_value text) returns timestamptz language sql immutable strict
as $$ select p_value::timestamptz $$;
create function public.get_public_native_team_league_with_pools(p_event bigint) returns jsonb language sql stable as $$
  select jsonb_build_object('eventId',p_event,'state','published','teams','[{}]'::jsonb,'fixtures','[{}]'::jsonb) where p_event=317
$$;
create function public.get_event_points_sheet(bigint) returns jsonb language sql stable as $$ select null::jsonb $$;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201150504_serve_verified_historical_tournament_rosters.sql
\ir ../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202180000_admin_event_migration_review.sql
\ir ../supabase/migrations/20261202190000_queue_reviewed_event_archives.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202220000_admin_club_league_archives.sql

-- Some test runs reuse a service_role created without BYPASSRLS.
create policy fixture_worker on private.rankedin_history_jobs to service_role using (true) with check (true);
create policy fixture_worker on private.rankedin_history_records to service_role using (true) with check (true);

insert into public.calendar(id,event_name,rankedin_id,rankedin_url)
select id,'Club fixture '||id,'31'||id,'https://www.rankedin.com/en/clubleague/31'||id||'/historical-round'
from generate_series(301,318) id;
update public.calendar set is_visible=false where id=302;
update public.calendar set registration_access='code' where id=303;
update public.calendar set sanction_status='pending' where id=304;
update public.calendar set event_status='cancelled' where id=305;
update public.calendar set start_date=current_date+4,end_date=current_date+7 where id=306;
update public.calendar set rankedin_url='https://notrankedin.fixture.invalid/en/clubleague/31307' where id=307;
update public.calendar set rankedin_url=null where id=308;
update public.calendar set is_quick_event=true where id=309;
update public.calendar set rankedin_id='31311',rankedin_url='https://rankedin.com/en/clubleague/31310/duplicate' where id=311;
update public.calendar set is_manual=true where id=317;
update public.calendar set rankedin_id=null where id=318;

create function pg_temp.club_publication(p_provider text,p_mode text) returns jsonb language sql stable as $$
  with pool as (
    select case when p_mode='partial' then 3 else 2 end size
  )
  select jsonb_build_object('publication',jsonb_build_object('version',1,'leagueId',p_provider,
    'coverage','complete-published-round','title','Synthetic Club League','startsOn',(current_date-14)::text,'endsOn',(current_date-4)::text,
    'pointsStatus',case when p_mode='withheld' then 'unverified' else 'not_linked' end,
    'pools',jsonb_build_array(jsonb_build_object('id','50','name','Example pool',
      'entries',(select jsonb_agg(jsonb_build_object('id',n::text,'name','Entry '||n,
        'players',jsonb_build_array(jsonb_build_object('name','Sample player '||n,'internal','private-node')))) from generate_series(1,pool.size) n),
      'standings',(select jsonb_agg(jsonb_build_object('entryId',n::text,'position',n)) from generate_series(1,pool.size) n),
      'fixtures',(select jsonb_agg(jsonb_build_object('id',(10*a+b)::text,'homeId',a::text,'awayId',b::text,
        'status',case when a=1 and b=2 and p_mode<>'withheld' then 'played' else 'unplayed' end)
        || case when a=1 and b=2 and p_mode<>'withheld' then '{"sets":[{"home":6,"away":2}],"dateLabel":"3 Nov","court":"Court 1"}'::jsonb
           else '{}'::jsonb end) from generate_series(1,pool.size) a cross join generate_series(1,pool.size) b where a<b)
    )))) from pool
$$;

create function pg_temp.expect_error(p_sql text,p_state text,p_message text default '%') returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state and sqlerrm like p_message then return; end if;
    raise;
  end;
  raise exception 'Expected rejection';
end $$;
create function pg_temp.review(p_id bigint) returns jsonb language sql stable as $$
  select public.get_admin_event_migration_review(p_id::text,'all',25,0)#>'{events,0}'
$$;

insert into private.rankedin_history_records(kind,record_key,event_key,data) values
  ('event','published-club-league:31312','clubleague:31312',pg_temp.club_publication('31312','withheld')),
  ('event','published-club-league:31313','clubleague:31313',pg_temp.club_publication('31313','partial')),
  ('event','published-club-league:31314','clubleague:31314',pg_temp.club_publication('31314','published')),
  ('event','published-club-league:31315','clubleague:31315',pg_temp.club_publication('31316','published')),
  ('event','published-club-league:31317','clubleague:31317',pg_temp.club_publication('31317','published'));
insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at,issue) values
  ('catalogue:fixture','catalogue','{}',now()-interval '1 day',null),
  ('clubleague:31301','clubleague','{"event_id":"31301","event_key":"clubleague:31301"}',now()-interval '1 day',null),
  ('clubleague:publication:31315','clubleague','{"event_id":"31315","event_key":"clubleague:31316","publication":true}',now()-interval '1 day',null),
  ('clubleague:publication:31316','clubleague','{"event_id":"31316","event_key":"clubleague:31316","publication":true}',now()+interval '1 hour','rate_limited');

do $$begin
  assert not has_function_privilege('anon','public.request_admin_event_archive(bigint,text)','EXECUTE');
  assert not has_function_privilege('anon','public.request_admin_event_archive(bigint,text,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.rankedin_history_claim_publications(text[])','EXECUTE');
  assert not has_function_privilege('authenticated','private.rankedin_club_league_publication_args(text)','EXECUTE');
  assert has_function_privilege('service_role','public.rankedin_history_claim_publications(text[])','EXECUTE');
end $$;

set local role authenticated;
do $$declare item jsonb; id bigint;
begin
  perform set_config('club_archive.email','host@fixture.invalid',true);
  perform pg_temp.expect_error('select public.request_admin_event_archive(301,''31301'',''club_league'')','42501');
  perform set_config('club_archive.email','expired@fixture.invalid',true);
  perform pg_temp.expect_error('select public.request_admin_event_archive(301,''31301'')','42501');
  perform set_config('club_archive.email','super@fixture.invalid',true);
  foreach id in array array[302,303,304,305,306,307,308,309,310,311,312,313,314,315,317] loop
    assert pg_temp.review(id)->'queueEligible'='false'::jsonb, 'Ineligible event advertised a queue action';
    perform pg_temp.expect_error(format('select public.request_admin_event_archive(%s,%L,''club_league'')',id,'31'||id),'40001');
  end loop;
  perform pg_temp.expect_error('select public.request_admin_event_archive(301,''31302'',''club_league'')','40001');
  perform pg_temp.expect_error('select public.request_admin_event_archive(301,''31301'')','40001');
  perform pg_temp.expect_error('select public.request_admin_event_archive(301,''31301'',''tournament'')','40001');
  perform pg_temp.expect_error('select public.request_admin_event_archive(301,''31301'',''team_league'')','40001');
  perform pg_temp.expect_error('select public.request_admin_event_archive(301,''31301'',null)','40001');
  assert pg_temp.review(310)->'linkConflict'='true'::jsonb, 'Alias with a conflicting raw ID was not flagged';
  assert pg_temp.review(312) @> '{"eventType":"club_league","state":"archived","archiveStatus":"complete", "evidence":{
    "draw":"archived","schedule":"not_applicable","roster":"archived","results":"pending","points":"pending"}}'::jsonb;
  assert pg_temp.review(313) @> '{"state":"archived","archiveStatus":"complete","evidence":{"schedule":"pending","results":"archived","points":"not_applicable"}}'::jsonb;
  assert pg_temp.review(314) @> '{"state":"archived","archiveStatus":"complete","evidence":{"schedule":"archived"}}'::jsonb;
  assert pg_temp.review(315) @> '{"state":"rankedin","archiveStatus":"needs_review","queueEligible":false}'::jsonb;
  assert pg_temp.review(317) @> '{"state":"native","eventType":"team_league","archiveStatus":"idle"}'::jsonb;
  assert pg_temp.review(318) @> '{"providerId":"31318","state":"rankedin","queueEligible":true}'::jsonb;
  assert pg_temp.review(312)::text not like '%Sample player%';
  assert pg_temp.review(301) @> '{"eventType":"club_league","state":"rankedin","archiveStatus":"idle","queueEligible":true}'::jsonb;
  item:=public.request_admin_event_archive(301,'31301','club_league');
  assert item @> '{"eventId":"301","providerId":"31301","eventType":"club_league","status":"queued"}'::jsonb;
  assert public.request_admin_event_archive(301,'31301','club_league')->>'status'='already_queued';
  assert pg_temp.review(301) @> '{"archiveStatus":"queued","queueEligible":false}'::jsonb;
end $$;
reset role;
update private.rankedin_history_jobs set next_attempt_at=now() where job_key='clubleague:publication:31301';

set local role service_role;
do $$begin
  assert public.rankedin_history_claim() is null, 'Global throttle was ignored';
  assert public.rankedin_history_claim_publications(array['clubleague:publication:31301']) is null, 'Club pilot bypassed global throttle';
  perform pg_temp.expect_error('select public.rankedin_history_claim_publications(array[''clubleague:31301''])','P0001','Choose exact publication jobs%');
  perform pg_temp.expect_error('select public.rankedin_history_claim_publications(array[''clubleague:publication:9223372036854775808''])','P0001','Choose exact publication jobs%');
end $$;
reset role;
update private.rankedin_history_jobs set issue=null where job_key='clubleague:publication:31316';

set local role service_role;
do $$declare job jsonb;
begin
  assert public.rankedin_history_claim_publications(array['clubleague:publication:31315']) is null, 'Foreign args got a pilot lease';
  assert public.rankedin_history_claim_publications(array['clubleague:publication:31316']) is null, 'A retry delay was ignored';
  job:=public.rankedin_history_claim();
  assert job @> '{"key":"clubleague:publication:31301","kind":"clubleague","args":{
    "event_id":"31301","event_key":"clubleague:31301","publication":true}}'::jsonb;
  assert public.rankedin_history_claim_publications(array['clubleague:publication:31301']) is null, 'An active lease was replaced';
  assert public.rankedin_history_finish(job->>'key',gen_random_uuid(),'done',86400) is false;
  assert public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'done',86400,p_records=>jsonb_build_array(
    jsonb_build_object('kind','event','key','published-club-league:31301','event_key','clubleague:31301','data',pg_temp.club_publication('31301','withheld'))));
  assert public.rankedin_history_claim()->>'key'='catalogue:fixture', 'Malformed publication took the discovery lease';
end $$;
reset role;

set local role authenticated;
do $$begin
  assert pg_temp.review(301) @> '{"state":"archived","archiveStatus":"complete","queueEligible":false,"evidence":{"schedule":"not_applicable"}}'::jsonb;
  assert pg_temp.review(301)->>'archiveUpdatedAt' is not null;
  perform pg_temp.expect_error('select public.request_admin_event_archive(301,''31301'',''club_league'')','40001');
end $$;
reset role;

insert into private.rankedin_history_jobs(job_key,kind,args) values
  ('tournament:publication:31301','tournament','{"event_id":"31301","publication":true}'),
  ('teamleague:publication:940:12616','teamleague','{"event_id":"940","event_key":"teamleague:940","pool_id":"12616","publication":true}');
update private.rankedin_history_jobs set next_attempt_at=now() where job_key='clubleague:publication:31316';
set local role service_role;
do $$begin
  assert public.rankedin_history_claim_publications(array['tournament:publication:31301'])->>'kind'='tournament';
  assert public.rankedin_history_claim_publications(array['teamleague:publication:940:12616'])->>'kind'='teamleague';
  assert public.rankedin_history_claim_publications(array['clubleague:publication:31316'])->>'kind'='clubleague';
end $$;
reset role;

insert into public.calendar(id,event_name,rankedin_id,is_league) values (319,'Tournament compatibility fixture','31319',false);
set local role authenticated;
do $$declare receipt jsonb;
begin
  receipt:=public.request_admin_event_archive(319,'31319');
  assert receipt @> '{"eventId":"319","providerId":"31319","status":"queued"}'::jsonb and not receipt ? 'eventType';
  assert public.request_admin_event_archive(319,'31319','tournament') @> '{"eventType":"tournament","status":"already_queued"}'::jsonb;
  perform pg_temp.expect_error('select public.request_admin_event_archive(319,''31319'',''club_league'')','40001');
end $$;
reset role;
\if :{?real_source}
create temporary table fixture(snapshot jsonb not null);
\i :real_source
grant select on fixture to service_role;
insert into public.calendar(id,event_name,rankedin_id,rankedin_url,start_date,end_date)
values (4322,'Padelton public source rehearsal','4322','https://www.rankedin.com/tr/clubleague/4322/padelton','2026-05-01','2026-08-31');
set local role authenticated;
do $$begin
  assert pg_temp.review(4322) @> '{"state":"rankedin","archiveStatus":"idle","queueEligible":true}'::jsonb;
  assert public.request_admin_event_archive(4322,'4322','club_league') @> '{"eventType":"club_league","status":"queued"}'::jsonb;
end $$;
reset role;
-- Advance the disposable job to simulate the worker's subsequent transaction.
update private.rankedin_history_jobs set next_attempt_at=now() where job_key='clubleague:publication:4322';
set local role service_role;
do $$declare task jsonb; normalized jsonb;
begin
  task:=public.rankedin_history_claim_publications(array['clubleague:publication:4322']);
  select snapshot into normalized from fixture;
  assert task->>'key'='clubleague:publication:4322';
  assert public.rankedin_history_finish(task->>'key',(task->>'lease_id')::uuid,'done',2592000,
    p_records=>jsonb_build_array(jsonb_build_object('kind','event','key','published-club-league:4322',
      'event_key','clubleague:4322','data',jsonb_build_object('publication',normalized))));
end $$;
reset role;
set local role authenticated;
do $$begin
  assert pg_temp.review(4322) @> '{"state":"archived","archiveStatus":"complete","queueEligible":false,
    "evidence":{"draw":"archived","roster":"archived","results":"archived","schedule":"not_applicable","points":"not_applicable"}}'::jsonb;
end $$;
reset role;
select 'verified exact Padelton queue, worker lease and archive review' as rehearsal;
\endif
rollback;
