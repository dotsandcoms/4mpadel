-- Exercise the installed release through its public RPCs with one fictional event.
insert into auth.users(id,email,email_confirmed_at) values
  (test_fixture.actor(10),'operator-10@example.invalid',now());
insert into auth.sessions(id,user_id) values (test_fixture.session(10),test_fixture.actor(10));
select test_fixture.claims(6,6) as claims \gset
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_visible,sapa_status,
  payment_method,allow_payments,registration_opens_at,registration_closes_at)
values (940051,'Fictional combined group Open',current_date,current_date,'Fixture courts','fixture-combined-release',
  true,test_fixture.draw_object(101),true,'Gold','platform',true,now()-interval '1 day',now()+interval '1 hour');
insert into public.tournament_divisions(id,event_id,name,format,gender,ranking_tier_id,ranking_category,entry_fee,entry_limit,license_required)
select test_fixture.draw_object(251),940051,'Men Open','doubles','men',id,1,100,4,true from public.ranking_tiers where code='gold';
insert into public.players(id,name,email,rankedin_id)
select n,'Combined player '||n,'operator-'||(n-2970)||'@example.invalid','R6000'||n from generate_series(3001,3008) n;
insert into public.annual_licenses(player_id,season_year)
select n,extract(year from current_date)::integer from generate_series(3001,3008) n where n<>3008;
insert into public.temporary_licenses(player_id,event_id) values (3008,940051);
\ir composed-paid-entries.sql

create function test_fixture.composed_group_draft() returns jsonb language sql stable as $$
  select jsonb_build_object('format','group_knockout',
    'groups', (select jsonb_agg(jsonb_build_object(
      'id',test_fixture.draw_object(10300+n),'name','Group '||n,'display_order',n) order by n) from generate_series(1,2) n),
    'entries',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(10100+n),
      'source_registration_id',test_fixture.composed_paid_entry(n),'group_id',test_fixture.draw_object(10300+(n+1)/2)) order by n)
      from generate_series(1,4) n),
    'matches',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(10200+n),'stage','group',
      'group_id',test_fixture.draw_object(10300+n),'round_number',1,'bracket_position',1,'round_code','group','round_label','Group',
      'entry_one_id',test_fixture.draw_object(10100+2*n-1),'entry_two_id',test_fixture.draw_object(10100+2*n)) order by n)
      from generate_series(1,2) n));
$$;
\ir reviewed-registration-profile-name-alignment.sql

create function test_fixture.composed_schedule(p_action text,p_input jsonb default '{}') returns jsonb language sql as $$
  select public.tm_host_schedule(test_fixture.draw_object(101),940051,p_action,p_input)
$$;
create function test_fixture.composed_score(p_match uuid,p_access text,p_live boolean default false)
returns jsonb language plpgsql as $$
declare
  m public.draw_matches := (select d from public.draw_matches d where d.id=p_match);
  reviewed timestamptz := (select d.updated_at from public.draws d where d.id=m.draw_id);
  outcome jsonb := case when p_live then '{"kind":"live","sets":[{"games":[2,1]}]}'::jsonb else
    jsonb_build_object('kind','played','winner',m.entry_one_id,'sets','[{"games":[6,2]},{"games":[6,3]}]'::jsonb) end;
begin
  if p_access='scorer' then
    if p_live then
      perform public.tm_record_result(940051,m.id,m.updated_at,'{"kind":"live"}');
      select * into strict m from public.draw_matches d where d.id=p_match;
      select d.updated_at into reviewed from public.draws d where d.id=m.draw_id;
      return public.tm_record_live_score(940051,m.draw_id,m.id,reviewed,m.updated_at,outcome);
    end if;
    return public.tm_record_reviewed_result(940051,m.draw_id,m.id,reviewed,m.updated_at,outcome);
  elsif p_access='plate' then
    return public.native_record_reviewed_plate_result(test_fixture.draw_object(101),940051,m.draw_id,reviewed,m.id,m.updated_at,outcome);
  end if;
  return public.native_record_reviewed_main_result(test_fixture.draw_object(101),940051,m.draw_id,reviewed,m.id,m.updated_at,outcome);
end $$;
create function test_fixture.composed_complete(p_draw uuid) returns jsonb language sql as $$
  select public.native_manage_organisation_draw(test_fixture.draw_object(101),940051,p_draw,
    (select d.updated_at from public.draws d where d.id=p_draw),'complete',null,null,
    (select jsonb_object_agg(m.id,jsonb_build_array(m.status,m.updated_at)) from public.draw_matches m where m.draw_id=p_draw))
$$;

set local role authenticated;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state($$select test_fixture.composed_schedule('snapshot')$$,'42501');
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940051,'confirm',jsonb_build_object(
  'p_kind','players','p_division',test_fixture.draw_object(251),'p_payload','{}'::jsonb,'p_expected',0));
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940051,'confirm',jsonb_build_object(
  'p_kind','format_and_seeds','p_division',test_fixture.draw_object(251),'p_expected',1,
  'p_payload',jsonb_build_object('configuration',
    '{"format":"group_knockout","groups":2,"advancers":2,"ranking_source":"active","sets_to_win":2,"seeded_team_count":2,"plate_mode":"none"}'::jsonb,
    'seeds',(select jsonb_agg(test_fixture.composed_paid_entry(n) order by n) from generate_series(1,4) n))));
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940051,'save_draw',jsonb_build_object(
  'p_division',test_fixture.draw_object(251),'p_expected',3,'p_draw_token',null,'p_draw',test_fixture.composed_group_draft()))
  ->>'drawId' as combined_draw \gset
select test_fixture.composed_schedule('save_availability',jsonb_build_object('p_expected',0,
  'p_source',test_fixture.composed_schedule('snapshot')->>'sourceFingerprint','p_settings','{"duration":45,"rest":15}'::jsonb,
  'p_days',jsonb_build_array(jsonb_build_object('play_date',current_date,'start_time','08:00','end_time','17:00','courts_count',2,'is_active',true))));
select test_fixture.composed_schedule('save_schedule',jsonb_build_object('p_expected',0,
  'p_source',test_fixture.composed_schedule('snapshot')->>'sourceFingerprint','p_settings','{"duration":45,"rest":15}'::jsonb,
  'p_assignments',(select jsonb_object_agg(test_fixture.draw_object(10200+n),jsonb_build_object('court_name','Court '||n,
    'scheduled_start',current_date::text||'T09:00:00+02:00','scheduled_end',current_date::text||'T09:45:00+02:00','pinned',true))
    from generate_series(1,2) n)||(select jsonb_object_agg(:'combined_draw'||':future:'||fixture.key,jsonb_build_object(
      'court_name','Court 1','scheduled_start',current_date::text||'T'||fixture.starts||':00+02:00',
      'scheduled_end',current_date::text||'T'||fixture.ends||':00+02:00','pinned',true))
    from (values ('r1-m1','10:10','10:55'),('r1-m2','11:10','11:55'),('r2-m1','12:10','12:55')) fixture(key,starts,ends)),
  'p_fixtures',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(10200+n),'draw_id',:'combined_draw'))
    from generate_series(1,2) n)||(select jsonb_agg(jsonb_build_object('id',:'combined_draw'||':future:'||key,'draw_id',:'combined_draw'))
    from unnest(array['r1-m1','r1-m2','r2-m1']) key)));
reset role;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select item->>'updated_at' as combined_draw_version,item->>'_review_token' as combined_draw_token
from jsonb_array_elements(test_fixture.composed_schedule('snapshot')->'draws') item where item->>'id'=:'combined_draw' \gset
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940051,'publish_draw',jsonb_build_object(
  'p_draw',:'combined_draw','p_expected',:'combined_draw_version','p_draw_token',:'combined_draw_token'));
select test_fixture.composed_schedule('publish_schedule',jsonb_build_object(
  'p_expected',1,'p_source',test_fixture.composed_schedule('snapshot')->>'sourceFingerprint'));
select public.tm_host_scoring_access(test_fixture.draw_object(101),940051,'review_grant',
  '{"email":"operator-10@example.invalid"}')->>'reviewToken' as combined_scorer \gset
select public.tm_host_scoring_access(test_fixture.draw_object(101),940051,'grant',
  jsonb_build_object('email','operator-10@example.invalid','reviewToken',:'combined_scorer'));
\ir reviewed-unstarted-main-draw-reopening.sql
select test_fixture.claims(10,10) as claims \gset
select test_fixture.expect_state($$select test_fixture.composed_schedule('snapshot')$$,'42501');
do $$ begin
  assert public.tm_snapshot(940051)->'capabilities'='["results"]'::jsonb;
  assert public.tm_snapshot(940051)->'registrations'='[]'::jsonb;
  assert test_fixture.composed_score(test_fixture.draw_object(10201),'scorer',true)->>'status'='in_progress';
  assert test_fixture.composed_score(test_fixture.draw_object(10201),'scorer')->>'status'='completed';
  assert test_fixture.composed_score(test_fixture.draw_object(10202),'scorer')->>'status'='completed';
end $$;
reset role;

-- Advance the fictional match clock to the booked finish so the reserved-court
-- handoff can be verified at any real time of day.
update public.draw_matches set actual_start=scheduled_start,actual_finish=scheduled_end
where draw_id=:'combined_draw'::uuid and stage='group';
create temp table published_qualifier_reservations as
select schedule.published_revision, jsonb_object_agg(coalesce(concrete.match_id,booking.key),booking.value) assignments
from public.tournament_schedules schedule
cross join lateral jsonb_each(schedule.published_assignments) booking
left join (values
  (:'combined_draw'||':future:r1-m1',test_fixture.draw_object(10203)::text),
  (:'combined_draw'||':future:r1-m2',test_fixture.draw_object(10204)::text),
  (:'combined_draw'||':future:r2-m1',test_fixture.draw_object(10205)::text)
) concrete(virtual_id,match_id) on concrete.virtual_id=booking.key
where schedule.event_id=940051 group by schedule.published_revision;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_group_qualification(test_fixture.draw_object(101),940051,'qualify',jsonb_build_object(
  'p_draw',:'combined_draw','p_expected',d.updated_at,
  'p_group_versions',(select jsonb_object_agg(m.id,m.updated_at) from public.draw_matches m where m.draw_id=d.id),
  'p_group_results',(select jsonb_object_agg(m.id,jsonb_build_array(
    m.group_id,m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.status,m.result_summary)) from public.draw_matches m where m.draw_id=d.id),
  'p_group_sets',(select jsonb_object_agg(s.match_id::text||':'||s.set_number,
    jsonb_build_array(s.entry_one_games,s.entry_two_games,s.is_match_tiebreak))
    from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id where m.draw_id=d.id),
  'p_group_booking_token',test_fixture.composed_schedule('snapshot')->'groupPlacementReservations'->(d.id::text)->'token',
  'p_matches',jsonb_build_array(
    jsonb_build_object('id',test_fixture.draw_object(10203),'key','r1-m1','stage','knockout','round_number',1,
      'bracket_position',1,'round_code','r2','round_label','Semifinals','entry_one_id',test_fixture.draw_object(10101),
      'entry_two_id',test_fixture.draw_object(10104),'winner_to_match_id',test_fixture.draw_object(10205),'winner_to_slot',1),
    jsonb_build_object('id',test_fixture.draw_object(10204),'key','r1-m2','stage','knockout','round_number',1,
      'bracket_position',2,'round_code','r2','round_label','Semifinals','entry_one_id',test_fixture.draw_object(10102),
      'entry_two_id',test_fixture.draw_object(10103),'winner_to_match_id',test_fixture.draw_object(10205),'winner_to_slot',2),
    jsonb_build_object('id',test_fixture.draw_object(10205),'key','r2-m1','stage','knockout','round_number',2,
      'bracket_position',1,'round_code','r1','round_label','Final'))))
from public.draws d where d.id=:'combined_draw'::uuid;
reset role;

\ir reviewed-qualified-schedule-revisions.sql

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.composed_score(test_fixture.draw_object(10203),'host');
select test_fixture.composed_score(test_fixture.draw_object(10204),'host');
select public.native_manage_organisation_draw_plate(test_fixture.draw_object(101),940051,d.id,d.updated_at,'enable-silver',null)
from public.draws d where d.id=:'combined_draw'::uuid;
select public.native_manage_organisation_draw_plate(test_fixture.draw_object(101),940051,d.id,d.updated_at,'create-plate',
  (select jsonb_object_agg(m.id,m.updated_at) from public.draw_matches m where m.draw_id=d.id and m.stage='knockout' and m.round_number=1))
  ->>'id' as combined_silver
from public.draws d where d.id=:'combined_draw'::uuid \gset
select test_fixture.composed_score(test_fixture.draw_object(10205),'host');
select test_fixture.composed_score(m.id,'plate') from public.draw_matches m where m.draw_id=:'combined_silver'::uuid;
select test_fixture.composed_complete(:'combined_draw'::uuid);
select test_fixture.composed_complete(:'combined_silver'::uuid);
select public.tm_host_division_finalisation(test_fixture.draw_object(101),940051,test_fixture.draw_object(251))->>'fingerprint'
  as combined_finalisation \gset
select public.tm_host_division_finalisation(test_fixture.draw_object(101),940051,test_fixture.draw_object(251),:'combined_finalisation');
select public.tm_review_tournament_finish(940051,test_fixture.draw_object(101))->>'reviewToken' as combined_finish \gset
select public.tm_finish_reviewed_tournament(940051,test_fixture.draw_object(101),:'combined_finish');
reset role;

\ir reviewed-native-award-profile-links.sql

set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
select public.review_admin_native_ranking_awards(940051,test_fixture.draw_object(251),:'combined_draw'::uuid)
  as combined_awards \gset
select (:'combined_awards'::jsonb->>'state'='ready') as awards_ready \gset
\if :awards_ready
\else
\echo :combined_awards
select 1/0;
\endif
select public.confirm_admin_native_ranking_awards(940051,test_fixture.draw_object(251),:'combined_draw'::uuid,
  (:'combined_awards'::jsonb->>'reviewToken')::uuid);
reset role;

do $$ begin
  assert (select array_agg(e.source_registration_id order by e.source_registration_id)
    from public.draw_entries e join public.draws d on d.id=e.draw_id
    where d.event_id=940051 and d.draw_kind='main')
    = (select array_agg(test_fixture.composed_paid_entry(n) order by test_fixture.composed_paid_entry(n))
       from generate_series(1,4) n);
end $$;

set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
  assert jsonb_array_length(public.get_event_points_sheet(940051)#>'{divisions,0,rows}')=8;
  assert (select array_agg(r#>>'{players,0}' order by r#>>'{players,0}')
    from jsonb_array_elements(public.get_event_points_sheet(940051)#>'{divisions,0,rows}') r)
    = (select array_agg('Combined player '||n order by n) from generate_series(3001,3008) n);
  assert (select array_agg((r->>'points')::integer order by (r->>'points')::integer desc)
    from jsonb_array_elements(public.get_event_points_sheet(940051)#>'{divisions,0,rows}') r)
    =array[1000,1000,600,600,360,360,360,360];
  assert (select court_name='Court 1' and status='completed' from public.draw_matches
    where id='83000000-0000-4000-8000-000000010201');
end $$;
reset role;
\echo Passed paid registrations, organiser groups, published courts, scorer delegation, Silver plate and signed-out awards.
