-- The composed fixture already installed the active-session guard. Load the
-- production Players-tab authorizer and exercise the exact authenticated RPC.
\set player_admin_guard `sed -n '/^create or replace function private.admin_module(/,/^\$\$;/p' mobile/supabase/migrations/20261110102648_permission_boundaries_for_legacy_admin_and_worker_access.sql`
select :'player_admin_guard'
\gexec
\ir ../../supabase/migrations/20261219131339_admin_latest_player_sapa_awards.sql

do $$ begin
    assert not has_function_privilege('anon','public.admin_latest_player_sapa_awards(bigint[])','execute');
    assert not has_function_privilege('service_role','public.admin_latest_player_sapa_awards(bigint[])','execute');
end $$;

-- Restore the official standings with no current draw so player 960001 has
-- both a newer Quick Event and an older signed tournament in profile history.
delete from public.draws where event_id=960115 and status='draft';
insert into public.admin_sidebar_permissions(email,role,allowed_tabs)
values ('operator-2@example.invalid','admin',array['players']);
select test_fixture.claims(1,1) as claims \gset
set local role authenticated;
select test_fixture.expect_state('select public.admin_latest_player_sapa_awards(array[960001]::bigint[])','42501');
select test_fixture.claims(2,9) as claims \gset
select test_fixture.expect_state('select public.admin_latest_player_sapa_awards(array[960001]::bigint[])','42501');

select test_fixture.claims(2,2) as claims \gset
do $$
declare result jsonb;
begin
    result:=public.admin_latest_player_sapa_awards(array[960003,960001,960009,960004,999999999]::bigint[]);
    assert jsonb_array_length(result)=3,result::text;
    assert result#>>'{0,playerId}'='960003' and result#>>'{0,eventId}'='960114',result::text;
    assert result#>>'{1,playerId}'='960001' and result#>>'{1,eventId}'='960115',result::text;
    assert result#>>'{2,playerId}'='960004' and result#>>'{2,eventId}'='960101',result::text;
    assert (result->0)-'playerId'=(public.sapa_profile_event_points(960003)->0);
    assert (result->1)-'playerId'=(public.sapa_profile_event_points(960001)->0);
    assert public.admin_latest_player_sapa_awards('{}'::bigint[])='[]'::jsonb;
    perform test_fixture.expect_state('select public.admin_latest_player_sapa_awards(array[1,1]::bigint[])','22023');
    perform test_fixture.expect_state('select public.admin_latest_player_sapa_awards(array[null]::bigint[])','22023');
    perform test_fixture.expect_state('select public.admin_latest_player_sapa_awards(array[0]::bigint[])','22023');
    perform test_fixture.expect_state('select public.admin_latest_player_sapa_awards(array(select g::bigint from generate_series(1,51) g))','22023');
end $$;

select test_fixture.claims(6,6) as claims \gset
do $$ begin
    assert public.admin_latest_player_sapa_awards(array[960001]::bigint[])
        @> '[{"playerId":"960001","eventId":"960115","points":200}]';
end $$;
reset role;
\echo Admin Players latest award access, scope, and publication passed.
