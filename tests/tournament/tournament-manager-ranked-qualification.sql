-- Exercise the same reviewed action through assigned Tournament Manager access.
savepoint before_tournament_manager_qualification;
insert into tournament_access(event_id,user_id,capabilities) values
    (9901,pg_temp.host_id(2),array['results']),
    (9901,pg_temp.host_id(3),array['draws'])
on conflict(event_id,user_id) do update set capabilities=excluded.capabilities;

do $$ begin
    assert not has_function_privilege('anon','public.tm_qualify_reviewed(bigint,jsonb)','EXECUTE');
    assert not has_function_privilege('service_role','public.tm_qualify_reviewed(bigint,jsonb)','EXECUTE');
    assert not has_function_privilege('authenticated','private.tm_reviewed_group_qualification(uuid,bigint,text,jsonb)','EXECUTE');
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.host_id(3)::text,false);
select pg_temp.expect_denied($$select public.tm_qualify_reviewed(9901,payload)
    from host_review where fixture='best-placed-finishing-places'$$);
select set_config('request.jwt.claim.sub',pg_temp.host_id(2)::text,false);
select pg_temp.expect_denied($$select public.tm_qualify_reviewed(9901,payload)
    from host_review where fixture='best-placed-finishing-places'$$);
do $$ begin
    assert (public.tm_snapshot(9901)->'groupPlacementReservations') is null
        or (public.tm_snapshot(9901)->'groupPlacementReservations') = 'null'::jsonb;
end $$;
reset role;

update tournament_access set capabilities=array['draws'] where event_id=9901 and user_id=pg_temp.host_id(2);
set role authenticated;
select pg_temp.expect_denied($$select public.tm_qualify_reviewed(9902,payload)
    from host_review where fixture='best-placed-finishing-places'$$);
select pg_temp.expect_denied($$select public.tm_host_group_qualification(null,9901,'qualify',payload)
    from host_review where fixture='best-placed-finishing-places'$$);
select pg_temp.host_expect_error($$select public.tm_qualify(9901,(payload->>'p_draw')::uuid,
    (payload->>'p_expected')::timestamptz,payload->'p_matches')
    from host_review where fixture='best-placed-finishing-places'$$,'review the group qualifiers and placement routes');
select pg_temp.host_expect_error($$select public.tm_qualify_reviewed(9901,payload-'p_group_results')
    from host_review where fixture='best-placed-finishing-places'$$,'reviewed group results changed');
select pg_temp.host_expect_error($$select public.tm_qualify_reviewed(9901,jsonb_set(payload,'{p_group_booking_token}','"wrong"'))
    from host_review where fixture='best-placed-finishing-places'$$,'reserved court times changed');
reset role;
savepoint before_fixed_placement_request;
update draws set scoring_rules=jsonb_set(scoring_rules,'{qualification,mode}','"fixed"') where id=pg_temp.host_id(311);
set role authenticated;
select pg_temp.host_expect_error($$select public.tm_qualify(9901,(payload->>'p_draw')::uuid,
    (payload->>'p_expected')::timestamptz,payload->'p_matches')
    from host_review where fixture='best-placed-finishing-places'$$,'review the group qualifiers and placement routes');
reset role;
rollback to before_fixed_placement_request;
update tournament_access set capabilities=array['results'] where event_id=9901 and user_id=pg_temp.host_id(2);
set role authenticated;
select pg_temp.expect_denied($$select public.tm_qualify_reviewed(9901,payload)
    from host_review where fixture='best-placed-finishing-places'$$);
reset role;
update tournament_access set capabilities=array['draws'] where event_id=9901 and user_id=pg_temp.host_id(2);

-- Legacy match timing changes leave the exact qualification token untouched.
savepoint before_occupied_court;
update draw_matches set court_name='Court 7',scheduled_start='2035-06-07 20:30Z',scheduled_end='2035-06-07 21:30Z'
where id=pg_temp.host_id(1031);
set role authenticated;
select pg_temp.host_expect_error($$select public.tm_qualify_reviewed(9901,payload)
    from host_review where fixture='best-placed-finishing-places'$$,'placement court overlaps an existing match');
reset role;
update draw_matches set court_name='Court 8' where id=pg_temp.host_id(1031);
update draw_entries set player_one_name=(select player_one_name from draw_entries where id=pg_temp.host_id(2015))
where id=(select entry_one_id from draw_matches where id=pg_temp.host_id(1031));
set role authenticated;
select pg_temp.host_expect_error($$select public.tm_qualify_reviewed(9901,payload)
    from host_review where fixture='best-placed-finishing-places'$$,'player clash or insufficient rest');
reset role;
rollback to before_occupied_court;

savepoint before_closed_play_day;
update event_play_days set end_time='22:30' where event_id=9901 and play_date='2035-06-07';
set role authenticated;
select pg_temp.host_expect_error($$select public.tm_qualify_reviewed(9901,payload)
    from host_review where fixture='best-placed-finishing-places'$$,'outside current court availability');
reset role;
rollback to before_closed_play_day;

set role authenticated;
do $$
declare snapshot jsonb:=public.tm_snapshot(9901); draw_id text:=pg_temp.host_id(311)::text; q jsonb; receipt jsonb;
begin
    select payload into strict q from host_review where fixture='best-placed-finishing-places';
    assert snapshot->'schedule'='null'::jsonb;
    assert snapshot->'groupPlacementReservations'->draw_id->'token' is not distinct from q->'p_group_booking_token';
    assert exists(select from jsonb_each(snapshot->'groupPlacementReservations'->draw_id->'fixtures') f
            where f.value->>'court_name'='Court 7');
    receipt:=public.tm_qualify_reviewed(9901,q);
    assert receipt->'organisationId'='null'::jsonb and receipt->>'action'='qualify'
        and receipt->>'eventId'='9901' and receipt->>'drawId'=draw_id;
    assert not (public.tm_snapshot(9901)->'groupPlacementReservations' ? draw_id);
end $$;
reset role;
do $$ begin
    assert exists(select from draw_matches where draw_id=pg_temp.host_id(311) and stage='placement'
        and court_name='Court 7' and scheduled_start='2035-06-07 20:00Z');
    assert exists(select from tournament_audit where event_id=9901 and action='groups.qualified' and actor=pg_temp.host_id(2)
        and details->'ranked_qualifiers'->>3=pg_temp.host_id(2012)::text);
end $$;
rollback to before_tournament_manager_qualification;
select set_config('request.jwt.claim.sub',pg_temp.host_id(4)::text,false);
