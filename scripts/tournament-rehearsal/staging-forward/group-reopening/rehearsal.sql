-- Included after Stage qualifies the fictional group draw and before scoring.
savepoint stage_group_reopening;

create temp table stage_reopening_evidence as
select (select (payload->>'p_draw')::uuid from connector_requests where label='scoped') draw_id,
    schedule.published_assignments bookings,
    (select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m
        join public.draws d on d.id=m.draw_id where d.event_id=10402 and m.stage='group') group_results
from public.tournament_schedules schedule where schedule.event_id=10402;
grant select on stage_reopening_evidence to authenticated;

create temp table stage_reopening_reviews(review jsonb);
grant select,insert on stage_reopening_reviews to authenticated;
create function pg_temp.stage_review_reopening(p_organisation uuid)
returns jsonb language sql as $$
    select public.tm_review_group_reopening(10402,e.draw_id,p_organisation) from stage_reopening_evidence e;
$$;
create function pg_temp.stage_confirm_reopening()
returns jsonb language sql as $$
    select public.tm_reopen_group_qualification(10402,e.draw_id,pg_temp.actor_id(101),r.review->>'reviewToken',
        'Correct a group score against the signed scorecard')
    from stage_reopening_evidence e cross join stage_reopening_reviews r;
$$;

set local role authenticated;
select pg_temp.forward_claims(2,'foreign-owner@example.test',2) as stage_reopening_foreign \gset
select pg_temp.schedule_error($$select pg_temp.stage_review_reopening(pg_temp.actor_id(101))$$,'42501');
select pg_temp.forward_claims(1,'organiser@example.test',1) as stage_reopening_owner \gset
insert into stage_reopening_reviews values (pg_temp.stage_review_reopening(pg_temp.actor_id(101)));
do $$ begin
    assert (select review @> '{"eventId":"10402","matchCount":3,"publishedBookingCount":3}'
        from stage_reopening_reviews);
end $$;
reset role;

savepoint stage_reopening_match_started;
update public.draw_matches set actual_start=clock_timestamp() where id=pg_temp.connector_id(51);
set local role authenticated;
select pg_temp.schedule_error('select pg_temp.stage_confirm_reopening()','40001');
reset role;
rollback to savepoint stage_reopening_match_started;

savepoint stage_reopening_timetable_changed;
update public.tournament_schedules set revision=revision+1 where event_id=10402;
set local role authenticated;
select pg_temp.schedule_error('select pg_temp.stage_confirm_reopening()','40001');
reset role;
rollback to savepoint stage_reopening_timetable_changed;

set local role authenticated;
do $$ begin
    assert pg_temp.stage_confirm_reopening() @> '{"eventId":"10402","reopened":true,"matchCount":3}';
end $$;
reset role;

do $$ begin
    assert not exists(select from public.draw_matches m join stage_reopening_evidence e on e.draw_id=m.draw_id
        where m.stage<>'group');
    assert (select e.group_results=(select jsonb_agg(to_jsonb(m) order by m.id)
        from public.draw_matches m where m.draw_id=e.draw_id and m.stage='group')
        from stage_reopening_evidence e);
    assert (select schedule.status='published' and schedule.revision=3 and schedule.published_revision=3
        and schedule.published_assignments->(e.draw_id||':future:r1-m1')=e.bookings->pg_temp.connector_id(51)::text
        and schedule.published_assignments->(e.draw_id||':future:r1-m2')=e.bookings->pg_temp.connector_id(52)::text
        and schedule.published_assignments->(e.draw_id||':future:r2-m1')=e.bookings->pg_temp.connector_id(53)::text
        and schedule.published_assignments->pg_temp.connector_id(41)::text=e.bookings->pg_temp.connector_id(41)::text
        and schedule.assignments=schedule.published_assignments
        from public.tournament_schedules schedule cross join stage_reopening_evidence e where schedule.event_id=10402);
end $$;

set local role authenticated;
select pg_temp.forward_claims(1,'organiser@example.test',1) as stage_reopening_owner \gset
do $stage_correct_and_qualify$
declare
    draw jsonb:=pg_temp.connector_draw('snapshot')#>'{draws,0}';
    match jsonb;
    request jsonb;
    replacements jsonb;
begin
    select m into strict match from jsonb_array_elements(pg_temp.connector_draw('snapshot')->'matches') m
        where m->>'id'=pg_temp.connector_id(41)::text;
    assert public.native_record_reviewed_main_result(pg_temp.actor_id(101),10402,(draw->>'id')::uuid,
        (draw->>'updated_at')::timestamptz,pg_temp.connector_id(41),(match->>'updated_at')::timestamptz,
        jsonb_build_object('kind','played','winner',match->>'winner_entry_id','sets','[{"games":[6,4]}]'::jsonb,
            'reason','Signed scorecard confirms six to four'))->>'status'='completed';
    request:=pg_temp.connector_request();
    select jsonb_object_agg(pg_temp.connector_id(slot)::text,pg_temp.connector_id(slot+10)::text)
        into replacements from generate_series(51,53) slot;
    -- Substitute all three fixture IDs and their feeds before requalification.
    -- Do this in the synthetic payload only, with the same exact booking review.
    request:=jsonb_set(request,'{p_matches}',(
        select jsonb_agg(
            fixture.value || jsonb_build_object(
                'id',replacements->>(fixture.value->>'id'),
                'winner_to_match_id',replacements->>(fixture.value->>'winner_to_match_id')
            ) order by fixture.ordinality)
        from jsonb_array_elements(request->'p_matches') with ordinality fixture(value,ordinality)
    ));
    assert pg_temp.connector_qualify(request)->>'action'='qualify';
end;
$stage_correct_and_qualify$;
reset role;

do $$ begin
    assert (select schedule.status='published' and schedule.revision=4 and schedule.published_revision=4
        and schedule.published_assignments->pg_temp.connector_id(61)::text=e.bookings->pg_temp.connector_id(51)::text
        and schedule.published_assignments->pg_temp.connector_id(62)::text=e.bookings->pg_temp.connector_id(52)::text
        and schedule.published_assignments->pg_temp.connector_id(63)::text=e.bookings->pg_temp.connector_id(53)::text
        and schedule.published_assignments->pg_temp.connector_id(42)::text=e.bookings->pg_temp.connector_id(42)::text
        and schedule.assignments=schedule.published_assignments
        from public.tournament_schedules schedule cross join stage_reopening_evidence e where schedule.event_id=10402);
    assert exists(select from public.draw_match_sets s where s.match_id=pg_temp.connector_id(41)
        and s.entry_one_games=6 and s.entry_two_games=4);
end $$;

rollback to savepoint stage_group_reopening;
\echo PASS: Stage reopened unstarted qualification, corrected a group score and retained all published court reservations
