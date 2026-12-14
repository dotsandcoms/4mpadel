\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_staging_paid_checkout_test' or inet_server_addr() is not null
    or current_setting('fourm.disposable_fixture',true) is distinct from 'on' then
    raise exception 'Use the isolated paid tournament replay database.' using errcode='55000';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
set local timezone='UTC';
do $review_reader_permissions$
begin
  assert not exists (
    select from (values ('public.tm_rankings_handoff_status(bigint,uuid)'),
      ('public.list_admin_rankings_handoffs(integer,timestamptz,uuid)')) as readers(signature)
    where not has_function_privilege('authenticated', readers.signature, 'EXECUTE')
      or has_function_privilege('anon', readers.signature, 'EXECUTE')
      or has_function_privilege('service_role', readers.signature, 'EXECUTE')
  ), 'Only signed-in clients should reach the ranking handoff routines';
end
$review_reader_permissions$;

create temp table paid_competition_scope on commit drop as
select c.id as event_id,v.id as division_id,c.organisation_id,c.end_date as play_day,
  c.event_name,v.name as division_name,
  :'fixture_owner_id'::uuid as owner_id,:'fixture_scorer_id'::uuid as scorer_id,:'fixture_platform_id'::uuid as platform_id
from public.calendar c join public.tournament_divisions v on v.event_id=c.id
join public.ranking_tiers t on t.id=v.ranking_tier_id
where c.id=:'fixture_event_id'::bigint and v.id=:'fixture_division_id'::uuid and c.organisation_id=:'fixture_org_id'::uuid
  and c.is_visible is true and c.event_status='active' and c.registration_access='public'
  and c.registration_closes_at<=now() and v.entries_close_at<=now() and c.allow_payments_after_close is false
  and c.end_date=(now() at time zone 'Africa/Johannesburg')::date
  and v.name='Men Open' and v.entry_limit=4 and v.license_required and t.code='gold' and v.ranking_category=1;
grant select on paid_competition_scope to authenticated,anon;

create temp table paid_competition_actors on commit drop as
select a.actor,u.email,jsonb_build_object('role','authenticated','sub',u.id,'email',u.email,'session_id',s.id) as claims
from paid_competition_scope scope cross join lateral
  (values ('owner',scope.owner_id),('scorer',scope.scorer_id),('platform',scope.platform_id)) a(actor,actor_id)
join auth.users u on u.id=a.actor_id join auth.sessions s on s.user_id=u.id
where u.deleted_at is null and (s.not_after is null or s.not_after>now());
grant select on paid_competition_actors to authenticated;

create function pg_temp.paid_competition_claims(p_actor text) returns void language plpgsql as $$
declare claims_for_actor jsonb;
begin
  select a.claims into strict claims_for_actor from paid_competition_actors a where a.actor=p_actor;
  perform set_config('request.jwt.claims',claims_for_actor::text,true);
end $$;

create temp table paid_competition_teams on commit drop as
select row_number() over (order by r.email)::integer as team_no,gen_random_uuid() as entry_id,
  r.id as registration_id, r.email as first_email, peer.email as second_email,
  first_player.id as first_player_id,second_player.id as second_player_id,r.payment_status
from paid_competition_scope scope join public.event_registrations r
  on r.event_id=scope.event_id and r.division_id=scope.division_id
join public.event_registrations peer on peer.event_id=r.event_id and peer.division_id=r.division_id
  and peer.email=r.partner_email and peer.partner_email=r.email and peer.full_name=r.partner_name and peer.partner_name=r.full_name
join public.players first_player on first_player.email=r.email
join public.players second_player on second_player.email=peer.email
where r.email<peer.email and r.is_test and peer.is_test and r.status='registered' and peer.status='registered'
  and r.payment_status in ('paid','comped') and r.payment_status=peer.payment_status
  and r.payment_status=r.partner_payment_status and peer.payment_status=peer.partner_payment_status;
grant select on paid_competition_teams to authenticated;

create temp table paid_competition_matches on commit drop as
select row_number,gen_random_uuid() as match_id,round_number,bracket_position,court_name,start_time,end_time
from (values (1,1,1,'Court 1',time '09:00',time '09:45'),(2,1,2,'Court 2',time '09:00',time '09:45'),
  (3,2,1,'Court 1',time '10:10',time '10:55')) planned(row_number,round_number,bracket_position,court_name,start_time,end_time);
grant select on paid_competition_matches to authenticated;

create temp table paid_competition_before on commit drop as
select
  (select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.id) from public.event_registrations r
    where r.event_id=scope.event_id) as roster,
  (select jsonb_agg(jsonb_build_array(to_jsonb(p),p.xmin::text) order by p.id) from public.payments p
    where p.event_id=scope.event_id) as ledger,
  (select jsonb_agg(jsonb_build_array(to_jsonb(g),g.xmin::text) order by g.id) from public.event_access_grants g
    where g.event_id=scope.event_id) as grants,
  (select jsonb_agg(jsonb_build_array(to_jsonb(a),a.xmin::text) order by a.id) from public.player_ranking_points a
    where a.event_id=9981) as nationals_awards,
  public.get_event_points_sheet(9981) as nationals_public
from paid_competition_scope scope;
grant select(nationals_public) on paid_competition_before to anon;

do $prepared$
declare event_scope paid_competition_scope;
begin
  select * into strict event_scope from paid_competition_scope;
  assert (select count(*)=3 and count(distinct claims->>'sub')=3 from paid_competition_actors);
  assert (select count(*)=8 and bool_and(is_test and status='registered') from public.event_registrations where event_id=event_scope.event_id);
  assert (select count(*)=4 and count(*) filter(where payment_status='paid')=1 and count(*) filter(where payment_status='comped')=3
    from paid_competition_teams),'The real handoff roster must supply one paid team and three complimentary teams';
  assert (select payment_status='paid' from paid_competition_teams where team_no=1);
  assert (select count(*)=1 and bool_and(is_test and status='success' and metadata->>'registrations_persisted'='true')
    from public.payments where event_id=event_scope.event_id);
  assert (select count(*)=2 and bool_and(state='converted') from private.event_checkout_holds where event_id=event_scope.event_id);
  assert (select jsonb_array_length(nationals_awards)=94
    and jsonb_array_length(nationals_public#>'{divisions,0,rows}')=94 from paid_competition_before);
end
$prepared$;

create function pg_temp.paid_competition_draw(p_action text,p_payload jsonb default '{}') returns jsonb
language sql as $$
  select public.tm_host_fixed_draw_preparation(organisation_id,event_id,p_action,p_payload) from paid_competition_scope
$$;
create function pg_temp.paid_competition_schedule(p_action text,p_payload jsonb default '{}') returns jsonb
language sql as $$
  select public.tm_host_fixed_court_schedule(organisation_id,event_id,p_action,p_payload) from paid_competition_scope
$$;

set local role authenticated;
select pg_temp.paid_competition_claims('owner') as fixture_claims \gset
do $draw_and_courts$
declare
  event_scope paid_competition_scope;
  draw_plan jsonb;
  schedule_plan jsonb;
  draw_id uuid;
  final_match uuid;
  draft jsonb;
  receipt jsonb;
  settings constant jsonb := '{"duration":45,"rest":20,"centreCourt":"Court 1"}';
begin
  select * into strict event_scope from paid_competition_scope;
  select match_id into strict final_match from paid_competition_matches where round_number=2;
  assert pg_temp.paid_competition_draw('snapshot')->>'organisationId'=event_scope.organisation_id::text;
  perform pg_temp.paid_competition_draw('confirm',jsonb_build_object('p_kind','players','p_division',event_scope.division_id,
    'p_expected',0,'p_payload','{}'::jsonb));
  perform pg_temp.paid_competition_draw('confirm',jsonb_build_object('p_kind','format_and_seeds','p_division',event_scope.division_id,
    'p_expected',1,'p_payload',jsonb_build_object(
      'configuration','{"format":"knockout","ranking_source":"active","sets_to_win":2,"seeded_team_count":4,"plate_mode":"none"}'::jsonb,
      'seeds',(select jsonb_agg(registration_id order by team_no) from paid_competition_teams))));

  -- A declared four-team test bracket exercises both advancement edges of
  -- the server's normal draw, save, publish and result paths.
  select jsonb_build_object('format','knockout','groups','[]'::jsonb,
    'entries',(select jsonb_agg(jsonb_build_object('id',entry_id,'source_registration_id',registration_id) order by team_no)
      from paid_competition_teams),
    'matches',jsonb_agg(jsonb_build_object('id',m.match_id,'stage','knockout','round_number',m.round_number,
      'bracket_position',m.bracket_position,'round_code',case when m.round_number=1 then 'SF' else 'F' end,
      'round_label',case when m.round_number=1 then 'Semifinal' else 'Final' end,
      'entry_one_id',one.entry_id,'entry_two_id',two.entry_id,
      'winner_to_match_id',case when m.round_number=1 then final_match end,
      'winner_to_slot',case when m.round_number=1 then m.bracket_position end) order by m.row_number))
  into draw_plan from paid_competition_matches m
  left join paid_competition_teams one on m.round_number=1 and one.team_no=m.bracket_position
  left join paid_competition_teams two on m.round_number=1 and two.team_no=5-m.bracket_position;
  receipt:=pg_temp.paid_competition_draw('save_draw',jsonb_build_object('p_division',event_scope.division_id,
    'p_expected',3,'p_draw_token',null,'p_draw',draw_plan));
  draw_id:=(receipt->>'drawId')::uuid;
  assert draw_id is not null;

  perform pg_temp.paid_competition_schedule('save_availability',jsonb_build_object('p_expected',0,
    'p_source',pg_temp.paid_competition_schedule('snapshot')->>'sourceFingerprint','p_settings',settings,
    'p_days',jsonb_build_array(jsonb_build_object('play_date',event_scope.play_day,'start_time','08:00',
      'end_time','17:00','courts_count',2,'is_active',true))));
  select jsonb_object_agg(m.match_id::text,jsonb_build_object('court_name',m.court_name,
    'scheduled_start',event_scope.play_day::text||'T'||m.start_time::text||'+02:00',
    'scheduled_end',event_scope.play_day::text||'T'||m.end_time::text||'+02:00','pinned',true))
  into schedule_plan from paid_competition_matches m;
  receipt:=pg_temp.paid_competition_schedule('save_schedule',jsonb_build_object('p_expected',0,
    'p_source',pg_temp.paid_competition_schedule('snapshot')->>'sourceFingerprint','p_settings',settings,
    'p_assignments',schedule_plan,'p_fixtures',(select jsonb_agg(jsonb_build_object('id',match_id,'draw_id',draw_id))
      from paid_competition_matches)));
  assert receipt->>'status'='draft';

  draft:=pg_temp.paid_competition_draw('snapshot')#>'{draws,0}';
  receipt:=pg_temp.paid_competition_draw('publish_draw',jsonb_build_object(
    'p_draw',draft->'id','p_expected',draft->>'updated_at','p_draw_token',draft->>'_review_token'));
  assert receipt->'drawId'=draft->'id';
  receipt:=pg_temp.paid_competition_schedule('publish_schedule',jsonb_build_object('p_expected',1,
    'p_source',pg_temp.paid_competition_schedule('snapshot')->>'sourceFingerprint'));
  assert receipt->>'status'='published' and receipt->>'revision'='1';
end
$draw_and_courts$;
reset role;

do $draw_evidence$
declare event_scope paid_competition_scope;
begin
  select * into strict event_scope from paid_competition_scope;
  assert (select count(*)=4 and bool_and(t.entry_id is not null and e.source_registration_id=t.registration_id
    and e.player_one_id=t.first_player_id and e.player_two_id=t.second_player_id) from public.draw_entries e
    join public.draws d on d.id=e.draw_id left join paid_competition_teams t on t.entry_id=e.id
    where d.event_id=event_scope.event_id and d.status='published');
  assert (select count(*)=3 and bool_and(m.status='scheduled' and m.court_name=p.court_name
    and m.scheduled_start=(event_scope.play_day+p.start_time) at time zone 'Africa/Johannesburg'
    and m.scheduled_end=(event_scope.play_day+p.end_time) at time zone 'Africa/Johannesburg')
    from public.draw_matches m join public.draws d on d.id=m.draw_id join paid_competition_matches p on p.match_id=m.id
    where d.event_id=event_scope.event_id);
end
$draw_evidence$;
\echo PASS: Four registered pairs entered a published bracket with three court bookings.

set local role authenticated;
select pg_temp.paid_competition_claims('scorer') as fixture_claims \gset
do $without_assignment$
declare event_scope paid_competition_scope;
begin
  select * into strict event_scope from paid_competition_scope;
  begin
    perform public.tm_snapshot(event_scope.event_id);
    raise exception 'A scorer without an assignment could open results';
  exception when insufficient_privilege then null;
  end;
end
$without_assignment$;

select pg_temp.paid_competition_claims('owner') as fixture_claims \gset
do $grant_scorer$
declare event_scope paid_competition_scope; scorer_email text; review jsonb; receipt jsonb;
begin
  select * into strict event_scope from paid_competition_scope;
  select email into strict scorer_email from paid_competition_actors where actor='scorer';
  review:=public.tm_host_scoring_access(event_scope.organisation_id,event_scope.event_id,
    'review_grant',jsonb_build_object('email',scorer_email));
  receipt:=public.tm_host_scoring_access(event_scope.organisation_id,event_scope.event_id,
    'grant',jsonb_build_object('email',scorer_email,'reviewToken',review->>'reviewToken'));
  assert receipt->>'status'='granted' and receipt->>'eventId'=event_scope.event_id::text;
end
$grant_scorer$;

select pg_temp.paid_competition_claims('scorer') as fixture_claims \gset
do $record_scores$
declare
  event_scope paid_competition_scope;
  plan paid_competition_matches;
  snapshot jsonb;
  target jsonb;
  active_draw jsonb;
  receipt jsonb;
  winning_entry uuid;
begin
  select * into strict event_scope from paid_competition_scope;
  snapshot:=public.tm_snapshot(event_scope.event_id);
  assert snapshot->'capabilities'='["results"]'::jsonb and snapshot->'registrations'='[]'::jsonb
    and snapshot->'players'='[]'::jsonb,'Scorers should see fixtures and scores without player records';
  begin
    perform public.tm_review_tournament_finish(event_scope.event_id,null);
    raise exception 'A scorer could open the organiser finish review';
  exception when insufficient_privilege then null;
  end;

  for plan in select * from paid_competition_matches order by row_number loop
    snapshot:=public.tm_snapshot(event_scope.event_id);
    select m into strict target from jsonb_array_elements(snapshot->'matches') m where m->>'id'=plan.match_id::text;
    assert target->>'status'='scheduled' and target->>'court_name'=plan.court_name;
    if plan.round_number=2 then
      assert target->>'entry_one_id'=(select entry_id::text from paid_competition_teams where team_no=1);
      assert target->>'entry_two_id'=(select entry_id::text from paid_competition_teams where team_no=2);
    end if;
    winning_entry:=(target->>'entry_one_id')::uuid;
    perform public.tm_record_result(event_scope.event_id,plan.match_id,(target->>'updated_at')::timestamptz,'{"kind":"live"}');
    snapshot:=public.tm_snapshot(event_scope.event_id);
    active_draw:=snapshot#>'{draws,0}';
    select m into strict target from jsonb_array_elements(snapshot->'matches') m where m->>'id'=plan.match_id::text;
    assert target->>'status'='in_progress';
    receipt:=public.tm_record_reviewed_result(event_scope.event_id,(active_draw->>'id')::uuid,plan.match_id,
      (active_draw->>'updated_at')::timestamptz,(target->>'updated_at')::timestamptz,
      jsonb_build_object('kind','played','winner',winning_entry,'sets','[{"games":[6,3]},{"games":[6,4]}]'::jsonb));
    assert receipt->>'status'='completed' and receipt->>'winnerEntryId'=winning_entry::text;
  end loop;
end
$record_scores$;

select pg_temp.paid_competition_claims('owner') as fixture_claims \gset
do $finish$
declare
  event_scope paid_competition_scope;
  scorer_email text;
  review jsonb;
  receipt jsonb;
  ranking_status jsonb;
  ranking_row jsonb;
begin
  select * into strict event_scope from paid_competition_scope;
  assert public.tm_review_tournament_finish(event_scope.event_id,event_scope.organisation_id)->>'state'='needs-finalisation';
  review:=public.tm_host_division_finalisation(event_scope.organisation_id,event_scope.event_id,event_scope.division_id);
  receipt:=public.tm_host_division_finalisation(event_scope.organisation_id,event_scope.event_id,event_scope.division_id,review->>'fingerprint');
  assert receipt=review;
  assert pg_temp.paid_competition_schedule('snapshot')#>>'{finalisations,0,valid}'='true';
  review:=public.tm_review_tournament_finish(event_scope.event_id,event_scope.organisation_id);
  assert review->>'state'='ready';
  assert public.tm_rankings_handoff_status(event_scope.event_id,event_scope.organisation_id)
    =jsonb_build_object('eventId',event_scope.event_id::text,'rows','[]'::jsonb),
    'A finalised but unfinished tournament must not enter the ranking handoff';
  perform pg_temp.paid_competition_claims('platform');
  assert not exists (select from jsonb_array_elements(public.list_admin_rankings_handoffs()->'rows') entry
    where entry->>'eventId'=event_scope.event_id::text);
  perform pg_temp.paid_competition_claims('owner');

  receipt:=public.tm_finish_reviewed_tournament(event_scope.event_id,event_scope.organisation_id,review->>'reviewToken');
  assert receipt->>'state'='finished' and receipt->>'eventId'=event_scope.event_id::text;
  assert public.tm_finish_reviewed_tournament(event_scope.event_id,event_scope.organisation_id,review->>'reviewToken')=receipt;
  assert (pg_temp.paid_competition_schedule('snapshot')#>>'{tournamentFinish,finishedAt}')::timestamptz
    =(receipt->>'finishedAt')::timestamptz;
  ranking_status:=public.tm_rankings_handoff_status(event_scope.event_id,event_scope.organisation_id);
  assert ranking_status->>'eventId'=event_scope.event_id::text and jsonb_array_length(ranking_status->'rows')=1;
  ranking_row:=ranking_status#>'{rows,0}';
  assert ranking_row=jsonb_build_object('eventId',event_scope.event_id::text,'divisionId',event_scope.division_id,
    'drawId',pg_temp.paid_competition_draw('snapshot')#>>'{draws,0,id}','eventName',event_scope.event_name,
    'divisionName',event_scope.division_name,'finishedAt',ranking_row->>'finishedAt',
    'format','knockout','state','awaiting_review');
  assert (ranking_row->>'finishedAt')::timestamptz=(receipt->>'finishedAt')::timestamptz;

  begin
    perform public.tm_rankings_handoff_status(event_scope.event_id,'00000000-0000-4000-8000-000000000102');
    raise exception 'An organiser could open the handoff in a different organisation';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.tm_rankings_handoff_status(event_scope.event_id);
    raise exception 'An organiser could open the handoff in platform scope';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.list_admin_rankings_handoffs();
    raise exception 'An organiser could read the platform handoff queue';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.paid_competition_claims('scorer');
  begin
    perform public.tm_rankings_handoff_status(event_scope.event_id,event_scope.organisation_id);
    raise exception 'An assigned results-only scorer could read the handoff';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.list_admin_rankings_handoffs();
    raise exception 'An assigned scorer could read the platform handoff queue';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.paid_competition_claims('platform');
  assert (select count(*)=1 from jsonb_array_elements(public.list_admin_rankings_handoffs()->'rows') entry
    where entry=ranking_row), 'Finishing must automatically make this exact division available for platform review';
  assert public.tm_rankings_handoff_status(event_scope.event_id)=ranking_status;
  perform pg_temp.paid_competition_claims('owner');

  select email into strict scorer_email from paid_competition_actors where actor='scorer';
  review:=public.tm_host_scoring_access(event_scope.organisation_id,event_scope.event_id,
    'review_revoke',jsonb_build_object('email',scorer_email));
  receipt:=public.tm_host_scoring_access(event_scope.organisation_id,event_scope.event_id,
    'revoke',jsonb_build_object('email',scorer_email,'reviewToken',review->>'reviewToken'));
  assert receipt->>'status'='revoked';
end
$finish$;
select pg_temp.paid_competition_claims('scorer') as fixture_claims \gset
do $revoked$
declare event_scope paid_competition_scope;
begin
  select * into strict event_scope from paid_competition_scope;
  begin
    perform public.tm_snapshot(event_scope.event_id);
    raise exception 'A revoked scorer could open results';
  exception when insufficient_privilege then null;
  end;
end
$revoked$;
reset role;
\echo PASS: A scoped scorer advanced both semifinal winners and scored the final; the organiser finished the tournament.

create temp table paid_competition_award_scope on commit drop as
select d.id as draw_id,d.event_id,d.division_id from paid_competition_scope scope join public.draws d
on d.event_id=scope.event_id and d.division_id=scope.division_id where d.draw_kind='main' and d.status='completed';
grant select on paid_competition_award_scope to authenticated;
create temp table paid_competition_expected_awards on commit drop as
select p.id,p.name,
  case t.team_no when 1 then 1000 when 2 then 600 else 360 end as points
from paid_competition_teams t join public.players p on p.id in (t.first_player_id,t.second_player_id);
grant select(name,points) on paid_competition_expected_awards to anon;

-- A real score correction invalidates finalisation after the event has finished.
savepoint ranking_handoff_corrected_result;
set local role authenticated;
select pg_temp.paid_competition_claims('platform') as fixture_claims \gset
do $correct_ranked_final$
declare
  award_scope paid_competition_award_scope;
  snapshot jsonb;
  current_draw jsonb;
  current_match jsonb;
  match_to_correct uuid;
  receipt jsonb;
begin
  select * into strict award_scope from paid_competition_award_scope;
  select match_id into strict match_to_correct from paid_competition_matches where round_number=2;
  snapshot:=public.tm_snapshot(award_scope.event_id);
  select d into strict current_draw from jsonb_array_elements(snapshot->'draws') d where d->>'id'=award_scope.draw_id::text;
  select m into strict current_match from jsonb_array_elements(snapshot->'matches') m where m->>'id'=match_to_correct::text;
  receipt:=public.tm_record_reviewed_result(award_scope.event_id,award_scope.draw_id,match_to_correct,
    (current_draw->>'updated_at')::timestamptz,(current_match->>'updated_at')::timestamptz,
    jsonb_build_object('kind','played','winner',current_match->>'winner_entry_id','reason','Reviewed signed final scorecard',
      'sets','[{"games":[6,2]},{"games":[6,4]}]'::jsonb));
  assert receipt->>'status'='completed';
  assert public.tm_rankings_handoff_status(award_scope.event_id)#>>'{rows,0,state}'='needs_finalisation';
  assert exists (select from jsonb_array_elements(public.list_admin_rankings_handoffs()->'rows') entry
    where entry->>'eventId'=award_scope.event_id::text and entry->>'state'='needs_finalisation');
end
$correct_ranked_final$;
reset role;
rollback to ranking_handoff_corrected_result;

-- The fictional Bronze category 4 deliberately has no official rules.
savepoint ranking_handoff_missing_rules;
select pg_temp.paid_competition_claims('platform') as fixture_claims \gset
update public.tournament_divisions v set ranking_tier_id=t.id,ranking_category=4
from paid_competition_scope scope,public.ranking_tiers t where v.id=scope.division_id and t.code='bronze';
set local role authenticated;
do $blocked_ranked_division$
declare award_scope paid_competition_award_scope; review jsonb;
begin
  select * into strict award_scope from paid_competition_award_scope;
  assert public.tm_rankings_handoff_status(award_scope.event_id)#>>'{rows,0,state}'='needs_review';
  review:=public.review_admin_native_ranking_awards(award_scope.event_id,award_scope.division_id,award_scope.draw_id,'{}');
  assert review->>'state'='blocked' and review->>'reviewToken' is null;
end
$blocked_ranked_division$;
reset role;
rollback to ranking_handoff_missing_rules;

-- The final result is public, while points remain absent until award review.
select set_config('request.jwt.claims','{}',true) as signed_out \gset
set local role anon;
do $$ begin
  assert (select public.get_event_points_sheet(event_id) is null from paid_competition_scope);
  begin
    perform public.tm_rankings_handoff_status(event_id,organisation_id) from paid_competition_scope;
    raise exception 'A signed-out user could read the organiser handoff';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.list_admin_rankings_handoffs();
    raise exception 'A signed-out user could read the platform handoff queue';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set local role authenticated;
select pg_temp.paid_competition_claims('owner') as fixture_claims \gset
do $organiser_awards$
declare award_scope paid_competition_award_scope;
begin
  select * into strict award_scope from paid_competition_award_scope;
  begin
    perform public.review_admin_native_ranking_awards(award_scope.event_id,award_scope.division_id,award_scope.draw_id,'{}');
    raise exception 'The organiser could bypass platform award review';
  exception when insufficient_privilege then null;
  end;
end
$organiser_awards$;
select pg_temp.paid_competition_claims('platform') as fixture_claims \gset
do $platform_awards$
declare award_scope paid_competition_award_scope; review jsonb; receipt jsonb; token uuid;
begin
  select * into strict award_scope from paid_competition_award_scope;
  review:=public.review_admin_native_ranking_awards(award_scope.event_id,award_scope.division_id,award_scope.draw_id,'{}');
  assert review->>'state'='ready',review::text;
  token:=(review->>'reviewToken')::uuid;
  assert (select public.tm_rankings_handoff_status(award_scope.event_id)#>>'{rows,0,state}')='awaiting_review',
    'Opening a review must not mark the ranking awards recorded';
  receipt:=public.confirm_admin_native_ranking_awards(award_scope.event_id,award_scope.division_id,award_scope.draw_id,token);
  assert receipt->>'awardCount'='8',receipt::text;
  assert receipt=public.confirm_admin_native_ranking_awards(award_scope.event_id,award_scope.division_id,award_scope.draw_id,token);
  assert (select count(*)=1 from jsonb_array_elements(public.list_admin_rankings_handoffs()->'rows') entry
    where entry->>'eventId'=award_scope.event_id::text and entry->>'state'='recorded'),
    'The platform handoff must distinguish recorded awards from work waiting for review';
end
$platform_awards$;
select pg_temp.paid_competition_claims('owner') as fixture_claims \gset
do $$ begin
  assert (select public.tm_rankings_handoff_status(event_id,organisation_id)#>>'{rows,0,state}'='recorded'
    from paid_competition_scope);
end $$;
reset role;

select set_config('request.jwt.claims','{}',true) as signed_out \gset
set local role anon;
do $signed_out_points$
declare sheet jsonb;
begin
  select public.get_event_points_sheet(event_id) into strict sheet from paid_competition_scope;
  assert jsonb_array_length(sheet->'divisions')=1 and sheet#>>'{divisions,0,name}'='Men Open';
  assert jsonb_array_length(sheet#>'{divisions,0,rows}')=8;
  assert not exists (
    (select r#>>'{players,0}',(r->>'points')::integer from jsonb_array_elements(sheet#>'{divisions,0,rows}') r)
    except all (select name,points from paid_competition_expected_awards)
  ), 'The signed-out Gold awards differ from the four recorded team placements';
  assert sheet::text not like '%@example.test%';
  assert (select public.get_event_points_sheet(9981)=nationals_public from paid_competition_before);
end
$signed_out_points$;
reset role;

do $preservation$
declare event_scope paid_competition_scope; original paid_competition_before;
begin
  select * into strict event_scope from paid_competition_scope;
  select * into strict original from paid_competition_before;
  assert (select count(*)=8 and count(distinct a.player_id)=8 and bool_and(a.points=e.points and a.reversal_of is null)
    from public.player_ranking_points a left join paid_competition_expected_awards e on e.id=a.player_id
    where a.event_id=event_scope.event_id);
  assert (select count(*)=6 from public.draw_match_sets s join paid_competition_matches m on m.match_id=s.match_id);
  assert (select count(*)=1 from public.tournament_audit
    where event_id=event_scope.event_id and action='tournament.finished');
  assert not exists(select from public.tournament_access where event_id=event_scope.event_id and user_id=event_scope.scorer_id);
  assert original.roster=(select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.id)
    from public.event_registrations r where r.event_id=event_scope.event_id);
  assert original.ledger=(select jsonb_agg(jsonb_build_array(to_jsonb(p),p.xmin::text) order by p.id)
    from public.payments p where p.event_id=event_scope.event_id);
  assert original.grants=(select jsonb_agg(jsonb_build_array(to_jsonb(g),g.xmin::text) order by g.id)
    from public.event_access_grants g where g.event_id=event_scope.event_id);
  assert original.nationals_awards=(select jsonb_agg(jsonb_build_array(to_jsonb(a),a.xmin::text) order by a.id)
    from public.player_ranking_points a where a.event_id=9981);
end
$preservation$;
commit;
\echo PASS: Eight exact Gold awards appeared signed out; the paid roster, receipt, access grants and 94 Nationals awards stayed intact.

-- Model the status RPC's read-write POST because the pinned Staging permission
-- check locks Calendar and membership rows. Repeated status reads write no data.
create function pg_temp.paid_ranking_handoff_evidence(p_event bigint) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_array(
    (select jsonb_build_array(to_jsonb(f),f.xmin::text) from private.tournament_finishes f where f.event_id=p_event),
    (select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.token)
      from private.admin_native_ranking_award_reviews r where r.event_id=p_event),
    (select jsonb_agg(jsonb_build_array(to_jsonb(a),a.xmin::text) order by a.id)
      from public.player_ranking_points a where a.event_id=p_event),
    (select jsonb_agg(jsonb_build_array(to_jsonb(a),a.xmin::text) order by a.id)
      from public.tournament_audit a where a.event_id=p_event)
  )
$$;

begin;
select pg_temp.paid_ranking_handoff_evidence(:'fixture_event_id'::bigint) as before_handoff_read \gset
select set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',u.id,
  'email',u.email,'session_id',s.id)::text,true) as owner_handoff_claims
from auth.users u join auth.sessions s on s.user_id=u.id
where u.id=:'fixture_owner_id'::uuid and u.deleted_at is null and (s.not_after is null or s.not_after>now()) \gset
set local role authenticated;
select public.tm_rankings_handoff_status(:'fixture_event_id'::bigint,:'fixture_org_id'::uuid) as owner_status \gset
select public.tm_rankings_handoff_status(:'fixture_event_id'::bigint,:'fixture_org_id'::uuid) as repeated_owner_status \gset
reset role;
select :'owner_status'::jsonb=:'repeated_owner_status'::jsonb and :'owner_status'::jsonb#>>'{rows,0,state}'='recorded'
  and :'before_handoff_read'::jsonb=pg_temp.paid_ranking_handoff_evidence(:'fixture_event_id'::bigint)
  as verified_no_status_writes \gset
\if :verified_no_status_writes
\else
do $$ begin raise exception 'The rankings status read changed the finish, review, award or audit records'; end $$;
\endif
rollback;

-- The platform queue is STABLE and can execute in a read-only transaction.
begin read only;
select set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',u.id,
  'email',u.email,'session_id',s.id)::text,true) as platform_readonly_claims
from auth.users u join auth.sessions s on s.user_id=u.id
where u.id=:'fixture_platform_id'::uuid and u.deleted_at is null and (s.not_after is null or s.not_after>now()) \gset
set local role authenticated;
select exists (select from jsonb_array_elements(public.list_admin_rankings_handoffs()->'rows') entry
  where entry->>'eventId'=:'fixture_event_id' and entry->>'divisionId'=:'fixture_division_id'
    and entry->>'state'='recorded') as verified_readonly_handoff \gset
\if :verified_readonly_handoff
\else
do $$ begin raise exception 'Read-only rankings handoff did not find the recorded outcome'; end $$;
\endif
rollback;
\echo PASS: The automatic rankings handoff enforced roles, reflected scores and confirmed awards, and left records unchanged when read.
