-- Publish an edition from the awards just earned by the fictional tournament.
set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
select public.review_admin_native_sapa_ranking_edition('men',current_date,
  array[test_fixture.draw_object(251)],'Fictional approved Best 8 policy',8)->>'reviewToken' as combined_edition \gset
select public.confirm_admin_native_sapa_ranking_edition('men',current_date,:'combined_edition'::uuid,true);
do $$ begin
  assert public.get_admin_native_sapa_main_status()#>>'{men,revision}'='1';
  assert public.review_native_sapa_public_edition('men',1)#>>'{coverage,status}'='missing';
end $$;
reset role;

-- Supply the same fictional saved SAPA baseline that Live will reconcile by
-- exact player ID. The expected rows are independent of the native edition.
create function public.get_public_sapa_main_ranking_edition(p_category text,p_take integer)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('category','men','edition',current_date,'sourceCount',8,
    'rows',jsonb_agg(jsonb_build_object('providerId','R6000'||s.player_id,'rank',s.ranking_rank,'points',s.points) order by s.player_id))
  from (values (3001,1,1000),(3002,1,1000),(3003,3,600),(3004,3,600),
    (3005,5,360),(3006,5,360),(3007,5,360),(3008,5,360)) s(player_id,ranking_rank,points)
  having p_category='men' and p_take=10000;
$$;
set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
do $$
declare review jsonb:=public.review_native_sapa_public_edition('men',1);
begin
  assert review#>>'{coverage,status}'='verified', review::text;
  assert review#>>'{coverage,playerCount}'='8';
  assert public.activate_native_sapa_public_edition('men',1,review->>'reviewKey',true)
    ='{"category":"men","revision":1,"breakdownRevision":1}'::jsonb;
end $$;
reset role;

set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$
declare board jsonb:=public.get_public_native_sapa_main_ranking_edition('men',20);
       player jsonb:=public.get_public_native_ranking_breakdown('men','3001',1);
begin
  assert board->>'publication'='reviewed';
  assert board->>'sourceCount'='8' and jsonb_array_length(board->'rows')=8;
  assert player->>'points'='1000' and player#>>'{rows,0,eventId}'='940051';
end $$;
reset role;

-- Seed the next fictional event, then open its draw as the organiser.
select set_config('request.jwt.claims','{}',true) as claims \gset
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_visible,sapa_status)
values (940052,'Fictional next seeded Open',current_date+1,current_date+1,'Fixture courts','fixture-native-seed-next',
  true,test_fixture.draw_object(101),false,'Gold');
insert into public.tournament_divisions(id,event_id,name,format,gender)
values(test_fixture.draw_object(252),940052,'Men Open','doubles','men');
insert into public.temporary_licenses(player_id,event_id) values (3008,940052);
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status)
select test_fixture.draw_object(11000+n),940052,test_fixture.draw_object(252),division,
  full_name,email,partner_name,partner_email,payment_status
from generate_series(1,4) n join public.event_registrations r on r.id=test_fixture.composed_paid_entry(n);

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940052,'confirm',jsonb_build_object(
  'p_kind','players','p_division',test_fixture.draw_object(252),'p_payload','{}'::jsonb,'p_expected',0));

do $$
declare host uuid:=test_fixture.draw_object(101);
  division uuid:=test_fixture.draw_object(252);
  configuration jsonb:='{"format":"knockout","ranking_source":"fourm:sapa-main:men","seeded_team_count":2,"plate_mode":"none","sets_to_win":2}';
  review jsonb:=public.tm_review_native_sapa_seeding(940052,division,'fourm:sapa-main:men',1,host);
  order_ids jsonb;
  saved jsonb;
  seed_draw uuid;
  pairings jsonb;
  swapped jsonb;
  entry1 uuid:=test_fixture.draw_object(11101);
  entry2 uuid:=test_fixture.draw_object(11102);
  entry3 uuid:=test_fixture.draw_object(11103);
  entry4 uuid:=test_fixture.draw_object(11104);
  semi1 uuid:=test_fixture.draw_object(11201);
  semi2 uuid:=test_fixture.draw_object(11202);
  final uuid:=test_fixture.draw_object(11203);
  draft jsonb;
begin
  assert review->>'editionRevision'='1' and jsonb_array_length(review->'entries')=4;
  assert exists(select from jsonb_array_elements(review->'entries') team
    where team->>'registrationId'=test_fixture.draw_object(11001)::text and (team->>'points')::numeric=2000);
  select jsonb_agg(team->'registrationId' order by (team->>'points')::numeric desc,team->>'registrationId')
    into order_ids from jsonb_array_elements(review->'entries') team;
  perform public.tm_confirm_native_sapa_seeding(940052,division,configuration,order_ids,1,review->>'reviewToken',host);
  draft:=jsonb_build_object('format','knockout','groups','[]'::jsonb,
    'entries',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(11100+n),
      'source_registration_id',test_fixture.draw_object(11000+n)) order by n) from generate_series(1,4) n),
    'matches',jsonb_build_array(
      jsonb_build_object('id',semi1,'stage','knockout','round_number',1,'bracket_position',1,
        'round_code','r2','round_label','Semifinals','entry_one_id',entry1,'entry_two_id',entry4,
        'winner_to_match_id',final,'winner_to_slot',1),
      jsonb_build_object('id',semi2,'stage','knockout','round_number',1,'bracket_position',2,
        'round_code','r2','round_label','Semifinals','entry_one_id',entry3,'entry_two_id',entry2,
        'winner_to_match_id',final,'winner_to_slot',2),
      jsonb_build_object('id',final,'stage','knockout','round_number',2,'bracket_position',1,'round_code','r1','round_label','Final')));
  saved:=public.tm_host_draw_preparation(host,940052,'save_draw',jsonb_build_object(
    'p_division',division,'p_expected',3,'p_draw_token',null,'p_draw',draft));
  seed_draw:=(saved->>'drawId')::uuid;
  assert (select scoring_rules#>>'{native_seed_edition,editionRevision}'='1' from public.draws where id=seed_draw);
  pairings:=public.tm_opening_pairing(940052,seed_draw,'review','{}',host);
  swapped:=public.tm_opening_pairing(940052,seed_draw,'swap',jsonb_build_object(
    'p_draw_token',pairings->'drawToken',
    'first',jsonb_build_object('matchId',semi1,'side',2,'entryId',entry4),
    'second',jsonb_build_object('matchId',semi2,'side',1,'entryId',entry3)),host);
  assert swapped->>'drawToken'<>pairings->>'drawToken';
  assert (select entry_two_id=entry3 from public.draw_matches where id=semi1);
  assert (select seed_number=1 from public.draw_entries where id=entry1);
end $$;
reset role;

\echo Passed official 4M edition publication, public ranking breakdown and native frozen seeds in the next draw.
