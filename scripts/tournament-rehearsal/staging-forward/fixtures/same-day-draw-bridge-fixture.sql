-- Include before the final ROLLBACK in the archived rehearsal finish fixture.
\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_rehearsal_finish_tournament_test' or inet_server_addr() is not null
    or to_regprocedure('pg_temp.claims(integer,text,integer)') is null then
    raise exception 'Run the bridge fixture only within the disposable staging rehearsal';
  end if;
end $$;
-- This column exists on hosted staging but is absent from the historical mock schema.
alter table public.event_play_days add column updated_at timestamptz not null default now();
create function pg_temp.forward_existing_evidence() returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_array(
    (select jsonb_agg(to_jsonb(c) order by id) from public.calendar c where c.id<>9951),
    (select jsonb_agg(to_jsonb(r) order by id) from public.event_registrations r where r.event_id<>9951),
    (select jsonb_agg(to_jsonb(d) order by id) from public.draws d where d.event_id<>9951),
    (select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m join public.draws d on d.id=m.draw_id where d.event_id<>9951),
    (select jsonb_agg(to_jsonb(s) order by s.id) from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
      join public.draws d on d.id=m.draw_id where d.event_id<>9951),
    (select jsonb_agg(to_jsonb(s) order by event_id) from public.tournament_schedules s where s.event_id<>9951),
    (select jsonb_agg(to_jsonb(p) order by id) from public.event_play_days p where p.event_id<>9951),
    (select jsonb_agg(to_jsonb(a) order by id) from public.player_ranking_points a),
    (select jsonb_agg(to_jsonb(f) order by division_id) from public.tournament_finalisations f where f.event_id<>9951),
    (select jsonb_agg(to_jsonb(f) order by event_id) from private.tournament_finishes f where f.event_id<>9951)
  )
$$;

-- The archived harness omits the role claim in its synthetic JWT.
create function pg_temp.forward_claims(actor integer,email text,session_number integer) returns text language sql as $$
  select set_config('request.jwt.claims',
    (pg_temp.claims(actor,email,session_number)::jsonb||'{"role":"authenticated"}'::jsonb)::text,true)
$$;
create temporary table forward_legacy_routines as
select p.oid,p.prosrc,p.proacl,p.proowner,p.proconfig,p.prosecdef from pg_proc p where p.oid in (
  'public.tm_host_draw_preparation(uuid,bigint,text,jsonb)'::regprocedure,
  'public.tm_host_schedule(uuid,bigint,text,jsonb)'::regprocedure,
  'private.tm_group_booking_review(bigint,uuid)'::regprocedure,
  'public.tm_snapshot(bigint)'::regprocedure,
  'public.tm_record_result(bigint,uuid,timestamptz,jsonb)'::regprocedure,
  'public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)'::regprocedure,
  'public.tm_result_fingerprint(uuid)'::regprocedure,
  'public.get_event_points_sheet(bigint)'::regprocedure
);
create temporary table forward_before as select pg_temp.forward_existing_evidence() existing_rows,
  public.get_event_points_sheet(9981) same_day_points;
alter table forward_before add column legacy_host_snapshot jsonb;
grant select on forward_before to authenticated,anon;
grant update(legacy_host_snapshot) on forward_before to authenticated;

set local role authenticated;
select pg_temp.forward_claims(1,'organiser@example.test',1) as claims \gset
update forward_before set legacy_host_snapshot=pg_temp.host_timetable('snapshot');
reset role;

\i :forward_fixed_draw_migration
do $$begin
  assert (select existing_rows from forward_before)=pg_temp.forward_existing_evidence();
  assert not exists(select from private.staging_fixed_pair_forward_events);
  assert not exists(select from forward_legacy_routines b left join pg_proc p on p.oid=b.oid
    where p.oid is null or (p.prosrc,p.proacl,p.proowner,p.proconfig,p.prosecdef)
      is distinct from (b.prosrc,b.proacl,b.proowner,b.proconfig,b.prosecdef));
  assert has_function_privilege('authenticated','public.tm_host_fixed_draw_preparation(uuid,bigint,text,jsonb)','EXECUTE');
  assert has_function_privilege('authenticated','public.tm_host_fixed_court_schedule(uuid,bigint,text,jsonb)','EXECUTE');
  assert not has_function_privilege('anon','public.tm_host_fixed_court_schedule(uuid,bigint,text,jsonb)','EXECUTE');
  assert not has_function_privilege('service_role','public.tm_host_fixed_draw_preparation(uuid,bigint,text,jsonb)','EXECUTE');
  assert not has_table_privilege('authenticated','private.staging_fixed_pair_forward_events','select,insert,update,delete');
end $$;

insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_visible)
values(9951,'Fictional opt-in fixed-pair Open',current_date,current_date,
  'Fixture courts','fictional-staging-scoped-bridge',true,pg_temp.actor_id(101),false);
insert into public.tournament_divisions(id,event_id,name,format,is_active) values(pg_temp.actor_id(99510),9951,'Fictional Opt-in Open','doubles',true);
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status,status)
select pg_temp.actor_id((99500+team)::integer),9951,pg_temp.actor_id(99510),'Fictional Opt-in Open',
  full_name,email,partner_name,partner_email,case when team=1 then 'comped' else 'paid' end,'registered'
from (
  select c.*,row_number() over(order by c.id) team from (
    select distinct on (least(lower(email),lower(partner_email)),greatest(lower(email),lower(partner_email))) r.*
    from public.event_registrations r where event_id=9981 and payment_status in ('comped','paid')
      and email is not null and partner_email is not null
    order by least(lower(email),lower(partner_email)),greatest(lower(email),lower(partner_email)),r.id
  ) c order by c.id limit 2
) r;

create function pg_temp.bridge_draw(p_action text,p_payload jsonb default '{}',p_event bigint default 9951,
  p_organisation integer default 101) returns jsonb language sql as $$
  select public.tm_host_fixed_draw_preparation(pg_temp.actor_id(p_organisation),p_event,p_action,p_payload)
$$;
create function pg_temp.bridge_schedule(p_action text,p_payload jsonb default '{}',p_event bigint default 9951,
  p_organisation integer default 101) returns jsonb language sql as $$
  select public.tm_host_fixed_court_schedule(pg_temp.actor_id(p_organisation),p_event,p_action,p_payload)
$$;
create function pg_temp.bridge_draw_payload() returns jsonb language sql as $$
  select jsonb_build_object('format','knockout','groups','[]'::jsonb,
     'entries',jsonb_build_array(
       jsonb_build_object('id',pg_temp.actor_id(99511),'source_registration_id',pg_temp.actor_id(99501)),
       jsonb_build_object('id',pg_temp.actor_id(99512),'source_registration_id',pg_temp.actor_id(99502))),
     'matches',jsonb_build_array(jsonb_build_object('id',pg_temp.actor_id(99513),'stage','knockout',
       'round_code','F','round_label','Final','round_number',1,'bracket_position',1,
       'entry_one_id',pg_temp.actor_id(99511),'entry_two_id',pg_temp.actor_id(99512))))
$$;
create function pg_temp.bridge_settings() returns jsonb language sql immutable as $$
  select '{"duration":45,"rest":20,"centreCourt":"Court 1"}'::jsonb
$$;

set local role authenticated;
select pg_temp.forward_claims(1,'organiser@example.test',1) as claims \gset
select pg_temp.schedule_error($$select pg_temp.bridge_draw('snapshot')$$,'42501');
select pg_temp.schedule_error($$select pg_temp.bridge_schedule('snapshot','{}',9981)$$,'42501');
reset role;
insert into private.staging_fixed_pair_forward_events values(9951,pg_temp.actor_id(101));

set local role authenticated;
select pg_temp.forward_claims(2,'foreign-owner@example.test',2) as claims \gset
select pg_temp.schedule_error($$select pg_temp.bridge_draw('snapshot')$$,'42501');
select pg_temp.schedule_error($$select pg_temp.bridge_schedule('snapshot','{}',9951,102)$$,'42501');
select pg_temp.forward_claims(1,'organiser@example.test',4) as claims \gset
select pg_temp.schedule_error($$select pg_temp.bridge_schedule('snapshot')$$,'42501');
select pg_temp.forward_claims(1,'organiser@example.test',1) as claims \gset
do $$declare receipt jsonb; draw_id uuid;
begin
  assert (select legacy_host_snapshot from forward_before)=pg_temp.host_timetable('snapshot');
  assert pg_temp.bridge_draw('snapshot')->>'organisationId'=pg_temp.actor_id(101)::text;
  receipt:=pg_temp.bridge_draw('confirm',jsonb_build_object('p_kind','players','p_division',pg_temp.actor_id(99510),
    'p_payload','{}'::jsonb,'p_expected',0));
  assert receipt->>'divisionId'=pg_temp.actor_id(99510)::text;
  perform pg_temp.bridge_draw('confirm',jsonb_build_object('p_kind','format_and_seeds','p_division',pg_temp.actor_id(99510),
    'p_expected',1,'p_payload',jsonb_build_object('configuration',
      '{"format":"knockout","ranking_source":"active","sets_to_win":2,"seeded_team_count":1,"plate_mode":"none"}'::jsonb,
      'seeds',jsonb_build_array(pg_temp.actor_id(99501),pg_temp.actor_id(99502)))));
  receipt:=pg_temp.bridge_draw('save_draw',jsonb_build_object('p_division',pg_temp.actor_id(99510),'p_expected',3,
    'p_draw_token',null,'p_draw',pg_temp.bridge_draw_payload()));
  draw_id:=(receipt->>'drawId')::uuid;
  assert draw_id is not null;
  perform pg_temp.bridge_schedule('save_availability',jsonb_build_object(
    'p_expected',0,'p_source',pg_temp.bridge_schedule('snapshot')->>'sourceFingerprint','p_settings',pg_temp.bridge_settings(),
    'p_days',jsonb_build_array(jsonb_build_object('play_date',current_date,
      'start_time','08:00','end_time','17:00','courts_count',2,'is_active',true))));
  receipt:=pg_temp.bridge_schedule('save_schedule',jsonb_build_object(
    'p_expected',0,'p_source',pg_temp.bridge_schedule('snapshot')->>'sourceFingerprint','p_settings',pg_temp.bridge_settings(),
    'p_assignments',jsonb_build_object(pg_temp.actor_id(99513)::text,
      jsonb_build_object('court_name','Court 1','scheduled_start',(current_date)::text||'T09:00:00+02:00',
        'scheduled_end',(current_date)::text||'T09:45:00+02:00','pinned',true)),
    'p_fixtures',jsonb_build_array(jsonb_build_object('id',pg_temp.actor_id(99513),'draw_id',draw_id))));
  assert receipt->>'status'='draft';
end $$;
select pg_temp.schedule_error($$select pg_temp.bridge_schedule('publish_schedule',jsonb_build_object('p_expected',1,
  'p_source',pg_temp.bridge_schedule('snapshot')->>'sourceFingerprint'))$$,'P0001','Make the active event public');
reset role;

update public.calendar set is_visible=true where id=9951;
set local role authenticated;
select pg_temp.forward_claims(1,'organiser@example.test',1) as claims \gset
do $$declare draft jsonb; receipt jsonb;
begin
  draft:=pg_temp.bridge_draw('snapshot')->'draws'->0;
  receipt:=pg_temp.bridge_draw('publish_draw',jsonb_build_object('p_draw',draft->'id','p_expected',draft->>'updated_at',
    'p_draw_token',draft->>'_review_token'));
  assert receipt->'drawId'=draft->'id';
  receipt:=pg_temp.bridge_schedule('publish_schedule',jsonb_build_object('p_expected',1,
    'p_source',pg_temp.bridge_schedule('snapshot')->>'sourceFingerprint'));
  assert receipt->>'status'='published' and receipt->>'revision'='1';
  assert (select legacy_host_snapshot from forward_before)=pg_temp.host_timetable('snapshot');
end $$;
reset role;

do $$begin
  assert (select existing_rows from forward_before)=pg_temp.forward_existing_evidence();
  assert (select count(*) from public.event_registrations where event_id=9951)=2;
  assert (select count(*) from public.draw_matches m join public.draws d on d.id=m.draw_id where d.event_id=9951
    and d.status='published' and m.status='scheduled' and m.court_name='Court 1')=1;
  assert (select count(*) from public.player_ranking_points where event_id=9981)=94;
end $$;
set local role anon;
do $$begin
  assert (select same_day_points from forward_before)=public.get_event_points_sheet(9981);
  assert (select scheduled_start is not null and court_name='Court 1'
    from public.draw_matches where id=pg_temp.actor_id(99513));
end $$;
reset role;

\echo PASS: opted-in staging draw and schedule published while legacy signatures, scores and points stayed intact
