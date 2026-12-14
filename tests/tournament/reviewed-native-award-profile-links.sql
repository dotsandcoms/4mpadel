-- Included after the paid tournament is completed and before its standard awards.
\if :{?native_award_profile_link_migration}
\else
  \set native_award_profile_link_migration supabase/migrations/20261210094228_review_missing_native_award_player_links.sql
\endif
do $$ begin
  if current_database()<>'fourm_prod_finish_fixture'
    or to_regprocedure('test_fixture.composed_paid_entry(integer)') is null
    or not exists(select from private.tournament_finishes where event_id=940051) then
    raise exception 'Include only after the fictional paid tournament finishes in the disposable composed fixture';
  end if;
end $$;
\i :native_award_profile_link_migration

do $$ begin
  assert has_function_privilege('authenticated','public.list_admin_native_award_profile_slots(bigint,uuid,uuid)','execute');
  assert has_function_privilege('authenticated','public.confirm_admin_native_award_profile_link(bigint,uuid,uuid,uuid,integer,bigint,text,text)','execute');
  assert not has_function_privilege('anon','public.list_admin_native_award_profile_slots(bigint,uuid,uuid)','execute');
  assert not has_function_privilege('anon','public.search_admin_native_award_profile_players(bigint,uuid,uuid,uuid,integer,text)','execute');
end $$;

savepoint missing_profile_scenario;
-- The real server-field trigger uses this permission helper when an existing
-- platform administrator updates a profile between review and confirmation.
create or replace function private.admin_module(p_tab text)
returns boolean language sql stable security definer set search_path='' as $$
  select private.permission_actor_active() and (
    public.is_super_admin(auth.email()) or exists (
      select 1 from public.admin_sidebar_permissions a
      where lower(a.email)=lower(auth.email()) and (a.role='super_admin' or p_tab=any(a.allowed_tabs))
    )
  )
$$;

create function pg_temp.profile_link_scope() returns uuid language sql stable as $$
  select id from public.draws where event_id=940051 and division_id=test_fixture.draw_object(251) and draw_kind='main'
$$;
create function pg_temp.profile_link_list() returns jsonb language sql as $$
  select public.list_admin_native_award_profile_slots(940051,test_fixture.draw_object(251),pg_temp.profile_link_scope())
$$;
create function pg_temp.profile_link_search(query text) returns jsonb language sql as $$
  select public.search_admin_native_award_profile_players(940051,test_fixture.draw_object(251),pg_temp.profile_link_scope(),
    test_fixture.draw_object(10101),2,query)
$$;
create function pg_temp.profile_link_review(player bigint,reason text default 'Signed entry sheet checked by the tournament director')
returns jsonb language sql as $$
  select public.review_admin_native_award_profile_link(940051,test_fixture.draw_object(251),pg_temp.profile_link_scope(),
    test_fixture.draw_object(10101),2,player,reason)
$$;
create function pg_temp.profile_link_confirm(token text,player bigint default 3002,
  reason text default 'Signed entry sheet checked by the tournament director') returns jsonb language sql as $$
  select public.confirm_admin_native_award_profile_link(940051,test_fixture.draw_object(251),pg_temp.profile_link_scope(),
    test_fixture.draw_object(10101),2,player,reason,token)
$$;

-- Preserve a legitimate older award and reproduce an otherwise finished pair
-- whose partner was stored by name but never connected to a player ID.
insert into public.player_ranking_points(player_id,event_id,division_id,points_table_id,round_code,points,event_date)
select 3001,940051,test_fixture.draw_object(251),r.id,r.round_code,r.points,c.start_date
from public.ranking_points_table r join public.ranking_tiers t on t.id=r.tier_id cross join public.calendar c
where t.code='gold' and r.category=1 and r.round_code='winner' and c.id=940051;
update public.draw_entries set player_two_id=null where id=test_fixture.draw_object(10101);
insert into public.players(id,name,email,approved,account_type) values
  (3091,'Combined lookalike candidate','spare-award-profile@example.invalid',true,'player'),
  (3092,'Combined unapproved player','unapproved-award-profile@example.invalid',false,'player'),
  (3093,'Combined nonplayer candidate','nonplayer-award-profile@example.invalid',true,'coach');

create function pg_temp.profile_link_facts() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'registrations',(select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r where r.event_id=940051),
    'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.event_id=940051),
    'draws',(select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d where d.event_id=940051),
    'matches',(select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m join public.draws d on d.id=m.draw_id where d.event_id=940051),
    'sets',(select jsonb_agg(to_jsonb(s) order by s.id) from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
      join public.draws d on d.id=m.draw_id where d.event_id=940051),
    'fingerprint',public.tm_result_fingerprint(test_fixture.draw_object(251)),
    'divisionFinish',(select to_jsonb(f) from public.tournament_finalisations f where f.division_id=test_fixture.draw_object(251)),
    'tournamentFinish',(select to_jsonb(f) from private.tournament_finishes f where f.event_id=940051),
    'schedule',(select to_jsonb(t) from public.tournament_schedules t where t.event_id=940051),
    'previousAward',(select to_jsonb(p) from public.player_ranking_points p where p.event_id=940051 and p.player_id=3001),
    'otherEntries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.draw_entries e join public.draws d on d.id=e.draw_id
      where d.event_id=940051 and e.id<>test_fixture.draw_object(10101)),
    'linkedEntry',(select to_jsonb(e)-'player_two_id' from public.draw_entries e where e.id=test_fixture.draw_object(10101)));
$$;

create temp table award_profile_link_receipts(label text primary key,payload jsonb not null);
grant select,insert on award_profile_link_receipts to authenticated;
insert into award_profile_link_receipts values ('facts',pg_temp.profile_link_facts());
insert into award_profile_link_receipts select 'profile',to_jsonb(p) from public.players p where p.id=3002;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.profile_link_list()','42501');
select test_fixture.claims(4,4) as claims \gset
select test_fixture.expect_state('select pg_temp.profile_link_review(3002)','42501');
select test_fixture.expect_state($q$select pg_temp.profile_link_confirm(repeat('a',64))$q$,'42501');
select test_fixture.claims(6,6) as claims \gset
do $$
declare overview jsonb:=pg_temp.profile_link_list();
        found jsonb:=pg_temp.profile_link_search('Combined player 3002');
        awards jsonb:=public.review_admin_native_ranking_awards(940051,test_fixture.draw_object(251),pg_temp.profile_link_scope());
begin
  assert awards->>'state'='blocked' and awards->'reviewToken'='null'::jsonb
    and awards->>'issue' like '%Combined player 3002%';
  assert overview->>'eventId'='940051' and overview->>'divisionId'=test_fixture.draw_object(251)::text
    and overview->>'drawId'=pg_temp.profile_link_scope()::text and jsonb_array_length(overview->'slots')=1;
  assert overview#>>'{slots,0,entryId}'=test_fixture.draw_object(10101)::text
    and overview#>>'{slots,0,side}'='2' and overview#>>'{slots,0,playerName}'='Combined player 3002'
    and (overview#>>'{slots,0,teamName}') like '%Combined player 3001%';
  assert found->'players' @> '[{"id":"3002","name":"Combined player 3002"}]';
  assert found#>>'{players,0,displayDetail}' like '4M player #3002%';
  assert not (overview::text like '%operator-32@example.invalid%' or found::text like '%operator-32@example.invalid%');
end $$;
select test_fixture.expect_state($q$select pg_temp.profile_link_review(3002,' ')$q$,'22023');
select test_fixture.expect_state('select pg_temp.profile_link_review(3091)','40001');
select test_fixture.expect_state('select pg_temp.profile_link_review(3092)','40001');
select test_fixture.expect_state('select pg_temp.profile_link_review(3093)','40001');
insert into award_profile_link_receipts values ('link-review',pg_temp.profile_link_review(3002));
do $$ begin
  assert (select payload->>'eventId'='940051' and payload->>'divisionId'=test_fixture.draw_object(251)::text
    and payload->>'drawId'=pg_temp.profile_link_scope()::text and payload->>'entryId'=test_fixture.draw_object(10101)::text
    and payload->>'side'='2' and payload#>>'{player,id}'='3002' and payload#>>'{player,name}'='Combined player 3002'
    and payload->>'reason'='Signed entry sheet checked by the tournament director' and nullif(payload->>'reviewToken','') is not null
    from award_profile_link_receipts where label='link-review');
end $$;
reset role;

savepoint lost_candidate_approval;
update public.players set approved=false where id=3002;
set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
select test_fixture.expect_state($q$
  select pg_temp.profile_link_confirm(payload->>'reviewToken') from award_profile_link_receipts where label='link-review'
$q$,'40001');
reset role;
rollback to savepoint lost_candidate_approval;

savepoint missing_source_registration;
update public.draw_entries set source_registration_id=null where id=test_fixture.draw_object(10101);
set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
do $$ begin assert pg_temp.profile_link_list()->'slots'='[]'::jsonb; end $$;
select test_fixture.expect_state('select pg_temp.profile_link_review(3002)','40001');
reset role;
rollback to savepoint missing_source_registration;

savepoint unrelated_legacy_award;
insert into public.player_ranking_points(player_id,event_id,division_id,round_code,points,event_date)
select 3091,940051,test_fixture.draw_object(251),'winner',1000,start_date from public.calendar where id=940051;
set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
select test_fixture.expect_state('select pg_temp.profile_link_review(3002)','40001');
reset role;
rollback to savepoint unrelated_legacy_award;

savepoint manual_evidence;
-- A new profile address does not change the historical receipt or registration.
update public.players set email='new-award-profile@example.invalid' where id=3002;
set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
select test_fixture.expect_state('select pg_temp.profile_link_review(3003)','40001');
select test_fixture.expect_state('select pg_temp.profile_link_review(3001)','40001');
do $$
declare reason constant text:='Signed director scorecard and entry record reference 051-02';
        plan jsonb:=pg_temp.profile_link_review(3002,reason);
begin
  assert pg_temp.profile_link_confirm(plan->>'reviewToken',3002,reason)->'linked'='true'::jsonb;
end $$;
reset role;
rollback to savepoint manual_evidence;

set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
insert into award_profile_link_receipts select 'profile-linked',pg_temp.profile_link_confirm(payload->>'reviewToken')
from award_profile_link_receipts where label='link-review';
reset role;

do $$ begin
  assert (select payload->>'eventId'='940051' and payload->>'divisionId'=test_fixture.draw_object(251)::text
    and payload->>'drawId'=pg_temp.profile_link_scope()::text and payload->>'entryId'=test_fixture.draw_object(10101)::text
    and payload->>'side'='2' and payload->>'playerId'='3002' and payload->'linked'='true'::jsonb
    from award_profile_link_receipts where label='profile-linked');
  assert (select player_one_id=3001 and player_two_id=3002 from public.draw_entries where id=test_fixture.draw_object(10101));
  assert (select pg_temp.profile_link_facts()=payload from award_profile_link_receipts where label='facts');
  assert (select to_jsonb(p)=(select payload from award_profile_link_receipts where label='profile') from public.players p where p.id=3002);
  assert (select count(*)=1 from public.player_ranking_points where event_id=940051);
  assert (select count(*)=1 from public.tournament_audit where event_id=940051 and action='rankings.player_linked');
end $$;

set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
do $$
declare plan jsonb:=public.review_admin_native_ranking_awards(940051,test_fixture.draw_object(251),pg_temp.profile_link_scope());
        saved jsonb;
begin
  assert jsonb_array_length(pg_temp.profile_link_list()->'slots')=0;
  assert (select pg_temp.profile_link_confirm(review.payload->>'reviewToken')=link.payload
    from award_profile_link_receipts review cross join award_profile_link_receipts link
    where review.label='link-review' and link.label='profile-linked');
  assert plan->>'state'='ready' and plan#>>'{existing,0,playerId}'='3001';
  saved:=public.confirm_admin_native_ranking_awards(940051,test_fixture.draw_object(251),pg_temp.profile_link_scope(),(plan->>'reviewToken')::uuid);
  assert saved->>'awardCount'='7' and saved->'awards' @> '[{"playerId":"3002","points":1000}]';
  assert public.confirm_admin_native_ranking_awards(940051,test_fixture.draw_object(251),pg_temp.profile_link_scope(),(plan->>'reviewToken')::uuid)=saved;
end $$;
reset role;

do $$ begin
  assert (select pg_temp.profile_link_facts()=payload from award_profile_link_receipts where label='facts');
  assert (select count(*)=1 from public.tournament_audit where event_id=940051 and action='rankings.player_linked');
  assert private.native_sapa_award_division('men',current_date,test_fixture.draw_object(251))->>'issue'
    like '%confirmed 4M receipt%';
end $$;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$
declare sheet jsonb:=public.get_event_points_sheet(940051);
begin
  assert jsonb_array_length(sheet#>'{divisions,0,rows}')=8;
  assert sheet#>'{divisions,0,rows}' @> '[{"players":["Combined player 3002"],"points":1000}]';
  assert sheet::text not like '%@example.invalid%';
end $$;
reset role;

rollback to savepoint missing_profile_scenario;
\echo Reviewed profile repair passed on a paid finished tournament with existing results, payments and points preserved.
