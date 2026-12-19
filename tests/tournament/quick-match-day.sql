-- Only run inside the rollback transaction of live-admin-order.sql.
reset role;
\ir ../../supabase/migrations/20261217135212_quick_event_match_day.sql
\ir ../../supabase/migrations/20261217113902_private_tournament_scheduling.sql
\ir ../../supabase/migrations/20261217160619_timed_round_robin_games.sql
\ir ../../supabase/migrations/20261217160619_timed_round_robin_games.sql
alter table public.calendar add column if not exists points integer, add column if not exists organiser_badge_text text,
  add column if not exists pending_changes jsonb, add column if not exists pending_changes_status text;
\ir ../../supabase/migrations/20261217191511_revised_sapa_ranking_points.sql
\ir ../../supabase/migrations/20261217192951_round_robin_ranking_awards.sql
\ir ../../supabase/migrations/20261217193840_tournament_results_email.sql
\ir timed-round-robin.sql
\ir ../../supabase/migrations/20261219110644_quick_event_result_confirmation.sql
\ir round-robin-rankings.sql
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_quick_event)
values (948140,'Match day fixture',current_date+1,current_date+1,'Local','test-match-day',true,test_fixture.draw_object(101),true);
insert into public.tournament_divisions(id,event_id,name,format)
values(test_fixture.draw_object(1110),948140,'Doubles','doubles');
insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes)
values(948140,current_date+1,'07:00','11:00',2,40,10);
do $$
declare
  org uuid:=test_fixture.draw_object(101);
  d uuid:=test_fixture.draw_object(1111);
  g uuid;
  match public.draw_matches;
  reviewed public.draws;
  decision jsonb;
  bracket jsonb;
  qualifiers uuid[];
  payload jsonb;
  prefix text:=d::text||':future:';
  bookings jsonb;
begin
  assert not has_function_privilege('authenticated','private.tm_match_day_scope(bigint,uuid)','execute');
  assert not has_function_privilege('anon','private.tm_match_day_lock(bigint,uuid)','execute');
  assert not has_function_privilege('service_role','private.tm_lock_match_day_draw(uuid,bigint,uuid,timestamptz,boolean)','execute');
  insert into public.draws(id,event_id,division_id,format,status,group_count,advancers_per_group,scoring_rules)
    values(d,948140,test_fixture.draw_object(1110),'group_knockout','published',2,4,
      '{"match_format":{"group":"first_to_3","r3":"first_to_4","r2":"one_set","r1":"one_set"},"sets_to_win":1}');
  for i in 1..2 loop
    g:=test_fixture.draw_object(1120+i);
    insert into public.draw_groups(id,draw_id,name,display_order) values(g,d,'Group '||i,i);
    insert into public.draw_entries(id,draw_id,group_id,team_name,player_one_name,player_two_name)
      select test_fixture.draw_object(1200+i*10+n),d,g,'Pair '||i||n,'A'||i||n,'B'||i||n from generate_series(1,4) n;
    -- Three tied teams in the first group. All four pairs still advance.
    insert into public.draw_matches(draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,
        status,entry_one_id,entry_two_id,court_name,scheduled_start,scheduled_end)
      select d,g,'group','group_r'||((slot+1)/2),'Groups',(slot+1)/2,slot+6*(i-1),'scheduled',
        test_fixture.draw_object(1200+i*10+case when i=1 and slot=3 then b else a end),
        test_fixture.draw_object(1200+i*10+case when i=1 and slot=3 then a else b end),'Court '||i,
        current_date+1+time '07:00'+(slot-1)*interval '15 minutes',current_date+1+time '07:00'+slot*interval '15 minutes'
      from (values (1,1,4),(2,2,3),(3,1,3),(4,2,4),(5,1,2),(6,3,4)) t(slot,a,b);
  end loop;
  select * into reviewed from public.draws where id=d;
  select * into match from public.draw_matches where draw_id=d limit 1;
  for actor in 1..3 loop
    perform test_fixture.claims(actor,case when actor=1 then 9 else actor end);
    begin
      perform public.native_manage_organisation_draw(org,948140,d,reviewed.updated_at,'live',match.id,match.updated_at);
      raise exception 'Expired, foreign or staff account could start a match';
    exception when insufficient_privilege then null; end;
  end loop;
  perform test_fixture.claims(1,1);
  perform test_fixture.expect_state('select private.tm_finish_event_scope(948140,test_fixture.draw_object(101))','42501');
  update public.calendar set is_visible=false where id=948140;
  perform test_fixture.expect_state('select private.tm_match_day_scope(948140,test_fixture.draw_object(101))','42501');
  update public.calendar set is_visible=true where id=948140;
  assert public.tm_host_schedule(org,948140,'snapshot','{}')#>>'{event,is_quick_event}'='true';
  for match in select * from public.draw_matches where draw_id=d order by scheduled_start loop
    select * into reviewed from public.draws where id=d;
    perform public.native_manage_organisation_draw(org,948140,d,reviewed.updated_at,'live',match.id,match.updated_at);
    select * into reviewed from public.draws where id=d;
    select m.* into match from public.draw_matches m where m.id=match.id;
    assert match.status='in_progress';
    perform public.native_record_reviewed_main_result(org,948140,d,reviewed.updated_at,match.id,match.updated_at,
      jsonb_build_object('kind','played','winner',match.entry_one_id,'sets','[{"games":[3,1]}]'::jsonb));
  end loop;
  decision:=public.tm_review_group_ties(948140,d,org)#>'{groups,0}';
  assert jsonb_array_length(decision->'entryIds')=3, 'Review the three-way tie';
  perform public.tm_resolve_group_tie(948140,d,org,(decision->>'groupId')::uuid,decision->>'token',
    array(select value::uuid from jsonb_array_elements_text(decision->'entryIds')),'Reviewed order');
  assert not exists(select from public.draw_standings where draw_id=d and requires_manual_resolution);
  select array_agg(entry_id order by position,group_id) into qualifiers from public.draw_standings where draw_id=d;
  select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(1300+n),'key',key,'round_code','r'||(4-r),
    'round_label',(array['Quarterfinals','Semifinals','Final'])[r],'stage','knockout','round_number',r,
    'bracket_position',pos,'entry_one_id',qualifiers[a],'entry_two_id',qualifiers[b],
    'winner_to_match_id',case when feeder>0 then test_fixture.draw_object(1300+feeder) end,'winner_to_slot',slot)),
    jsonb_object_agg(prefix||key,jsonb_build_object('court_name','Court '||court,
      'scheduled_start',(current_date+1+opens::time)::timestamptz,'scheduled_end',(current_date+1+closes::time)::timestamptz))
    into bracket,bookings from (values
    (1,'r1-m1',1,1,1,8,5,1,1,'08:40','09:00'),(2,'r1-m2',1,2,5,4,5,2,1,'09:00','09:20'),
    (3,'r1-m3',1,3,3,6,6,1,2,'08:40','09:00'),(4,'r1-m4',1,4,7,2,6,2,2,'09:00','09:20'),
    (5,'r2-m1',2,1,null,null,7,1,1,'09:30','10:05'),(6,'r2-m2',2,2,null,null,7,2,2,'09:30','10:05'),
    (7,'r3-m1',3,1,null,null,0,null,1,'10:15','10:55')
  ) t(n,key,r,pos,a,b,feeder,slot,court,opens,closes);
  bookings:=private.tm_fixed_schedule_assignments(948140,bookings);
  insert into public.tournament_schedules(event_id,status,source_fingerprint,assignments,published_assignments,published_revision,fixtures)
    select 948140,'published',public.tm_source_fingerprint(948140),bookings,bookings,1,
      jsonb_agg(jsonb_build_object('id',k,'draw_id',d)) from jsonb_object_keys(bookings) k;
  select * into reviewed from public.draws where id=d;
  begin
    perform private.tm_host_group_check_published(reviewed,jsonb_set(bookings,array[prefix||'r1-m3','court_name'],'"Court 1"'),
      bookings,qualifiers,interval '10 minutes','{}');
    raise exception 'Double-booked court accepted';
  exception when raise_exception then assert sqlerrm like 'A reserved knockout or placement court overlaps%'; end;
  begin
    perform private.tm_host_group_check_published(reviewed,jsonb_set(bookings,array[prefix||'r2-m1','scheduled_start'],
      to_jsonb((current_date+1+time '09:29')::timestamptz)),bookings,qualifiers,interval '10 minutes','{}');
    raise exception 'Ignored the break between stages';
  exception when raise_exception then assert sqlerrm like 'A reserved knockout or placement booking causes%'; end;
  payload:=jsonb_build_object('p_draw',d,'p_expected',reviewed.updated_at,'p_matches',bracket,
    'p_group_booking_token',private.tm_group_booking_review(948140,d)->>'token',
    'p_group_versions',(select jsonb_object_agg(id,updated_at) from public.draw_matches where draw_id=d),
    'p_group_sets',(select jsonb_object_agg(m.id::text||':'||s.set_number,jsonb_build_array(s.entry_one_games,s.entry_two_games,s.is_match_tiebreak))
      from public.draw_matches m join public.draw_match_sets s on s.match_id=m.id where m.draw_id=d),
    'p_group_results',(select jsonb_object_agg(id,jsonb_build_array(group_id,entry_one_id,entry_two_id,winner_entry_id,status,result_summary))
      from public.draw_matches where draw_id=d));
  perform public.tm_host_group_qualification(org,948140,'qualify',payload);
  assert (select count(*)=7 and bool_and(court_name is not null and scheduled_start is not null)
    from public.draw_matches where draw_id=d and stage='knockout');
  for i in 1..7 loop
    select * into reviewed from public.draws where id=d;
    select * into match from public.draw_matches where id=test_fixture.draw_object(1300+i);
    assert match.entry_one_id is not null and match.entry_two_id is not null;
    perform public.native_record_reviewed_main_result(org,948140,d,reviewed.updated_at,match.id,match.updated_at,
      jsonb_build_object('kind','played','winner',match.entry_one_id,'sets',case when i<=4 then '[{"games":[4,1]}]'::jsonb else '[{"games":[6,1]}]'::jsonb end));
  end loop;
  select * into reviewed from public.draws where id=d;
  perform public.native_manage_organisation_draw(org,948140,d,reviewed.updated_at,'complete',p_matches=>
    (select jsonb_object_agg(id,jsonb_build_array(status,updated_at)) from public.draw_matches where draw_id=d));
  assert (select status='completed' from public.draws where id=d);
end $$;
\echo Quick Event scoring, tie review, two-court quarterfinals and completion passed.
\ir quick-result-confirmation.sql
