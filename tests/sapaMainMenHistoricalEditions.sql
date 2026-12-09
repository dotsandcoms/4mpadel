\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_sapa_main_historical_archive_test'
    or (inet_server_addr() is not null and not inet_server_addr() <<= inet '127.0.0.0/8' and inet_server_addr()<>inet '::1')
    or exists(select 1 from pg_class where relnamespace='public'::regnamespace)
    or to_regnamespace('private') is not null then
    raise exception 'Run this fixture in the empty local fourm_sapa_main_historical_archive_test database';
  end if;
end $$;
begin;
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
create table public.rankedin_cache(url text primary key,payload jsonb not null,updated_at timestamptz not null);
create table public.players(id bigint primary key,ranking_points numeric not null);
insert into public.players values (101,731.50),(102,900);
create table public.player_ranking_points(id bigint primary key,player_id bigint references public.players,points numeric not null);
insert into public.player_ranking_points values (201,101,207),(202,102,23.50);

\if :{?current_edition_migration}
  \i :current_edition_migration
\else
  -- On main the saved-edition RPCs may not be installed yet. With the optional
  -- variable the same fixture replays against their exact migration externally.
  create table private.fixture_current_editions(category text primary key,edition date,ranking_rows jsonb);
  create function public.publish_sapa_main_ranking_edition(p_category text,p_edition date,p_count integer,p_rows jsonb)
  returns jsonb language sql security invoker set search_path='' as $$
    insert into private.fixture_current_editions values (p_category,p_edition,p_rows)
    returning jsonb_build_object('category',category,'edition',edition,'sourceCount',p_count)
  $$;
  create function public.get_public_sapa_main_ranking_edition(p_category text,p_take integer)
  returns jsonb language sql stable security definer set search_path='' as $$
    select jsonb_build_object('category',e.category,'edition',e.edition,'sourceCount',jsonb_array_length(e.ranking_rows),
      'rows',jsonb_path_query_array(e.ranking_rows,'$[0 to $last]',jsonb_build_object('last',p_take-1)))
    from private.fixture_current_editions e where e.category=p_category
  $$;
  create function public.get_public_sapa_main_ranking_player(p_category text,p_edition text,p_provider text,p_participant text)
  returns jsonb language sql stable security definer set search_path='' as $$
    select jsonb_path_query_first(e.ranking_rows,'$[*] ? (@.providerId == $provider && @.participantId == $participant)',
      jsonb_build_object('provider',p_provider,'participant',p_participant))
    from private.fixture_current_editions e where e.category=p_category and e.edition::text=p_edition
  $$;
  revoke all on function public.publish_sapa_main_ranking_edition(text,date,integer,jsonb) from public,anon,authenticated,service_role;
  revoke all on function public.get_public_sapa_main_ranking_edition(text,integer),
    public.get_public_sapa_main_ranking_player(text,text,text,text) from public,anon,authenticated,service_role;
  grant execute on function public.get_public_sapa_main_ranking_edition(text,integer),
    public.get_public_sapa_main_ranking_player(text,text,text,text) to anon,authenticated;
\endif
select public.publish_sapa_main_ranking_edition('men',date '2026-12-07',1,
  '[{"providerId":"R123456","participantId":"1001","name":"Current Men Fixture","rank":1,"points":791.5,"change":null}]');
select public.publish_sapa_main_ranking_edition('women',date '2026-12-07',1,
  '[{"providerId":"R123457","participantId":"1002","name":"Current Women Fixture","rank":1,"points":801,"change":3}]');

create function pg_temp.source_key(versioned boolean) returns text language sql as $$
  select 'https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=3&ageGroup=82&weekFromNow=0&language=en&skip=0&take=2000'
    ||case when versioned then '&_4m_cache_version=2' else '' end
$$;
create function pg_temp.source_page(p_count integer,p_edition text,p_identity_offset integer) returns jsonb language sql as $$
  select jsonb_build_object('TotalCount',p_count,'HasMore',false,'UnexpectedSourceField','fixture',
    'Payload',jsonb_agg(jsonb_build_object(
      'Participant',jsonb_build_object('Id',n+p_identity_offset,'OrganisationRankingId',15809,'MatchTypeId',3),
      'ParticipantPoints',jsonb_build_object('Points',2000-n/4.0,'AgeGroup',82,'RankingDate',p_edition||'T00:00:00.000Z',
        'RankingParticipantId',n+p_identity_offset),
      'RankedinId','r'||(n+p_identity_offset),'Name',' Synthetic Athlete '||n||' ',
      'Standing',case when n=1001 then 1000 else n end,'HasPreviousWeekEntries',n%2=0,'StandingDiff',3,
      'IgnoredEmail','fictional@example.invalid') order by n))
  from generate_series(1,p_count) n
$$;
insert into public.rankedin_cache values
  (pg_temp.source_key(false),pg_temp.source_page(1424,'2026-11-09',10100),'2026-11-11 05:15:42.273+00'),
  (pg_temp.source_key(true),pg_temp.source_page(1392,'2026-10-26',20100),'2026-10-30 03:32:00.977+00'),
  (replace(pg_temp.source_key(false),'take=2000','take=1000'),
    jsonb_set(pg_temp.source_page(1000,'2026-12-07',30100),'{TotalCount}','1462'),'2026-12-08 14:04:11.192+00');

create function pg_temp.expect_error(command text,expected_state text) returns void language plpgsql as $$
begin
  begin execute command;
  exception when others then
    if sqlstate=expected_state then return; end if;
    raise;
  end;
  raise exception 'Expected SQLSTATE % for %',expected_state,command;
end $$;
create function pg_temp.live_footprint() returns jsonb language sql as $$
  select jsonb_build_object('men',public.get_public_sapa_main_ranking_edition('men',10000),
    'women',public.get_public_sapa_main_ranking_edition('women',10000),
    'player',public.get_public_sapa_main_ranking_player('men','2026-12-07','R123456','1001'),
    'publicFunctions',(select jsonb_agg(jsonb_build_array(oid,proacl,pg_get_functiondef(oid)) order by oid)
      from pg_proc where pronamespace='public'::regnamespace),
    'players',(select jsonb_agg(to_jsonb(p) order by p.id) from public.players p),
    'points',(select jsonb_agg(to_jsonb(p) order by p.id) from public.player_ranking_points p),
    'cache',(select jsonb_agg(jsonb_build_array(url,updated_at,md5(payload::text)) order by url) from public.rankedin_cache))
$$;
create temp table pre_archive_snapshot(evidence jsonb not null);
insert into pre_archive_snapshot select pg_temp.live_footprint();

\ir ../supabase/migrations/20261208143006_preserve_sapa_main_men_historical_editions.sql
do $$
declare actor text;
begin
  if exists(select 1 from private.sapa_main_men_historical_editions) or not (
    select relrowsecurity from pg_class where oid='private.sapa_main_men_historical_editions'::regclass
  ) then raise exception 'Installation must create an empty private RLS archive'; end if;
  foreach actor in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(actor,'private.sapa_main_men_historical_editions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_function_privilege(actor,'private.archive_reviewed_sapa_main_men_edition(date,text)','EXECUTE') then
      raise exception 'Historical archive exposed to %',actor;
    end if;
  end loop;
end $$;

do $$
declare source_digest text;
begin
  select md5(payload::text) into source_digest from public.rankedin_cache
  where url=replace(pg_temp.source_key(false),'take=2000','take=1000');
  perform pg_temp.expect_error(format($q$select private.archive_reviewed_sapa_main_men_edition('2026-12-07',%L)$q$,source_digest),'22023');
  perform pg_temp.expect_error(format($q$select private.archive_reviewed_sapa_main_men_edition('2026-11-09',%L)$q$,source_digest),'40001');
  perform pg_temp.expect_error($q$select private.archive_reviewed_sapa_main_men_edition('2026-11-09',repeat('0',32))$q$,'40001');
  begin
    update public.rankedin_cache set payload=payload#-'{Payload,1423}'
    where url=pg_temp.source_key(false) returning md5(payload::text) into source_digest;
    perform private.archive_reviewed_sapa_main_men_edition('2026-11-09',source_digest);
    raise exception 'An incomplete page was accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    update public.rankedin_cache set payload=jsonb_set(payload,'{Payload,10,ParticipantPoints,AgeGroup}','83')
    where url=pg_temp.source_key(false) returning md5(payload::text) into source_digest;
    perform private.archive_reviewed_sapa_main_men_edition('2026-11-09',source_digest);
    raise exception 'Wrong-scope row was accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    update public.rankedin_cache set payload=jsonb_set(payload,'{Payload,10,RankedinId}',payload#>'{Payload,9,RankedinId}')
    where url=pg_temp.source_key(false) returning md5(payload::text) into source_digest;
    perform private.archive_reviewed_sapa_main_men_edition('2026-11-09',source_digest);
    raise exception 'Duplicate provider identity was accepted';
  exception when sqlstate '22023' then null;
  end;
  if exists(select 1 from private.sapa_main_men_historical_editions) then raise exception 'A rejected review left an archive row'; end if;
end $$;

do $$
declare november_digest text; october_digest text; new_digest text; archived_row jsonb;
begin
  select md5(payload::text) into november_digest from public.rankedin_cache where url=pg_temp.source_key(false);
  select md5(payload::text) into october_digest from public.rankedin_cache where url=pg_temp.source_key(true);
  if private.archive_reviewed_sapa_main_men_edition('2026-11-09',november_digest)
    is distinct from '{"edition":"2026-11-09","sourceCount":1424,"archived":true}'::jsonb then
    raise exception 'November import failed';
  end if;
  if private.archive_reviewed_sapa_main_men_edition('2026-10-26',october_digest)
    is distinct from '{"edition":"2026-10-26","sourceCount":1392,"archived":true}'::jsonb then
    raise exception 'October import failed';
  end if;
  if not exists(select 1 from private.sapa_main_men_historical_editions where edition='2026-10-26'
    and source_cache_digest=october_digest and source_cached_at='2026-10-30 03:32:00.977+00'::timestamptz
    and source_cache_key=pg_temp.source_key(true) and (ranking_rows->1391->>'rank')::int=1392) then
    raise exception 'October cohort provenance or final standing was lost';
  end if;
  select to_jsonb(e) into archived_row from private.sapa_main_men_historical_editions e where edition='2026-11-09';
  if archived_row#>'{ranking_rows,0}' is distinct from '{"providerId":"R10101","participantId":"10101","name":"Synthetic Athlete 1","rank":1,"points":1999.75,"change":null}'::jsonb
    or archived_row#>'{ranking_rows,1,change}' is distinct from '3'::jsonb or archived_row#>'{ranking_rows,1000,rank}' is distinct from '1000'::jsonb
    or archived_row#>'{ranking_rows,1423,rank}' is distinct from '1424'::jsonb then
    raise exception 'November archive did not retain its canonical rows and ties';
  end if;
  if private.archive_reviewed_sapa_main_men_edition('2026-11-09',november_digest)->>'archived' is distinct from 'false'
    or (select to_jsonb(e) from private.sapa_main_men_historical_editions e where edition='2026-11-09') is distinct from archived_row then
    raise exception 'Replaying the same evidence changed its preserved receipt';
  end if;
  begin
    update public.rankedin_cache set payload=jsonb_set(payload,'{Payload,1,Name}','"Changed Fictional Name"')
    where url=pg_temp.source_key(false) returning md5(payload::text) into new_digest;
    perform private.archive_reviewed_sapa_main_men_edition('2026-11-09',new_digest);
    raise exception 'A different full report overwrote an archived edition';
  exception when sqlstate '40001' then null;
  end;
  if (select to_jsonb(e) from private.sapa_main_men_historical_editions e where edition='2026-11-09') is distinct from archived_row then
    raise exception 'A conflicting capture changed the existing historical record';
  end if;
  if pg_temp.live_footprint() is distinct from (select evidence from pre_archive_snapshot) then
    raise exception 'Preservation changed public edition output, public API, cache or live points';
  end if;
end $$;

set local role anon;
do $$begin
  if public.get_public_sapa_main_ranking_edition('men',1)->>'edition' is distinct from '2026-12-07'
    or public.get_public_sapa_main_ranking_edition('women',1)->>'edition' is distinct from '2026-12-07'
    or public.get_public_sapa_main_ranking_player('men','2026-11-09','R10101','10101') is not null then
    raise exception 'The historic archive changed or leaked through signed-out standings';
  end if;
end $$;
reset role;
rollback;
\echo Passed complete 1424 and 1392 historical archives, stale/partial/scope/duplicate rejection, exact replay, immutability and public isolation
