-- This file is included by the disposable historical archive fixture with seeded actors and events.
do $$begin perform set_config('fixture.before_identity',pg_temp.archive_source(1)->>'evidenceKey',true); end $$;
\ir ../../supabase/migrations/20261203121022_reviewable_archived_sapa_award_identity_sources.sql
do $$begin
  assert pg_temp.archive_source(1)->>'evidenceKey'=current_setting('fixture.before_identity');
end $$;
\ir ../../supabase/migrations/20261203121118_review_archived_sapa_award_identity_decisions.sql

create function pg_temp.identity_page(p_class text default '5001',p_category text default 'men',
  p_limit integer default 25,p_offset integer default 0)
returns jsonb language sql as $$
  select public.list_admin_archived_sapa_award_identity_slots(p_category,current_date-1,
    pg_temp.archive_event(1)::text,'archive:'||p_class,p_limit,p_offset)
$$;

set local role authenticated;
select pg_temp.archive_actor(2);
select pg_temp.expect_error('select pg_temp.identity_page()','42501');
select pg_temp.expect_error('select public.search_admin_archived_sapa_identity_players(''Ghost'')','42501');
select pg_temp.archive_actor(1,'expired');
select pg_temp.expect_error('select pg_temp.identity_page()','42501');
select pg_temp.archive_actor(1);
select pg_temp.expect_error('select pg_temp.identity_page(''5001'',''women'')','22023');
do $$declare page jsonb:=pg_temp.identity_page(); one jsonb:=pg_temp.identity_page(p_limit=>1);
begin
  assert jsonb_array_length(page->'rows')=3;
  assert page#>>'{rows,0,reason}'='ambiguous_match' and page#>>'{rows,0,providerId}'='R000000003';
  assert page#>>'{rows,1,reason}'='missing_provider_id' and page#>'{rows,1,providerId}'='null';
  assert page#>>'{rows,2,reason}'='no_match' and page#>>'{rows,2,entryId}'='7003';
  assert page#>'{rows,0,latestRevision}'='0' and page#>'{rows,0,canRevoke}'='false';
  assert not (page::text like '%hidden person%' or page::text like '%no leak%' or page::text like '%R000000002%');
  assert one->'hasMore'='true' and one->'nextOffset'='1';
  assert pg_temp.identity_page(p_limit=>1,p_offset=>1)#>>'{rows,0,entryId}'='7002';
  assert pg_temp.identity_page(p_limit=>1,p_offset=>1)#>'{rows,0,slot}'='2';
  assert pg_temp.identity_page(p_limit=>1,p_offset=>2)->'hasMore'='false';
  assert public.search_admin_archived_sapa_identity_players('9223372036854775807')
    #>>'{players,0,playerId}'='9223372036854775807';
  assert public.search_admin_archived_sapa_identity_players('r000000003')#>'{players,0,playerId}'='"103"';
  assert public.search_admin_archived_sapa_identity_players('hidden')->'players'='[]';
  assert public.search_admin_archived_sapa_identity_players('  GhOst  ')->'query'='"GhOst"';
  assert not has_function_privilege('anon','public.list_admin_archived_sapa_award_identity_slots(text,date,text,text,integer,integer)','execute');
end $$;
reset role;

-- Enrich the exact published record without withdrawing a prior public edition.
update private.rankedin_history_records
  set data=jsonb_set(jsonb_set(data,'{rankingAwardEvidence,divisions,0,rows,1,providerParticipantIds}',
    '["9007199254741111","9007199254741112"]'),'{rankingAwardEvidence,divisions,0,rows,1,archivedNames}',
    '["Official archived candidate","Official archived partner"]')
  where record_key='published-tournament:81001';
do $$declare slot jsonb:=private.native_sapa_archive_award_identity_slot('men',current_date-1,pg_temp.archive_event(1),'5001','7002',2);
begin
  assert pg_temp.archive_source(1)->>'evidenceKey'=current_setting('fixture.before_identity');
  assert slot->>'providerParticipantId'='9007199254741112' and slot->>'archivedName'='Official archived partner';
  assert slot->>'sourceKey' ~ '^[a-f0-9]{64}$' and slot->>'fingerprint' ~ '^[a-f0-9]{64}$';
end $$;

create function pg_temp.save_fixture_identity(p_class text,p_entry text,p_side integer,p_player bigint,
  p_category text default 'men')
returns void language sql as $$
  insert into private.archived_sapa_award_identity_decisions(event_id,class_id,entry_id,side,revision,action,player_id,
    archive_provider_id,provider_player_id,source_key,category,edition,proof_reference,actor_id,review_token,decided_at)
  select pg_temp.archive_event(1),p_class,p_entry,p_side,1,'assign',p_player,'81001',s.value->>'providerId',
    s.value->>'sourceKey',p_category,current_date-1,'Verified fixture attendance manifest',
    '00000000-0000-4000-8000-000000000001',gen_random_uuid(),clock_timestamp()
  from (select private.native_sapa_archive_award_identity_slot(p_category,current_date-1,pg_temp.archive_event(1),
    p_class,p_entry,p_side) value) s
$$;

savepoint review_visibility;
select pg_temp.save_fixture_identity('5001','7002',1,198);
do $$declare source jsonb:=pg_temp.archive_source(1); list jsonb:=pg_temp.identity_page();
begin
  assert source#>'{summary,awardCount}'='3' and source#>'{summary,unmatchedAwardCount}'='2';
  assert source->'awards' @> '[{"playerId":"198","points":90}]';
  assert source->>'evidenceKey'<>current_setting('fixture.before_identity');
  assert list#>>'{rows,0,assignment,playerId}'='198' and list#>'{rows,0,canRevoke}'='true';
  assert list#>'{rows,0,assignmentEffective}'='true';
end $$;
update public.players set visible=false where id=198;
do $$begin
  assert pg_temp.archive_source(1)#>'{summary,awardCount}'='2';
  assert pg_temp.identity_page()#>'{rows,0,assignment}'='null';
  assert pg_temp.identity_page()#>'{rows,0,assignmentEffective}'='false';
  assert pg_temp.identity_page()#>'{rows,0,canRevoke}'='true';
end $$;
update public.players set visible=true where id=198;
update public.players set approved=false where id=104;
do $$declare source jsonb:=pg_temp.archive_source(1); list jsonb:=pg_temp.identity_page();
begin
  assert source->'awards' @> '[{"playerId":"103","points":90}]';
  assert not source->'awards' @> '[{"playerId":"198"}]';
  assert list#>>'{rows,0,reason}'='superseded' and list#>'{rows,0,canRevoke}'='true';
  assert list#>>'{rows,0,assignment,playerId}'='198';
  assert list#>'{rows,0,assignmentEffective}'='false';
end $$;
rollback to review_visibility;

savepoint source_changed;
select pg_temp.save_fixture_identity('5001','7002',2,198);
update private.rankedin_history_records set data=jsonb_set(data,'{rankingAwardEvidence,divisions,0,rows,1,points}','91')
where record_key='published-tournament:81001';
do $$begin
  assert pg_temp.archive_source(1)#>'{summary,awardCount}'='2';
  assert pg_temp.identity_page()#>>'{rows,1,assignment,playerId}'='198';
  assert pg_temp.identity_page()#>'{rows,1,assignmentEffective}'='false';
  assert pg_temp.identity_page()#>'{rows,1,latestRevision}'='1';
end $$;
rollback to source_changed;

do $$declare men jsonb; women jsonb;
begin
  men:=private.native_sapa_archive_award_identity_slot('men',current_date-1,pg_temp.archive_event(1),'5002','7001',2);
  women:=private.native_sapa_archive_award_identity_slot('women',current_date-1,pg_temp.archive_event(1),'5002','7001',2);
  assert men->>'sourceKey'<>women->>'sourceKey';
  assert men->>'sourceKey'=(private.native_sapa_archive_award_identity_slot('men',current_date-2,
    pg_temp.archive_event(1),'5002','7001',2)->>'sourceKey');
  perform set_config('fixture.other_category',pg_temp.archive_source(1,'5002','women')->>'evidenceKey',true);
end $$;
select pg_temp.save_fixture_identity('5002','7001',2,198);
do $$begin
  assert pg_temp.archive_source(1,'5002','men')->'awards' @> '[{"playerId":"198","points":32}]';
  assert not pg_temp.archive_source(1,'5002','women')->'awards' @> '[{"playerId":"198"}]';
  assert pg_temp.archive_source(1,'5002','women')->>'evidenceKey'=current_setting('fixture.other_category');
  assert pg_temp.identity_page('5002','women')#>'{rows,0,canRevoke}'='false';
  assert pg_temp.identity_page('5002','women')#>>'{rows,0,reason}'='other_category';
end $$;
