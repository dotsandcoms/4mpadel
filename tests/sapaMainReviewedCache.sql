-- Include after the canonical edition tests inside their disposable transaction.
create table public.rankedin_cache(url text primary key,payload jsonb not null);
create table public.players(id bigint primary key, points integer not null);
create table public.player_ranking_points(id bigint primary key, player_id bigint, points numeric not null);
insert into public.players values(1,130);
insert into public.player_ranking_points values(1,1,15);

insert into public.rankedin_cache
select 'https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType='||kind
  ||'&ageGroup='||age||'&weekFromNow=0&language=en&skip=0&take=1000',
  jsonb_build_object('TotalCount',expected,'Payload',jsonb_agg(jsonb_build_object('RankedinId','R'||lpad(n::text,9,'0'),
    'Name','Fictional athlete '||n,'Standing',n,'HasPreviousWeekEntries',n<>1,'StandingDiff',1,
    'Participant',jsonb_build_object('Id',9000+n,'OrganisationRankingId',15809,'MatchTypeId',kind),
    'ParticipantPoints',jsonb_build_object('AgeGroup',age,'RankingParticipantId',9000+n,
      'RankingDate','2026-12-07T00:00:00','Points',2000-n/4.0),'private_note','fictional-control') order by n))
from (values (4,83,483,483),(3,82,1462,1000)) plan(kind,age,expected,retrieved)
cross join lateral generate_series(1,retrieved) n group by kind,age,expected;
create temp table saved_cache_before as select * from public.rankedin_cache;

\set sapa_edition 2026-12-07
\set sapa_category women
select md5(payload::text) as sapa_cache_md5 from public.rankedin_cache where url like '%rankingType=4%' \gset
\i :saved_sapa_cache_import
set local role anon;
do $$ declare receipt jsonb; begin
  receipt:=public.get_public_sapa_main_ranking_edition('women',1000);
  assert receipt @> '{"category":"women","edition":"2026-12-07","sourceCount":483}';
  assert jsonb_array_length(receipt->'rows')=483;
  assert receipt#>'{rows,0,change}'='null'::jsonb;
  assert public.get_public_sapa_main_ranking_player('women','2026-12-07','R000000483','9483')=receipt#>'{rows,482}';
  assert receipt::text not like '%fictional-control%';
end $$;
reset role;

-- The declared full count decides whether a reviewed page is publishable.
savepoint partial_sapa_baseline;
\set sapa_category men
select md5(payload::text) as sapa_cache_md5 from public.rankedin_cache where url like '%rankingType=3%' \gset
\set ON_ERROR_STOP off
\i :saved_sapa_cache_import
\set saved_sapa_cache_error :SQLSTATE
\set ON_ERROR_STOP on
rollback to partial_sapa_baseline;
select :'saved_sapa_cache_error'='22023' as partial_sapa_baseline_rejected \gset
\if :partial_sapa_baseline_rejected
\else
  do $$ begin raise exception 'A partial Men’s cache import did not give the expected rejection'; end $$;
\endif

savepoint changed_sapa_source;
\set sapa_category women
\set sapa_cache_md5 00000000000000000000000000000000
\set ON_ERROR_STOP off
\i :saved_sapa_cache_import
\set saved_sapa_cache_error :SQLSTATE
\set ON_ERROR_STOP on
rollback to changed_sapa_source;
select :'saved_sapa_cache_error'='40001' as changed_sapa_source_rejected \gset
\if :changed_sapa_source_rejected
\else
  do $$ begin raise exception 'A changed Women’s cache source did not give the expected rejection'; end $$;
\endif

savepoint out_of_scope_sapa_row;
update public.rankedin_cache set payload=jsonb_set(payload,'{Payload,10,ParticipantPoints,AgeGroup}','82')
where url like '%rankingType=4%';
select md5(payload::text) as sapa_cache_md5 from public.rankedin_cache where url like '%rankingType=4%' \gset
\set ON_ERROR_STOP off
\i :saved_sapa_cache_import
\set saved_sapa_cache_error :SQLSTATE
\set ON_ERROR_STOP on
rollback to out_of_scope_sapa_row;
select :'saved_sapa_cache_error'='22023' as out_of_scope_sapa_row_rejected \gset
\if :out_of_scope_sapa_row_rejected
\else
  do $$ begin raise exception 'A cross-category participant did not give the expected rejection'; end $$;
\endif

do $$ begin
  assert public.get_public_sapa_main_ranking_edition('men',1)->>'edition'='2026-11-30';
  assert public.get_public_sapa_main_ranking_edition('women',1)->>'edition'='2026-12-07';
  assert not exists(select from public.rankedin_cache c join saved_cache_before saved using(url) where c.payload is distinct from saved.payload);
  assert (select points=130 from public.players where id=1);
  assert (select points=15 from public.player_ranking_points where id=1);
end $$;
\echo PASS: complete Women’s saved source accepted, partial Men’s and changed or cross-category sources rejected, and existing cache and stats preserved
