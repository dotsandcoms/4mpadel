-- Compatibility with existing permission contracts is tested against synthetic identities.
reset role;
create function private.permission_actor_active() returns boolean language sql stable as $$
    select public.account_is_active() and current_setting('fixture.opening_session',true) is distinct from 'expired'
$$;
revoke all on function private.permission_actor_active() from public,anon,authenticated;
create function public.is_super_admin(p_email text) returns boolean language sql stable as $$
    select public.is_super_admin() and pg_catalog.lower(auth.email())=p_email
$$;
insert into calendar(id,event_name,start_date,end_date,organisation_id,is_manual,is_visible)
values(9917,'Private opening pairings fixture','2035-07-15','2035-07-15',pg_temp.host_id(10),true,false);
insert into tournament_divisions(id,event_id,name) values(pg_temp.host_id(601),9917,'Pairs');
insert into event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes)
values(9917,'2035-07-15','09:00','18:00',2,45,15);
insert into event_registrations(id,event_id,division_id,full_name,email,partner_name,partner_email,payment_status)
select pg_temp.host_id(n),9917,pg_temp.host_id(601),'Player '||n,'opening-one-'||n||'@example.test',
    'Partner '||n,'opening-two-'||n||'@example.test','paid' from generate_series(611,616) n;
insert into tournament_confirmations(division_id,event_id,configuration,review,players_fingerprint,
    players_confirmed_at,seeds_confirmed_at,format_confirmed_at,revision)
select pg_temp.host_id(601),9917,'{"format":"knockout"}',
    jsonb_build_object('excluded','[]'::jsonb,'seeds',jsonb_agg(id order by id)),
    public.tm_player_fingerprint(pg_temp.host_id(601)),now(),now(),now(),1
from event_registrations where event_id=9917;
insert into tournament_access(event_id,user_id,capabilities) values
 (9917,pg_temp.host_id(2),array['schedule']),(9917,pg_temp.host_id(4),array['draws']);

create function pg_temp.opening_endpoint(action text,payload jsonb default '{}',organisation uuid default pg_temp.host_id(10))
returns jsonb language sql as $$
    select public.tm_opening_pairing(9917,
        ((select payload from host_review where fixture='opening-draw')->>'drawId')::uuid,action,payload,organisation)
$$;
create function pg_temp.opening_swap(snapshot_name text,first_match integer,first_side integer,second_match integer,second_side integer)
returns jsonb language sql as $$
    select jsonb_build_object('p_draw_token',h.payload->>'drawToken','first',(
        select s from jsonb_array_elements(h.payload->'slots') s
        where s->>'matchId'=pg_temp.host_id(first_match)::text and (s->>'side')::integer=first_side
    ),'second',(
        select s from jsonb_array_elements(h.payload->'slots') s
        where s->>'matchId'=pg_temp.host_id(second_match)::text and (s->>'side')::integer=second_side
    ))
    from host_review h where h.fixture=snapshot_name
$$;
create function pg_temp.opening_schedule(action text,payload jsonb default '{}') returns jsonb language sql as $$
    select public.tm_host_schedule(pg_temp.host_id(10),9917,action,payload)
$$;
create function pg_temp.opening_schedule_plan(revision integer,assignments jsonb) returns jsonb language sql as $$
    select jsonb_build_object('p_expected',revision,'p_source',pg_temp.opening_schedule('snapshot')->>'sourceFingerprint',
        'p_settings','{"duration":45,"rest":15}'::jsonb,'p_fixtures','[]'::jsonb,'p_assignments',assignments)
$$;

set role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.host_id(1)::text,false);
insert into host_review values('opening-draw',public.tm_host_draw_preparation(pg_temp.host_id(10),9917,'save_draw',
    jsonb_build_object('p_division',pg_temp.host_id(601),'p_expected',1,'p_draw',jsonb_build_object(
        'format','knockout','groups','[]'::jsonb,
        'entries',(select jsonb_agg(jsonb_build_object('id',pg_temp.host_id(n+10),'source_registration_id',pg_temp.host_id(n))) from generate_series(611,616) n),
        'matches',jsonb_build_array(
            pg_temp.host_match(631,1,1,'knockout',null,621,null,621,635,1),
            pg_temp.host_match(632,1,2,'knockout',null,622,623,null,635,2),
            pg_temp.host_match(633,1,3,'knockout',null,624,null,624,636,1),
            pg_temp.host_match(634,1,4,'knockout',null,625,626,null,636,2),
            pg_temp.host_match(635,2,1,'knockout',null,621,null,null,637,1),
            pg_temp.host_match(636,2,2,'knockout',null,624,null,null,637,2),
            pg_temp.host_match(637,3,1,'knockout',null,null,null,null)
        )
    ))));
reset role;
savepoint two_winners_same_match;
update draw_matches set winner_to_match_id=case
    when id=pg_temp.host_id(632) then pg_temp.host_id(636) else pg_temp.host_id(635) end,
    winner_to_slot=case when id=pg_temp.host_id(632) then 1 else 2 end
where id in(pg_temp.host_id(632),pg_temp.host_id(633));
update draw_matches set entry_two_id=pg_temp.host_id(624) where id=pg_temp.host_id(635);
update draw_matches set entry_one_id=null where id=pg_temp.host_id(636);
set role authenticated;
insert into host_review values('opening-two-winners',pg_temp.opening_endpoint('review'));
select pg_temp.opening_endpoint('swap',pg_temp.opening_swap('opening-two-winners',631,1,633,1));
reset role;
do $$ begin
    if not exists(select 1 from draw_matches where id=pg_temp.host_id(635)
        and entry_one_id=pg_temp.host_id(624) and entry_two_id=pg_temp.host_id(621)) then
        raise exception 'Both automatic winners for one match must swap together';
    end if;
end $$;
rollback to savepoint two_winners_same_match;
set role authenticated;
insert into host_review values('opening-assignments',jsonb_build_object(
    pg_temp.host_id(632),'{"court_name":"Court 1","scheduled_start":"2035-07-15T07:00Z","scheduled_end":"2035-07-15T07:45Z"}'::jsonb,
    pg_temp.host_id(634),'{"court_name":"Court 2","scheduled_start":"2035-07-15T07:00Z","scheduled_end":"2035-07-15T07:45Z"}'::jsonb,
    pg_temp.host_id(635),'{"court_name":"Court 1","scheduled_start":"2035-07-15T08:15Z","scheduled_end":"2035-07-15T09:00Z"}'::jsonb,
    pg_temp.host_id(636),'{"court_name":"Court 2","scheduled_start":"2035-07-15T08:15Z","scheduled_end":"2035-07-15T09:00Z"}'::jsonb,
    pg_temp.host_id(637),'{"court_name":"Court 1","scheduled_start":"2035-07-15T09:30Z","scheduled_end":"2035-07-15T10:15Z","pinned":true}'::jsonb));
select pg_temp.opening_schedule('save_schedule',pg_temp.opening_schedule_plan(0,
    (select payload from host_review where fixture='opening-assignments')));
insert into host_review values('opening-original',pg_temp.opening_endpoint('review'));
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('swap',pg_temp.opening_swap('opening-original',631,1,633,2))$$,'Each opening match needs at least one team');
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('swap',pg_temp.opening_swap('opening-original',632,1,632,1))$$,'different reviewed opening positions');
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('swap',jsonb_set(pg_temp.opening_swap('opening-original',632,1,632,2),
    '{second,matchId}',to_jsonb(pg_temp.host_id(242))))$$,'different reviewed opening positions');
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('swap',jsonb_set(pg_temp.opening_swap('opening-original',632,1,632,2),
    '{second,entryId}',to_jsonb(pg_temp.host_id(621))))$$,'reviewed team positions changed');
select pg_temp.expect_denied($$select pg_temp.opening_endpoint('review','{}',pg_temp.host_id(11))$$);
select pg_temp.expect_denied($$select public.tm_opening_pairing(9902,
    ((select payload from host_review where fixture='opening-draw')->>'drawId')::uuid,'review','{}',pg_temp.host_id(10))$$);
select pg_temp.expect_denied($$select public.tm_opening_pairing(9905,pg_temp.host_id(240),'review','{}',pg_temp.host_id(10))$$);
select pg_temp.host_expect_error($$select public.tm_opening_pairing(9917,pg_temp.host_id(240),'review','{}',pg_temp.host_id(10))$$,'never been published');
reset role;
set role anon;
select pg_temp.expect_denied($$select public.tm_opening_pairing(9917,pg_temp.host_id(240),'review','{}',pg_temp.host_id(10))$$);
reset role;
set role authenticated;

select set_config('request.jwt.claim.sub',pg_temp.host_id(2)::text,false);
select pg_temp.expect_denied($$select pg_temp.opening_endpoint('review')$$);
select pg_temp.expect_denied($$select pg_temp.opening_endpoint('review','{}',null)$$);
select set_config('request.jwt.claim.sub',pg_temp.host_id(3)::text,false);
select pg_temp.expect_denied($$select pg_temp.opening_endpoint('review')$$);
select set_config('request.jwt.claim.sub',pg_temp.host_id(4)::text,false);
select set_config('fixture.opening_session','expired',false);
select pg_temp.expect_denied($$select pg_temp.opening_endpoint('review','{}',null)$$);
select set_config('fixture.opening_session','active',false);
insert into host_review values('opening-platform',pg_temp.opening_endpoint('swap',
    pg_temp.opening_swap('opening-original',632,1,632,2),null));
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('swap',
    pg_temp.opening_swap('opening-original',632,1,632,2))$$,'saved draw changed');

select set_config('request.jwt.claim.sub',pg_temp.host_id(1)::text,false);
insert into host_review values('opening-new-winner',pg_temp.opening_endpoint('swap',
    pg_temp.opening_swap('opening-platform',631,1,632,1)));
insert into host_review values('opening-new-bye',pg_temp.opening_endpoint('swap',
    pg_temp.opening_swap('opening-new-winner',631,2,632,2)));
do $$ declare original jsonb; platform jsonb; relocated jsonb; snapshot jsonb;
begin
    select payload into original from host_review where fixture='opening-original';
    select payload into platform from host_review where fixture='opening-platform';
    select payload into relocated from host_review where fixture='opening-new-bye';
    snapshot:=pg_temp.opening_schedule('snapshot');
    if original->>'action'<>'review' or original->>'organisationId'<>pg_temp.host_id(10)::text
        or original->>'eventId'<>'9917' or original->>'divisionId'<>pg_temp.host_id(601)::text
        or jsonb_array_length(original->'slots')<>8 or original->>'scheduleNeedsReview'<>'false'
        or platform->>'action'<>'swap' or platform->>'organisationId' is not null
        or platform->>'drawToken'=original->>'drawToken' or platform->>'scheduleNeedsReview'<>'true'
        or relocated->'updatedAt' is distinct from (select d->'updated_at' from jsonb_array_elements(snapshot->'draws') d
            where d->>'id'=relocated->>'drawId')
        or snapshot->'schedule'->>'revision'<>'1'
        or snapshot->'schedule'->>'source_fingerprint'=snapshot->>'sourceFingerprint'
        or snapshot->'schedule'->'assignments' is distinct from (select payload from host_review where fixture='opening-assignments')
    then raise exception 'Opening swap changed court bookings or returned an inconsistent review receipt'; end if;
end $$;
reset role;
do $$ begin
    if not exists(select 1 from draw_matches where id=pg_temp.host_id(631) and status='pending'
            and entry_one_id=pg_temp.host_id(623) and entry_two_id=pg_temp.host_id(622) and winner_entry_id is null)
        or not exists(select 1 from draw_matches where id=pg_temp.host_id(632) and status='walkover'
            and winner_entry_id=pg_temp.host_id(621) and result_type='walkover')
        or not exists(select 1 from draw_matches where id=pg_temp.host_id(635) and entry_one_id is null
            and entry_two_id=pg_temp.host_id(621) and status='pending')
        or not exists(select 1 from draw_matches where id=pg_temp.host_id(636) and entry_one_id=pg_temp.host_id(624))
        or (select count(*) from draw_entries where id between pg_temp.host_id(621) and pg_temp.host_id(626)
            and seed_number=(right(id::text,3)::integer-620))<>6
        or (select count(*) from tournament_audit where event_id=9917 and action='draw.opening_pair_swapped')<>3
    then raise exception 'Opening swap failed to preserve seeds or correctly reproject automatic winners'; end if;
end $$;

savepoint old_fixture_booking;
update draw_matches set scheduled_start='2035-07-15T07:00Z' where id=pg_temp.host_id(631);
set role authenticated;
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('review')$$,'published or applied court bookings');
rollback to savepoint old_fixture_booking;
savepoint retained_published_booking;
update tournament_schedules set published_revision=1,published_assignments=jsonb_build_object(
    pg_temp.host_id(631),'{}'::jsonb) where event_id=9917;
set role authenticated;
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('review')$$,'published or applied court bookings');
rollback to savepoint retained_published_booking;
savepoint cross_draw_link;
update draw_matches set winner_to_match_id=pg_temp.host_id(635),winner_to_slot=1 where id=pg_temp.host_id(242);
set role authenticated;
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('review')$$,'unsafe opening positions or linked fixtures');
rollback to savepoint cross_draw_link;
savepoint existing_result;
update draw_matches set result_summary=array[2,0]::smallint[] where id=pg_temp.host_id(631);
set role authenticated;
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('review')$$,'results already exist');
rollback to savepoint existing_result;
savepoint revised_roster;
update event_registrations set full_name='Updated team' where id=pg_temp.host_id(611);
set role authenticated;
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('review')$$,'Preparation changed');
rollback to savepoint revised_roster;
savepoint formerly_public;
update draws set published_at=now() where event_id=9917;
set role authenticated;
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('review')$$,'never been published');
rollback to savepoint formerly_public;

set role authenticated;
select pg_temp.host_expect_error($$select pg_temp.opening_schedule('save_schedule',pg_temp.opening_schedule_plan(1,
    (select payload from host_review where fixture='opening-assignments')))$$,'Every active match needs a court and time');
select pg_temp.opening_schedule('save_schedule',pg_temp.opening_schedule_plan(1,(
    select (payload-pg_temp.host_id(632)::text)||jsonb_build_object(pg_temp.host_id(631),payload->pg_temp.host_id(632)::text)
    from host_review where fixture='opening-assignments'
)));
do $$ declare reviewed jsonb:=pg_temp.opening_endpoint('review'); begin
    if reviewed->>'scheduleNeedsReview'<>'false'
        or pg_temp.opening_schedule('snapshot')->'schedule'->'assignments'->pg_temp.host_id(637)::text->>'pinned'<>'true'
    then raise exception 'Revalidating the schedule lost a valid pin or left the schedule stale'; end if;
end $$;
reset role;
update calendar set is_visible=true where id=9917;
set role authenticated;
select public.tm_host_draw_preparation(pg_temp.host_id(10),9917,'publish_draw',
    jsonb_build_object('p_draw',d->>'drawId','p_expected',d->>'updatedAt','p_draw_token',d->>'drawToken'))
from (select pg_temp.opening_endpoint('review') d) ready;
select pg_temp.host_expect_error($$select pg_temp.opening_endpoint('review')$$,'never been published');
select pg_temp.opening_schedule('publish_schedule',jsonb_build_object('p_expected',2,
    'p_source',pg_temp.opening_schedule('snapshot')->>'sourceFingerprint'));
reset role;
do $$ begin
    if not exists(select 1 from tournament_schedules where event_id=9917 and status='published' and published_revision=2)
        or not exists(select 1 from draw_matches where id=pg_temp.host_id(631) and status='scheduled')
        or exists(select 1 from draw_matches where id=pg_temp.host_id(632) and scheduled_start is not null)
    then raise exception 'The revalidated tournament timetable failed to publish the corrected fixture'; end if;
end $$;
\echo 'Opening pairing DB: atomic slot swaps, bye feeds, stale reviews, role scope, saved pins and publication checked.'
