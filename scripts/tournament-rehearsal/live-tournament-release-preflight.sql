-- Catalog and aggregate checks only. Run against the explicitly selected Live
-- project before considering the checked fixed-pair release.
begin read only;
set local statement_timeout = '15s';

with migrations(version, area, routine, body_anchor) as (values
  ('20261208074137','Scoring staff','public.tm_host_scoring_access(uuid,bigint,text,jsonb)',null),
  ('20261208112435','Division and tournament finish','public.tm_finish_reviewed_tournament(bigint,uuid,text)',null),
  ('20261208115254','Organiser draw preparation','public.tm_host_draw_preparation(uuid,bigint,text,jsonb)',null),
  ('20261208121701','Reviewed match scoring','public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)',null),
  ('20261208123022','Organiser court timetable','public.tm_host_schedule(uuid,bigint,text,jsonb)',null),
  ('20261208123634','Reviewed points awards','public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)',null),
  ('20261208125112','Group advancement','public.tm_host_group_qualification(uuid,bigint,text,jsonb)',null),
  ('20261208125511','Direct organiser scoring','public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)',null),
  ('20261208132946','Opening pairings','public.tm_opening_pairing(bigint,uuid,text,jsonb,uuid)',null),
  ('20261208133702','Linked plates','public.native_manage_organisation_draw_plate(uuid,bigint,uuid,timestamptz,text,jsonb)',null),
  ('20261208134140','Native ranking edition source','public.get_admin_native_sapa_main_status()',null),
  ('20261208134153','Organiser frozen seeding','public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid)',null),
  ('20261208135745','Native public ranking editions','public.get_public_native_sapa_main_ranking_edition(text,integer)',null),
  ('20261208152547','Americano roster privacy','private.draw_rules_with_saved_roster(uuid,jsonb)',null),
  ('20261209064613','Division licence policy','private.tm_division_licence_optional(uuid)',null),
  ('20261209070857','Ranking review handoff','public.tm_rankings_handoff_status(bigint,uuid)',null),
  ('20261209115148','Assigned draw scoring','public.native_record_assigned_draw_result(bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean)',null),
  ('20261210053303','Assigned match scheduling','public.native_save_assigned_match_schedule(bigint,uuid,timestamptz,uuid,timestamptz,jsonb)',null),
  ('20261210064531','Completed-match retirement guard','public.native_record_draw_result(uuid,timestamptz,jsonb)','These scores already decide the match. Choose Played to save the result.'),
  ('20261210071849','Published booking removal and rebooking','public.native_remove_reviewed_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer)',null),
  ('20261210083931','Group tie review','public.tm_review_group_ties(bigint,uuid,uuid)',null),
  ('20261210092136','Group qualification reopening','public.tm_review_group_reopening(bigint,uuid,uuid)',null),
  ('20261210094228','Award player profile review','public.confirm_admin_native_award_profile_link(bigint,uuid,uuid,uuid,integer,bigint,text,text)',null),
  ('20261210095906','Current timetable after group qualification','private.tm_host_group_write(public.draws,public.tournament_schedules,jsonb,uuid[],jsonb)','published_revision=case when s.status='),
  ('20261210102450','Platform frozen seeding','private.tm_platform_native_seeding_allowed(bigint,text)',null),
  ('20261210105229','Unstarted main draw reopening','public.tm_review_unstarted_draw_reopening(bigint,uuid,uuid)',null),
  ('20261210111926','Verified paid entrant name alignment','private.registration_alignment_payment_metadata(jsonb)',null)
), migration_checks as (
  select m.version,m.area,m.routine,h.version is not null as recorded,
    coalesce(p.oid is not null and (m.body_anchor is null or strpos(p.prosrc,m.body_anchor)>0),false) as marker_present
  from migrations m
  left join supabase_migrations.schema_migrations h on h.version=m.version
  left join pg_catalog.pg_proc p on p.oid=to_regprocedure(m.routine)
), baseline_routines(signature, accepted_digests, volatility, security_definer, search_config) as (values
  ('private.permission_actor_active()',array['3d0fe2fa06ecc85a959445087727ac54'],'s',true,'search_path=""'),
  ('public.tm_confirm(bigint,uuid,text,jsonb,integer)',array['6ea986adfb6f8ab44044d5699360338c'],'v',true,'search_path=public'),
  ('public.tm_player_fingerprint(uuid)',array['176f4a1abe7b7a668ca6dda650fd6d9c'],'s',true,'search_path=public'),
  ('public.tm_save_draw(bigint,uuid,integer,jsonb)',array['94a0cf4801f1c53c201ffe370e0d8397'],'v',true,'search_path=public'),
  ('public.tm_publish_draw(bigint,uuid,timestamptz)',array['87439086cf6fd14e455e931b6d8f146b'],'v',true,'search_path=public'),
  ('public.tm_snapshot(bigint)',array['04ace81c76843843ee7a94422214dd42'],'s',true,'search_path=public'),
  ('public.get_event_points_sheet(bigint)',array['f08f4bb0422af2ef52ae3957f6feb3dc','e86e44841dc4e94739205b321acceba3'],'s',true,'search_path=""'),
  ('public.tm_record_result(bigint,uuid,timestamptz,jsonb)',array['cbd2a6b430b7dbbc68eb0c7238aef2f9'],'v',true,'search_path=public'),
  ('public.tm_capabilities(bigint)',array['04e33039b70b1d3b02a73e1ac406e516'],'s',true,'search_path=public'),
  ('public.tm_source_fingerprint(bigint)',array['965bef1eb794ef1b8b1944deb3daee21'],'s',true,'search_path=public'),
  ('public.tm_result_fingerprint(uuid)',array['6dcf3602db8336d9e87170991791f7ff'],'s',true,'search_path=public'),
  ('public.save_americano_draw(bigint,uuid,jsonb,text,timestamptz)',array['29b5a2ba760938bd1b2290c389ffcdda'],'v',false,'search_path=public'),
  ('public.tm_match_players(uuid)',array['bee913b0e907a8f2641b810d083c39bb'],'s',true,'search_path=public'),
  ('public.notification_match_recipients(uuid)',array['a329cdd2dbcce5859cc20762302af600'],'s',true,'search_path=public'),
  ('public.notification_match_state(uuid)',array['4ba80a1e01a014adc493a1f6ccfd245c'],'s',true,'search_path=public'),
  ('public.record_following_native_result(uuid,timestamptz)',array['7eb7d8eef7566fa682a7c6956e2c4974'],'v',true,'search_path=public'),
  ('public.following_tournament_changed()',array['a831b40e534817a27022d7ba187ece68'],'v',true,'search_path=public'),
  ('public.notify_draw_published()',array['0f91b680275f34f9b14f7da434dc014f'],'v',true,'search_path=public'),
  ('public.notify_followed_draw_published()',array['d49d0db1a75119a2f91948b31e93631b'],'v',true,'search_path=public')
), baseline_checks as (
  select r.signature,p.oid is not null as present,
    md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) as actual_digest,
    coalesce(p.prokind='f' and p.provolatile::text=r.volatility and p.prosecdef=r.security_definer
      and p.proconfig=array[r.search_config]
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=any(r.accepted_digests),false) as matches
  from baseline_routines r left join pg_catalog.pg_proc p on p.oid=to_regprocedure(r.signature)
), draw_triggers as (
  select t.tgname::text as name,t.tgenabled::text as enabled,t.tgtype as type,t.tgfoid::regprocedure::text as routine,
    t.tgattr::text as columns
  from pg_catalog.pg_trigger t where t.tgrelid=to_regclass('public.draws')
    and not t.tgisinternal and (t.tgtype & 16)<>0
), expected_triggers(name,routine,columns) as (values
  ('following_draw_changed','public.following_tournament_changed()',
     (select a.attnum::text from pg_catalog.pg_attribute a where a.attrelid=to_regclass('public.draws')
       and a.attname='status' and not a.attisdropped)),
  ('notify_draw_published','public.notify_draw_published()',''),
  ('notify_followed_draw_published','public.notify_followed_draw_published()','')
), trigger_check as (
  select (select count(*) from draw_triggers)=3 and (select count(*) from draw_triggers t join expected_triggers e
    using(name) where t.enabled='O' and t.type=21 and to_regprocedure(t.routine)=to_regprocedure(e.routine)
      and t.columns=e.columns)=3 as matches
)
select jsonb_build_object(
  'serverVersion',current_setting('server_version'),
  'readOnly',current_setting('transaction_read_only')='on',
  'stagingAdaptersPresent',to_regprocedure('public.tm_host_fixed_draw_preparation(uuid,bigint,text,jsonb)') is not null
    or to_regprocedure('public.tm_host_fixed_court_schedule(uuid,bigint,text,jsonb)') is not null
    or to_regclass('private.staging_fixed_pair_forward_events') is not null,
  'checkoutIntegrity',jsonb_build_object(
    'liveHistoryVersion',(select version from supabase_migrations.schema_migrations where version='20261111052200'),
    'repositoryHistoryVersion',(select version from supabase_migrations.schema_migrations where version='20261111043810'),
    'paymentGuardPresent',to_regprocedure('private.guard_payment_integrity()') is not null,
    'registrationGuardPresent',to_regprocedure('private.guard_registration_integrity()') is not null,
    'checkoutHoldsPresent',to_regclass('private.event_checkout_holds') is not null),
  'entrantNameAlignment',jsonb_build_object(
    'livePredecessorVersion',(select version from supabase_migrations.schema_migrations where version='20261120063246'),
    'installedPrivateDigest',(select md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))
      from pg_catalog.pg_proc p where p.oid=to_regprocedure('private.admin_align_registration_profile_name(bigint,uuid,bigint,text,jsonb)')),
    'receiptMetadataHelperPresent',to_regprocedure('private.registration_alignment_payment_metadata(jsonb)') is not null),
  'migrationEvidence',(select jsonb_agg(to_jsonb(m) order by version) from migration_checks m),
  'legacyBaseline',(select jsonb_agg(to_jsonb(b) order by signature) from baseline_checks b),
  'legacyDrawUpdateTriggersMatch',(select matches from trigger_check),
  'legacyStartRawMatches',exists(select from pg_catalog.pg_proc p
    where p.oid=to_regprocedure('public.tm_record_result(bigint,uuid,timestamptz,jsonb)')
      and md5(p.prosrc)='4bb4cfd0ac403fa17b7f14788dde2e21'),
  'legacyAccess',jsonb_build_object(
    'pointsReadableSignedOut',has_function_privilege('anon',to_regprocedure('public.get_event_points_sheet(bigint)'),'EXECUTE'),
    'resultsWriteSignedOut',has_function_privilege('anon',to_regprocedure('public.tm_record_result(bigint,uuid,timestamptz,jsonb)'),'EXECUTE'),
    'resultsWriteSignedIn',has_function_privilege('authenticated',to_regprocedure('public.tm_record_result(bigint,uuid,timestamptz,jsonb)'),'EXECUTE'),
    'resultsWriteService',has_function_privilege('service_role',to_regprocedure('public.tm_record_result(bigint,uuid,timestamptz,jsonb)'),'EXECUTE')),
  'americanoBackfillRows',(select count(*) from public.draws where scoring_rules ? 'americano')
) as tournament_release_preflight;
rollback;
