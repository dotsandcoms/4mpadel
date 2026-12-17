-- Run only inside the rollback transaction in live-admin-order.sql.
\ir ../../supabase/migrations/20261217073636_invitational_match_format.sql
-- A second manual run must leave all six installed functions untouched.
create temporary table invitational_installed as
select oid,ctid as row_version,prosrc from pg_proc
where proname in ('tm_confirm','tm_fixed_draw_confirm','tm_snapshot','tm_record_result',
                  'tm_score_store_fixed_pair','native_record_draw_result') and prosrc like '%invitational%';
\ir ../../supabase/migrations/20261217073636_invitational_match_format.sql
do $$ begin
  assert (select count(*)=6 from invitational_installed i join pg_proc p on p.oid=i.oid
          where p.ctid=i.row_version and p.prosrc=i.prosrc), 'Re-running changed an installed function';
end $$;
-- Install the extension and verify that previously saved presets still work.
\ir round-match-formats.sql
savepoint invitational;
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id)
values (941101,'Invitational fixture',current_date,current_date,'Local','test-invitational',true,test_fixture.draw_object(101));
insert into public.tournament_divisions(id,event_id,name,format)
values(test_fixture.draw_object(1101),941101,'Open','doubles');
insert into public.tournament_access(event_id,user_id,capabilities) values(941101,test_fixture.actor(4),array['results']);

do $$
declare
  config jsonb:='{"format":"group_knockout","groups":4,"advancers":2,"match_format":"invitational","sets_to_win":1,"match_tiebreak":false}';
  division uuid:=test_fixture.draw_object(1101);
  org uuid:=test_fixture.draw_object(101);
  draw uuid:=gen_random_uuid();
  grp uuid:=gen_random_uuid();
  one_id uuid:=gen_random_uuid();
  two_id uuid:=gen_random_uuid();
  fixture uuid;
  draw_version timestamptz;
  version timestamptz;
  score jsonb;
  bad_score jsonb;
  stage_code text;
begin
  perform test_fixture.claims(6,6);
  begin
    perform public.tm_confirm(941101,division,'format',config||'{"sets_to_win":2}',0);
    raise exception 'Accepted an incompatible set target';
  exception when invalid_parameter_value then null; end;
  perform public.tm_confirm(941101,division,'format',config,0);
  assert (select configuration=config from public.tournament_confirmations where division_id=division);
  perform test_fixture.claims(1,1);
  perform public.tm_host_draw_preparation(org,941101,'confirm',jsonb_build_object(
    'p_division',division,'p_kind','format','p_expected',1,'p_payload',config));
  assert public.tm_host_draw_preparation(org,941101,'snapshot')#>>'{confirmations,0,configuration,match_format}'='invitational';

  insert into public.draws(id,event_id,division_id,format,status,scoring_rules)
    select draw,941101,division,'group_knockout','published',configuration
    from public.tournament_confirmations where division_id=division returning updated_at into draw_version;
  insert into public.draw_groups(id,draw_id,name) values(grp,draw,'A');
  insert into public.draw_entries(id,draw_id,group_id,team_name,player_one_name,player_two_name)
    values(one_id,draw,grp,'One','A','B'),(two_id,draw,grp,'Two','C','D');
  perform test_fixture.claims(4,4);
  assert public.tm_snapshot(941101)#>>'{draws,0,scoring_rules,match_format}'='invitational';
  assert not (public.tm_snapshot(941101)#>'{draws,0,scoring_rules}' ? 'advancers');

  foreach stage_code in array array['group_r1','r3','r2','r1'] loop
    insert into public.draw_matches(draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,status,entry_one_id,entry_two_id)
    values(draw,case when stage_code='group_r1' then grp end,
      case when stage_code='group_r1' then 'group' else 'knockout' end,stage_code,stage_code,
      case stage_code when 'r1' then 3 when 'r2' then 2 else 1 end,1,'in_progress',one_id,two_id)
    returning id,updated_at into fixture,version;
    if stage_code='group_r1' then
      perform public.tm_record_live_score(941101,draw,fixture,draw_version,version,'{"kind":"live","sets":[{"games":[2,2]}]}');
      select updated_at into version from public.draw_matches where id=fixture;
      assert (select result_summary='{0,0}' and winner_entry_id is null from public.draw_matches where id=fixture);
    end if;
    score:=jsonb_build_object('kind','played','winner',two_id,'sets',jsonb_build_array(jsonb_build_object('games',
      case stage_code when 'group_r1' then '[2,3]'::jsonb when 'r3' then '[3,4]'::jsonb
        when 'r2' then '[4,6]'::jsonb else '[6,7]'::jsonb end)));
    bad_score:=jsonb_set(score,'{sets,0,games}',case stage_code when 'group_r1' then '[3,4]'::jsonb
      when 'r3' then '[4,6]'::jsonb else '[3,4]'::jsonb end);
    begin
      perform public.tm_record_reviewed_result(941101,draw,fixture,draw_version,version,bad_score);
      raise exception 'Accepted an invalid result in %',stage_code;
    exception when raise_exception then
      if sqlerrm<>'Enter a valid set score' then raise; end if;
    end;
    if stage_code='r3' then
      perform public.native_record_draw_result(fixture,version,score);
    elsif stage_code='r2' then
      perform public.tm_record_result(941101,fixture,version,jsonb_set(score,'{sets}','[[4,6]]'));
    else
      perform public.tm_record_reviewed_result(941101,draw,fixture,draw_version,version,score);
    end if;
    assert (select winner_entry_id=two_id and result_summary='{0,1}' and status='completed' from public.draw_matches where id=fixture);
  end loop;
  assert (select won=1 and sets_for=1 and games_for=3 and games_against=2
          from public.draw_standings where group_id=grp and entry_id=two_id);
end $$;
rollback to invitational;
\echo Invitational preparation, scoring and standings passed.
