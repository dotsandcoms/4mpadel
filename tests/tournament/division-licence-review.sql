-- Run inside the existing composed tournament transaction, after testing
-- scoring, publication and official points with the installed predecessors.
do $$ begin
    if current_database()<>'fourm_prod_finish_fixture'
        or to_regprocedure('test_fixture.claims(integer,integer)') is null then
        raise exception 'Run licence policy checks in the disposable tournament fixture';
    end if;
end $$;

select set_config('request.jwt.claims','{}',true) as claims \gset
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_visible,sapa_status,
    payment_method,allow_payments,registration_opens_at,registration_closes_at)
values (940059,'Fictional mixed licence tournament',current_date,current_date,'Fixture courts','fixture-division-licences',
    true,test_fixture.draw_object(101),true,'Gold','platform',true,now()-interval '1 day',now()+interval '1 hour');
insert into public.tournament_divisions(id,event_id,name,format,gender,entry_limit,license_required)
select test_fixture.draw_object(id),940059,name,'doubles','men',8,required
from (values (261,'Optional division',false),(262,'Required division',true),
    (263,'Legacy division',null::boolean),(264,'Platform optional division',false)) policy(id,name,required);
insert into public.players(id,name,email) values
    (3061,'Unlicensed first player','unlicensed-first@example.invalid'),
    (3062,'Unlicensed second player','unlicensed-second@example.invalid');

insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,status,payment_status)
select test_fixture.draw_object(id+10500),940059,test_fixture.draw_object(id),name,
    'Unlicensed first player','unlicensed-first@example.invalid','Unlicensed second player','unlicensed-second@example.invalid',
    'registered','comped'
from (values (261,'Optional division'),(262,'Required division'),(263,'Legacy division'),(264,'Platform optional division')) policy(id,name);
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,status,payment_status)
values (test_fixture.draw_object(10900),940059,test_fixture.draw_object(261),'Optional division',
    'Fixture unpaid solo','unpaid@example.invalid','registered','pending');

create temp table previous_required_licence_fingerprints as
select public.tm_player_fingerprint(test_fixture.draw_object(262)) platform,
       private.tm_fixed_draw_licences(940059,test_fixture.draw_object(262)) organiser;
\ir ../../supabase/migrations/20261209064613_respect_tournament_division_licences.sql
do $$ begin
    assert (select platform=public.tm_player_fingerprint(test_fixture.draw_object(262))
        and organiser=private.tm_fixed_draw_licences(940059,test_fixture.draw_object(262))
        from previous_required_licence_fingerprints);
    assert not has_function_privilege('authenticated','private.tm_division_licence_optional(uuid)','EXECUTE');
end $$;

create function test_fixture.confirm_licence_review(p_division integer,p_exclude_unpaid boolean default false)
returns jsonb language sql as $$
    select public.tm_host_draw_preparation(test_fixture.draw_object(101),940059,'confirm',jsonb_build_object(
        'p_kind','players','p_division',test_fixture.draw_object(p_division),'p_expected',0,
        'p_payload',case when p_exclude_unpaid then
            jsonb_build_object('excluded',jsonb_build_array(test_fixture.draw_object(10900))) else '{}'::jsonb end));
$$;

set local role authenticated;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state('select test_fixture.confirm_licence_review(261,true)','42501');

select test_fixture.claims(1,1) as claims \gset
do $$ begin
    begin perform test_fixture.confirm_licence_review(261);
        raise exception 'An outstanding entry was allowed';
    exception when raise_exception then
        assert sqlerrm='Payment check needs an exception: Fixture unpaid solo';
    end;
    begin perform test_fixture.confirm_licence_review(262);
        raise exception 'A required division accepted an unlicensed entry';
    exception when raise_exception then
        assert sqlerrm='Licence check needs an exception: unlicensed-first@example.invalid';
    end;
    begin perform test_fixture.confirm_licence_review(263);
        raise exception 'An unknown division rule disabled the licence check';
    exception when raise_exception then
        assert sqlerrm='Licence check needs an exception: unlicensed-first@example.invalid';
    end;
    assert test_fixture.confirm_licence_review(261,true)->>'action'='confirm';
end $$;

select test_fixture.claims(6,6) as claims \gset
select public.tm_confirm(940059,test_fixture.draw_object(264),'players','{}',0);
reset role;

do $$ begin
    assert (select count(*) from public.tournament_confirmations c
        where c.event_id=940059 and c.players_confirmed_at is not null)=2;
    assert (select count(*) from public.event_registrations r
        where r.event_id=940059 and r.payment_status='comped')=4;
    assert not exists(select from public.player_ranking_points where event_id=940059);
end $$;

update public.tournament_divisions set license_required=true where event_id=940059 and id in
    (test_fixture.draw_object(261),test_fixture.draw_object(264));
do $$ begin
    assert (select bool_and(c.players_fingerprint is distinct from public.tm_player_fingerprint(c.division_id))
        from public.tournament_confirmations c where c.event_id=940059);
    assert (select c.review->>'_host_licences' is distinct from private.tm_fixed_draw_licences(c.event_id,c.division_id)
        from public.tournament_confirmations c where c.division_id=test_fixture.draw_object(261));
end $$;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select public.tm_host_draw_preparation(test_fixture.draw_object(101),940059,'confirm',
    jsonb_build_object('p_kind','seeds','p_division',test_fixture.draw_object(261),'p_expected',1,'p_payload','{}'::jsonb))$$,'40001');
select test_fixture.claims(6,6) as claims \gset
do $$ begin
    begin perform public.tm_confirm(940059,test_fixture.draw_object(264),'seeds','{}',1);
        raise exception 'A stale licence review was allowed';
    exception when raise_exception then
        assert sqlerrm='Confirm the current players first';
    end;
end $$;
reset role;
\echo 'PASS: host and platform licence policy, exact permissions, unpaid entries, and stale reviews'
