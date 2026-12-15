-- Optional include near the end of tests/tournament/host-schedule.sql.
-- Supply -v native_sapa_seed_migration=/absolute/path/to/host_sapa_seed_migration.sql
-- and -v native_sapa_seed_fixture=tests/tournament/host-native-sapa-seeding.sql.
-- Every player, team and edition below is fictional.
\if :{?native_sapa_seed_migration}
\else
    do $$ begin raise exception 'Supply -v native_sapa_seed_migration=/absolute/path/to/host_sapa_seed_migration.sql'; end $$;
\endif
do $$ begin
    if current_database()<>'fourm_host_schedule_test' or inet_server_addr() is not null
        or to_regclass('pg_temp.receipts') is null
        or to_regprocedure('test_fixture.claims(integer,integer)') is null
        or to_regclass('private.native_sapa_main_ranking_editions') is not null
        or to_regprocedure('public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid)') is not null then
        raise exception 'Include frozen seeding only in the disposable scheduling fixture';
    end if;
end $$;
savepoint native_sapa_seeds;
set local timezone='UTC';

insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id)
values (942041,'Fictional Men Ranking Fixture','2035-01-21','2035-01-22','Fixture Courts','fictional-native-men',true,test_fixture.draw_object(101)),
       (942042,'Fictional Identity Fixture','2035-01-21','2035-01-22','Fixture Courts','fictional-native-identity',true,test_fixture.draw_object(102)),
       (942043,'Fictional Active Ranking Fixture','2035-01-21','2035-01-22','Fixture Courts','fictional-active-rank',true,test_fixture.draw_object(101));
insert into public.tournament_divisions(id,event_id,name,format)
select test_fixture.draw_object(1710+i),942040+i,'Fictional Division '||i,'doubles' from generate_series(1,3) i;
insert into public.players(id,name,email,license_type,points)
select 940100+i,'Fictional Seed Player '||i,'seed-player-'||i||'@example.invalid','none',999
from generate_series(1,12) i;
insert into public.annual_licenses(player_id,season_year)
select 940100+i,2035 from generate_series(1,12) i;
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status,status,pay_token)
select test_fixture.draw_object(1600+i),942041+(i-1)/2,test_fixture.draw_object(1711+(i-1)/2),'Fictional Division',
    'Fictional Seed Player '||(i*2-1),'seed-player-'||(i*2-1)||'@example.invalid',
    'Fictional Seed Player '||(i*2),'seed-player-'||(i*2)||'@example.invalid',
    'paid','registered',test_fixture.draw_object(1900+i)
from generate_series(1,6) i;

create function test_fixture.native_seed_case_order(event_number integer) returns jsonb language sql immutable as $$
    select jsonb_build_array(test_fixture.draw_object(1600+event_number*2-1),test_fixture.draw_object(1600+event_number*2))
$$;
create function test_fixture.native_seed_case_draft(event_number integer) returns jsonb language sql immutable as $$
    select jsonb_build_object('format','knockout','groups','[]'::jsonb,
        'entries',jsonb_build_array(
            jsonb_build_object('id',test_fixture.draw_object(1700+event_number*2-1),
                'source_registration_id',test_fixture.draw_object(1600+event_number*2-1)),
            jsonb_build_object('id',test_fixture.draw_object(1700+event_number*2),
                'source_registration_id',test_fixture.draw_object(1600+event_number*2))),
        'matches',jsonb_build_array(jsonb_build_object('id',test_fixture.draw_object(1750+event_number),
            'stage','knockout','round_code','r1','round_label','Final','round_number',1,'bracket_position',1,
            'entry_one_id',test_fixture.draw_object(1700+event_number*2-1),
            'entry_two_id',test_fixture.draw_object(1700+event_number*2))))
$$;

-- The immutable shape from Stage 09. The disposable role supplies fictional editions only.
create table private.native_sapa_main_ranking_editions (
    category text not null,
    revision integer not null,
    edition date not null,
    reference text not null,
    source_count integer not null,
    published_at timestamptz not null default clock_timestamp(),
    publisher_id uuid not null,
    payload_key text not null,
    review_key text not null,
    primary key (category,revision),
    unique(category,review_key)
);
create table private.native_sapa_main_ranking_rows (
    category text not null, revision integer not null, position integer not null,
    player_id bigint not null, reviewed_name text not null, ranking_rank integer not null,
    points numeric not null, ranking_change integer,
    primary key(category,revision,position), unique(category,revision,player_id),
    foreign key(category,revision) references private.native_sapa_main_ranking_editions(category,revision)
);
alter table private.native_sapa_main_ranking_editions enable row level security;
alter table private.native_sapa_main_ranking_rows enable row level security;
create view private.native_sapa_main_public_players as select p.id,btrim(p.name) name from public.players p
where p.approved is true and p.account_type='player';
revoke all on table private.native_sapa_main_ranking_editions,private.native_sapa_main_ranking_rows,
    private.native_sapa_main_public_players from public,anon,authenticated,service_role;

create temp table pre_seed_public_routines as
select p.oid, pg_get_functiondef(p.oid) definition,p.proacl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public';
create temp table pre_seed_historical_draw as select to_jsonb(d) draw,public.tm_result_fingerprint(d.division_id) digest
from public.draws d where d.event_id=940031;
\i :native_sapa_seed_migration

do $$ begin
    assert not exists(select from pre_seed_public_routines b
        join pg_proc p on p.oid=b.oid
        where b.definition is distinct from pg_get_functiondef(p.oid) or b.proacl is distinct from p.proacl);
    assert not has_function_privilege('anon','public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid)','EXECUTE');
    assert not has_function_privilege('service_role','public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid)','EXECUTE');
    assert not has_table_privilege('authenticated','private.native_sapa_main_ranking_rows','SELECT');
end $$;

create function test_fixture.fixture_edition(p_category text,p_revision integer,p_points numeric,p_expected_count integer default 2)
returns void language plpgsql security definer set search_path='' as $$
begin
    insert into private.native_sapa_main_ranking_editions
        (category,revision,edition,reference,source_count,publisher_id,payload_key,review_key)
    values(p_category,p_revision,date '2034-12-01'+p_revision,'Fictional verification',p_expected_count,
        test_fixture.actor(6),'fictional-source-'||p_revision,'fictional-review-'||p_revision);
    insert into private.native_sapa_main_ranking_rows(category,revision,position,player_id,reviewed_name,ranking_rank,points)
    values(p_category,p_revision,1,940101,'Fictional Player One',1,p_points),
          (p_category,p_revision,2,940102,'Fictional Player Two',2,2);
end $$;
select test_fixture.fixture_edition('men',1,101.12345);
select test_fixture.fixture_edition('women',1,42.00);

create function test_fixture.review_native(p_category text,p_expected integer,p_org integer default 101)
returns jsonb language sql as $$
    select public.tm_review_native_sapa_seeding(942041,test_fixture.draw_object(1711),
        'fourm:sapa-main:'||p_category,p_expected,case when p_org is not null then test_fixture.draw_object(p_org) end)
$$;
create function test_fixture.host_prepare(p_action text,p_details jsonb default '{}')
returns jsonb language sql as $$
    select public.tm_host_draw_preparation(test_fixture.draw_object(101),942041,p_action,p_details)
$$;

create function test_fixture.fixture_licence_revocation(revoke boolean)
returns void language sql security definer set search_path='' as $$
    update public.annual_licenses set revoked_at=case when revoke then clock_timestamp() end
    where player_id=940101 and season_year=2035
$$;
set local role authenticated;
select test_fixture.claims(2,2) as a \gset
select test_fixture.expect_state($$select test_fixture.review_native('men',1)$$,'42501');
select test_fixture.claims(1,9) as a \gset
select test_fixture.expect_state($$select test_fixture.review_native('men',1)$$,'42501');
select test_fixture.claims(1,1) as a \gset
select test_fixture.expect_state($$select test_fixture.review_native('men',1,null)$$,'42501');

do $$
declare
    division uuid:=test_fixture.draw_object(1711);
    first_team uuid:=test_fixture.draw_object(1601);
    second_team uuid:=test_fixture.draw_object(1602);
    settings jsonb:='{"format":"knockout","ranking_source":"fourm:sapa-main:men","seeded_team_count":1,"plate_mode":"none","sets_to_win":2}';
    reviewed jsonb;
    latest jsonb;
    snapshot jsonb;
    new_draw jsonb;
    result jsonb;
    fake jsonb;
begin
    perform test_fixture.host_prepare('confirm',jsonb_build_object('p_division',division,
        'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
    reviewed:=test_fixture.review_native('men',1);
    assert reviewed->>'editionRevision'='1' and reviewed->>'category'='men';
    assert exists(select from jsonb_array_elements(reviewed->'entries') team where team->>'registrationId'=first_team::text
        and (team->>'points')::numeric=103.12345 and team#>>'{players,0,status}'='ranked');
    assert exists(select from jsonb_array_elements(reviewed->'entries') team where team->>'registrationId'=second_team::text
        and (team->>'points')::numeric=0 and team#>>'{players,0,status}'='unranked');
    assert test_fixture.review_native('women',1)->'entries'->0->>'points'='44.00';
    perform test_fixture.fixture_edition('women',2,42.00,3);
    begin
        perform test_fixture.review_native('women',1);
        raise exception 'Expected incomplete edition rejection' using errcode='22023';
    exception when raise_exception then
        assert sqlerrm like '%edition is incomplete%';
    end;
    perform test_fixture.fixture_licence_revocation(true);
    begin
        perform test_fixture.review_native('men',1);
        raise exception 'Expected invalid licence evidence rejection' using errcode='22023';
    exception when serialization_failure then null;
    end;
    perform test_fixture.fixture_licence_revocation(false);
    perform test_fixture.fixture_edition('men',2,201.12345);
    begin
        perform public.tm_confirm_native_sapa_seeding(942041,division,settings,test_fixture.native_seed_case_order(1),1,
            reviewed->>'reviewToken',test_fixture.draw_object(101));
        raise exception 'Expected stale edition rejection' using errcode='22023';
    exception when serialization_failure then null;
    end;
    latest:=test_fixture.review_native('men',1);
    begin
        perform public.tm_confirm_native_sapa_seeding(942041,division,settings,jsonb_build_array(first_team,first_team),1,
            latest->>'reviewToken',test_fixture.draw_object(101));
        raise exception 'Expected duplicate seed rejection' using errcode='22000';
    exception when invalid_parameter_value then null;
    end;
    perform public.tm_confirm_native_sapa_seeding(942041,division,settings,test_fixture.native_seed_case_order(1),1,
        latest->>'reviewToken',test_fixture.draw_object(101));
    perform test_fixture.fixture_edition('men',3,301.50);

    snapshot:=test_fixture.host_prepare('snapshot');
    assert snapshot#>>'{confirmations,0,revision}'='3';
    assert snapshot#>>'{confirmations,0,review,native_seeding,editionRevision}'='2';
    assert (snapshot#>>'{confirmations,0,review,native_seeding,entries,0,points}')::numeric=203.12345;
    assert not snapshot#>'{confirmations,0,review,native_seeding}' ? 'reviewToken';
    fake:=jsonb_set(test_fixture.native_seed_case_draft(1),'{entries,0}',test_fixture.native_seed_case_draft(1)#>'{entries,0}'||'{"seeding_value":99999}');
    result:=test_fixture.host_prepare('save_draw',jsonb_build_object('p_division',division,'p_expected',3,
        'p_draw_token',null,'p_draw',fake));
    snapshot:=test_fixture.host_prepare('snapshot');
    new_draw:=snapshot->'draws'->0;
    assert new_draw->>'id'=result->>'drawId';
    assert new_draw#>>'{scoring_rules,native_seed_edition,editionRevision}'='2';
    assert not new_draw#>'{scoring_rules,native_seed_edition}' ? 'entries';
    assert exists(select from jsonb_array_elements(snapshot->'entries') e where e->>'source_registration_id'=first_team::text
        and e->>'seed_number'='1' and e->>'seeding_value' is null);
    assert exists(select from jsonb_array_elements(snapshot->'entries') e where e->>'source_registration_id'=second_team::text
        and e->>'seed_number' is null and (e->>'seeding_value')::numeric=0);
    perform test_fixture.host_prepare('publish_draw',jsonb_build_object('p_draw',new_draw->>'id',
        'p_expected',new_draw->>'updated_at','p_draw_token',new_draw->>'_review_token'));
    assert test_fixture.host_prepare('snapshot')#>>'{draws,0,status}'='published';
end $$;
reset role;
insert into public.players(id,name,email,license_type,points)
values (940999,'Fictional Account Duplicate','seed-player-5@example.invalid','none',999);
update public.players set approved=false where id=940107;
set local role authenticated;
select test_fixture.claims(2,2) as a \gset
do $$
declare
    division uuid:=test_fixture.draw_object(1712);
    reviewed jsonb;
begin
    perform public.tm_host_draw_preparation(test_fixture.draw_object(102),942042,'confirm',
        jsonb_build_object('p_division',division,'p_kind','players','p_expected',0,
            'p_payload',jsonb_build_object('exceptions',jsonb_build_object(test_fixture.draw_object(1603),
                'Fictional licence review',test_fixture.draw_object(1604),'Fictional licence review'))));
    reviewed:=public.tm_review_native_sapa_seeding(942042,division,'fourm:sapa-main:men',1,test_fixture.draw_object(102));
    assert reviewed#>>'{entries,0,players,0,status}'='ambiguous';
    assert jsonb_typeof(reviewed#>'{entries,0,players,0,playerId}')='null';
    assert reviewed#>>'{entries,1,players,0,status}'='unmatched';
    assert jsonb_typeof(reviewed#>'{entries,1,players,0,playerId}')='null';
end $$;

select test_fixture.claims(1,1) as a \gset
do $$
declare
    organisation uuid:=test_fixture.draw_object(101);
    division uuid:=test_fixture.draw_object(1713);
    formats jsonb:='{"format":"knockout","ranking_source":"active","seeded_team_count":1,"plate_mode":"none"}';
    data jsonb;
    draft jsonb;
begin
    perform public.tm_host_draw_preparation(organisation,942043,'confirm',jsonb_build_object(
        'p_division',division,'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
    perform public.tm_host_draw_preparation(organisation,942043,'confirm',jsonb_build_object(
        'p_division',division,'p_kind','format_and_seeds','p_expected',1,'p_payload',
        jsonb_build_object('configuration',formats,'seeds',test_fixture.native_seed_case_order(3))));
    perform public.tm_host_draw_preparation(organisation,942043,'save_draw',jsonb_build_object(
        'p_division',division,'p_expected',3,'p_draw_token',null,'p_draw',test_fixture.native_seed_case_draft(3)));
    data:=public.tm_host_draw_preparation(organisation,942043,'snapshot','{}');
    draft:=data->'draws'->0;
    assert draft#>>'{scoring_rules,ranking_source}'='active';
    assert not draft->'scoring_rules' ? 'native_seed_edition';
    assert not exists(select from jsonb_array_elements(data->'entries') e where e->>'seeding_value' is not null);
    perform public.tm_host_draw_preparation(organisation,942043,'publish_draw',jsonb_build_object(
        'p_draw',draft->>'id','p_expected',draft->>'updated_at','p_draw_token',draft->>'_review_token'));
end $$;
reset role;

do $$ begin
    assert (select draw=to_jsonb(d) and digest=public.tm_result_fingerprint(d.division_id)
        from pre_seed_historical_draw b cross join public.draws d where d.event_id=940031);
    assert (select count(*) from public.draws d join public.draw_entries e on e.draw_id=d.id
        where d.event_id=942041 and e.snapshot='{}')=2;
    assert (select count(*) from private.native_sapa_main_ranking_editions)=5;
end $$;
rollback to savepoint native_sapa_seeds;
release savepoint native_sapa_seeds;
select 'Frozen native seeds, current authority and historical preservation passed' as result;
