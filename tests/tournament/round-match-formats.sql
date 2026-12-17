-- Run after 20261217073636 inside live-admin-order.sql's rollback transaction.
\ir ../../supabase/migrations/20261217081543_configurable_round_match_formats.sql
create temporary table round_formats_installed as
select oid,ctid as row_version from pg_proc where oid in (select oid from invitational_installed);
\ir ../../supabase/migrations/20261217081543_configurable_round_match_formats.sql
do $$ begin
    assert (select count(*)=6 from round_formats_installed i join pg_proc p on p.oid=i.oid
        where p.ctid=i.row_version), 'Repeated installation must not redefine functions';
end $$;

savepoint round_formats;
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id)
values (941102,'Open fixture',current_date,current_date,'Local','test-round-formats',true,test_fixture.draw_object(101));
insert into public.tournament_divisions(id,event_id,name,format)
values(test_fixture.draw_object(1102),941102,'Open','doubles');
insert into public.tournament_access(event_id,user_id,capabilities) values(941102,test_fixture.actor(4),array['results']);

do $$
declare
    config jsonb:='{"format":"group_knockout","groups":4,"advancers":2,"sets_to_win":1,"match_tiebreak":false,
        "match_format":{"group":"first_to_4","r3":"best_of_3","r2":"first_to_3","r1":"one_set","placement":"first_to_4"}}';
    invalid jsonb;
    division uuid:=test_fixture.draw_object(1102);
    org uuid:=test_fixture.draw_object(101);
    draw uuid:=gen_random_uuid();
    grp uuid:=gen_random_uuid();
    one_id uuid:=gen_random_uuid();
    two_id uuid:=gen_random_uuid();
    fixture uuid;
    draw_version timestamptz;
    version timestamptz;
    stage_code text;
    score jsonb;
begin
    perform test_fixture.claims(6,6);
    foreach invalid in array array[
        '{"match_format":null}'::jsonb, '{"match_format":"unknown"}', '{"match_format":[]}',
        '{"match_format":{"group":"first_to_3"}}', '{"match_tiebreak":true}', '{"sets_to_win":2}',
        '{"format":"americano"}', '{"format":"knockout"}', '{"format":"group_only"}',
        jsonb_set(config,'{match_format,r1}','"first_to_8"'),
        jsonb_set(config,'{match_format,r4}','null'),
        jsonb_set(config,'{match_format,secret}','"one_set"')
    ] loop
        begin
            perform public.tm_confirm(941102,division,'format',config||invalid,0);
            raise exception 'Accepted invalid formats %',invalid;
        exception when invalid_parameter_value then null; end;
    end loop;
    perform public.tm_confirm(941102,division,'format',
        config||'{"format":"group_only","match_format":{"group":"first_to_4"}}',0);
    perform public.tm_confirm(941102,division,'format',
        config||'{"format":"knockout","match_format":{"r4":"one_set","r3":"first_to_4","r2":"first_to_3","r1":"best_of_3"}}',1);
    perform public.tm_confirm(941102,division,'format',config,2);
    perform test_fixture.claims(1,1);
    perform public.tm_host_draw_preparation(org,941102,'confirm',jsonb_build_object(
        'p_division',division,'p_kind','format','p_expected',3,'p_payload',config));
    assert public.tm_host_draw_preparation(org,941102,'snapshot')#>'{confirmations,0,configuration,match_format}'=config->'match_format';

    insert into public.draws(id,event_id,division_id,format,status,scoring_rules)
        select draw,941102,division,'group_knockout','published',configuration
        from public.tournament_confirmations where division_id=division returning updated_at into draw_version;
    insert into public.draw_groups(id,draw_id,name) values(grp,draw,'A');
    insert into public.draw_entries(id,draw_id,group_id,team_name,player_one_name,player_two_name)
        values(one_id,draw,grp,'One','A','B'),(two_id,draw,grp,'Two','C','D');
    perform test_fixture.claims(4,4);
    assert public.tm_snapshot(941102)#>'{draws,0,scoring_rules,match_format}'=config->'match_format';
    assert not (public.tm_snapshot(941102)#>'{draws,0,scoring_rules}' ? 'advancers');
    update public.draws set scoring_rules=jsonb_set(config,'{match_format,secret}','"one_set"') where id=draw;
    assert not (public.tm_snapshot(941102)#>'{draws,0,scoring_rules}' ? 'match_format');
    update public.draws set scoring_rules=config where id=draw returning updated_at into draw_version;

    foreach stage_code in array array['group_r1','r3','r2','3_4','r1'] loop
        insert into public.draw_matches(draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,status,entry_one_id,entry_two_id)
        values(draw,case when stage_code='group_r1' then grp end,
            case stage_code when 'group_r1' then 'group' when '3_4' then 'placement' else 'knockout' end,stage_code,stage_code,
            case stage_code when 'r1' then 3 when '3_4' then 3 when 'r2' then 2 else 1 end,
            case when stage_code='3_4' then 2 else 1 end,'in_progress',one_id,two_id)
        returning id,updated_at into fixture,version;
        score:=jsonb_build_object('kind','played','winner',two_id,'sets',
            case stage_code when 'r3' then '[{"games":[3,6]},{"games":[6,4]},{"games":[5,7]}]'::jsonb
                when 'r2' then '[{"games":[2,3]}]'::jsonb when 'r1' then '[{"games":[4,6]}]'::jsonb
                else '[{"games":[3,4]}]'::jsonb end);
        if stage_code='r3' then
            begin
                perform public.tm_record_reviewed_result(941102,draw,fixture,draw_version,version,
                    jsonb_set(score,'{sets}','[{"games":[3,6]}]'));
                raise exception 'Accepted a single set for best of three';
            exception when raise_exception then
                if sqlerrm<>'The winner must win 2 sets' then raise; end if;
            end;
            perform public.tm_record_live_score(941102,draw,fixture,draw_version,version,
                '{"kind":"live","sets":[{"games":[3,6]},{"games":[2,2]}]}');
            select updated_at into version from public.draw_matches where id=fixture;
            perform public.tm_record_reviewed_result(941102,draw,fixture,draw_version,version,score);
        elsif stage_code='r2' then
            perform public.tm_record_result(941102,fixture,version,jsonb_set(score,'{sets}','[[2,3]]'));
        elsif stage_code='3_4' then
            perform public.native_record_draw_result(fixture,version,score);
        else
            perform public.tm_record_reviewed_result(941102,draw,fixture,draw_version,version,score);
        end if;
        assert (select winner_entry_id=two_id and status='completed' and
            result_summary=case when stage_code='r3' then '{1,2}'::smallint[] else '{0,1}'::smallint[] end
            from public.draw_matches where id=fixture);
    end loop;
    assert (select won=1 and sets_for=1 and games_for=4 and games_against=3
        from public.draw_standings where group_id=grp and entry_id=two_id);
end $$;
rollback to round_formats;
\echo Custom round formats passed.
