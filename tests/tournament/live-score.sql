\ir ../../supabase/migrations/20261207072449_tournament_manager_reviewed_live_score.sql
\ir ../../supabase/migrations/20261207080309_tournament_manager_reviewed_fixed_pair_results.sql
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
create function pg_temp.live_score_id(n integer) returns uuid language sql immutable as $$
    select ('82200000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into public.calendar(id,event_name,start_date,end_date,is_manual,is_visible,registration_access,sanction_status)
values (822001,'Live score rehearsal','2026-12-10','2026-12-12',true,true,'public','approved'),
       (822002,'Unrelated tournament','2026-12-10','2026-12-12',true,true,'public','approved');
insert into public.tournament_divisions(id,event_id,name) values (pg_temp.live_score_id(1),822001,'Men Open');
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules,updated_at)
values (pg_temp.live_score_id(2),822001,pg_temp.live_score_id(1),'main','knockout','published','{"sets_to_win":2}', '2026-12-09T12:00:00Z');
insert into public.draw_entries(id,draw_id,team_name,player_one_name) values
    (pg_temp.live_score_id(3),pg_temp.live_score_id(2),'First pair','First player'),
    (pg_temp.live_score_id(4),pg_temp.live_score_id(2),'Second pair','Second player');
insert into public.draw_matches(id,draw_id,stage,round_number,round_code,round_label,bracket_position,status,updated_at)
values (pg_temp.live_score_id(6),pg_temp.live_score_id(2),'knockout',2,'final','Final',1,'pending','2026-12-09T12:00:00Z');
insert into public.draw_matches(id,draw_id,stage,round_number,round_code,round_label,bracket_position,status,updated_at,entry_one_id,
    entry_two_id,winner_to_match_id,winner_to_slot,court_name,scheduled_start,scheduled_end,actual_start)
values (pg_temp.live_score_id(5),pg_temp.live_score_id(2),'knockout',1,'r2','Semifinal',1,'in_progress','2026-12-10T11:00:01Z',
    pg_temp.live_score_id(3),pg_temp.live_score_id(4),pg_temp.live_score_id(6),1,'Court 2',
    '2026-12-10T11:00:00Z','2026-12-10T12:00:00Z','2026-12-10T11:00:01Z');
select public.tm_set_access(822001,'results@example.test',array['results']);
select public.tm_set_access(822001,'outsider@example.test',array['corrections']);
select public.tm_set_access(822002,'results@example.test',array['results']);

create function pg_temp.record_live_score_fixture(
    p_result jsonb default '{"kind":"live","winner":null,"sets":[{"games":[6,4]},{"games":[2,1]}],"summary":[1,0]}',
    p_event bigint default 822001,p_draw_version timestamptz default '2026-12-09T12:00:00Z',
    p_match_version timestamptz default '2026-12-10T11:00:01Z'
) returns jsonb language sql as $$
    select public.tm_record_live_score(p_event,pg_temp.live_score_id(2),pg_temp.live_score_id(5),
        p_draw_version,p_match_version,p_result)
$$;
create function pg_temp.expect_live_score_failure(p_query text,p_state text,p_message text) returns void
language plpgsql as $$
begin
    begin
        execute p_query;
    exception when others then
        if sqlstate=p_state and sqlerrm like '%'||p_message||'%' then return; end if;
        raise;
    end;
    raise exception 'An invalid live score action was accepted';
end $$;

do $$begin
    assert not has_function_privilege('anon','public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)','execute');
    assert not has_function_privilege('service_role','public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)','execute');
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
select pg_temp.expect_live_score_failure('select pg_temp.record_live_score_fixture()','42501','results access');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
select pg_temp.expect_live_score_failure('select pg_temp.record_live_score_fixture(p_event=>822002)','40001','live draw changed');
select pg_temp.expect_live_score_failure('select pg_temp.record_live_score_fixture(p_match_version=>''2026-12-09T12:00:00Z'')','40001','live match changed');
select pg_temp.expect_live_score_failure($$select pg_temp.record_live_score_fixture('{"kind":"played","sets":[]}')$$,'22023','without a final winner');
select pg_temp.expect_live_score_failure($$select pg_temp.record_live_score_fixture('{"kind":"live","sets":[{"games":[6,4]},{"games":[6,1]}]}')$$,'P0001','Save the final result');

do $$declare receipt jsonb:=pg_temp.record_live_score_fixture();
begin
    assert receipt @> jsonb_build_object('eventId','822001','drawId',pg_temp.live_score_id(2),
        'matchId',pg_temp.live_score_id(5),'status','in_progress');
    assert (receipt->>'updatedAt')::timestamptz is distinct from '2026-12-10T11:00:01Z'::timestamptz;
end $$;
select pg_temp.expect_live_score_failure('select pg_temp.record_live_score_fixture()','40001','live match changed');
reset role;

do $$begin
    assert exists (select from public.draw_matches where id=pg_temp.live_score_id(5) and status='in_progress'
        and winner_entry_id is null and loser_entry_id is null and actual_finish is null and result_type is null
        and result_summary=array[1,0]::smallint[] and court_name='Court 2'
        and scheduled_start='2026-12-10T11:00:00Z' and scheduled_end='2026-12-10T12:00:00Z'
        and actual_start='2026-12-10T11:00:01Z');
    assert (select jsonb_agg(jsonb_build_array(entry_one_games,entry_two_games) order by set_number)
        from public.draw_match_sets where match_id=pg_temp.live_score_id(5))='[[6,4],[2,1]]'::jsonb;
    assert exists (select from public.draw_matches where id=pg_temp.live_score_id(6) and status='pending' and entry_one_id is null);
    assert exists (select from public.tournament_audit where event_id=822001 and action='match.live_score'
        and actor='00000000-0000-4000-8000-000000000002');
end $$;

update public.calendar set is_visible=false where id=822001;
set role authenticated;
select pg_temp.expect_live_score_failure('select pg_temp.record_live_score_fixture()','42501','active public 4M event');
reset role;
update public.calendar set is_visible=true where id=822001;
update auth.users set raw_user_meta_data='{"inactive":true}' where id='00000000-0000-4000-8000-000000000002';
set role authenticated;
select pg_temp.expect_live_score_failure('select pg_temp.record_live_score_fixture()','42501','active account');
reset role;
update auth.users set raw_user_meta_data='{}' where id='00000000-0000-4000-8000-000000000002';
