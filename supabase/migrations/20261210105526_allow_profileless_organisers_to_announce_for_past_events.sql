-- Verified event-team authority outlives the event. Personal messaging and
-- expired discussions continue to use their existing profile and age rules.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    ('messaging.event_staff_scope(bigint,uuid)'::regprocedure,
      $before$and exists(select 1 from public.calendar c where c.id=p_event
      and coalesce(c.end_date,c.start_date)::date>=current_date-90 and messaging.manager(c.id))$before$,
      $after$and messaging.manager(p_event)$after$),
    ('messaging.event_staff_actor(bigint)'::regprocedure,
      $before$where coalesce(c.end_date,c.start_date)::date>=current_date-90 and messaging.event_staff_scope(c.id,uid)$before$,
      $after$where messaging.event_staff_scope(c.id,uid)$after$),
    ('messaging.can_read_before_groups(uuid,uuid)'::regprocedure,
      $before$  if messaging.is_event_staff_only(p_user) then$before$,
      $after$  if c.kind='event_discussion' and not exists (
    select from public.calendar e where e.id=c.event_id
      and coalesce(e.end_date,e.start_date)::date>=current_date-90
  ) then return false; end if;
  if messaging.is_event_staff_only(p_user) then$after$),
    ('messaging.api_before_groups(text,jsonb)'::regprocedure,
      $before$    if messaging.manager(event) then perform messaging.require_manager(event); end if;
    perform messaging.sync_member(event,uid);$before$,
      $after$    if messaging.manager(event) then perform messaging.require_manager(event); end if;
    if messaging.manager(event) and not exists (
      select from messaging.conversations room where room.event_id=event and room.kind='event_announcements'
    ) then
      perform messaging.sync_event(event);
    else
      perform messaging.sync_member(event,uid);
    end if;$after$)
  ) reviewed(routine,before,after) loop
    definition:=pg_get_functiondef(patch.routine);
    if cardinality(string_to_array(definition,patch.before))<>2 then
      raise exception 'Unexpected past-event organiser Messaging predecessor in %',patch.routine using errcode='55000';
    end if;
    execute replace(definition,patch.before,patch.after);
  end loop;
end;
$migration$;
notify pgrst,'reload schema';
