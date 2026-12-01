-- Admin announcements can report results after an event finishes.
-- Apply the announcement age limit independently of the link destination.
create or replace function messaging.notification_is_current(p_notification public.push_outbox,p_now timestamptz default now())
returns boolean language plpgsql stable set search_path='' as $function$
declare
  event_key text; event_id bigint; final_day date;
  recent boolean := coalesce(p_notification.created_at>=p_now-interval '14 days',false);
begin
  if p_now is null or p_notification.obsolete or p_notification.not_before>p_now then return false; end if;
  if p_notification.type='admin_broadcast' then return recent; end if;
  event_key:=p_notification.data->>'event_id';
  if event_key is null or event_key !~ '^[1-9][0-9]{0,17}$' then
    event_key:=substring(p_notification.path from '^/events/([1-9][0-9]{0,17})(?:[?]|$)');
    if event_key is null and p_notification.path ~ '^/events/register[?]' then
      event_key:=substring(p_notification.path from '[?&]id=([1-9][0-9]{0,17})(?:&|$)');
    end if;
  end if;
  if event_key is not null then
    event_id:=event_key::bigint;
    select coalesce(c.end_date,c.start_date) into final_day from public.calendar c where c.id=event_id;
    if not found then return false; end if;
    if final_day is not null then return final_day>=(p_now at time zone 'Africa/Johannesburg')::date; end if;
  end if;
  return recent;
end $function$;
revoke all on function messaging.notification_is_current(public.push_outbox,timestamptz) from public,anon,authenticated,service_role;
