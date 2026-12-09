-- Run from the transaction in reviewed-tournament-finish.sql after installing
-- the current production-shaped catalogue and the guarded scorer release.
insert into public.calendar(id, event_name, start_date, end_date, is_manual, organisation_id, is_visible)
values (940033, 'Fictional delegated tournament', current_date, current_date, true, test_fixture.draw_object(101), false);
insert into public.tournament_divisions(id, event_id, name, format)
values (test_fixture.draw_object(203), 940033, 'Public Open', 'doubles'),
       (test_fixture.draw_object(204), 940033, 'Private draft', 'doubles');
insert into public.draws(id, event_id, division_id, draw_kind, format, status, scoring_rules)
values (test_fixture.draw_object(304), 940033, test_fixture.draw_object(203), 'main', 'knockout', 'published', '{"sets_to_win":2}'),
       (test_fixture.draw_object(305), 940033, test_fixture.draw_object(204), 'main', 'knockout', 'draft', '{"sets_to_win":2}');
insert into public.draw_entries(id, draw_id, team_name, player_one_name, player_two_name, snapshot)
values (test_fixture.draw_object(403), test_fixture.draw_object(304), 'Fictional Pair A', 'Fixture A1', 'Fixture A2', '{"contact":"redacted fixture value"}'),
       (test_fixture.draw_object(404), test_fixture.draw_object(304), 'Fictional Pair B', 'Fixture B1', 'Fixture B2', '{}'),
       (test_fixture.draw_object(405), test_fixture.draw_object(305), 'Unpublished fixture pair', 'Fixture draft player', null, '{}');
insert into public.draw_matches(id,draw_id,round_code,round_label,round_number,bracket_position,stage,status,entry_one_id,entry_two_id)
values (test_fixture.draw_object(503),test_fixture.draw_object(304),'final','Final',1,1,'knockout','scheduled',
        test_fixture.draw_object(403),test_fixture.draw_object(404)),
       (test_fixture.draw_object(504),test_fixture.draw_object(305),'final','Private final',1,1,'knockout','pending',
        test_fixture.draw_object(405),null);
insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games)
values(test_fixture.draw_object(504),1,2,3);
insert into public.tournament_schedules(event_id,source_fingerprint,status,published_revision)
values (940033, 'fixture', 'published', 1);

create function test_fixture.score_review(p_stage text, p_result jsonb, p_stale text default null) returns jsonb
language plpgsql as $$
declare
  draw_version timestamptz := (select updated_at from public.draws where id = test_fixture.draw_object(304));
  match_version timestamptz := (select updated_at from public.draw_matches where id = test_fixture.draw_object(503));
begin
  if p_stale = 'draw' then draw_version := draw_version - interval '1 second'; end if;
  if p_stale = 'match' then match_version := match_version - interval '1 second'; end if;
  if p_stage = 'live' then
    return public.tm_record_live_score(940033, test_fixture.draw_object(304), test_fixture.draw_object(503),
      draw_version, match_version, p_result);
  end if;
  return public.tm_record_reviewed_result(940033, test_fixture.draw_object(304), test_fixture.draw_object(503),
    draw_version, match_version, p_result);
end;
$$;
create function test_fixture.legacy_score(p_result jsonb, p_event bigint default 940033) returns void
language sql as $$
  select public.tm_record_result(p_event, test_fixture.draw_object(503),
    (select updated_at from public.draw_matches where id = test_fixture.draw_object(503)), p_result);
$$;

set role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_scoring_access(test_fixture.draw_object(101),940033,'review_grant',
  '{"email":"operator-7@example.invalid"}')->>'reviewToken' as scorer_grant \gset
select public.tm_host_scoring_access(test_fixture.draw_object(101),940033,'grant',
  jsonb_build_object('email','operator-7@example.invalid','reviewToken',:'scorer_grant'))->>'status'='granted' as scorer_granted \gset
\if :scorer_granted
\else
select 1/0;
\endif

select test_fixture.claims(7,7) as claims \gset
do $$ begin
  assert public.tm_list_events()='[]'::jsonb;
  assert public.tm_capabilities(940033)='{}'::text[];
end $$;
select test_fixture.expect_state('select public.tm_snapshot(940033)','42501');
select test_fixture.expect_state($query$select test_fixture.legacy_score('{"kind":"live"}')$query$,'42501');
reset role;

update public.calendar set is_visible = true where id = 940033;
set role authenticated;
select test_fixture.claims(7,7) as claims \gset
do $$
declare workspace jsonb := public.tm_snapshot(940033);
begin
  assert public.tm_list_events()#>>'{0,id}'='940033';
  assert jsonb_array_length(public.tm_list_events())=1;
  assert workspace#>'{event,is_visible}'='true'::jsonb;
  assert workspace->'capabilities'='["results"]'::jsonb;
  assert workspace->'audit'='[]'::jsonb and workspace->'registrations'='[]'::jsonb;
  assert workspace->'schedule'='null'::jsonb and workspace->'sets'='[]'::jsonb;
  assert jsonb_array_length(workspace->'draws')=1 and jsonb_array_length(workspace->'matches')=1;
  assert workspace#>'{entries,0,snapshot}' is null;
end $$;
select test_fixture.expect_state('select public.tm_snapshot(940031)','42501');
select test_fixture.expect_state($query$select test_fixture.legacy_score('{"kind":"live"}',940031)$query$,'42501');
select test_fixture.expect_state($query$select test_fixture.legacy_score('{"kind":"played"}')$query$,'42501');
select test_fixture.legacy_score('{"kind":"live"}');
select test_fixture.expect_state($query$select test_fixture.score_review('live',
  '{"kind":"live","winner":null,"sets":[{"games":[3,2]}]}','draw')$query$,'40001');
select test_fixture.expect_state($query$select test_fixture.score_review('live',
  '{"kind":"live","winner":null,"sets":[{"games":[3,2]}]}','match')$query$,'40001');
do $$
declare live jsonb;
declare result jsonb;
begin
  live := test_fixture.score_review('live','{"kind":"live","winner":null,"sets":[{"games":[7,6],"tiebreak":[7,4],"duration":40},{"games":[3,2]}]}');
  assert live->>'status'='in_progress' and live->>'matchId'=test_fixture.draw_object(503)::text;
  assert public.tm_snapshot(940033)#>>'{sets,0,entry_one_tiebreak}'='7';

  result := test_fixture.score_review('final',jsonb_build_object(
    'kind','played','winner',test_fixture.draw_object(403),
    'sets','[{"games":[7,6],"tiebreak":[7,4],"duration":40},{"games":[6,3]}]'::jsonb));
  assert result->>'status'='completed' and result->>'winnerEntryId'=test_fixture.draw_object(403)::text;
  assert public.tm_snapshot(940033)#>>'{sets,0,duration_minutes}'='40';
end $$;
select test_fixture.expect_state($query$select test_fixture.score_review('final',
  jsonb_build_object('kind','played','winner',test_fixture.draw_object(403),'sets','[]'::jsonb,'summary','[2,0]'::jsonb))$query$,'42501');
reset role;

-- A summary-only correction must invalidate a reviewed result even when the
-- winner stays the same. Keep the earlier detailed score fixture intact.
savepoint test_summary_revision;
set role authenticated;
select test_fixture.claims(6,6) as claims \gset
select test_fixture.score_review('final',jsonb_build_object(
  'kind','played','winner',test_fixture.draw_object(403),'sets','[]'::jsonb,'summary','[2,1]'::jsonb,
  'reason','Fictional summary verified by the platform operator.'));
reset role;
select public.tm_result_fingerprint(test_fixture.draw_object(203)) as prior_summary \gset
set role authenticated;
select test_fixture.score_review('final',jsonb_build_object(
  'kind','played','winner',test_fixture.draw_object(403),'sets','[]'::jsonb,'summary','[2,0]'::jsonb,
  'reason','Fictional summary correction.'));
reset role;
select public.tm_result_fingerprint(test_fixture.draw_object(203)) is distinct from :'prior_summary' as summary_changed \gset
\if :summary_changed
\else
select 1/0;
\endif
rollback to test_summary_revision;

-- Existing grants do not turn into unrestricted platform grants when a host
-- changes or a scorer's session expires. The original owner can still revoke.
update public.calendar set organisation_id=test_fixture.draw_object(102) where id=940033;
set role authenticated;
select test_fixture.claims(7,7) as claims \gset
select test_fixture.expect_state('select public.tm_snapshot(940033)','42501');
reset role;
update public.calendar set organisation_id=test_fixture.draw_object(101) where id=940033;
update auth.sessions set not_after=now()-interval '1 minute' where id=test_fixture.session(7);
set role authenticated;
select test_fixture.claims(7,7) as claims \gset
select test_fixture.expect_state('select public.tm_snapshot(940033)','42501');
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_scoring_access(test_fixture.draw_object(101),940033,'review_revoke',
  '{"email":"operator-7@example.invalid"}')->>'reviewToken' as scorer_revoke \gset
select public.tm_host_scoring_access(test_fixture.draw_object(101),940033,'revoke',
  jsonb_build_object('email','operator-7@example.invalid','reviewToken',:'scorer_revoke'))->>'status'='revoked' as scorer_revoked \gset
\if :scorer_revoked
\else
select 1/0;
\endif
select test_fixture.claims(7,7) as claims \gset
select test_fixture.expect_state('select public.tm_snapshot(940033)','42501');
reset role;

do $$ begin
  assert (select status='completed' and actual_start is not null and actual_finish is not null
          from public.draw_matches where id=test_fixture.draw_object(503));
  assert (select entry_one_tiebreak=7 and entry_two_tiebreak=4 and duration_minutes=40
          from public.draw_match_sets where match_id=test_fixture.draw_object(503) and set_number=1);
  assert (select sheet = public.get_event_points_sheet(940032) from baseline_points);
end $$;
-- Retire the redaction-test draft so the same event can complete.
update public.tournament_divisions set is_active = false, cancelled_at = now()
where id = test_fixture.draw_object(204);
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_division_finalisation(test_fixture.draw_object(101),940033,test_fixture.draw_object(203))
  ->>'fingerprint' as scored_division_review \gset
select public.tm_host_division_finalisation(test_fixture.draw_object(101),940033,test_fixture.draw_object(203),
  :'scored_division_review')->>'divisionId' = test_fixture.draw_object(203)::text as scored_division_finalised \gset
\if :scored_division_finalised
\else
select 1/0;
\endif
select public.tm_review_tournament_finish(940033,test_fixture.draw_object(101))->>'reviewToken' as scored_finish_review \gset
select public.tm_finish_reviewed_tournament(940033,test_fixture.draw_object(101),:'scored_finish_review')
  ->>'state' = 'finished' as scored_event_finished \gset
\if :scored_event_finished
\else
select 1/0;
\endif
reset role;

\echo Exact organiser grant, Start, live score, final score, revocation, and tournament finish passed.
