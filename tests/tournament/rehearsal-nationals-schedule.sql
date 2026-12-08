-- Schedule RPCs used by the disposable Nationals rehearsal after packages 01–06.
create function pg_temp.host_timetable(action text, payload jsonb default '{}', event_id bigint default 9981, organisation integer default 101)
returns jsonb language sql as $$ select public.tm_host_schedule(pg_temp.actor_id(organisation), event_id, action, payload) $$;
create function pg_temp.schedule_revision(revision integer) returns jsonb language sql as $$
  select jsonb_build_object('p_expected',revision,'p_source',pg_temp.host_timetable('snapshot')->>'sourceFingerprint')
$$;
create function pg_temp.schedule_plan(revision integer, assignments jsonb default null) returns jsonb language sql as $$
  select pg_temp.schedule_revision(revision) || jsonb_build_object('p_settings',fixture->'settings',
    'p_fixtures','[]'::jsonb,'p_assignments',coalesce(assignments,fixture->'assignments')) from nationals_scheduling_fixture
$$;
create function pg_temp.nationals_availability() returns jsonb language sql as $$
  select pg_temp.host_timetable('save_availability', pg_temp.schedule_revision(0)
    || jsonb_build_object('p_settings',fixture->'settings','p_days',fixture->'playDays'))
  from nationals_scheduling_fixture
$$;
create function pg_temp.publish_nationals_draws() returns void language plpgsql as $$
declare draft jsonb;
begin
  for draft in select value from jsonb_array_elements(pg_temp.host_timetable('snapshot')->'draws') loop
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101),9981,'publish_draw',jsonb_build_object(
      'p_draw',draft->>'id','p_expected',draft->>'updated_at','p_draw_token',draft->>'_review_token'));
  end loop;
end $$;
