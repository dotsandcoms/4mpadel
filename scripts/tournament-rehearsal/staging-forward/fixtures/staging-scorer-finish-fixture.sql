-- Append to the disposable draw/schedule bridge fixture after publication.
\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_rehearsal_finish_tournament_test' or inet_server_addr() is not null
    or to_regprocedure('pg_temp.forward_claims(integer,text,integer)') is null then
    raise exception 'Use the disposable staging-scoped tournament rehearsal';
  end if;
end $$;

-- Verified on hosted staging. The archived model starts without this column.
alter table auth.users add column email_confirmed_at timestamptz;
update auth.users set email_confirmed_at=now() where id=pg_temp.actor_id(1);
insert into auth.users(id,email,email_confirmed_at) values
  (pg_temp.actor_id(21),'bridge-scorer@example.test',now()),
  (pg_temp.actor_id(22),'bridge-unconfirmed@example.test',null);
insert into auth.sessions(id,user_id,not_after) values
  (pg_temp.session_id(21),pg_temp.actor_id(21),null),
  (pg_temp.session_id(22),pg_temp.actor_id(21),now()-interval '1 minute'),
  (pg_temp.session_id(23),pg_temp.actor_id(1),null);

create temporary table stage_scorer_legacy_routines as
select p.oid,p.proacl,p.proowner,p.proconfig,p.prosecdef,p.proargnames,p.prosrc,
  p.oid not in('public.tm_capabilities(bigint)'::regprocedure,'public.tm_snapshot(bigint)'::regprocedure,
    'private.tm_fixed_draw_snapshot(public.calendar,uuid)'::regprocedure) as same_body
from pg_proc p where p.oid in(
  'public.tm_capabilities(bigint)'::regprocedure,'public.tm_snapshot(bigint)'::regprocedure,
  'public.tm_host_draw_preparation(uuid,bigint,text,jsonb)'::regprocedure,
  'public.tm_host_schedule(uuid,bigint,text,jsonb)'::regprocedure,
  'private.tm_fixed_draw_snapshot(public.calendar,uuid)'::regprocedure,
  'public.tm_record_result(bigint,uuid,timestamptz,jsonb)'::regprocedure,
  'public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)'::regprocedure,
  'public.tm_host_scoring_access(uuid,bigint,text,jsonb)'::regprocedure,
  'public.tm_host_division_finalisation(uuid,bigint,uuid,text)'::regprocedure,
  'public.tm_review_tournament_finish(bigint,uuid)'::regprocedure,
  'public.tm_finish_reviewed_tournament(bigint,uuid,text)'::regprocedure,
  'public.get_event_points_sheet(bigint)'::regprocedure);
create temporary table stage_baseline_scorer_snapshot as select null::jsonb snapshot;
grant select,update on stage_baseline_scorer_snapshot to authenticated;
set local role authenticated;
select pg_temp.forward_claims(4,'scorer@example.test',5) as prior_claims \gset
update stage_baseline_scorer_snapshot set snapshot=public.tm_snapshot(9981);
reset role;

\i :staging_scorer_finish_migration
do $$begin
  assert not exists(select from stage_scorer_legacy_routines old left join pg_proc p on p.oid=old.oid
    where p.oid is null or (p.proacl,p.proowner,p.proconfig,p.prosecdef,p.proargnames)
      is distinct from (old.proacl,old.proowner,old.proconfig,old.prosecdef,old.proargnames)
      or (old.same_body and p.prosrc is distinct from old.prosrc));
  assert (select existing_rows from forward_before)=pg_temp.forward_existing_evidence();
  assert not has_function_privilege('authenticated','private.tm_staging_opt_in_scorer(bigint)','execute');
  assert not has_function_privilege('anon','public.tm_review_tournament_finish(bigint,uuid)','execute');
end $$;

set local role authenticated;
select pg_temp.forward_claims(4,'scorer@example.test',5) as prior_claims \gset
do $$begin
  assert (select snapshot from stage_baseline_scorer_snapshot)=public.tm_snapshot(9981);
end $$;
select pg_temp.forward_claims(21,'bridge-scorer@example.test',21) as scorer_claims \gset
select pg_temp.schedule_error($$select public.tm_snapshot(9951)$$,'42501');
select pg_temp.forward_claims(2,'foreign-owner@example.test',2) as foreign_claims \gset
select pg_temp.schedule_error($$select public.tm_review_tournament_finish(9951,pg_temp.actor_id(101))$$,'42501');
select pg_temp.forward_claims(1,'organiser@example.test',1) as organiser_claims \gset
do $$begin
  assert pg_temp.bridge_schedule('snapshot')->'tournamentFinish'='{"finishedAt":null}'::jsonb;
end $$;
select pg_temp.schedule_error($$select public.tm_host_scoring_access(pg_temp.actor_id(101),9951,
  'review_grant','{"email":"bridge-unconfirmed@example.test"}')$$,'P0002');
select public.tm_host_scoring_access(pg_temp.actor_id(101),9951,'review_grant',
  '{"email":"bridge-scorer@example.test"}')->>'reviewToken' as staged_scorer_token \gset
create temp table bridge_grant_token as select :'staged_scorer_token'::text token;
select pg_temp.forward_claims(1,'organiser@example.test',23) as wrong_organiser_session \gset
select pg_temp.schedule_error($$select public.tm_host_scoring_access(pg_temp.actor_id(101),9951,'grant',
  jsonb_build_object('email','bridge-scorer@example.test','reviewToken',token)) from bridge_grant_token$$,'40001');
select pg_temp.forward_claims(1,'organiser@example.test',1) as organiser_claims \gset
do $$ declare receipt jsonb;
begin
  receipt:=public.tm_host_scoring_access(pg_temp.actor_id(101),9951,'grant',
    jsonb_build_object('email','bridge-scorer@example.test','reviewToken',(select token from bridge_grant_token)));
  assert receipt->>'status'='granted' and receipt->>'eventId'='9951';
end $$;
reset role;

savepoint temporarily_hidden_opt_in_event;
update public.calendar set is_visible=false where id=9951;
set local role authenticated;
select pg_temp.forward_claims(21,'bridge-scorer@example.test',21) as scorer_claims \gset
do $$begin
  assert not exists(select from jsonb_array_elements(public.tm_list_events()) e where e->>'id'='9951');
end $$;
select pg_temp.schedule_error($$select public.tm_snapshot(9951)$$,'42501');
select pg_temp.schedule_error($$select public.tm_record_result(9951,pg_temp.actor_id(99513),now(),'{"kind":"live"}')$$,'42501');
select pg_temp.schedule_error($$select public.tm_record_reviewed_result(9951,null,null,null,null,
  '{"kind":"played","winner":"40000000-0000-4000-8000-000000000001"}')$$,'42501');
reset role;
rollback to temporarily_hidden_opt_in_event;

set local role authenticated;
select pg_temp.forward_claims(21,'bridge-scorer@example.test',22) as expired_scorer_claims \gset
select pg_temp.schedule_error($$select public.tm_snapshot(9951)$$,'42501');
select pg_temp.forward_claims(21,'bridge-scorer@example.test',21) as scorer_claims \gset
select pg_temp.schedule_error($$select pg_temp.bridge_schedule('snapshot')$$,'42501');
select pg_temp.schedule_error($$select public.tm_review_tournament_finish(9951,null)$$,'42501');
do $$declare snapshot jsonb; target jsonb; draw jsonb; receipt jsonb;
begin
  snapshot:=public.tm_snapshot(9951);
  assert snapshot->'capabilities'='["results"]'::jsonb and snapshot#>>'{event,is_visible}'='true';
  assert snapshot->'audit'='[]'::jsonb and snapshot->'settings'='{}'::jsonb and snapshot->'finalisations'='[]'::jsonb
    and snapshot->'playDays'='[]'::jsonb and snapshot->'registrations'='[]'::jsonb and snapshot->'players'='[]'::jsonb;
  assert not (snapshot->'entries'->0 ? 'snapshot');
  target:=snapshot->'matches'->0;
  assert target->>'id'=pg_temp.actor_id(99513)::text and target->>'status'='scheduled';
  perform public.tm_record_result(9951,pg_temp.actor_id(99513),(target->>'updated_at')::timestamptz,'{"kind":"live"}');
  snapshot:=public.tm_snapshot(9951);
  target:=snapshot->'matches'->0;
  draw:=snapshot->'draws'->0;
  assert target->>'status'='in_progress';
  receipt:=public.tm_record_reviewed_result(9951,(draw->>'id')::uuid,pg_temp.actor_id(99513),
    (draw->>'updated_at')::timestamptz,(target->>'updated_at')::timestamptz,
    jsonb_build_object('kind','played','winner',pg_temp.actor_id(99511),'sets','[{"games":[6,3]},{"games":[6,4]}]'::jsonb));
  assert receipt->>'status'='completed' and receipt->>'winnerEntryId'=pg_temp.actor_id(99511)::text;
end $$;

select pg_temp.forward_claims(1,'organiser@example.test',1) as organiser_claims \gset
do $$declare review jsonb; receipt jsonb;
begin
  review:=public.tm_review_tournament_finish(9951,pg_temp.actor_id(101));
  assert review->>'state'='needs-finalisation';
  review:=public.tm_host_division_finalisation(pg_temp.actor_id(101),9951,pg_temp.actor_id(99510));
  receipt:=public.tm_host_division_finalisation(pg_temp.actor_id(101),9951,pg_temp.actor_id(99510),review->>'fingerprint');
  assert receipt->>'fingerprint'=review->>'fingerprint';
  assert pg_temp.bridge_schedule('snapshot')#>>'{finalisations,0,valid}'='true';
  review:=public.tm_review_tournament_finish(9951,pg_temp.actor_id(101));
  assert review->>'state'='ready';
  receipt:=public.tm_finish_reviewed_tournament(9951,pg_temp.actor_id(101),review->>'reviewToken');
  assert receipt->>'state'='finished' and receipt->>'eventId'='9951';
  assert (pg_temp.bridge_schedule('snapshot')#>>'{tournamentFinish,finishedAt}')::timestamptz
    =(receipt->>'finishedAt')::timestamptz;
  assert public.tm_finish_reviewed_tournament(9951,pg_temp.actor_id(101),review->>'reviewToken')=receipt;
  review:=public.tm_host_scoring_access(pg_temp.actor_id(101),9951,'review_revoke','{"email":"bridge-scorer@example.test"}');
  receipt:=public.tm_host_scoring_access(pg_temp.actor_id(101),9951,'revoke',
    jsonb_build_object('email','bridge-scorer@example.test','reviewToken',review->>'reviewToken'));
  assert receipt->>'status'='revoked';
end $$;
select pg_temp.forward_claims(21,'bridge-scorer@example.test',21) as scorer_claims \gset
select pg_temp.schedule_error($$select public.tm_snapshot(9951)$$,'42501');
select pg_temp.schedule_error($$select public.tm_record_result(9951,pg_temp.actor_id(99513),now(),'{"kind":"live"}')$$,'42501');
reset role;

do $$begin
  assert (select existing_rows from forward_before)=pg_temp.forward_existing_evidence();
  assert (select count(*)=94 from public.player_ranking_points where event_id=9981);
  assert (select same_day_points from forward_before)=public.get_event_points_sheet(9981);
  assert (select count(*)=1 from private.tournament_finishes where event_id=9951);
  assert not exists(select from public.tournament_access where event_id=9951 and user_id=pg_temp.actor_id(21));
  assert (select count(*)=2 from public.draw_match_sets where match_id=pg_temp.actor_id(99513));
end $$;
\echo PASS: opted-in staging grant, private scorer readback, published result, owner finish and scorer revocation
