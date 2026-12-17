-- Included only by live-admin-order.sql in its disposable rollback transaction.
savepoint rotation_check;
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id)
select i,'Fictional rotation',current_date+1,current_date+1,'Test venue','local-rotation-'||i,true,test_fixture.draw_object(101)
from generate_series(941001,941002) i;
\if :{?quick_draw}
update public.calendar set is_quick_event=:quick_draw where id in (941001,941002);
\endif
insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes)
select i,current_date+1,'08:00','19:00',2,30,5 from generate_series(941001,941002) i;
insert into public.tournament_divisions(id,event_id,name,format,is_active)
select test_fixture.draw_object(i-940000),i,'Rotation','americano',true from generate_series(941001,941002) i;
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,status,payment_status)
select test_fixture.draw_object(10*(i-940000)+n),i,test_fixture.draw_object(i-940000),'Rotation','Test '||n,n||'@example.invalid',
  case when i=941002 then 'Partner '||n end,case when i=941002 then 'partner'||n||'@example.invalid' end,'registered','pending'
from generate_series(941001,941002) i cross join generate_series(1,4) n where i=941001 or n<=2;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$
declare
  org uuid:=test_fixture.draw_object(101);
  e bigint;
  v uuid;
  ids text[];
  state jsonb;
  payload jsonb;
  answer jsonb;
  draw jsonb;
  snap jsonb;
  fixture jsonb;
  review jsonb;
  result jsonb;
begin
  for e in 941001..941002 loop
    v:=test_fixture.draw_object(e-940000);
    select array_agg(test_fixture.draw_object(10*(e-940000)+n)::text order by n) into ids
      from generate_series(1,case when e=941001 then 4 else 2 end) n;
    perform public.tm_host_draw_preparation(org,e,'confirm',jsonb_build_object('p_kind','players','p_division',v,
      'p_expected',0,'p_payload',jsonb_build_object('exceptions',(select jsonb_object_agg(x,'Approved fictional entry') from unnest(ids) x))));
    perform public.tm_host_rotation_preparation(org,e,'confirm',jsonb_build_object('p_kind','format','p_division',v,
      'p_expected',1,'p_payload',jsonb_build_object('format',case when e=941001 then 'americano' else 'team_americano' end,
        'points',24,'courts',1,'rounds',1)));
    if e=941002 then ids:=array[ids[1],ids[1]||':partner',ids[2],ids[2]||':partner']; end if;
    state:=jsonb_build_object('variant',case when e=941001 then 'individual' else 'team' end,
      'players',(select jsonb_agg(jsonb_build_object('id',x,'name','client name','email','fake@example.invalid')) from unnest(ids) x),
      'points',24,'courts',1,'rounds',1,'fixtures',jsonb_build_array(jsonb_build_object(
        'id','r1-m1','round',1,'court',1,'wave',1,'one',ids[1:2],'two',ids[3:4])));
    payload:=jsonb_build_object('p_division',v,'p_expected',2,'p_draw',jsonb_build_object('format','americano','rotation',state));
    answer:=public.tm_host_rotation_preparation(org,e,'save_draw',payload);
    snap:=public.tm_host_draw_preparation(org,e,'snapshot');
    draw:=snap->'draws'->0;
    assert answer->>'drawId'=draw->>'id';
    assert draw#>>'{scoring_rules,americano,players,0,name}'='Test 1';
    assert not (draw#>'{scoring_rules,americano,players,0}' ? 'email');
    begin
      perform public.tm_host_rotation_preparation(org,e,'save_draw',payload);
      raise exception 'Stale replacement succeeded';
    exception when serialization_failure then null; end;
    fixture:=snap->'matches'->0;
    payload:=jsonb_build_object('p_draw',draw->>'id','p_expected',draw->>'updated_at','p_minutes',30,'p_rest',5,
        'p_match_versions',jsonb_build_object(fixture->>'id',fixture->>'updated_at'));
    review:=public.tm_host_rotation_schedule(org,e,'preview_rotation_schedule',payload);
    assert jsonb_array_length(review->'bookings')=1;
    perform public.tm_host_rotation_schedule(org,e,'apply_rotation_schedule',payload||jsonb_build_object('p_review',review->>'review'));
    snap:=public.tm_host_draw_preparation(org,e,'snapshot');
    draw:=snap->'draws'->0;
    assert snap#>>'{matches,0,scheduled_start}' is null;
    assert public.tm_host_rotation_schedule(org,e,'read_draft_rotation_schedule',
      payload||jsonb_build_object('p_expected',draw->>'updated_at'))->>'hasPlan'='true';
    if to_regprocedure('public.tm_draw_publication(bigint,uuid,uuid,text,boolean)') is null then
      perform public.tm_host_rotation_preparation(org,e,'publish_draw',jsonb_build_object(
        'p_draw',draw->>'id','p_expected',draw->>'updated_at','p_draw_token',draw->>'_review_token'));
    else
      if e=941002 then perform test_fixture.claims(6,6); end if;
      review:=public.tm_draw_publication(e,case when e=941001 then org end);
      assert review#>>'{draws,0,pairings,0,one}' like 'Test 1%';
      answer:=public.tm_draw_publication(e,case when e=941001 then org end,
        (draw->>'id')::uuid,review#>>'{draws,0,review}',false);
      assert answer#>>'{draws,0,status}'='published' and answer#>>'{draws,0,notify}'='false';
      perform test_fixture.check_published_rotation(e,(draw->>'id')::uuid);
      perform test_fixture.claims(1,1);
    end if;
    snap:=public.tm_host_draw_preparation(org,e,'snapshot');
    assert snap#>>'{matches,0,scheduled_start}' is not null;
    result:=public.tm_host_rotation_result(org,e,'record_rotation_score',jsonb_build_object('p_draw',draw->>'id',
      'p_expected',snap#>>'{draws,0,updated_at}','p_match',fixture->>'id','p_expected_match',snap#>>'{matches,0,updated_at}',
      'p_score','[14,10]'::jsonb));
    assert result->>'status'='in_progress';
    snap:=public.tm_host_draw_preparation(org,e,'snapshot');
    assert snap#>'{draws,0,scoring_rules,americano,fixtures,0,score}'='[14,10]'::jsonb;
    result:=public.tm_host_rotation_result(org,e,'complete_rotation',jsonb_build_object(
      'p_draw',draw->>'id','p_expected',snap#>>'{draws,0,updated_at}',
      'p_match_versions',jsonb_build_object(fixture->>'id',snap#>>'{matches,0,updated_at}')));
    assert result->>'status'='completed';
  end loop;
end $$;
reset role;
do $$ begin
  assert (select count(*)=2 from private.americano_saved_rosters r join public.draws d on d.id=r.draw_id
    where d.event_id in (941001,941002) and r.source_players->0->>'email'='1@example.invalid');
  assert not exists(select from private.host_rotation_draft_schedules);
end $$;
rollback to savepoint rotation_check;
\echo Individual and team organiser rotations passed from entrant review through scoring and completion.
