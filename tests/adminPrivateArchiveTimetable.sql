-- Extend the disposable tournament archive/role fixture with a withheld Nationals-style timetable.
\ir ../supabase/migrations/20261207072431_admin_private_archive_timetable.sql

update public.calendar set start_date='2026-11-03',end_date='2026-11-04' where id=18;
update private.rankedin_history_records
set data=jsonb_set(data,'{matches}','[
  {"Id":"505","TournamentClassId":"166","TournamentClassName":"Open","ScheduleWithheld":true,"MatchResult":{"IsPlayed":true}},
  {"Id":"506","TournamentClassId":"166","TournamentClassName":"Open","ScheduleWithheld":true,"MatchResult":{"IsPlayed":true}},
  {"Id":"507","TournamentClassId":"166","TournamentClassName":"Open","Cancellation":true,"MatchResult":{"IsPlayed":true}}
]'::jsonb) where record_key='published-tournament:81918';

create function pg_temp.private_timetable() returns jsonb language sql as $$
  select '[{"classId":"166","matchId":"506","startSast":"2026-11-04 14:15","court":"Organiser Court 2"},
    {"classId":"166","matchId":"505","startSast":"2026-11-03 09:30","court":"Organiser Court 1"}]'::jsonb
$$;

do $$begin
  assert (select relrowsecurity from pg_class where oid='private.admin_archived_tournament_timetables'::regclass);
  assert not has_table_privilege('authenticated','private.admin_archived_tournament_timetables','select');
  assert not has_table_privilege('service_role','private.admin_archived_tournament_timetables','insert');
  assert not has_function_privilege('anon','public.get_admin_archived_timetable(bigint,text)','execute');
  assert not has_function_privilege('authenticated','private.admin_archived_timetable_source(bigint,text)','execute');
end $$;

set local role authenticated;
select pg_temp.archive_actor(2);
select pg_temp.expect_error('select public.get_admin_archived_timetable(18,''81918'')','42501');
select pg_temp.archive_actor(1,'expired');
select pg_temp.expect_error('select public.get_admin_archived_timetable(18,''81918'')','42501');
select pg_temp.archive_actor(1);
do $$declare source jsonb:=public.get_admin_archived_timetable(18,'81918');
  reviewed jsonb; saved jsonb; supplied jsonb:=pg_temp.private_timetable();
begin
  assert source @> '{"eventId":"18","providerId":"81918","revision":0,"saved":null,
    "matches":[{"classId":"166","matchId":"505","division":"Open"}]}'::jsonb;
  assert jsonb_array_length(source->'matches')=2;
  perform pg_temp.expect_error('select public.get_admin_archived_timetable(18,''81917'')','40001');
  perform pg_temp.expect_error(format('select public.review_admin_archived_timetable(18,''81918'',%L,0,''Organiser file 1'',%L)',
    source->>'evidenceKey',jsonb_build_array(supplied->0)),'22023');
  perform pg_temp.expect_error(format('select public.review_admin_archived_timetable(18,''81918'',%L,0,''Organiser file 1'',%L)',
    source->>'evidenceKey',jsonb_set(supplied,'{0,matchId}','"507"'::jsonb)),'22023');
  perform pg_temp.expect_error(format('select public.review_admin_archived_timetable(18,''81918'',%L,0,''Organiser file 1'',%L)',
    source->>'evidenceKey',jsonb_set(supplied,'{0,startSast}','"2026-11-05 13:00"'::jsonb)),'22023');
  reviewed:=public.review_admin_archived_timetable(18,'81918',source->>'evidenceKey',0,'Organiser file 1',supplied);
  assert reviewed#>>'{bookings,0,matchId}'='505' and public.get_admin_archived_timetable(18,'81918')->'saved'='null'::jsonb;
  perform pg_temp.expect_error(format('select public.save_admin_archived_timetable(18,''81918'',%L,0,''Organiser file 1'',%L,%L)',
    source->>'evidenceKey',jsonb_set(supplied,'{0,court}','"Altered court"'::jsonb),reviewed->>'reviewKey'),'40001');
  saved:=public.save_admin_archived_timetable(18,'81918',source->>'evidenceKey',0,'Organiser file 1',supplied,reviewed->>'reviewKey');
  assert saved @> '{"revision":1,"saved":{"reference":"Organiser file 1","stale":false}}'::jsonb;
  assert saved#>>'{saved,bookings,0,court}'='Organiser Court 1';
  perform pg_temp.expect_error(format('select public.save_admin_archived_timetable(18,''81918'',%L,0,''Organiser file 1'',%L,%L)',
    source->>'evidenceKey',supplied,reviewed->>'reviewKey'),'40001');
end $$;
reset role;

do $$begin
  assert (select count(*) from private.admin_archived_tournament_timetables)=1;
  assert (select recorded_by from private.admin_archived_tournament_timetables where event_id=18)='00000000-0000-4000-8000-000000000001';
  assert public.get_rankedin_event_publication(18,'81918','matches')#>'{payload,0,ScheduleWithheld}'='true'::jsonb;
  assert public.get_rankedin_event_publication(18,'81918','matches')::text not like '%Organiser Court%';
end $$;

update private.rankedin_history_records set last_seen_at=last_seen_at+interval '1 minute'
where record_key='published-tournament:81918';
set local role authenticated;
do $$begin
  assert public.get_admin_archived_timetable(18,'81918')#>'{saved,stale}'='false'::jsonb;
end $$;
reset role;
update private.rankedin_history_records set data=jsonb_set(data,'{matches,0,Id}','"508"')
where record_key='published-tournament:81918';
set local role authenticated;
do $$begin
  assert public.get_admin_archived_timetable(18,'81918')#>'{saved,stale}'='true'::jsonb;
end $$;
reset role;

update public.calendar set rankedin_id='81918' where id=15;
set local role authenticated;
select pg_temp.expect_error('select public.get_admin_archived_timetable(18,''81918'')','40001');
reset role;
