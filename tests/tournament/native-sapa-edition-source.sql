-- Optional trailing include for tests/tournament/reviewed-native-ranking-awards.sql.
-- Supply native_sapa_edition_migration and native_sapa_finish_migration as absolute paths.
\set ON_ERROR_STOP on
\if :{?native_sapa_edition_migration}
\else
    do $$ begin raise exception 'Supply -v native_sapa_edition_migration=/absolute/path/to/edition_source.sql'; end $$;
\endif
\if :{?native_sapa_finish_migration}
\else
    do $$ begin raise exception 'Supply -v native_sapa_finish_migration=/absolute/path/to/reviewed_tournament_finish.sql'; end $$;
\endif
-- Companion to the #72 reviewed native award fixture. It relies on the real
-- award functions in that harness, never on manually fabricated receipts.
do $$ begin
    if current_database()<>'fourm_native_ranking_award_confirmation_test' or inet_server_addr() is not null
        or to_regprocedure('pg_temp.award_review(integer,jsonb)') is null
        or to_regclass('private.native_sapa_main_ranking_editions') is not null then
        raise exception 'Use the isolated native award fixture over a Unix socket';
    end if;
end $$;
begin;
set local plpgsql.check_asserts=on;
set local timezone='Africa/Johannesburg';
alter table public.calendar add column if not exists is_quick_event boolean default false;
alter table public.calendar add column if not exists is_weekly boolean default false;
alter table public.calendar add column if not exists is_league boolean default false;
alter table public.tournament_divisions add column if not exists format text;
alter table public.tournament_divisions add column if not exists gender text;
create table auth.sessions (id uuid primary key,user_id uuid not null references auth.users(id));
insert into auth.sessions(id,user_id)
select replace(u.id::text,'00000000-','00120000-')::uuid,u.id from auth.users u
union all select '00120000-0000-4000-8000-000000000009',u.id
from auth.users u where u.email='platform@fixture.invalid';
create table public.admin_sidebar_permissions(email text,role text);
insert into public.admin_sidebar_permissions values ('platform@fixture.invalid','super_admin'),
    ('other-platform@fixture.invalid','super_admin');
create or replace function auth.jwt() returns jsonb language sql stable as $$
    select jsonb_build_object('email',email,'sub',id::text,'role','authenticated','session_id',
        coalesce(nullif(current_setting('fixture.sapa_session',true),''),
            replace(u.id::text,'00000000-','00120000-'))) from auth.users u where u.id=auth.uid()
$$;

-- This excerpt is the already reviewed finish marker and reader from #70.
-- An edition can use it for a completed tournament on its last day.
\lo_import :native_sapa_finish_migration
\set native_sapa_finish_fixture_oid :LASTOID
create temp table native_sapa_finish_fixture as
select convert_from(lo_get(:native_sapa_finish_fixture_oid::oid),'UTF8') source;
\lo_unlink :native_sapa_finish_fixture_oid
\unset native_sapa_finish_fixture_oid
do $$
declare
    migration text:=(select source from native_sapa_finish_fixture);
    start_at integer:=strpos(migration,'create table private.tournament_finishes');
    stop_at integer:=strpos(migration,'create function private.tm_finish_public_tournament');
begin
    if start_at=0 or stop_at<=start_at or
        strpos(substr(migration,start_at,stop_at-start_at),'create function private.tm_tournament_finished_at')=0 then
        raise exception 'Expected the exact reviewed finish marker table and readback';
    end if;
    execute substr(migration,start_at,stop_at-start_at);
end $$;
drop table native_sapa_finish_fixture;

-- More than eight completed awards per player, all through the existing
-- planner and confirmation. The varying dates expose the cutoff tie-break.
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status)
select pg_temp.award_event(n),'Fictional Source Tournament '||n,current_date-(n-18),current_date-(n-19),true,'active'
from generate_series(21,29) n;
update public.calendar set end_date=current_date where id=pg_temp.award_event(21);
insert into private.tournament_finishes(event_id,actor_id,session_id,review_token)
values(pg_temp.award_event(21),'00000000-0000-4000-8000-000000000001',
    '00120000-0000-4000-8000-000000000001',repeat('a',64));
insert into public.tournament_divisions(id,event_id,name,ranking_tier_id,ranking_category,format,gender)
select pg_temp.award_id(n,1),pg_temp.award_event(n),'Mens Open',
    (select id from public.ranking_tiers where code='gold'),1,'doubles','men'
from generate_series(21,29) n;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,published_at,completed_at)
select pg_temp.award_id(n,2),pg_temp.award_event(n),pg_temp.award_id(n,1),'main','knockout','completed',
    now()-make_interval(days=>n-18),now()-make_interval(days=>n-19)
from generate_series(21,29) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name)
select pg_temp.award_id(n,i),pg_temp.award_id(n,2),
    case when i=4 then 'Final winner' else 'Final runner-up' end,
    case when i=4 then 9223372036854775807 else 102 end,case when i=4 then 101 else 103 end,
    case when i=4 then 'Exact player one' else 'Exact player three' end,
    case when i=4 then 'Exact player two' else 'Exact player four' end
from generate_series(21,29) n cross join generate_series(4,5) i;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
    entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type)
select pg_temp.award_id(n,6),pg_temp.award_id(n,2),'knockout','final','Final',1,1,
    pg_temp.award_id(n,4),pg_temp.award_id(n,5),pg_temp.award_id(n,4),pg_temp.award_id(n,5),'completed','played'
from generate_series(21,29) n;
update public.tournament_divisions set gender='men',format='doubles' where id=pg_temp.award_id(1,1);
set local role authenticated;
select pg_temp.award_actor(1);
do $$ declare n integer; receipt jsonb; begin
    for n in 21..29 loop
        receipt:=pg_temp.award_confirm(n,pg_temp.award_review(n)->>'reviewToken');
        assert receipt->'awardCount'='4'::jsonb;
    end loop;
end $$;
reset role;

create temp table prior_public_ranking_state as select
    (select jsonb_agg(to_jsonb(p) order by p.id) from public.players p) players,
    (select jsonb_agg(to_jsonb(r) order by r.id) from public.player_ranking_points r) awards,
    (select jsonb_agg(to_jsonb(e) order by e.id) from public.calendar e) events,
    public.get_event_points_sheet(pg_temp.award_event(21)) same_day_points,
    public.get_event_points_sheet(pg_temp.award_event(22)) public_points;
create temp table prior_pub_routines as
select p.oid,pg_get_functiondef(p.oid) definition,p.proacl
from pg_proc p where p.pronamespace='public'::regnamespace;

\i :native_sapa_edition_migration
do $$ begin
    assert not exists(select from private.native_sapa_main_ranking_editions);
    assert not exists(select from private.native_sapa_main_ranking_rows);
    assert not exists(select from private.native_ranking_breakdown_publications);
    assert not exists(select from prior_pub_routines b join pg_proc p on p.oid=b.oid
        where (b.definition,b.proacl) is distinct from (pg_get_functiondef(p.oid),p.proacl));
    assert to_regprocedure('public.get_public_native_sapa_main_ranking_edition(text,integer)') is null;
    assert not has_table_privilege('authenticated','private.native_sapa_main_ranking_rows','select');
    assert not has_function_privilege('anon','public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer)','execute');
    assert not has_function_privilege('service_role','public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)','execute');
end $$;

create function pg_temp.sapa_selected() returns uuid[] language sql as $$
    select array_agg(pg_temp.award_id(n,1) order by n) from generate_series(21,29) n
$$;
create function pg_temp.sapa_review(p_divisions uuid[] default pg_temp.sapa_selected()) returns jsonb language sql as $$
    select public.review_admin_native_sapa_ranking_edition('men',current_date,p_divisions,'Fictional approved SAPA policy',8)
$$;
set local role authenticated;
select pg_temp.award_actor(3);
select pg_temp.expect_error('select public.get_admin_native_sapa_main_status()','42501');
select pg_temp.expect_error('select pg_temp.sapa_review()','42501');
select pg_temp.award_actor(1,'expired');
select pg_temp.expect_error('select pg_temp.sapa_review()','42501');
select pg_temp.award_actor(1);

select pg_temp.expect_error($$select pg_temp.sapa_review(array[pg_temp.award_id(1,1)])$$,'22023');
select pg_temp.sapa_review()->>'reviewToken' verified_token \gset
select pg_temp.sapa_review()->>'reviewToken' stale_token \gset
select set_config('fixture.verified_ed_token',:'verified_token',true);
select set_config('fixture.stale_ed_token',:'stale_token',true);

do $$ declare status jsonb; selected jsonb; review jsonb; begin
    status:=public.get_admin_native_sapa_main_status();
    assert status='{"men":null,"women":null}'::jsonb;
    selected:=public.list_admin_native_sapa_award_divisions('men',current_date,current_date-30,current_date,25,0,'Fictional Source Tournament');
    assert jsonb_array_length(selected->'divisions')=9 and selected->'hasMore'='false'::jsonb;
    review:=pg_temp.sapa_review();
    assert review->>'baseRevision'='0' and review->>'nextRevision'='1';
    assert review#>>'{baseline,source}'='unavailable';
    assert review->'removedPlayerCount'='null'::jsonb and review->'addedPlayerCount'='null'::jsonb;
    assert review->>'standingCount'='4' and review->>'resultCount'='36';
    assert jsonb_array_length(review->'tieBreaks')=4;
    assert review->'standings' @> '[{"playerId":"9223372036854775807","rank":1}]';
end $$;

select pg_temp.expect_error($$select public.confirm_admin_native_sapa_ranking_edition('men',current_date,
    current_setting('fixture.verified_ed_token')::uuid,false)$$,'22023');
select set_config('fixture.sapa_session','00120000-0000-4000-8000-000000000009',true);
select pg_temp.expect_error($$select public.confirm_admin_native_sapa_ranking_edition('men',current_date,
    current_setting('fixture.verified_ed_token')::uuid,true)$$,'40001');
select set_config('fixture.sapa_session','',true);
select pg_temp.award_actor(2);
select pg_temp.expect_error($$select public.confirm_admin_native_sapa_ranking_edition('men',current_date,
    current_setting('fixture.verified_ed_token')::uuid,true)$$,'40001');
select pg_temp.award_actor(1);
reset role;

-- A changed source cannot pass a still-valid review when the points are edited.
savepoint stale_edition_input;
update public.player_ranking_points set points=points+1 where event_id=pg_temp.award_event(21) and player_id=101;
set local role authenticated;
select pg_temp.expect_error($$select public.confirm_admin_native_sapa_ranking_edition('men',current_date,
    current_setting('fixture.verified_ed_token')::uuid,true)$$,'40001');
reset role;
rollback to savepoint stale_edition_input;
release savepoint stale_edition_input;

-- The fixture models the established built-in authority through its check.
-- Confirmation still pins a live session when that authority has no grant row.
delete from public.admin_sidebar_permissions where email='platform@fixture.invalid';
set local role authenticated;
do $$ declare first jsonb; retry jsonb; token uuid:=current_setting('fixture.verified_ed_token')::uuid; begin
    first:=public.confirm_admin_native_sapa_ranking_edition('men',current_date,token,true);
    retry:=public.confirm_admin_native_sapa_ranking_edition('men',current_date,token,true);
    assert first=retry;
    assert first @> '{"category":"men","editionRevision":1,"breakdownRevision":1,"divisionCount":9,"standingCount":4,"resultCount":36}';
    assert public.get_admin_native_sapa_main_status()#>>'{men,revision}'='1';
end $$;
select pg_temp.expect_error($$select public.confirm_admin_native_sapa_ranking_edition('men',current_date,
    current_setting('fixture.stale_ed_token')::uuid,true)$$,'40001');
reset role;

do $$ begin
    assert (select count(*) from private.native_sapa_main_ranking_editions)=1;
    assert (select count(*) from private.native_sapa_main_ranking_rows)=4;
    assert (select count(*) from private.native_ranking_breakdown_rows where counted)=32;
    assert (select count(*) from private.native_ranking_breakdown_rows
        where not counted and event_id=pg_temp.award_event(29))=4;
    assert not exists(
        select from private.native_sapa_main_ranking_rows e left join (
            select r.player_id,sum(r.points) filter(where r.counted) points
            from private.native_ranking_breakdown_rows r group by r.player_id
        ) totals on totals.player_id=e.player_id where e.points is distinct from totals.points
    );
    assert (select source_evidence#>>'{priorEdition,source}' from private.native_sapa_award_edition_reviews
        where receipt is not null)='unavailable';
    assert (select players=(select jsonb_agg(to_jsonb(p) order by p.id) from public.players p)
        and awards=(select jsonb_agg(to_jsonb(r) order by r.id) from public.player_ranking_points r)
        and events=(select jsonb_agg(to_jsonb(e) order by e.id) from public.calendar e)
        and same_day_points is not distinct from public.get_event_points_sheet(pg_temp.award_event(21))
        and public_points is not distinct from public.get_event_points_sheet(pg_temp.award_event(22))
      from prior_public_ranking_state);
end $$;
\if :{?native_sapa_public_fixture}
\i :native_sapa_public_fixture
\endif
\if :{?native_circuit_rankings_fixture}
\i :native_circuit_rankings_fixture
\endif

rollback;
select 'Native award edition review, Best 8 ranking, publication and public-stat preservation passed' result;
