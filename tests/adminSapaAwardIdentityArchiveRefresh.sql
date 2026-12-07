\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_admin_sapa_award_identity_archive_refresh_test'
    or exists(select from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use the empty disposable fourm_admin_sapa_award_identity_archive_refresh_test database';
  end if;
end $$;
set client_min_messages to warning;
begin;
\ir tournament/schema.sql
alter table public.calendar add column cancelled_at timestamptz,add column sapa_status text default 'Gold',
  add column registration_access text default 'public',add column sanction_status text default 'approved',
  add column rankedin_id text,add column rankedin_url text,add column is_league boolean default false,
  add column is_quick_event boolean default false,add column is_weekly boolean default false;
alter table public.tournament_divisions add column cancelled_at timestamptz;
alter table public.players add column approved boolean default true,add column account_type text default 'player',
  add column rankedin_id text;
create view public.players_public as select id,name,approved,account_type from public.players where approved;
create view public.event_registrations_public as select event_id,division_id,status,full_name from public.event_registrations;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select public.account_is_active() and current_setting('fixture.refresh_session',true) is distinct from 'expired'
$$;
create function public.is_super_admin(p_email text) returns boolean language sql stable as $$
  select public.is_super_admin() and lower(auth.email())=lower(p_email)
$$;
create function public.get_public_native_team_league_with_pools(bigint) returns jsonb language sql stable as $$ select null::jsonb $$;
create function public.get_event_points_sheet(bigint) returns jsonb language sql stable as $$ select null::jsonb $$;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201150504_serve_verified_historical_tournament_rosters.sql
\ir ../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202180000_admin_event_migration_review.sql
\ir ../supabase/migrations/20261202190000_queue_reviewed_event_archives.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202220000_admin_club_league_archives.sql
\ir ../supabase/migrations/20261203075427_admin_batch_event_archives.sql
\ir ../supabase/migrations/20261203115741_refresh_archived_sapa_award_evidence.sql
create policy fixture_worker on private.rankedin_history_jobs to service_role using (true) with check (true);
create policy fixture_worker on private.rankedin_history_records to service_role using (true) with check (true);

create function pg_temp.archive_actor(p_actor integer,p_state text default 'active') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-00000000000'||p_actor,true);
  perform set_config('fixture.refresh_session',p_state,true);
end $$;
create function pg_temp.review(p_event bigint) returns jsonb language sql as $$
  select public.get_admin_event_migration_review('Refresh fixture '||p_event||'.','all',25,0)#>'{events,0}'
$$;
create function pg_temp.expect_error(p_query text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then if sqlstate=p_state then return; end if; raise;
  end;
  raise exception 'Expected % for %',p_state,p_query;
end $$;
create function pg_temp.old_archive(p_provider text) returns jsonb language sql as $$
  select jsonb_build_object('version',1,'providerId',p_provider,
    'classes','[{"Id":"166","Name":"Men Open","IsPublished":true,"TournamentDraws":[{"Id":"556","Stage":1,"Strength":0}]}]'::jsonb,
    'draws','[{"classId":"166","stage":1,"strength":0,"payload":[{"BaseType":"Elimination"}]}]'::jsonb,
    'matches','[{"Id":"501","Date":"2026-11-03T12:00:00Z","Court":"Fixture court","ShowResult":true,"MatchResult":{"IsPlayed":true}}]'::jsonb,
    'winners','[]'::jsonb,'rosterStatus','verified',
    'roster','[{"classId":"166","name":"Men Open","teams":[{"entryId":"7001","position":1,"withdrawn":false,
      "players":[{"name":"Public fixture one"},{"name":"Public fixture two"}]}]}]'::jsonb,
    'pointsStatus','verified','points','{"rankingId":15809,"divisions":[{"name":"Men Open",
      "rows":[{"position":"1","players":["Public fixture one","Public fixture two"],"points":123}]}]}'::jsonb)
$$;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000000001','platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000002','host@fixture.invalid');
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status,rankedin_id)
select i,'Refresh fixture '||i||'.',current_date-15,current_date-13,false,'completed','819'||i
from generate_series(1,15) i;
update public.calendar set rankedin_id='8191' where id=1;
update public.calendar set start_date=(current_date-interval '12 months'-interval '2 days')::date,
  end_date=(current_date-interval '12 months')::date where id=4;
update public.calendar set sapa_status='None' where id=5;
update public.calendar set is_manual=true where id=6;
update public.calendar set registration_access='code' where id=7;
update public.calendar set rankedin_url='https://www.rankedin.com/en/tournament/8192/conflict' where id=10;
update public.calendar set is_weekly=true where id=11;
update public.calendar set rankedin_url='https://www.rankedin.com/en/tournament/81913/collision',rankedin_id=null where id=14;
insert into public.tournament_divisions(id,event_id,name) values ('94000000-0000-4000-8000-000000000001',6,'Native division');
insert into public.draws(event_id,division_id,format,status)
values(6,'94000000-0000-4000-8000-000000000001','knockout','published');

insert into private.rankedin_history_records(kind,record_key,event_key,data)
select 'event','published-tournament:'||c.rankedin_id,'tournament:'||c.rankedin_id,
  pg_temp.old_archive(c.rankedin_id)||case c.id
    when 3 then '{"rankingAwardEvidenceStatus":"unavailable","rankingAwardEvidence":{"version":0}}'
    when 8 then '{"pointsStatus":"no-sapa","points":null}'
    when 9 then '{"rankingAwardEvidenceStatus":"verified","rankingAwardEvidence":{"version":1}}'
    when 12 then '{"rankingAwardEvidenceStatus":"verified","rankingAwardEvidence":{"version":0}}'
    else '{}' end::jsonb
from public.calendar c where c.id not in (14,15);
insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at,completed_at)
values ('tournament:publication:8191','tournament',
  '{"event_id":"8191","event_key":"tournament:8191","publication":true}',now()+interval '15 days',now()-interval '4 days');
create temporary table prior_publication as
  select a.data from private.rankedin_history_records a where a.record_key='published-tournament:8191';

do $$begin
  assert private.admin_migration_archive_target(9) is null;
end $$;
\ir ../supabase/migrations/20261203121200_refresh_archived_sapa_identity_review_context.sql

do $$begin
  assert not has_function_privilege('authenticated','private.admin_migration_award_identity_refresh(public.calendar,text)','EXECUTE');
  assert not has_function_privilege('anon','public.get_admin_event_migration_review(text,text,integer,integer)','EXECUTE');
  assert not has_function_privilege('service_role','public.request_admin_event_archive(bigint,text,text)','EXECUTE');
end $$;
set local role authenticated;
select pg_temp.archive_actor(2);
select pg_temp.expect_error('select public.request_admin_event_archive(1,''8191'',''tournament'')','42501');
select pg_temp.archive_actor(1,'expired');
select pg_temp.expect_error('select public.request_admin_event_archive(1,''8191'',''tournament'')','42501');
select pg_temp.archive_actor(1);

do $$declare item jsonb; event_id bigint;
begin
  assert pg_temp.review(1) @> '{"state":"archived","archiveStatus":"needs_review","queueEligible":true,"awardIdentityRefresh":true,
    "evidence":{"points":"archived"}}'::jsonb;
  assert pg_temp.review(2) @> '{"state":"archived","archiveStatus":"idle","queueEligible":true,"awardIdentityRefresh":true}'::jsonb;
  assert pg_temp.review(9) @> '{"state":"archived","archiveStatus":"idle","queueEligible":true,"awardIdentityRefresh":true}'::jsonb;
  assert pg_temp.review(12) @> '{"state":"archived","archiveStatus":"idle","queueEligible":true,"awardIdentityRefresh":true}'::jsonb;
  assert public.get_admin_event_migration_review('Refresh fixture 1.','archived',1,0)#>>'{events,0,eventId}'='1';
  foreach event_id in array array[3,4,5,6,7,8,10,11,13,14] loop
    assert pg_temp.review(event_id)->'awardIdentityRefresh' is null;
    assert pg_temp.review(event_id)->'queueEligible'='false';
    perform pg_temp.expect_error(format('select public.request_admin_event_archive(%L,%L,%L)',
      event_id,'819'||event_id,'tournament'),'40001');
  end loop;
  assert pg_temp.review(15) @> '{"state":"rankedin","archiveStatus":"idle","queueEligible":true}'::jsonb;
  assert pg_temp.review(15)->'awardIdentityRefresh' is null;
  perform pg_temp.expect_error('select public.request_admin_event_archive(1,''8192'',''tournament'')','40001');

  item:=public.request_admin_event_archive(1,'8191','tournament');
  assert item @> '{"eventId":"1","providerId":"8191","eventType":"tournament","status":"queued"}'::jsonb;
  assert public.request_admin_event_archive(1,'8191','tournament')->>'status'='already_queued';
  assert public.request_admin_event_archive(9,'8199')->>'status'='queued';
  assert public.request_admin_event_archive(12,'81912')->>'status'='queued';
  item:=public.request_admin_event_archives('[{"eventId":"2","providerId":"8192","eventType":"tournament"},
    {"eventId":"3","providerId":"8193","eventType":"tournament"}]');
  assert item#>>'{receipts,0,status}'='queued';
  assert item#>>'{receipts,1,status}'='changed';
end $$;
reset role;

do $$begin
  assert (select completed_at is not null from private.rankedin_history_jobs where job_key='tournament:publication:8191');
  assert (select args from private.rankedin_history_jobs where job_key='tournament:publication:8191')
    ='{"event_id":"8191","event_key":"tournament:8191","publication":true}'::jsonb;
  assert (select a.data from private.rankedin_history_records a where record_key='published-tournament:8191')
    =(select data from prior_publication);
end $$;
update private.rankedin_history_jobs set next_attempt_at=now()-interval '1 minute'
  where job_key in ('tournament:publication:8191','tournament:publication:8192','tournament:publication:8199');

set local role authenticated;
do $$begin
  assert pg_temp.review(1) @> '{"state":"archived","archiveStatus":"queued","queueEligible":false,"awardIdentityRefresh":true}'::jsonb;
end $$;
reset role;
set local role service_role;
select set_config('fixture.refresh_job',
  public.rankedin_history_claim_publications(array['tournament:publication:8191'])::text,true);
reset role;

set local role authenticated;
do $$begin
  assert pg_temp.review(1) @> '{"state":"archived","archiveStatus":"running","queueEligible":false,"awardIdentityRefresh":true}'::jsonb;
  assert public.request_admin_event_archive(1,'8191','tournament')->>'status'='running';
end $$;
reset role;
set local role anon;
do $$begin
  assert public.get_rankedin_event_publication(1,'8191','points')#>>'{payload,divisions,0,rows,0,points}'='123';
end $$;
reset role;

set local role service_role;
do $$declare job jsonb:=current_setting('fixture.refresh_job')::jsonb;
begin
  assert job->>'key'='tournament:publication:8191';
  assert public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'retry',3600,'{}','rate_limited','[]');
end $$;
reset role;

set local role authenticated;
do $$begin
  assert pg_temp.review(1) @> '{"state":"archived","archiveStatus":"retry","queueEligible":false,"awardIdentityRefresh":true}'::jsonb;
  assert public.request_admin_event_archive(1,'8191','tournament')->>'status'='already_queued';
end $$;
reset role;

update private.rankedin_history_jobs set next_attempt_at=now()-interval '1 minute' where job_key='tournament:publication:8191';
set local role service_role;
do $$declare job jsonb; status text; id text;
begin
  foreach id in array array['8191','8192','8199'] loop
    job:=public.rankedin_history_claim_publications(array['tournament:publication:'||id]);
    status:=case when id='8192' then 'unavailable' else 'verified' end;
    assert job->>'key'='tournament:publication:'||id;
    assert public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'done',2592000,'{}',null,
      jsonb_build_array(jsonb_build_object('kind','event','key','published-tournament:'||id,'event_key','tournament:'||id,
        'data',pg_temp.old_archive(id)||jsonb_build_object('rankingAwardEvidenceStatus',status,
          'rankingAwardEvidence',case when status='verified' then jsonb_build_object('version',1,'identityReviewContextVersion',1,
            'rankingId',15809,'providerId',id,'divisions','[{"classId":"166","category":"men",
              "entryType":"doubles","rows":[{"entryId":"7001","position":"1","points":123,
              "providerIds":["R000000001","R000000002"],"providerParticipantIds":["901","902"],
              "archivedNames":["Public fixture one","Public fixture two"]}]}]'::jsonb) else null end))));
  end loop;
end $$;
reset role;
set local role authenticated;
do $$declare event_id bigint;
begin
  foreach event_id in array array[1,2,9] loop
    assert pg_temp.review(event_id) @> '{"state":"archived","archiveStatus":"complete","queueEligible":false}'::jsonb;
    assert pg_temp.review(event_id)->'awardIdentityRefresh' is null;
    perform pg_temp.expect_error(format('select public.request_admin_event_archive(%L,%L,%L)',
      event_id,'819'||event_id,'tournament'),'40001');
  end loop;
end $$;
reset role;
set local role anon;
do $$begin
  assert public.get_rankedin_event_publication(1,'8191','points')#>>'{payload,divisions,0,rows,0,points}'='123';
  assert public.get_rankedin_event_publication(2,'8192','points')#>>'{payload,divisions,0,rows,0,points}'='123';
end $$;
reset role;

\ir ../supabase/migrations/20261207070650_require_complete_archived_tournament_schedule.sql
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status,rankedin_id)
select i,'Refresh fixture '||i||'.',current_date-15,current_date-13,false,'completed','819'||i
from generate_series(16,18) i;
insert into private.rankedin_history_records(kind,record_key,event_key,data)
select 'event','published-tournament:'||c.rankedin_id,'tournament:'||c.rankedin_id,
  pg_temp.old_archive(c.rankedin_id)||jsonb_build_object('matches',case c.id
    when 16 then '[{"Id":"501","Date":"2026-11-03T12:00:00Z","Court":"Court 1","MatchResult":{"IsPlayed":true}},
                   {"Id":"502","Date":"0001-01-01T00:00:00","Court":"Court 2","MatchResult":{"IsPlayed":true}}]'::jsonb
    when 17 then '[{"Id":"503","Date":"3/11/2026 9:30","Court":"Court 1","MatchResult":{"IsPlayed":true}},
                   {"Id":"504","Cancellation":true,"MatchResult":{"IsPlayed":false}}]'::jsonb
    when 18 then '[{"Id":"505","ScheduleWithheld":true,"MatchResult":{"IsPlayed":true}}]'::jsonb end)
    ||'{"rankingAwardEvidenceStatus":"unavailable"}'::jsonb
from public.calendar c where c.id between 16 and 18;
do $$begin
  assert private.admin_archive_match_has_booking('{"Date":"2026-11-03 18:00:00","Court":"Court 1"}');
  assert not private.admin_archive_match_has_booking('{"Date":"2026-02-31T12:00:00Z","Court":"Court 1"}');
  assert not private.admin_archive_match_has_booking('{"Date":"2026-11-03T24:00:00Z","Court":"Court 1"}');
  assert not private.admin_archive_match_has_booking('{"Date":"2026-11-03T10:00:00Z","Court":" "}');
  assert not has_function_privilege('authenticated','private.admin_archive_match_has_booking(jsonb)','EXECUTE');
end $$;
set local role authenticated;
select pg_temp.archive_actor(1);
do $$begin
  assert pg_temp.review(16) @> '{"state":"rankedin","archiveStatus":"idle","queueEligible":true,
    "evidence":{"schedule":"pending","draw":"archived","roster":"archived","results":"archived","points":"archived"}}'::jsonb;
  assert public.request_admin_event_archive(16,'81916','tournament') @> '{"status":"queued","eventId":"16","providerId":"81916"}'::jsonb;
  assert pg_temp.review(16) @> '{"archiveStatus":"queued","queueEligible":false,"evidence":{"results":"archived"}}'::jsonb;
  assert pg_temp.review(17) @> '{"state":"archived","archiveStatus":"complete","queueEligible":false,"evidence":{"schedule":"archived"}}'::jsonb;
  assert pg_temp.review(18) @> '{"state":"archived","archiveStatus":"complete","queueEligible":false,"evidence":{"schedule":"not_applicable"}}'::jsonb;
  perform pg_temp.expect_error('select public.request_admin_event_archive(18,''81918'',''tournament'')','40001');
end $$;
reset role;
\ir ../supabase/migrations/20261207074659_admin_event_migration_evidence_filters.sql
do $$begin
  assert not has_function_privilege('anon','public.get_admin_event_migration_review(text,text,integer,integer,text)','EXECUTE');
  assert not has_function_privilege('service_role','public.get_admin_event_migration_review(text,text,integer,integer,text)','EXECUTE');
  assert has_function_privilege('authenticated','public.get_admin_event_migration_review(text,text,integer,integer,text)','EXECUTE');
end $$;
set local role authenticated;
select pg_temp.archive_actor(2);
select pg_temp.expect_error('select public.get_admin_event_migration_review('''',''all'',25,0,''schedule'')','42501');
select pg_temp.archive_actor(1,'expired');
select pg_temp.expect_error('select public.get_admin_event_migration_review('''',''all'',25,0,''schedule'')','42501');
select pg_temp.archive_actor(1);
select pg_temp.expect_error('select public.get_admin_event_migration_review('''',''all'',25,0,''unknown'')','22023');
do $$declare base jsonb; page jsonb; expected jsonb; field text; source text;
begin
  assert public.get_admin_event_migration_review('Refresh fixture 16.','rankedin',1,0,'schedule')
    @> '{"total":1,"events":[{"eventId":"16","evidence":{"schedule":"pending"}}],
         "evidenceGaps":{"schedule":1,"points":0,"any":1}}'::jsonb;
  assert public.get_admin_event_migration_review('Refresh fixture 18.','archived',1,0,'schedule')
    @> '{"total":0,"events":[],"evidenceGaps":{"schedule":0,"any":0}}'::jsonb;
  assert public.get_admin_event_migration_review('Refresh fixture 6.','native',1,0,'any')
    @> '{"total":1,"events":[{"eventId":"6","state":"native"}]}'::jsonb;
  foreach source in array array['all','native','rankedin','archived','excluded'] loop
    base:=public.get_admin_event_migration_review('Refresh',source,100,0);
    foreach field in array array['any','draw','schedule','roster','results','points'] loop
      select coalesce(jsonb_agg(row.item order by row.position),'[]'::jsonb) into expected
        from jsonb_array_elements(base->'events') with ordinality row(item,position)
        where row.item->>'state'<>'excluded'
          and ((field='any' and exists (select from jsonb_each_text(row.item->'evidence') e where e.value in ('provider','pending')))
            or row.item->'evidence'->>field in ('provider','pending'));
      page:=public.get_admin_event_migration_review('Refresh',source,1,1,field);
      assert page->'total'=to_jsonb(jsonb_array_length(expected));
      assert page->'total'=base->'evidenceGaps'->field;
      assert page->'counts'=base->'counts';
      assert page->'events'=case when expected->1 is null then '[]'::jsonb else jsonb_build_array(expected->1) end;
    end loop;
  end loop;
end $$;
reset role;
\ir adminPrivateArchiveTimetable.sql
rollback;
