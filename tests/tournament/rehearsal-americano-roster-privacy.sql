-- Included at the end of the disposable Nationals public readback transaction.
savepoint americano_roster_privacy;

-- Load only the unchanged, reviewed legacy writer into the fixture schema.
\set legacy_rotation_writer `sed -n '/^CREATE OR REPLACE FUNCTION public.save_americano_draw(/,/^GRANT EXECUTE ON FUNCTION public.save_americano_draw/p' supabase/migrations/20261012083248_event_manager_draw_workflow_dependencies.sql`
:legacy_rotation_writer
grant select on public.event_registrations,public.draw_player_reviews to authenticated;

insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,is_visible,event_status,organisation_id)
values (9985,'Fictional roster privacy rotation',current_date,current_date+2,'Fictional privacy courts',
  'synthetic-roster-privacy',true,true,'active',pg_temp.actor_id(101));
insert into public.tournament_divisions(id,event_id,name,sort_order,is_active,entry_fee,format)
values (pg_temp.actor_id(931),9985,'Fictional published rotation',1,true,0,'americano'),
  (pg_temp.actor_id(932),9985,'Fictional draft rotation',2,true,0,'americano');

insert into public.players(id,name,email,paid_registration,license_type)
values (990001,'Privacy Player One','legacy-rotation-one@example.test',true,'full'),
  (990003,'Privacy Player Three','legacy-rotation-three@example.test',true,'full'),
  (990005,'Privacy Wrong Contact','legacy-rotation-unmatched@example.test',true,'full');
insert into public.event_registrations(id,event_id,division_id,full_name,email,payment_status,status,is_test)
select pg_temp.actor_id(reg.registration_number+number_offset),9985,pg_temp.actor_id(division_number),
  reg.display_name,reg.address,'paid','registered',true
from (values (931,0),(932,4)) v(division_number,number_offset)
cross join (values
  (951,'Privacy Player One',' LEGACY-ROTATION-ONE@example.test '),
  (952,'Privacy Player Two','legacy-rotation-two@example.test'),
  (953,'Privacy Player Three','legacy-rotation-three@example.test'),
  (954,'Privacy Player Four','legacy-rotation-four@example.test')
) reg(registration_number,display_name,address);

create function pg_temp.roster_privacy_state(p_division uuid,p_published boolean) returns jsonb
language sql stable as $$
  with members as (
    select array_agg(r.id::text order by r.id) ids,
      jsonb_agg(jsonb_build_object('id',r.id,'name',r.full_name,'email',lower(btrim(r.email)),
        'privateFixtureEvidence',jsonb_build_object('contact','fictional private contact')) order by r.id) players
    from public.event_registrations r where r.event_id=9985 and r.division_id=p_division
  )
  select jsonb_build_object('players',players,'points',24,'rounds',case when p_published then 2 else 1 end,'courts',1,
    'fixtures',jsonb_build_array(jsonb_build_object('id','r1-m1','round',1,'court',1,'wave',1,
      'one',ids[1:2],'two',ids[3:4],'score',null,
      'scheduled_start',case when p_published then date_trunc('day',now())+interval '1 day 9 hours' end,
      'scheduled_end',case when p_published then date_trunc('day',now())+interval '1 day 9 hours 30 minutes' end,
      'court_name',case when p_published then 'Court 1' end))
    || case when p_published then jsonb_build_array(jsonb_build_object('id','r2-m1','round',2,'court',1,'wave',1,
      'one',array[ids[1],ids[3]],'two',array[ids[2],ids[4]],'score','[12,12]'::jsonb,
      'scheduled_start',date_trunc('day',now())+interval '8 hours',
      'scheduled_end',date_trunc('day',now())+interval '8 hours 30 minutes','court_name','Court 1')) else '[]'::jsonb end)
  from members
$$;

insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules,published_at)
values (pg_temp.actor_id(941),9985,pg_temp.actor_id(931),'main','americano','published',
  jsonb_build_object('americano',pg_temp.roster_privacy_state(pg_temp.actor_id(931),true)),now());
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,americano_fixture_key,
  status,court_name,scheduled_start,scheduled_end,result_type)
select pg_temp.actor_id(960+ord::integer),d.id,'group','R'||(f->>'round'),'Round '||(f->>'round'),(f->>'round')::integer,1,
  f->>'id',case when ord=1 then 'scheduled' else 'completed' end,f->>'court_name',
  (f->>'scheduled_start')::timestamptz,(f->>'scheduled_end')::timestamptz,case when ord=2 then 'played' end
from public.draws d cross join lateral jsonb_array_elements(d.scoring_rules#>'{americano,fixtures}')
  with ordinality fixture(f,ord) where d.id=pg_temp.actor_id(941);

create temporary table roster_privacy_evidence as
select d.scoring_rules,public.tm_source_fingerprint(9985) source_hash,
  public.tm_result_fingerprint(d.division_id) result_hash,private.tm_host_draw_token(d.id) host_token
from public.draws d where d.id=pg_temp.actor_id(941);
create temporary table roster_privacy_public_before(player_id bigint primary key,receipt jsonb not null);
grant insert,select on roster_privacy_public_before to anon;

set local role anon;
set local request.jwt.claims='{}';
insert into roster_privacy_public_before
select id,public.get_public_player_upcoming_fixtures(id) from (values (990001),(990003),(990005)) player(id);
do $$ begin
  assert (select receipt#>'{fixtures,0}' @> '{"eventId":"9985","court":"Court 1","playerTeam":1,
    "teamOne":["Privacy Player One","Privacy Player Two"],"teamTwo":["Privacy Player Three","Privacy Player Four"]}'
    from roster_privacy_public_before where player_id=990001), 'Legacy email identity did not resolve the exact published rotation';
  assert (select receipt#>>'{fixtures,0,playerTeam}'='2' from roster_privacy_public_before where player_id=990003);
  assert (select receipt->'fixtures'='[]'::jsonb from roster_privacy_public_before where player_id=990005);
  assert (select receipt#>>'{fixtures,0,id}'=pg_temp.actor_id(961)::text from roster_privacy_public_before where player_id=990001);
  perform pg_temp.assert_public_awards();
end $$;
reset role;

savepoint roster_privacy_without_attestation;
set local fourm.rehearsal_target='';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/11-americano-roster-privacy.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to roster_privacy_without_attestation;
select pg_temp.expect_state(:'expected_failure','55000','Americano roster privacy without staging attestation');

\ir ../../scripts/tournament-rehearsal/11-americano-roster-privacy.sql

do $$
declare api_role text; helper text;
begin
  assert exists (select from roster_privacy_evidence b
    join public.draws d on d.id=pg_temp.actor_id(941)
    join private.americano_saved_rosters r on r.draw_id=d.id
    where r.source_players=b.scoring_rules#>'{americano,players}'
      and r.display_players=d.scoring_rules#>'{americano,players}'
      and ((d.scoring_rules->'americano')-'players')=((b.scoring_rules->'americano')-'players')
      and public.tm_source_fingerprint(d.event_id)=b.source_hash
      and public.tm_result_fingerprint(d.division_id)=b.result_hash
      and private.tm_host_draw_token(d.id)=b.host_token), 'Stage 11 changed draw evidence, court controls or result fingerprints';
  foreach api_role in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(api_role,'private.americano_saved_rosters','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER');
    foreach helper in array array['private.draw_rules_with_saved_roster(uuid,jsonb)','private.keep_americano_roster_private()',
      'private.tm_host_draw_token(uuid)'] loop
      assert not has_function_privilege(api_role,helper,'EXECUTE');
    end loop;
    assert has_function_privilege(api_role,'private.americano_display_rotation(jsonb)','EXECUTE')=(api_role='authenticated');
  end loop;
end $$;

set local role anon;
set local request.jwt.claims='{}';
do $$
declare public_rules jsonb:=(select scoring_rules from public.draws where id=pg_temp.actor_id(941));
begin
  assert jsonb_array_length(public_rules#>'{americano,players}')=4;
  assert (select bool_and((select count(*) from jsonb_object_keys(player))=2 and player ?& array['id','name'])
    from jsonb_array_elements(public_rules#>'{americano,players}') player);
  assert public_rules#>'{americano,fixtures,1,score}'='[12,12]'::jsonb;
  assert (public_rules#>>'{americano,fixtures,0,scheduled_start}')::timestamptz=date_trunc('day',now())+interval '1 day 9 hours';
  assert public_rules::text not like '%@example.test%' and public_rules::text not like '%privateFixtureEvidence%';
  assert (select bool_and(public.get_public_player_upcoming_fixtures(player_id)=receipt) from roster_privacy_public_before),
    'Anonymised draw storage changed the installed upcoming-match response';
  perform pg_temp.assert_public_awards();
end $$;
select pg_temp.schedule_error($$select source_players from private.americano_saved_rosters$$,'42501');
select pg_temp.schedule_error($$select snapshot from public.draw_entries$$,'42501');
reset role;

set local role service_role;
select pg_temp.schedule_error($$select source_players from private.americano_saved_rosters$$,'42501');
reset role;

set local role authenticated;
select pg_temp.claims(6,'platform@example.test',7) as fixture_claims \gset
select pg_temp.schedule_error($$select source_players from private.americano_saved_rosters$$,'42501');
select pg_temp.schedule_error($$select private.draw_rules_with_saved_roster(pg_temp.actor_id(941),scoring_rules)
  from public.draws where id=pg_temp.actor_id(941)$$,'42501');
select pg_temp.schedule_error($$select snapshot from public.draw_entries$$,'42501');
do $$
declare public_rules jsonb; legacy_receipt jsonb;
begin
  insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
  values(pg_temp.actor_id(942),9985,pg_temp.actor_id(932),'main','americano','draft',
    jsonb_build_object('americano',pg_temp.roster_privacy_state(pg_temp.actor_id(932),false)))
  returning scoring_rules into public_rules;
  assert (select bool_and((select count(*) from jsonb_object_keys(player))=2 and player ?& array['id','name'])
    from jsonb_array_elements(public_rules#>'{americano,players}') player);
  assert public_rules::text not like '%@example.test%' and public_rules::text not like '%privateFixtureEvidence%';

  -- An older operator can save the raw roster they loaded before installation.
  legacy_receipt:=public.save_americano_draw(9985,pg_temp.actor_id(931),
    pg_temp.roster_privacy_state(pg_temp.actor_id(931),true),'in_progress',
    (select updated_at from public.draws where id=pg_temp.actor_id(941)));
  assert legacy_receipt->>'id'=pg_temp.actor_id(941)::text;
  assert legacy_receipt#>'{scoring_rules,americano,fixtures,1,score}'='[12,12]'::jsonb;
  assert legacy_receipt::text not like '%@example.test%' and legacy_receipt::text not like '%privateFixtureEvidence%';
end $$;
reset role;
set constraints private.americano_saved_rosters_draw_id_fkey immediate;

insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,americano_fixture_key)
values (pg_temp.actor_id(963),pg_temp.actor_id(942),'group','R1','Round 1',1,1,'r1-m1');
do $$
declare times jsonb;
begin
  select jsonb_build_array(jsonb_build_object('matchId',m.id,'fixture','r1-m1','court','Court 2',
    'starts',date_trunc('day',now())+interval '1 day 10 hours','finishes',date_trunc('day',now())+interval '1 day 10 hours 30 minutes',
    'expected',m.updated_at)) into strict times from public.draw_matches m where m.id=pg_temp.actor_id(963);
  assert private.tm_project_rotation_courts(pg_temp.actor_id(942),times)=1;
  perform private.tm_store_rotation_score(pg_temp.actor_id(942),pg_temp.actor_id(963),'[11,13]');
  assert exists(select from public.draws d join private.americano_saved_rosters r on r.draw_id=d.id
    where d.id=pg_temp.actor_id(942) and d.status='draft'
      and d.scoring_rules#>'{americano,fixtures,0,score}'='[11,13]'::jsonb
      and (d.scoring_rules#>>'{americano,fixtures,0,scheduled_start}')::timestamptz=date_trunc('day',now())+interval '1 day 10 hours'
      and r.source_players=pg_temp.roster_privacy_state(pg_temp.actor_id(932),false)->'players'
      and r.display_players=d.scoring_rules#>'{americano,players}');
  assert (select source_players=b.scoring_rules#>'{americano,players}' from private.americano_saved_rosters
    cross join roster_privacy_evidence b where draw_id=pg_temp.actor_id(941)), 'Legacy round-trip replaced the frozen sidecar';
end $$;

set local role anon;
set local request.jwt.claims='{}';
do $$ begin
  assert not exists(select from public.draws where id=pg_temp.actor_id(942)), 'An anonymous reader saw the private rotation draft';
  perform pg_temp.assert_public_awards();
end $$;
reset role;
rollback to americano_roster_privacy;
\echo 'Staging Americano roster privacy, legacy writer and unchanged public readback passed'
