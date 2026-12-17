-- Run inside the disposable live-admin-order.sql transaction.
savepoint timed_round_robin;
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id)
values (941103,'Timed round robin',current_date,current_date,'Local','test-timed-games',true,test_fixture.draw_object(101));
insert into public.tournament_divisions(id,event_id,name,format)
values(test_fixture.draw_object(1103),941103,'Open','doubles');
insert into public.tournament_access(event_id,user_id,capabilities) values(941103,test_fixture.actor(4),array['results']);

do $$
declare
    config jsonb:='{"format":"group_only","groups":1,"sets_to_win":1,"match_tiebreak":false,"match_format":{"group":"timed_games_30","courts":[9,8]}}';
    division uuid:=test_fixture.draw_object(1103);
    draw uuid:=gen_random_uuid();
    grp uuid:=gen_random_uuid();
    teams uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
    fixture uuid;
    first_fixture uuid;
    draw_version timestamptz;
    version timestamptz;
    bookings jsonb;
    bad jsonb;
    f record;
    score jsonb;
begin
    perform test_fixture.claims(6,6);
    foreach bad in array array['{"groups":4}'::jsonb,'{"format":"group_knockout"}','{"sets_to_win":2}',
        '{"match_format":{"group":"timed_games_30","courts":[9,9]}}',
        '{"match_format":{"group":"timed_games_30","courts":[9,8,7]}}',
        '{"match_tiebreak":true}','{"match_format":{"group":"timed_games_30","r1":"one_set"}}'] loop
        begin
            perform public.tm_confirm(941103,division,'format',config||bad,0);
            raise exception 'Accepted invalid configuration %',bad;
        exception when invalid_parameter_value then null; end;
    end loop;
    perform public.tm_confirm(941103,division,'format',config,0);
    perform test_fixture.claims(1,1);
    perform public.tm_host_draw_preparation(test_fixture.draw_object(101),941103,'confirm',jsonb_build_object(
        'p_division',division,'p_kind','format','p_expected',1,'p_payload',config));
    insert into public.draws(id,event_id,division_id,format,status,group_count,scoring_rules)
        select draw,941103,division,'group_only','published',1,configuration
        from public.tournament_confirmations where division_id=division returning updated_at into draw_version;
    insert into public.draw_groups(id,draw_id,name) values(grp,draw,'A');
    insert into public.draw_entries(id,draw_id,group_id,team_name,player_one_name,player_two_name,seed_number)
        select teams[i],draw,grp,'Team '||i,'One '||i,'Two '||i,i from generate_series(1,4) i;
    perform test_fixture.claims(4,4);
    assert private.tm_timed_courts(941103)='[9,8]'::jsonb;
    assert public.tm_snapshot(941103)#>'{draws,0,scoring_rules,match_format}'=config->'match_format';
    for f in select * from (values
        (1,1,1,4,8,2),(1,2,2,3,4,3),(2,1,1,3,8,9),
        (2,2,2,4,2,1),(3,1,1,2,3,2),(3,2,3,4,12,11)
    ) as games(r,c,a,b,x,y) loop
        insert into public.draw_matches(draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,status,entry_one_id,entry_two_id)
        values(draw,grp,'group','group_r'||f.r,'Round '||f.r,f.r,f.c,'in_progress',teams[f.a],teams[f.b])
        returning id,updated_at into fixture,version;
        score:=jsonb_build_object('kind','played','winner',teams[case when f.x>f.y then f.a else f.b end],
            'sets',jsonb_build_array(jsonb_build_object('games',jsonb_build_array(f.x,f.y))));
        if first_fixture is null then
            first_fixture:=fixture;
            foreach bad in array array['{"sets":[{"games":[4,4]}],"winner":null}'::jsonb,'{"sets":[],"summary":[1,0]}',
                '{"sets":[{"games":[7,6],"tiebreak":[7,2]}]}'] loop
                begin
                    perform public.tm_record_reviewed_result(941103,draw,fixture,draw_version,version,score||bad);
                    raise exception 'Accepted invalid score %',bad;
                exception when raise_exception or invalid_parameter_value then
                    if sqlerrm not in ('Review the match outcome and winner before saving',
                        'Choose the golden point winner. No draws are allowed.','Enter the game scores for both teams',
                        'Enter games only, without set tiebreak points.') then raise; end if;
                end;
            end loop;
            perform public.tm_record_live_score(941103,draw,fixture,draw_version,version,
                '{"kind":"live","sets":[{"games":[7,7]}]}');
            select updated_at into version from public.draw_matches where id=fixture and winner_entry_id is null;
            assert version is not null;
            perform public.tm_record_reviewed_result(941103,draw,fixture,draw_version,version,
                jsonb_set(score,'{sets}','[{"games":[7,7]}]'));
            select updated_at into version from public.draw_matches where id=fixture
                and winner_entry_id=teams[1] and result_summary='{1,0}';
            assert version is not null;
            perform test_fixture.claims(6,6);
            score:=score||'{"reason":"Corrected game totals"}'::jsonb;
        end if;
        if f.r=1 and f.c=2 then
            perform public.native_record_draw_result(fixture,version,score);
        elsif f.r=2 and f.c=1 then
            perform public.tm_record_result(941103,fixture,version,jsonb_set(score,'{sets}','[[8,9]]'));
        else
            perform public.tm_record_reviewed_result(941103,draw,fixture,draw_version,version,score);
        end if;
        perform test_fixture.claims(4,4);
    end loop;
    -- All three have two wins. Team 1 lost to 3 but has higher game difference.
    -- Team 2 beat 3 directly despite winning fewer games overall.
    assert (select array_agg(entry_id order by position)=teams and bool_and(played=3 and not requires_manual_resolution)
        from public.draw_standings where draw_id=draw);
    perform public.tm_refresh_standings(draw);
    assert (select array_agg(entry_id order by position)=teams from public.draw_standings where draw_id=draw);
    -- The same margin for every match leaves a three-way cycle for tie review.
    update public.draw_match_sets set entry_one_games=3 where match_id=first_fixture;
    perform public.tm_refresh_standings(draw);
    assert (select count(*)=3 from public.draw_standings where draw_id=draw and requires_manual_resolution);
    assert (select count(*)=1 from private.tm_group_tie_choices(draw) where cardinality(cohort)=3);

    -- The deciding point awards a win without adding a game to the margin.
    perform test_fixture.claims(6,6);
    select updated_at into version from public.draw_matches where id=first_fixture;
    perform public.native_record_draw_result(first_fixture,version,jsonb_build_object(
        'kind','played','winner',teams[4],'reason','Golden point','sets','[{"games":[4,4]}]'::jsonb));
    assert (select winner_entry_id=teams[4] and result_summary='{0,1}' from public.draw_matches where id=first_fixture);
    perform public.tm_refresh_standings(draw);
    assert (select won=1 and games_for-games_against=-2 from public.draw_standings where draw_id=draw and entry_id=teams[4]);

    -- Reuse the same six match slots to exercise the private timetable validator.
    insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes)
    values(941103,current_date,'06:00','07:30',2,60,10);
    update public.draw_matches set status='pending',winner_entry_id=null,loser_entry_id=null,
        result_type=null,result_summary=null,actual_start=null,actual_finish=null where draw_id=draw;
    select jsonb_object_agg(id,jsonb_build_object('court_name','Court '||(10-bracket_position),
        'scheduled_start',(current_date+time '06:00')::timestamptz+(round_number-1)*interval '30 minutes',
        'scheduled_end',(current_date+time '06:00')::timestamptz+round_number*interval '30 minutes'))
    into bookings from public.draw_matches where draw_id=draw;
    perform private.tm_fixed_schedule_validate(941103,bookings,'{"backToBackGroups":true}',true);
    begin
        perform private.tm_fixed_schedule_validate(941103,
            jsonb_set(bookings,array[first_fixture::text,'scheduled_end'],to_jsonb((current_date+time '06:29')::timestamptz)),
            '{"backToBackGroups":true}',true);
        raise exception 'Allowed a shortened match';
    exception when raise_exception then
        if sqlerrm<>'Timed game bookings must last 30 minutes' then raise; end if;
    end;
    begin
        perform private.tm_fixed_schedule_validate(941103,
            jsonb_set(bookings,array[first_fixture::text,'court_name'],'"Court 1"'),'{"backToBackGroups":true}',true);
        raise exception 'Allowed a third court';
    exception when raise_exception then
        if sqlerrm<>'A booking is outside court availability' then raise; end if;
    end;
end $$;
rollback to timed_round_robin;
\echo Timed round robin confirmation, scoring, game difference, head-to-head and manual review passed.
