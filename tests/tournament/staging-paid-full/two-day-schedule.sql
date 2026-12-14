\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_staging_paid_checkout_test' or inet_server_addr() is not null
    or current_setting('fourm.disposable_fixture',true) is distinct from 'on' then
    raise exception 'Use the isolated paid tournament replay database.' using errcode='55000';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
create temp table two_day_schedule_input on commit drop as
select c.id as event_id,c.organisation_id,c.start_date,c.end_date,:'fixture_plan'::jsonb as plan
from public.calendar c where c.id=900120913 and c.slug='free-rehearsal-round-planning-full-replay'
  and c.organisation_id=:'fixture_org_id'::uuid;
grant select on two_day_schedule_input to authenticated,anon;

create function pg_temp.two_day_schedule(p_action text,p_payload jsonb default '{}') returns jsonb language sql as $$
  select public.tm_host_fixed_court_schedule(organisation_id,event_id,p_action,p_payload) from two_day_schedule_input
$$;

select set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',u.id,
  'email',u.email,'session_id',s.id)::text,true) as owner_claims
from auth.users u join auth.sessions s on s.user_id=u.id
where u.id=:'fixture_owner_id'::uuid and u.deleted_at is null and (s.not_after is null or s.not_after>now()) \gset
set local role authenticated;

do $schedule$
declare
  input_plan jsonb;
  publish_plan jsonb;
  draw jsonb;
  receipt jsonb;
  published_count integer:=0;
begin
  select plan into strict input_plan from two_day_schedule_input;
  assert (select count(*) from jsonb_object_keys(input_plan->'p_assignments'))=6;
  begin
    perform pg_temp.two_day_schedule('save_schedule', (input_plan-'conflictingAssignments') ||
      jsonb_build_object('p_assignments',input_plan->'conflictingAssignments'));
    raise exception using errcode='XX000',message='The scheduler accepted a cross-division clash on different courts';
  exception when raise_exception then
    assert sqlerrm='Player clash or insufficient rest', sqlerrm;
  end;
  assert pg_temp.two_day_schedule('snapshot')->'schedule'='null'::jsonb;
  receipt:=pg_temp.two_day_schedule('save_schedule',input_plan-'conflictingAssignments');
  assert receipt->>'status'='draft';
  assert pg_temp.two_day_schedule('snapshot')#>>'{schedule,status}'='draft';

  for draw in select value from jsonb_array_elements(pg_temp.two_day_schedule('snapshot')->'draws') loop
    select public.tm_host_fixed_draw_preparation(organisation_id,event_id,'publish_draw',jsonb_build_object(
      'p_draw',draw->'id','p_expected',draw->>'updated_at','p_draw_token',draw->>'_review_token'))
    into receipt from two_day_schedule_input;
    assert receipt->'drawId'=draw->'id';
    published_count:=published_count+1;
    publish_plan:=jsonb_build_object('p_expected',1,'p_source',pg_temp.two_day_schedule('snapshot')->>'sourceFingerprint');
    if published_count=1 then
      begin
        perform pg_temp.two_day_schedule('publish_schedule',publish_plan);
        raise exception using errcode='XX000',message='The scheduler published with a private division draw';
      exception when raise_exception then
        assert sqlerrm='Publish every active division draw before publishing the court schedule', sqlerrm;
      end;
      assert pg_temp.two_day_schedule('snapshot')#>>'{schedule,status}'='draft';
    end if;
  end loop;
  assert published_count=2;
  receipt:=pg_temp.two_day_schedule('publish_schedule',publish_plan);
  assert receipt->>'status'='published' and receipt->>'revision'='1';
end
$schedule$;
reset role;

do $evidence$ begin
  assert (select count(*)=6 and bool_and(
    plan->'p_assignments'->m.id::text->>'court_name'=m.court_name
    and (plan->'p_assignments'->m.id::text->>'scheduled_start')::timestamptz=m.scheduled_start
    and (plan->'p_assignments'->m.id::text->>'scheduled_end')::timestamptz=m.scheduled_end
  ) from two_day_schedule_input scope join public.draws d on d.event_id=scope.event_id and d.status='published'
  join public.draw_matches m on m.draw_id=d.id and m.status='scheduled');
end $evidence$;
commit;
\echo PASS: Admin round planning published all six bookings across two days and rejected the shared-player clash and early publication.
