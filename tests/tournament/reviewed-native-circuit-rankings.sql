-- Trailing fixture for the disposable published SAPA test. Include after
-- reviewed-public-sapa-rankings.sql in the same outer transaction.
\if :{?native_circuit_rankings_migration}
\else
    do $$ begin raise exception 'Supply -v native_circuit_rankings_migration=/absolute/path/to/circuits.sql'; end $$;
\endif
do $$ begin
    if current_database()<>'fourm_native_ranking_award_confirmation_test' or inet_server_addr() is not null
        or to_regprocedure('pg_temp.award_actor(integer,text)') is null
        or public.get_public_native_sapa_main_ranking_edition('men',100)->>'revision' is distinct from '1' then
        raise exception 'Use this fixture after the disposable verified public SAPA rankings fixture';
    end if;
end $$;
create temp table circuit_prior_sapa as
select public.get_public_native_sapa_main_ranking_edition('men',100) standings,
    public.get_public_native_sapa_main_ranking_player('101') player,
    public.get_public_native_ranking_breakdown('men','101',1) breakdown,
    (select md5(jsonb_agg(to_jsonb(p) order by id)::text) from public.player_ranking_points p) awards,
    (select md5(jsonb_agg(to_jsonb(p) order by id)::text) from public.calendar p) events;
\i :native_circuit_rankings_migration

do $$ begin
    assert not has_table_privilege('anon','private.native_circuit_ranking_rows','SELECT');
    assert not has_table_privilege('authenticated','private.native_circuit_ranking_editions','INSERT');
    assert not has_table_privilege('service_role','private.native_circuit_ranking_editions','SELECT');
    assert not has_function_privilege('anon','public.review_native_circuit_ranking_edition(text,date,text,integer,jsonb)','EXECUTE');
    assert not has_function_privilege('service_role',
        'public.publish_native_circuit_ranking_edition(text,date,text,integer,jsonb,text,boolean)','EXECUTE');
end $$;

set local role anon;
do $$ begin
    assert public.get_public_native_circuit_ranking_edition('broll-men',20) is null;
    assert public.get_public_native_circuit_ranking_player('101')=
        '{"broll-men":null,"broll-women":null,"grand-tour-men-35":null,"grand-tour-men-40":null,"grand-tour-men-45":null,"grand-tour-men-50":null,"grand-tour-men-55":null}';
end $$;
select pg_temp.expect_error($$select public.get_public_native_circuit_ranking_edition('men',20)$$,'22023');
select pg_temp.expect_error($$select public.get_public_native_circuit_ranking_edition('broll-men',0)$$,'22023');
select pg_temp.expect_error($$select public.get_public_native_circuit_ranking_player('9223372036854775808')$$,'22023');
reset role;

select set_config('fixture.circuit_rows',
    '[{"playerId":"101","rank":1,"points":120.5},{"playerId":"102","rank":2,"points":88}]',true);
set local role authenticated;
select pg_temp.award_actor(3);
select pg_temp.expect_error($$select public.review_native_circuit_ranking_edition(
    'broll-men',current_date,'Fictional Broll approved list',2,current_setting('fixture.circuit_rows')::jsonb)$$,'42501');
select pg_temp.award_actor(1);
select pg_temp.expect_error($$select public.review_native_circuit_ranking_edition(
    'men',current_date,'Fictional Broll approved list',2,current_setting('fixture.circuit_rows')::jsonb)$$,'22023');
select pg_temp.expect_error($$select public.review_native_circuit_ranking_edition(
    'broll-men',current_date,'Fictional Broll approved list',3,current_setting('fixture.circuit_rows')::jsonb)$$,'22023');
select pg_temp.expect_error($$select public.review_native_circuit_ranking_edition(
    'broll-men',current_date,'Fictional Broll approved list',2,
    '[{"playerId":"101","rank":1,"points":10},{"playerId":"101","rank":2,"points":8}]')$$,'22023');
select pg_temp.expect_error($$select public.review_native_circuit_ranking_edition(
    'broll-men',current_date,'Fictional Broll approved list',1,
    '[{"playerId":"9223372036854775807","rank":1,"points":10}]')$$,'22023');

do $$ declare reviewed jsonb:=public.review_native_circuit_ranking_edition(
    'broll-men',current_date-1,'Fictional Broll approved list',2,current_setting('fixture.circuit_rows')::jsonb);
begin
    assert reviewed->'previousRevision'='0'::jsonb and jsonb_array_length(reviewed->'rows')=2;
    assert reviewed#>>'{rows,0,playerId}'='101' and jsonb_typeof(reviewed#>'{rows,0,change}')='null';
    assert public.get_public_native_circuit_ranking_edition('broll-men',20) is null;
    perform set_config('fixture.circuit_key',reviewed->>'reviewKey',true);
end $$;
select set_config('fixture.sapa_session','00120000-0000-4000-8000-000000000009',true);
select pg_temp.expect_error($$select public.publish_native_circuit_ranking_edition(
    'broll-men',current_date-1,'Fictional Broll approved list',2,current_setting('fixture.circuit_rows')::jsonb,
    current_setting('fixture.circuit_key'),true)$$,'40001');
select set_config('fixture.sapa_session','',true);

do $$ declare first_receipt jsonb;
begin
    first_receipt:=public.publish_native_circuit_ranking_edition(
        'broll-men',current_date-1,'Fictional Broll approved list',2,current_setting('fixture.circuit_rows')::jsonb,
        current_setting('fixture.circuit_key'),true);
    assert first_receipt @> '{"category":"broll-men","revision":1,"sourceCount":2}';
    assert first_receipt=public.publish_native_circuit_ranking_edition(
        'broll-men',current_date-1,'Fictional Broll approved list',2,current_setting('fixture.circuit_rows')::jsonb,
        current_setting('fixture.circuit_key'),true);
end $$;
select pg_temp.expect_error($$select public.publish_native_circuit_ranking_edition(
    'broll-men',current_date-1,'Fictional Broll approved list',2,
    '[{"playerId":"101","rank":1,"points":121},{"playerId":"102","rank":2,"points":88}]',
    current_setting('fixture.circuit_key'),true)$$,'40001');

do $$ declare reviewed jsonb;
begin
    reviewed:=public.review_native_circuit_ranking_edition('grand-tour-men-35',current_date,
        'Fictional Grand Tour approved list',2,current_setting('fixture.circuit_rows')::jsonb);
    assert public.publish_native_circuit_ranking_edition('grand-tour-men-35',current_date,
        'Fictional Grand Tour approved list',2,current_setting('fixture.circuit_rows')::jsonb,reviewed->>'reviewKey',true)
        @> '{"category":"grand-tour-men-35","revision":1}';
end $$;
reset role;

set local role anon;
do $$ declare board jsonb:=public.get_public_native_circuit_ranking_edition('broll-men',1);
    player jsonb:=public.get_public_native_circuit_ranking_player('101');
begin
    assert board @> '{"revision":1,"publication":"reviewed","sourceCount":2}' and jsonb_array_length(board->'rows')=1;
    assert board#>>'{rows,0,playerId}'='101' and board#>'{rows,0,points}'='120.5'::jsonb;
    assert board->>'verifiedAt' ~ 'Z$' and not (board ? 'source_reference');
    assert player#>>'{broll-men,row,playerId}'='101' and player#>>'{grand-tour-men-35,row,playerId}'='101';
    assert player->'broll-women'='null'::jsonb and player->'grand-tour-men-40'='null'::jsonb;
end $$;
reset role;

set local role authenticated;
select pg_temp.award_actor(1);
do $$ declare edited jsonb:='[{"playerId":"102","rank":1,"points":180},{"playerId":"101","rank":2,"points":120.5}]';
    reviewed jsonb;
begin
    reviewed:=public.review_native_circuit_ranking_edition('broll-men',current_date,'Next approved list',2,edited);
    assert reviewed#>>'{rows,0,change}'='1' and reviewed#>>'{rows,1,change}'='-1';
    assert public.get_public_native_circuit_ranking_edition('broll-men',100)->>'revision'='1';
    perform public.publish_native_circuit_ranking_edition('broll-men',current_date,'Next approved list',
        2,edited,reviewed->>'reviewKey',true);
end $$;
select pg_temp.expect_error($$select public.review_native_circuit_ranking_edition(
    'broll-men',current_date-1,'Fictional Broll approved list',2,current_setting('fixture.circuit_rows')::jsonb)$$,'40001');
reset role;

do $$ begin
    assert (select count(*) from private.native_circuit_ranking_editions where category='broll-men')=2;
    assert (select points from private.native_circuit_ranking_rows where category='broll-men' and revision=1 and player_id=101)=120.5;
    assert public.get_public_native_circuit_ranking_edition('broll-men',100)#>>'{rows,0,playerId}'='102';
    assert public.get_public_native_circuit_ranking_edition('grand-tour-men-35',100)->>'revision'='1';
    assert (select standings=public.get_public_native_sapa_main_ranking_edition('men',100)
        and player=public.get_public_native_sapa_main_ranking_player('101')
        and breakdown is not distinct from public.get_public_native_ranking_breakdown('men','101',1)
        and awards=(select md5(jsonb_agg(to_jsonb(p) order by id)::text) from public.player_ranking_points p)
        and events=(select md5(jsonb_agg(to_jsonb(p) order by id)::text) from public.calendar p)
        from circuit_prior_sapa);
end $$;

savepoint hidden_circuit_player;
update public.players set approved=false where id=102;
set local role anon;
do $$ begin
    assert public.get_public_native_circuit_ranking_edition('broll-men',100)->>'sourceCount'='1';
    assert public.get_public_native_circuit_ranking_player('102')->'broll-men'='null'::jsonb;
end $$;
reset role;
update public.players set name=repeat('x',301) where id=101;
set local role anon;
do $$ begin
    assert public.get_public_native_circuit_ranking_edition('broll-men',100) @> '{"sourceCount":0,"rows":[]}';
    assert public.get_public_native_circuit_ranking_player('101')->'broll-men'='null'::jsonb;
end $$;
reset role;
rollback to savepoint hidden_circuit_player;
release savepoint hidden_circuit_player;

\echo 'PASS: reviewed Broll and Grand Tour circuit publication, exact reads, role boundaries and untouched public SAPA edition'
