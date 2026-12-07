-- The earlier live-score rehearsal provides the result-only and
-- correction-only actors, a played-in semifinal and an unrelated event.
reset role;
insert into public.tournament_divisions(id,event_id,name) values (pg_temp.live_score_id(7),822001,'Ladies Open');
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules,updated_at)
values (pg_temp.live_score_id(8),822001,pg_temp.live_score_id(1),'silver','knockout','published','{"sets_to_win":1}','2026-12-09T12:00:00Z'),
       (pg_temp.live_score_id(9),822001,pg_temp.live_score_id(7),'main','group_only','published','{"sets_to_win":1}','2026-12-09T12:00:00Z');
insert into public.draw_groups(id,draw_id,name) values (pg_temp.live_score_id(10),pg_temp.live_score_id(9),'Group A');
insert into public.draw_entries(id,draw_id,team_name,player_one_name,group_id) values
    (pg_temp.live_score_id(11),pg_temp.live_score_id(8),'Silver first','Silver player one',null),
    (pg_temp.live_score_id(12),pg_temp.live_score_id(8),'Silver second','Silver player two',null),
    (pg_temp.live_score_id(13),pg_temp.live_score_id(9),'Group first','Group player one',pg_temp.live_score_id(10)),
    (pg_temp.live_score_id(14),pg_temp.live_score_id(9),'Group second','Group player two',pg_temp.live_score_id(10));
insert into public.draw_matches(id,draw_id,group_id,stage,round_code,round_label,round_number,status,updated_at,entry_one_id,entry_two_id)
values (pg_temp.live_score_id(15),pg_temp.live_score_id(8),null,'knockout','final','Silver Final',1,'scheduled',
        '2026-12-10T11:00:01Z',pg_temp.live_score_id(11),pg_temp.live_score_id(12)),
       (pg_temp.live_score_id(16),pg_temp.live_score_id(9),pg_temp.live_score_id(10),'group','group','Group',1,'scheduled',
        '2026-12-10T11:00:01Z',pg_temp.live_score_id(13),pg_temp.live_score_id(14));

create function pg_temp.reviewed_result_fixture(
    p_score jsonb, p_draw int default 2, p_match int default 5, p_event bigint default 822001,
    p_match_version timestamptz default null, p_draw_version timestamptz default '2026-12-09T12:00:00Z'
) returns jsonb language sql as $$
    select public.tm_record_reviewed_result(p_event,pg_temp.live_score_id(p_draw),pg_temp.live_score_id(p_match),p_draw_version,
        coalesce(p_match_version, (select (m.value->>'updated_at')::timestamptz
            from jsonb_array_elements(public.tm_snapshot(p_event)->'matches') m
            where m.value->>'id' = pg_temp.live_score_id(p_match)::text)),p_score)
$$;

create function pg_temp.fixed_pair_score(winner int, kind text, sets jsonb, reason text default null)
returns jsonb language sql as $$
    select jsonb_strip_nulls(jsonb_build_object('kind',kind,'winner',pg_temp.live_score_id(winner),'sets',sets,'reason',reason))
$$;

do $$begin
    assert has_function_privilege('authenticated','public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)','execute');
    assert not has_function_privilege('anon','public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)','execute');
    assert not has_function_privilege('service_role','public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)','execute');
    assert not has_function_privilege('authenticated','private.tm_write_reviewed_fixed_pair_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb,boolean)','execute');
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
select pg_temp.expect_denied('select public.tm_snapshot(822002)');
select pg_temp.expect_live_score_failure($$select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(3,'walkover','[]'))$$,
    '42501','results access');

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$declare snapshot jsonb:=public.tm_snapshot(822001);
begin
    assert snapshot->'capabilities'='["results"]'::jsonb;
    assert snapshot->'event' @> '{"is_visible":true}'::jsonb;
    assert not (snapshot->'event' ?| array['registration_access','sanction_status','organisation_id']);
    assert snapshot->'registrations'='[]'::jsonb and snapshot->'access'='[]'::jsonb;
end $$;
select pg_temp.expect_live_score_failure($$select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(3,'walkover','[]'),
    p_draw_version=>'2026-12-09T11:00:00Z')$$,'40001','reviewed draw changed');
select pg_temp.expect_live_score_failure($$select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(3,'walkover','[]'),
    p_match_version=>'2026-12-10T11:00:01Z')$$,'40001','reviewed match changed');
select pg_temp.expect_live_score_failure($$select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(3,'walkover','[]'),p_event=>822002)$$,
    '40001','reviewed draw changed');
select pg_temp.expect_live_score_failure($$select pg_temp.reviewed_result_fixture(
    pg_temp.fixed_pair_score(3,'played','[{"games":[7,6],"tiebreak":[4,7]},{"games":[6,4]}]'))$$,
    'P0001','Tiebreak does not agree');

do $$declare receipt jsonb:=pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(3,'played',
    '[{"games":[7,6],"tiebreak":[7,4],"duration":49},{"games":[6,4],"duration":31}]'));
begin
    assert receipt @> jsonb_build_object('eventId','822001','drawId',pg_temp.live_score_id(2),'matchId',pg_temp.live_score_id(5),
        'status','completed','winnerEntryId',pg_temp.live_score_id(3));
end $$;
select pg_temp.expect_live_score_failure($$select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(3,'walkover','[]','Late edit'))$$,
    '42501','corrections access');
select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(11,'retirement','[{"games":[4,2],"duration":24}]'),p_draw=>8,p_match=>15);
select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(13,'withdrawal','[]'),p_draw=>9,p_match=>16);

reset role;
select set_config('rehearsal.actual_finish',(select actual_finish::text from public.draw_matches where id=pg_temp.live_score_id(5)),true);
do $$begin
    assert exists(select 1 from public.draw_matches where id=pg_temp.live_score_id(5) and actual_finish is not null
        and actual_start='2026-12-10T11:00:01Z' and result_summary=array[2,0]::smallint[]);
    assert exists(select 1 from public.draw_match_sets where match_id=pg_temp.live_score_id(5) and set_number=1
        and entry_one_tiebreak=7 and entry_two_tiebreak=4 and duration_minutes=49);
    assert exists(select 1 from public.draw_matches where id=pg_temp.live_score_id(6) and entry_one_id=pg_temp.live_score_id(3));
    assert exists(select 1 from public.draw_matches where id=pg_temp.live_score_id(15) and status='retired' and result_type='retirement');
    assert exists(select 1 from public.draw_matches where id=pg_temp.live_score_id(16) and status='walkover' and result_type='withdrawal');
    assert exists(select 1 from public.draw_standings where entry_id=pg_temp.live_score_id(13) and played=1 and won=1);
    assert exists(select 1 from public.tournament_audit where event_id=822001 and actor='00000000-0000-4000-8000-000000000002'
        and action='result.recorded' and details->>'match_id'=pg_temp.live_score_id(5)::text);
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
select pg_temp.expect_live_score_failure($$select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(4,'walkover','[]','Changed entry'))$$,
    'P0001','Silver plate uses this result');
select pg_temp.expect_live_score_failure($$select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(3,'walkover','[]'))$$,
    'P0001','correction reason');
select pg_temp.reviewed_result_fixture(pg_temp.fixed_pair_score(3,'played',
    '[{"games":[7,6],"tiebreak":[7,5],"duration":49},{"games":[6,4],"duration":31}]','Tiebreak sheet checked'));

reset role;
do $$begin
    assert exists(select 1 from public.draw_matches where id=pg_temp.live_score_id(5)
        and actual_finish=current_setting('rehearsal.actual_finish')::timestamptz and winner_entry_id=pg_temp.live_score_id(3));
    assert exists(select 1 from public.draw_match_sets where match_id=pg_temp.live_score_id(5) and set_number=1
        and entry_one_tiebreak=7 and entry_two_tiebreak=5 and duration_minutes=49);
    assert exists(select 1 from public.tournament_audit where event_id=822001 and actor='00000000-0000-4000-8000-000000000003'
        and action='result.corrected' and details->>'reason'='Tiebreak sheet checked');
end $$;

-- Disabling public visibility still exposes the boolean to exact staff without
-- expanding the Calendar row or exposing another event.
update public.calendar set is_visible=false where id=822001;
set role authenticated;
do $$begin
    assert public.tm_snapshot(822001)->'event' @> '{"is_visible":false}'::jsonb;
end $$;
reset role;
