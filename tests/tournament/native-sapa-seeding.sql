\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_sapa_draw_seeding_test' or current_user<>'postgres'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use postgres on the empty disposable fourm_native_sapa_draw_seeding_test database';
  end if;
end $$;
begin;
\ir schema.sql
\ir ../../supabase/migrations/20260916110000_tournament_schedule.sql
\ir ../../supabase/migrations/20260916120000_tournament_operations.sql
\ir ../../supabase/migrations/20260916130000_tournament_preparation.sql
\ir ../../supabase/migrations/20261120071852_reconcile_hosted_tournament_event_year_licences.sql
\ir ../../supabase/migrations/20261120072537_scope_host_tournament_draw_preparation.sql
\ir ../../supabase/migrations/20260903105500_division_seeding_ranking_source.sql
alter table public.tournament_divisions add column cancelled_at timestamptz;
alter table public.event_registrations add column created_at timestamptz;
alter table public.players add column approved boolean default true,add column account_type text default 'player';
create view public.players_public as select id,name,approved,account_type from public.players where approved;
create function private.permission_actor_active() returns boolean language sql stable as $$select public.account_is_active()$$;
create function public.is_super_admin(text) returns boolean language sql stable as $$select public.is_super_admin()$$;
\ir ../../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../../supabase/migrations/20261203072346_native_sapa_main_rankings.sql
\ir ../../supabase/migrations/20261203074024_native_sapa_draw_seeding.sql

create function pg_temp.id(n int) returns uuid language sql immutable strict as $$
  select format('71110000-0000-4000-8000-%s',lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.require_error(p_query text,p_state text,p_text text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then
    if sqlstate=p_state and sqlerrm ilike '%'||p_text||'%' then return; end if;
    raise;
  end;
  raise exception 'Expected % with %',p_state,p_text;
end $$;
create function pg_temp.source() returns text language sql immutable as $$select 'fourm:sapa-main:men'::text$$;
create function pg_temp.ranks(p_add numeric default 0) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('playerId','9223372036854775807','rank',1,'points',100.1234567+p_add),
    jsonb_build_object('playerId','2','rank',2,'points',50.23456789+p_add),
    jsonb_build_object('playerId','5','rank',3,'points',10.34567+p_add),
    jsonb_build_object('playerId','7','rank',4,'points',4+p_add),
    jsonb_build_object('playerId','6','rank',5,'points',4+p_add))
$$;
create function pg_temp.publish_edition(p_edition date,p_amount numeric) returns void language plpgsql as $$
declare edition jsonb;
begin
  edition:=public.review_native_sapa_main_ranking_edition('men',p_edition,'Synthetic SAPA sheet',pg_temp.ranks(p_amount));
  perform public.publish_native_sapa_main_ranking_edition('men',p_edition,'Synthetic SAPA sheet',pg_temp.ranks(p_amount),edition->>'reviewKey');
end $$;
create function pg_temp.config(p_count integer) returns jsonb language sql as $$
  select jsonb_build_object('format','knockout','ranking_source',pg_temp.source(),'seeded_team_count',p_count,
    'sets_to_win',2,'match_tiebreak',true,'native_seed_edition',jsonb_build_object('secret','forged'))
$$;
create function pg_temp.order_teams() returns jsonb language sql as $$
  select jsonb_build_array(pg_temp.id(15),pg_temp.id(12),pg_temp.id(14))
$$;
create function pg_temp.review(p_source text default pg_temp.source(),p_organisation uuid default pg_temp.id(51))
returns jsonb language sql as $$
  select public.tm_review_native_sapa_seeding(480,pg_temp.id(71),p_source,1,p_organisation)
$$;
create function pg_temp.confirm(p_seeds jsonb,p_count int,p_token text) returns void language sql as $$
  select public.tm_confirm_native_sapa_seeding(480,pg_temp.id(71),pg_temp.config(p_count),p_seeds,1,p_token,pg_temp.id(51))
$$;
create function pg_temp.confirm_players(p_division uuid) returns void language sql as $$
  select public.tm_confirm(480,p_division,'players','{"excluded":[]}',0)
$$;

insert into auth.users(id,email,raw_user_meta_data) values
  ('00000000-0000-4000-8000-000000000001','platform@fixture.invalid','{}'),
  (pg_temp.id(21),'host@fixture.invalid','{}'),(pg_temp.id(22),'member@fixture.invalid','{}'),
  (pg_temp.id(23),'inactive@fixture.invalid','{"inactive":true}'),(pg_temp.id(24),'specialist@fixture.invalid','{}');
insert into public.organisations values (pg_temp.id(51),'approved'),(pg_temp.id(52),'approved'),(pg_temp.id(53),'pending');
insert into public.organisation_members values (pg_temp.id(51),' HOST@FIXTURE.INVALID ','owner'),
  (pg_temp.id(51),'member@fixture.invalid','member'),(pg_temp.id(51),'inactive@fixture.invalid','admin'),
  (pg_temp.id(52),'host@fixture.invalid','admin'),(pg_temp.id(53),'host@fixture.invalid','owner');
insert into public.calendar(id,event_name,start_date,organisation_id,is_manual,is_visible,event_status) values
  (480,'Native fixture','2035-06-01',pg_temp.id(51),true,true,null),
  (481,'Imported fixture','2035-06-01',pg_temp.id(51),false,true,null),
  (482,'Foreign fixture','2035-06-01',pg_temp.id(52),true,true,null),
  (483,'Cancelled fixture','2035-06-01',pg_temp.id(51),true,false,'cancelled');
insert into public.tournament_divisions(id,event_id,name,is_active) values
  (pg_temp.id(71),480,'Fixed doubles',true),(pg_temp.id(72),480,'Inactive',false),(pg_temp.id(73),480,'Legacy doubles',true),
  (pg_temp.id(74),481,'Imported',true),(pg_temp.id(75),482,'Foreign',true),(pg_temp.id(76),483,'Cancelled',true);
insert into public.players(id,name,email,approved,account_type) values
  (9223372036854775807,'Anna','  anna@fixture.invalid  ',true,'player'),
  (2,'Bea','bea@fixture.invalid',true,'player'),(3,'Unknown to SAPA','no-points@fixture.invalid',true,'player'),
  (4,'Pending row','pending@fixture.invalid',false,'player'),(5,'Extra ranked','ranked@fixture.invalid',true,'player'),
  (6,'Potential duplicate','duplicate@fixture.invalid',true,'player'),
  (7,'Other duplicate',' DUPLICATE@fixture.invalid ',true,'player');
insert into public.annual_licenses(player_id,season_year,valid_from) select id,2035,'2035-01-01' from public.players;
insert into public.event_registrations(id,event_id,division_id,full_name,email,partner_name,partner_email,payment_status,created_at) values
  (pg_temp.id(11),480,pg_temp.id(71),'Anna',' ANNA@fixture.invalid ','Bea','bea@fixture.invalid','paid','2035-01-03'),
  (pg_temp.id(12),480,pg_temp.id(71),'Bea','bea@fixture.invalid','Anna',' anna@fixture.invalid ','paid','2035-01-02'),
  (pg_temp.id(13),480,pg_temp.id(71),'Bea solo','bea@fixture.invalid',null,null,'paid','2035-01-01'),
  (pg_temp.id(14),480,pg_temp.id(71),'Duplicate','duplicate@fixture.invalid','Unranked','no-points@fixture.invalid','paid','2035-01-02'),
  (pg_temp.id(15),480,pg_temp.id(71),'Pending','pending@fixture.invalid','Ranked','ranked@fixture.invalid','paid','2035-01-02'),
  (pg_temp.id(16),480,pg_temp.id(73),'Bea','bea@fixture.invalid','Ranked','ranked@fixture.invalid','paid','2035-01-02'),
  (pg_temp.id(17),480,pg_temp.id(73),'Duplicate','duplicate@fixture.invalid','Unranked','no-points@fixture.invalid','paid','2035-01-02');
update public.event_registrations set status=null where id=pg_temp.id(14);
insert into public.tournament_access(event_id,user_id,capabilities) values (480,pg_temp.id(24),array['seeds']);

set local role anon;
select pg_temp.require_error($q$select pg_temp.review()$q$,'42501','permission denied');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select public.tm_confirm(480,pg_temp.id(71),'players',jsonb_build_object('excluded','[]'::jsonb,'exceptions',
  jsonb_build_object(pg_temp.id(11),'Synthetic contact reconciliation',pg_temp.id(12),'Synthetic contact reconciliation',
    pg_temp.id(15),'Synthetic eligibility review')),0);
select pg_temp.confirm_players(pg_temp.id(73));
select pg_temp.require_error($q$select pg_temp.review(pg_temp.source(),null)$q$,'P0001','No 4M SAPA Main edition');
select pg_temp.publish_edition(current_date-2,0);
select pg_temp.require_error($q$select public.tm_confirm(480,pg_temp.id(71),'format',pg_temp.config(1),1)$q$,
  'P0001','Review the 4M edition');
select pg_temp.require_error($q$select public.tm_confirm(480,pg_temp.id(71),'format',
  '{"format":"knockout","native_seed_edition":{"category":"men"}}',1)$q$,'P0001','Review the 4M edition');
select pg_temp.require_error($q$update public.tournament_divisions set seeding_ranking_source=pg_temp.source() where id=pg_temp.id(71)$q$,
  '42501','reviewed 4M seeding');
select public.tm_confirm(480,pg_temp.id(73),'format','{"format":"knockout","ranking_source":"active"}',1);
select public.tm_confirm(480,pg_temp.id(73),'seeds',jsonb_build_object('seeds',jsonb_build_array(pg_temp.id(16),pg_temp.id(17))),2);

select set_config('request.jwt.claim.sub',pg_temp.id(21)::text,true);
do $$declare review jsonb:=pg_temp.review();
begin
  assert review->>'editionRevision'='1' and review->>'category'='men' and jsonb_array_length(review->'entries')=3;
  assert review#>>'{entries,0,registrationId}'=pg_temp.id(12)::text and review#>'{entries,0,points}'='150.35802459';
  assert review#>'{entries,0,players,1}'='{"playerId":"9223372036854775807","points":100.1234567,"status":"ranked"}';
  assert review#>'{entries,1,players,0}'='{"playerId":null,"points":0,"status":"ambiguous"}';
  assert review#>'{entries,1,players,1}'='{"playerId":"3","points":0,"status":"unranked"}';
  assert review#>'{entries,2,players,0}'='{"playerId":null,"points":0,"status":"unmatched"}';
  assert review::text not ilike '%@fixture%' and review::text not like '%Synthetic SAPA sheet%';
  perform set_config('fixture.native_review',review->>'reviewToken',true);
end $$;
select pg_temp.require_error($q$select pg_temp.review(pg_temp.source(),null)$q$,'42501','seeds access');
select pg_temp.require_error($q$select pg_temp.review(pg_temp.source(),pg_temp.id(52))$q$,'42501','active 4M event');
select pg_temp.require_error($q$select pg_temp.review(pg_temp.source(),pg_temp.id(53))$q$,'42501','approved host');
select pg_temp.require_error($q$select public.tm_review_native_sapa_seeding(480,pg_temp.id(72),pg_temp.source(),1,pg_temp.id(51))$q$,
  '42501','active division');
select pg_temp.require_error($q$select public.tm_review_native_sapa_seeding(481,pg_temp.id(74),pg_temp.source(),1,pg_temp.id(51))$q$,
  '42501','active 4M event');
select pg_temp.require_error($q$select public.tm_review_native_sapa_seeding(483,pg_temp.id(76),pg_temp.source(),1,pg_temp.id(51))$q$,
  '42501','active 4M event');
select pg_temp.require_error($q$select pg_temp.review('fourm:sapa-main:women')$q$,'P0001','No 4M SAPA Main edition');
select pg_temp.require_error($q$select public.tm_host_draw_preparation(pg_temp.id(51),480,'confirm',jsonb_build_object(
  'p_division',pg_temp.id(71),'p_kind','format_and_seeds','p_expected',1,
  'p_payload',jsonb_build_object('configuration',pg_temp.config(1),'seeds',pg_temp.order_teams())))$q$,'P0001','Review the 4M edition');
select pg_temp.require_error($q$select pg_temp.confirm(pg_temp.order_teams()-0,1,current_setting('fixture.native_review'))$q$,
  '22023','every reviewed team');
select pg_temp.require_error($q$select pg_temp.confirm(jsonb_set(pg_temp.order_teams(),'{1}',to_jsonb(pg_temp.id(11))),1,current_setting('fixture.native_review'))$q$,
  '22023','every reviewed team');
select pg_temp.require_error($q$select pg_temp.confirm(jsonb_set(pg_temp.order_teams(),'{1}',to_jsonb(pg_temp.id(15))),1,current_setting('fixture.native_review'))$q$,
  '22023','every reviewed team');
select pg_temp.require_error($q$select pg_temp.confirm(pg_temp.order_teams(),4,current_setting('fixture.native_review'))$q$,
  '22023','protected team count');

reset role;
update public.event_registrations set full_name='A changed roster row' where id=pg_temp.id(14);
set local role authenticated;
select pg_temp.require_error($q$select pg_temp.confirm(pg_temp.order_teams(),1,current_setting('fixture.native_review'))$q$,
  'P0001','Confirm the current player list');
reset role;
update public.event_registrations set full_name='Duplicate' where id=pg_temp.id(14);
set local role authenticated;

select set_config('request.jwt.claim.sub',pg_temp.id(22)::text,true);
select pg_temp.require_error($q$select pg_temp.review()$q$,'42501','owner or admin');
select set_config('request.jwt.claim.sub',pg_temp.id(23)::text,true);
select pg_temp.require_error($q$select pg_temp.review()$q$,'42501','active tournament');
select set_config('request.jwt.claim.sub',pg_temp.id(24)::text,true);
do $$begin
  assert pg_temp.review(pg_temp.source(),null)->>'editionRevision'='1';
  assert pg_temp.review(pg_temp.source(),null)->>'reviewToken'<>current_setting('fixture.native_review');
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select pg_temp.publish_edition(current_date-1,1);
select set_config('request.jwt.claim.sub',pg_temp.id(21)::text,true);
select pg_temp.require_error($q$select pg_temp.confirm(pg_temp.order_teams(),1,current_setting('fixture.native_review'))$q$,
  '40001','edition or player list changed');
select pg_temp.confirm(pg_temp.order_teams(),1,pg_temp.review()->>'reviewToken');
reset role;

do $$declare confirm public.tournament_confirmations;
begin
  select * into strict confirm from public.tournament_confirmations where division_id=pg_temp.id(71);
  assert confirm.revision=3 and confirm.configuration->>'ranking_source'=pg_temp.source()
    and confirm.configuration->>'seeded_team_count'='1' and not(confirm.configuration?'native_seed_edition');
  assert confirm.review->'seeds'=pg_temp.order_teams() and confirm.review#>'{native_seeding,editionRevision}'='2'
    and not(confirm.review->'native_seeding'?'reviewToken');
  assert (select seeding_ranking_source from public.tournament_divisions where id=pg_temp.id(71))=pg_temp.source();
end $$;

create function pg_temp.entry(n integer,registration integer) returns jsonb language sql as $$
  select jsonb_build_object('id',pg_temp.id(n),'source_registration_id',pg_temp.id(registration),
    'seeding_value',777,'seed_number',99,'player_one_id',6,'player_two_id',7)
$$;
create function pg_temp.match(n integer,round_number integer,p_position integer,one integer,two integer,
  winner integer,destination integer default null,slot integer default null) returns jsonb language sql as $$
  select jsonb_build_object('id',pg_temp.id(n),'round_number',round_number,'bracket_position',p_position,'stage','knockout',
    'round_code','r'||round_number,'round_label','Round '||round_number,'entry_one_id',pg_temp.id(one),
    'entry_two_id',pg_temp.id(two),'winner_entry_id',pg_temp.id(winner),'winner_to_match_id',pg_temp.id(destination),
    'winner_to_slot',slot,'result_type',case when winner is not null then 'walkover' end)
$$;
create function pg_temp.draft() returns jsonb language sql as $$
  select jsonb_build_object('format','knockout','entries',jsonb_build_array(pg_temp.entry(81,12),pg_temp.entry(82,14),pg_temp.entry(83,15)),
    'groups','[]'::jsonb,'matches',jsonb_build_array(pg_temp.match(91,1,1,83,null,83,93,1),
      pg_temp.match(92,1,2,81,82,null,93,2),pg_temp.match(93,2,1,83,null,null)))
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select pg_temp.publish_edition(current_date,2);
select pg_temp.require_error($q$select public.tm_save_draw(480,pg_temp.id(71),3,
  jsonb_set(pg_temp.draft(),'{entries,0,source_registration_id}',to_jsonb(pg_temp.id(11))))$q$,'P0001','every reviewed team');
select set_config('request.jwt.claim.sub',pg_temp.id(21)::text,true);
select public.tm_host_draw_preparation(pg_temp.id(51),480,'save_draw',jsonb_build_object(
  'p_division',pg_temp.id(71),'p_expected',3,'p_draw',pg_temp.draft()));
reset role;

do $$declare drawn public.draws;
begin
  select * into strict drawn from public.draws where division_id=pg_temp.id(71);
  assert drawn.scoring_rules->'native_seed_edition'=jsonb_build_object('category','men',
    'edition',to_char(current_date-1,'YYYY-MM-DD'),'editionRevision',2);
  assert drawn.scoring_rules->>'ranking_source'=pg_temp.source();
  assert (select count(*) from public.draw_entries where draw_id=drawn.id and seed_number is not null)=1;
  assert exists(select from public.draw_entries where id=pg_temp.id(81) and seed_number is null
    and player_one_id=2 and player_two_id=9223372036854775807 and seeding_value=152.35802459);
  assert exists(select from public.draw_entries where id=pg_temp.id(82) and player_one_id is null and player_two_id=3 and seeding_value=0);
  assert exists(select from public.draw_entries where id=pg_temp.id(83) and seed_number=1 and player_one_id is null and player_two_id=5
    and seeding_value=11.34567);
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select pg_temp.require_error($q$update public.draws set scoring_rules=scoring_rules-'native_seed_edition'
  where division_id=pg_temp.id(71)$q$,'42501','SAPA Main provenance');
select pg_temp.require_error($q$update public.draw_entries set seeding_value=999 where id=pg_temp.id(81)$q$,
  '42501','frozen SAPA Main');
select pg_temp.require_error($q$update public.draw_entries set player_one_id=6 where id=pg_temp.id(82)$q$,
  '42501','frozen SAPA Main');
select pg_temp.require_error($q$insert into public.draws(event_id,division_id,format,scoring_rules)
  values(480,pg_temp.id(73),'knockout','{"native_seed_edition":null}')$q$,'42501','SAPA Main provenance');
select pg_temp.require_error($q$select public.tm_confirm(480,pg_temp.id(71),'seeds',
  jsonb_build_object('seeds',pg_temp.order_teams()),3)$q$,'P0001','Review the 4M edition');
select public.tm_save_draw(480,pg_temp.id(73),3,jsonb_build_object('format','knockout','entries',
  jsonb_build_array(pg_temp.entry(84,16),pg_temp.entry(85,17)),'groups','[]'::jsonb,
  'matches',jsonb_build_array(pg_temp.match(94,1,1,84,85,null))));
reset role;
do $$begin
  assert (select count(*) from public.draw_entries where id in (pg_temp.id(84),pg_temp.id(85))
    and seed_number is not null and seeding_value is null)=2;
  assert not (select scoring_rules?'native_seed_edition' from public.draws where division_id=pg_temp.id(73));
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.id(24)::text,true);
do $$declare review jsonb;
begin
  review:=public.tm_review_native_sapa_seeding(480,pg_temp.id(73),pg_temp.source(),3);
  assert review->>'editionRevision'='3';
  perform public.tm_confirm_native_sapa_seeding(480,pg_temp.id(73),pg_temp.config(0),
    jsonb_build_array(pg_temp.id(17),pg_temp.id(16)),3,review->>'reviewToken');
end $$;
select pg_temp.require_error($q$select public.tm_save_draw(480,pg_temp.id(73),5,'{}')$q$,'42501','draws access');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select public.tm_save_draw(480,pg_temp.id(73),5,jsonb_build_object('format','knockout','entries',
  jsonb_build_array(pg_temp.entry(84,16),pg_temp.entry(85,17)),'groups','[]'::jsonb,
  'matches',jsonb_build_array(pg_temp.match(94,1,1,84,85,null))));
reset role;
do $$begin
  assert (select count(*) from public.draw_entries where id in (pg_temp.id(84),pg_temp.id(85))
    and seed_number is null and seeding_value is not null)=2;
  assert (select scoring_rules#>'{native_seed_edition,editionRevision}'='3' from public.draws where division_id=pg_temp.id(73));
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.id(21)::text,true);
do $$declare draw jsonb;
begin
  select value into strict draw from jsonb_array_elements(public.tm_host_draw_preparation(pg_temp.id(51),480,'snapshot')->'draws')
    where value->>'division_id'=pg_temp.id(71)::text;
  perform public.tm_host_draw_preparation(pg_temp.id(51),480,'publish_draw',jsonb_build_object(
    'p_draw',draw->>'id','p_expected',draw->>'updated_at','p_draw_token',draw->>'_review_token'));
end $$;
select pg_temp.require_error($q$select public.tm_review_native_sapa_seeding(480,pg_temp.id(71),pg_temp.source(),3,pg_temp.id(51))$q$,
  'P0001','Published preparation is locked');
reset role;
set local role anon;
do $$begin
  assert (select status='published' and scoring_rules#>'{native_seed_edition,editionRevision}'='2'
    from public.draws where division_id=pg_temp.id(71));
  assert (select seed_number=1 and seeding_value=11.34567 from public.draw_entries where id=pg_temp.id(83));
end $$;
reset role;
rollback;
select 'Native SAPA Main draw seeding scope, frozen evidence, exact identities and legacy workflows passed' as result;
