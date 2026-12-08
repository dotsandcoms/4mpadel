-- Optional inclusion inside the verified native edition fixture. Use a fresh
-- fourm_native_ranking_award_confirmation_test database over its Unix socket.
\if :{?public_sapa_rankings_migration}
\else
    do $$ begin raise exception 'Supply -v public_sapa_rankings_migration=/absolute/path/to/reader.sql'; end $$;
\endif
do $$ begin
    if current_database()<>'fourm_native_ranking_award_confirmation_test' or inet_server_addr() is not null
        or to_regprocedure('pg_temp.award_actor(integer,text)') is null
        or not exists(select from private.native_sapa_main_ranking_editions where category='men' and revision=1) then
        raise exception 'Use this fixture inside the disposable verified SAPA edition test';
    end if;
end $$;
alter table public.players add column if not exists rankedin_id text;
set local role anon;
select set_config('fixture.prior_anon_points',coalesce(public.get_event_points_sheet(pg_temp.award_event(21))::text,'null'),true) as points \gset
reset role;
\i :public_sapa_rankings_migration

set local role anon;
do $$ begin
    assert public.get_public_native_sapa_main_ranking_edition('men',20) is null;
    assert public.get_public_native_sapa_main_ranking_player('9223372036854775807')='{"men":null,"women":null}'::jsonb;
    assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1) is null;
    assert coalesce(public.get_event_points_sheet(pg_temp.award_event(21)),'null'::jsonb)
        =current_setting('fixture.prior_anon_points')::jsonb;
end $$;
reset role;
do $$ begin
    assert not has_table_privilege('anon','private.native_sapa_public_editions','SELECT');
    assert not has_table_privilege('authenticated','private.native_sapa_public_editions','INSERT');
    assert not has_function_privilege('anon','public.review_native_sapa_public_edition(text,integer)','EXECUTE');
    assert not has_function_privilege('service_role','public.activate_native_sapa_public_edition(text,integer,text,boolean)','EXECUTE');
end $$;

set local role authenticated;
select pg_temp.award_actor(3);
select pg_temp.expect_error('select public.review_native_sapa_public_edition(''men'',1)','42501');
select pg_temp.award_actor(1);
do $$ declare r jsonb:=public.review_native_sapa_public_edition('men',1); begin
    assert r#>>'{coverage,status}'='missing';
    perform set_config('fixture.sapa_missing_history_key',r->>'reviewKey',true);
end $$;
select pg_temp.expect_error($$select public.activate_native_sapa_public_edition(
    'men',1,current_setting('fixture.sapa_missing_history_key'),true)$$,'40001');
reset role;

-- Model the signed-off saved leaderboard contract using fictional provider IDs.
-- This snapshot stays separate from the native edition and has no network I/O.
update public.players p set rankedin_id=(case p.id
    when 9223372036854775807 then 'R600001' when 101 then 'R600002'
    when 102 then 'R600003' when 103 then 'R600004' end)
where p.id in (9223372036854775807,101,102,103);
create temp table verified_sapa_fixture_baseline as
select jsonb_build_object('category','men','edition',current_date,'sourceCount',count(*),
    'rows',jsonb_agg(jsonb_build_object('providerId',p.rankedin_id,'rank',r.ranking_rank,
        'points',r.points) order by r.position)) snapshot
from private.native_sapa_main_ranking_rows r join public.players p on p.id=r.player_id
where r.category='men' and r.revision=1;
create function public.get_public_sapa_main_ranking_edition(p_category text,p_take integer)
returns jsonb language sql stable security definer set search_path='' as $$
    select f.snapshot from pg_temp.verified_sapa_fixture_baseline f
    where p_category='men' and p_take=10000;
$$;

set local role authenticated;
select pg_temp.award_actor(1);
do $$ declare r jsonb:=public.review_native_sapa_public_edition('men',1); begin
    assert r#>>'{coverage,status}'='verified';
    assert r#>>'{coverage,playerCount}'='4';
    assert r#>>'{coverage,changedCount}'='0';
    assert r#>>'{changes,publicCount}'='4';
    perform set_config('fixture.sapa_public_key',r->>'reviewKey',true);
end $$;
reset role;

savepoint changed_public_baseline;
update verified_sapa_fixture_baseline set snapshot=jsonb_set(snapshot,'{rows,0,points}','0'::jsonb);
set local role authenticated;
select pg_temp.expect_error($$select public.activate_native_sapa_public_edition(
    'men',1,current_setting('fixture.sapa_public_key'),true)$$,'40001');
do $$ declare r jsonb:=public.review_native_sapa_public_edition('men',1); begin
    assert r#>>'{coverage,status}'='unverified';
    assert r#>>'{coverage,changedCount}'='1';
    perform set_config('fixture.sapa_changed_history_key',r->>'reviewKey',true);
end $$;
select pg_temp.expect_error($$select public.activate_native_sapa_public_edition(
    'men',1,current_setting('fixture.sapa_changed_history_key'),true)$$,'40001');
reset role;
rollback to savepoint changed_public_baseline;
release savepoint changed_public_baseline;

savepoint ambiguous_public_baseline;
insert into public.players(id,name,email,rankedin_id) values(811100,'Fictional shared link','shared-link@example.invalid','R600001');
set local role authenticated;
do $$ begin
    assert public.review_native_sapa_public_edition('men',1)#>>'{coverage,unmatchedCount}'='1';
end $$;
reset role;
rollback to savepoint ambiguous_public_baseline;
release savepoint ambiguous_public_baseline;

set local role authenticated;
select set_config('fixture.sapa_session','00120000-0000-4000-8000-000000000009',true);
select pg_temp.expect_error($$select public.activate_native_sapa_public_edition(
    'men',1,current_setting('fixture.sapa_public_key'),true)$$,'40001');
select set_config('fixture.sapa_session','',true);
do $$ declare receipt jsonb; begin
    receipt:=public.activate_native_sapa_public_edition('men',1,current_setting('fixture.sapa_public_key'),true);
    assert receipt='{"category":"men","revision":1,"breakdownRevision":1}'::jsonb;
    assert receipt=public.activate_native_sapa_public_edition('men',1,current_setting('fixture.sapa_public_key'),true);
end $$;
reset role;

set local role anon;
do $$ declare board jsonb:=public.get_public_native_sapa_main_ranking_edition('men',2);
    profile jsonb:=public.get_public_native_sapa_main_ranking_player('9223372036854775807');
    detail jsonb:=public.get_public_native_ranking_breakdown('men','9223372036854775807',1);
begin
    assert board->'sourceCount'='4'::jsonb and board->'revision'='1'::jsonb and jsonb_array_length(board->'rows')=2;
    assert board->>'publication'='reviewed';
    assert profile#>>'{men,row,playerId}'='9223372036854775807' and profile->'women'='null'::jsonb;
    assert detail->>'playerId'='9223372036854775807' and detail->'points'=profile#>'{men,row,points}';
    assert jsonb_array_length(detail->'rows')=9;
    assert (select count(*)=8 from jsonb_array_elements(detail->'rows') r where r.value->'counted'='true'::jsonb);
    assert not exists(select from jsonb_array_elements(detail->'rows') r where r.value ? 'evidenceKey');
    assert public.get_public_native_sapa_main_ranking_edition('women',20) is null;
    assert public.get_public_native_ranking_breakdown('men','9223372036854775807',2) is null;
end $$;
select pg_temp.expect_error($$select public.get_public_native_sapa_main_ranking_player('9223372036854775808')$$,'22023');
reset role;

-- The legitimate next privately reviewed revision must not replace the
-- active public version. Corrections preserve the published total and hide a
-- result list that can no longer substantiate it.
set local role authenticated;
select pg_temp.award_actor(1);
select set_config('fixture.sapa_next_key',pg_temp.sapa_review()->>'reviewToken',true);
select public.confirm_admin_native_sapa_ranking_edition('men',current_date,
    current_setting('fixture.sapa_next_key')::uuid,true);
reset role;
do $$ begin
    assert (select max(revision) from private.native_sapa_main_ranking_editions where category='men')=2;
    assert public.get_public_native_sapa_main_ranking_edition('men',20)->'revision'='1'::jsonb;
    assert public.get_public_native_ranking_breakdown('men','9223372036854775807',2) is null;
end $$;
update public.player_ranking_points set points=points+1 where event_id=pg_temp.award_event(21)
    and player_id=9223372036854775807;
do $$ begin
    assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1) is null;
    assert public.get_public_native_sapa_main_ranking_edition('men',20)->'revision'='1'::jsonb;
end $$;
update public.players set approved=false where id=9223372036854775807;
set local role anon;
do $$ begin
    assert public.get_public_native_sapa_main_ranking_edition('men',20)->'sourceCount'='3'::jsonb;
    assert public.get_public_native_sapa_main_ranking_player('9223372036854775807')='{"men":null,"women":null}'::jsonb;
end $$;
reset role;
\echo 'PASS: reviewed public SAPA cutover, previous totals, exact profile breakdown and private newer revision'
