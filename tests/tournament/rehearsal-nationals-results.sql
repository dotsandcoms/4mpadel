-- Shared exact reviewed Nationals scores, receipts and finalisations after package 07.
create temporary table expected_results as
select (d.value->>'id')::uuid division_id, (r.value->>'matchId')::uuid match_id, r.value->'result' score,
  d.ordinality division_order, r.ordinality match_order
from nationals_scheduling_fixture, jsonb_array_elements(fixture->'divisions') with ordinality d(value, ordinality),
  jsonb_array_elements(d.value->'results') with ordinality r(value, ordinality);
create temporary table result_reviews (label text primary key, payload jsonb);
create temporary table result_receipts (match_id uuid primary key, actor_id uuid not null, receipt jsonb not null);
grant select on expected_results, result_reviews to authenticated;
grant select,insert on result_receipts to authenticated;
grant insert,update on result_reviews to authenticated;

create function pg_temp.match_review(match_id uuid, organiser boolean default false) returns jsonb language sql as $$
  with reviewed as materialized (select case when organiser then pg_temp.host_timetable('snapshot') else public.tm_snapshot(9981) end snapshot)
  select jsonb_build_object('draw',d,'match',m) from reviewed
    cross join lateral jsonb_array_elements(snapshot->'matches') m
    join lateral jsonb_array_elements(snapshot->'draws') d on d->>'id' = m->>'draw_id'
  where m->>'id' = match_id::text
$$;
create function pg_temp.reviewed_staff_result(review jsonb, score jsonb, target_event bigint default 9981) returns jsonb language sql as $$
  select public.tm_record_reviewed_result(target_event,(review#>>'{draw,id}')::uuid,(review#>>'{match,id}')::uuid,
    (review#>>'{draw,updated_at}')::timestamptz,(review#>>'{match,updated_at}')::timestamptz,score)
$$;
create function pg_temp.reviewed_host_result(review jsonb, score jsonb, target_event bigint default 9981) returns jsonb language sql as $$
  select public.native_record_reviewed_main_result(pg_temp.actor_id(101),target_event,(review#>>'{draw,id}')::uuid,
    (review#>>'{draw,updated_at}')::timestamptz,(review#>>'{match,id}')::uuid,(review#>>'{match,updated_at}')::timestamptz,score)
$$;
create function pg_temp.reviewed_live_result(review jsonb, score jsonb) returns jsonb language sql as $$
  select public.tm_record_live_score(9981,(review#>>'{draw,id}')::uuid,(review#>>'{match,id}')::uuid,
    (review#>>'{draw,updated_at}')::timestamptz,(review#>>'{match,updated_at}')::timestamptz,score)
$$;

create function pg_temp.score_nationals() returns void language plpgsql as $$
declare
  fixture record;
  reviewed jsonb;
  receipt jsonb;
  organiser boolean;
begin
  for fixture in select * from expected_results order by division_order,match_order loop
    organiser:=fixture.match_order%2=0;
    if organiser then
      perform pg_temp.claims(1,'organiser@example.test',1);
      reviewed:=pg_temp.match_review(fixture.match_id,true);
      receipt:=pg_temp.reviewed_host_result(reviewed,fixture.score);
      assert receipt->>'organisation_id'=pg_temp.actor_id(101)::text
        and receipt->>'event_id'='9981' and receipt->>'draw_id'=reviewed#>>'{draw,id}'
        and receipt->>'match_id'=fixture.match_id::text and receipt->>'status'='completed'
        and receipt->>'winner_entry_id'=fixture.score->>'winner' and receipt->>'updated_at' is not null,
        'Organiser result receipt changed for ' || fixture.match_id;
    else
      perform pg_temp.claims(4,'scorer@example.test',5);
      reviewed:=pg_temp.match_review(fixture.match_id);
      receipt:=pg_temp.reviewed_staff_result(reviewed,fixture.score);
      assert receipt->>'eventId'='9981' and receipt->>'drawId'=reviewed#>>'{draw,id}'
        and receipt->>'matchId'=fixture.match_id::text and receipt->>'status'='completed'
        and receipt->>'winnerEntryId'=fixture.score->>'winner' and receipt->>'updatedAt' is not null,
        'Staff result receipt changed for ' || fixture.match_id;
    end if;
    insert into result_receipts values (fixture.match_id,auth.uid(),receipt);
  end loop;
end $$;

create function pg_temp.assert_nationals_results() returns void language plpgsql as $$ begin
  assert (select count(*) from result_receipts)=113 and (select count(distinct actor_id) from result_receipts)=2;
  assert (select count(*) from result_receipts r join public.draw_matches m on m.id=r.match_id
    where m.status='completed' and m.actual_finish is not null)=113;
  assert (select count(*) from public.tournament_schedules s cross join lateral jsonb_each(s.published_assignments) booking
    join public.draw_matches m on m.id::text=booking.key where s.event_id=9981
    and (m.court_name,m.scheduled_start,m.scheduled_end)=(booking.value->>'court_name',
      (booking.value->>'scheduled_start')::timestamptz,(booking.value->>'scheduled_end')::timestamptz))=113;
  assert (select count(*) from nationals_scheduling_fixture,
    jsonb_array_elements_text(fixture->'automatic') automatic(id) join public.draw_matches m on m.id::text=automatic.id
    where m.status in ('walkover','cancelled') and m.scheduled_start is null)=13;
  assert (select count(*) from public.draw_match_sets s join expected_results r on r.match_id=s.match_id)=226;
  assert not exists (
    select from expected_results r cross join lateral jsonb_array_elements(r.score->'sets') with ordinality expected(value,n)
    left join public.draw_match_sets actual on actual.set_number=expected.n and actual.match_id=r.match_id
    where jsonb_build_array(actual.entry_one_games,actual.entry_two_games) is distinct from expected.value->'games'
  );
  assert not exists (
    select from nationals_scheduling_fixture, jsonb_array_elements(fixture->'divisions') division,
      jsonb_to_recordset(division->'expected') expected(id uuid,status text,winner_entry_id uuid,loser_entry_id uuid)
      left join public.draw_matches m on m.id=expected.id
    where (m.status,m.winner_entry_id,m.loser_entry_id) is distinct from (expected.status,expected.winner_entry_id,expected.loser_entry_id)
  ), 'The reviewed RPCs did not store every expected winner and loser route';
  assert (select count(*) from public.draw_match_audit a join result_receipts r on r.match_id=a.match_id and a.action='score_recorded'
    join auth.users u on u.id=r.actor_id where lower(a.actor_email)=lower(u.email))=113;
end $$;

create function pg_temp.finalise_nationals() returns void language plpgsql as $$
declare
  division uuid;
  review jsonb;
  receipt jsonb;
begin
  for division in select distinct division_id from expected_results order by division_id loop
    review:=public.tm_review_division_finalisation(9981,division);
    assert review->>'eventId'='9981' and review->>'divisionId'=division::text and length(review->>'fingerprint')>=32;
    receipt:=public.tm_finalise_reviewed_division(9981,division,review->>'fingerprint');
    assert receipt=review;
    assert public.tm_finalise_reviewed_division(9981,division,review->>'fingerprint')=receipt;
  end loop;
  assert (select count(*) from jsonb_array_elements(public.tm_snapshot(9981)->'finalisations') f where f->>'valid'='true')=4;
end $$;
