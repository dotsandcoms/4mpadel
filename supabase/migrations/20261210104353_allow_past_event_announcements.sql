-- Keep the event discussion cutoff. Event managers can publish an official
-- announcement to the same registered audience after the event has ended.

create function messaging.event_announcements_open(p_event bigint)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select from public.calendar e where e.id=p_event
      and coalesce(e.end_date,e.start_date) is not null and e.cancelled_at is null
      and lower(btrim(coalesce(e.event_status,''))) not in ('cancelled','canceled','withdrawn')
  )
$$;

-- Used for discovery and cleanup of past-event channels. Message reads still
-- require current event membership and the existing exact division checks.
create function messaging.has_current_event_announcement(p_event bigint,p_user uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select from messaging.conversations c
    join messaging.messages m on m.conversation_id=c.id
    where c.event_id=p_event and c.kind='event_announcements'
      and m.deleted_at is null and m.expires_at>now()
      and (p_user is null or messaging.division_allows(c.event_id,m.target_division_ids,p_user))
  )
$$;

revoke all on function messaging.event_announcements_open(bigint),
  messaging.has_current_event_announcement(bigint,uuid)
from public,anon,authenticated,service_role;

-- Preserve the installed wrappers, role checks, grants, and mobile request
-- shapes. Each patch requires its reviewed predecessor clause exactly once.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    ('messaging.event_directory(text)'::regprocedure,
      $before$'postingOpen',messaging.event_sending_open(e.id),$before$,
      $after$'postingOpen',messaging.event_sending_open(e.id),'announcementOpen',messaging.event_announcements_open(e.id),
        'past',coalesce(e.end_date,e.start_date)::date<current_date,$after$),
    ('messaging.event_directory(text)'::regprocedure,
      $before$where messaging.manager(e.id) and messaging.event_sending_open(e.id)$before$,
      $after$where messaging.manager(e.id)$after$),
    ('messaging.event_directory(text)'::regprocedure,
      $before$order by priority,distance,e.id limit 100$before$,
      $after$order by priority,distance,e.id$after$),
    ('public.messaging_event_directory_preview(text,text)'::regprocedure,
      $before$'postingOpen',true,'accessMode'$before$,
      $after$'postingOpen',messaging.event_sending_open(e.id),'announcementOpen',messaging.event_announcements_open(e.id),
        'past',coalesce(e.end_date,e.start_date)::date<current_date,'accessMode'$after$),
    ('public.messaging_event_directory_preview(text,text)'::regprocedure,
      $before$where messaging.assigned_event_manager(e.id,target) and messaging.event_sending_open(e.id)$before$,
      $after$where messaging.assigned_event_manager(e.id,target)$after$),
    ('public.messaging_event_directory_preview(text,text)'::regprocedure,
      $before$order by priority,distance,e.id limit 100$before$,
      $after$order by priority,distance,e.id$after$),
    ('messaging.event_analytics(bigint)'::regprocedure,
      $before$'postingOpen',messaging.event_sending_open(e.id))$before$,
      $after$'postingOpen',messaging.event_sending_open(e.id),'announcementOpen',messaging.event_announcements_open(e.id),
    'past',coalesce(e.end_date,e.start_date)::date<current_date)$after$),
    ('messaging.event_analytics(bigint)'::regprocedure,
      $before$where e.id=p_event and coalesce(e.end_date,e.start_date)::date>=current_date-90;$before$,
      $after$where e.id=p_event;$after$),
    ('messaging.conversation_json_before_groups(uuid,uuid)'::regprocedure,
      $before$    if not messaging.event_sending_open(c.event_id) then can_send:=false;reason:='This event conversation is read-only.'; end if;$before$,
      $after$    if (c.kind='event_announcements' and not messaging.event_announcements_open(c.event_id))
      or (c.kind='event_discussion' and not messaging.event_sending_open(c.event_id)) then
      can_send:=false;reason:='This event conversation is read-only.';
    end if;$after$),
    ('messaging.can_read_before_groups(uuid,uuid)'::regprocedure,
      $before$    if closing is null or current_date>closing+90 then return false; end if;$before$,
      $after$    if closing is null or (c.kind='event_discussion' and current_date>closing+90) then return false; end if;$after$),
    ('messaging.sync_event(bigint)'::regprocedure,
      $before$  insert into messaging.conversations(kind,event_id) values('event_announcements',p_event),('event_discussion',p_event)
    on conflict(event_id,kind) do nothing;$before$,
      $after$  insert into messaging.conversations(kind,event_id) values('event_announcements',p_event)
    on conflict(event_id,kind) do nothing;
  if exists(select from public.calendar e where e.id=p_event and coalesce(e.end_date,e.start_date)::date>=current_date-90) then
    insert into messaging.conversations(kind,event_id) values('event_discussion',p_event)
      on conflict(event_id,kind) do nothing;
  end if;$after$),
    ('messaging.api_before_groups(text,jsonb)'::regprocedure,
      $before$      where coalesce(e.end_date,e.start_date)::date>=current_date-90
        and (messaging.event_access(e.id,uid)>0 or messaging.manager(e.id))$before$,
      $after$      where (coalesce(e.end_date,e.start_date)::date>=current_date-90
          or e.id in (select historical_conversation.event_id from messaging.conversations historical_conversation
            where historical_conversation.kind='event_announcements'
            and messaging.has_current_event_announcement(historical_conversation.event_id,uid)))
        and (messaging.event_access(e.id,uid)>0 or messaging.manager(e.id))$after$),
    ('messaging.api_before_groups(text,jsonb)'::regprocedure,
      $before$        on conflict(conversation_id,user_id) do nothing;
    end if;
    return coalesce((select jsonb_agg(messaging.conversation_json(id,uid) order by kind)$before$,
      $after$        on conflict(conversation_id,user_id) do nothing;
      -- Keep a freshly opened historic composer through concurrent worker cleanup.
      update messaging.conversations conv set updated_at=clock_timestamp()
      from public.calendar e where e.id=event and conv.event_id=e.id and conv.kind='event_announcements'
        and coalesce(e.end_date,e.start_date)::date<current_date-90
        and conv.updated_at<now()-interval '12 hours';
    end if;
    return coalesce((select jsonb_agg(messaging.conversation_json(id,uid) order by kind)$after$),
    ('messaging.api_before_groups(text,jsonb)'::regprocedure,
      $before$    for event in select distinct e.id from public.calendar e where coalesce(e.end_date,e.start_date)::date>=current_date-90
      and messaging.event_access(e.id,uid)>0 loop perform messaging.sync_member(event,uid); end loop;$before$,
      $after$    for event in
      select candidate.id from (
        select e.id from public.calendar e where coalesce(e.end_date,e.start_date)::date>=current_date-90
        union
        select historical_conversation.event_id from messaging.conversations historical_conversation
        where historical_conversation.kind='event_announcements'
          and messaging.has_current_event_announcement(historical_conversation.event_id,uid)
      ) candidate where messaging.event_access(candidate.id,uid)>0 order by candidate.id
    loop perform messaging.sync_member(event,uid); end loop;$after$),
    ('messaging.api_before_groups(text,jsonb)'::regprocedure,
      $before$      where member.user_id=uid and messaging.can_read(conv.id,uid)$before$,
      $after$      where member.user_id=uid and messaging.can_read(conv.id,uid)
        and (conv.kind<>'event_announcements'
          or exists(select from public.calendar e where e.id=conv.event_id and coalesce(e.end_date,e.start_date)::date>=current_date-90)
          or messaging.has_current_event_announcement(conv.event_id,uid))$after$),
    ('messaging.api_before_groups(text,jsonb)'::regprocedure,
      $before$    if c.kind<>'event_announcements' then raise exception 'Choose an announcements channel.'; end if;
    return messaging.event_audience(c.event_id,p_data->'divisionIds');$before$,
      $after$    if c.kind<>'event_announcements' then raise exception 'Choose an announcements channel.'; end if;
    perform messaging.require_manager(c.event_id);
    perform messaging.sync_event(c.event_id);
    return messaging.event_audience(c.event_id,p_data->'divisionIds');$after$),
    ('messaging.api_before_groups(text,jsonb)'::regprocedure,
      $before$    if c.kind='event_announcements' then perform messaging.require_manager(c.event_id); end if;$before$,
      $after$    if c.kind='event_announcements' then
      perform messaging.require_manager(c.event_id);
      perform 1 from public.calendar e where e.id=c.event_id for share;
    end if;$after$),
    ('messaging.api_before_groups(text,jsonb)'::regprocedure,
      $before$    insert into messaging.messages(conversation_id,sender_id,client_id,body,reply_id,card_event_id,card_tab,target_division_ids,target_division_names,expires_at)
      values(cid,uid,key,body,mid,event,coalesce(p_data->>'cardTab','Overview'),division_ids,division_names,case when c.kind='direct' then now()+interval '12 months'
        else (select (coalesce(end_date,start_date)::date+91)::timestamptz from public.calendar where id=c.event_id) end) returning * into m;$before$,
      $after$    if c.kind='event_announcements' then perform messaging.sync_event(c.event_id); end if;
    insert into messaging.messages(conversation_id,sender_id,client_id,body,reply_id,card_event_id,card_tab,
      target_division_ids,target_division_names,created_at,expires_at)
    select cid,uid,key,body,mid,event,coalesce(p_data->>'cardTab','Overview'),division_ids,division_names,sent.published_at,
      case when c.kind='direct' then now()+interval '12 months'
        when c.kind='event_announcements' and not messaging.event_sending_open(c.event_id) then sent.published_at+interval '90 days'
        else (select (coalesce(end_date,start_date)::date+91)::timestamptz from public.calendar where id=c.event_id) end
    from (select clock_timestamp() as published_at) sent returning * into m;$after$),
    ('messaging.queue_message_before_groups(uuid)'::regprocedure,
      $before$  if conversation.kind='direct' then
    for recipient in select user_id from messaging.members where conversation_id=message.conversation_id loop perform messaging.signal(recipient.user_id); end loop;
  end if;$before$,
      $after$  if conversation.kind='direct' then
    for recipient in select user_id from messaging.members where conversation_id=message.conversation_id loop perform messaging.signal(recipient.user_id); end loop;
  elsif conversation.kind='event_announcements' then
    -- A first announcement can appear in an inbox before the app knows its thread topic.
    for recipient in select member.user_id from messaging.members member
      where member.conversation_id=message.conversation_id and member.active and member.user_id<>message.sender_id
        and messaging.visible(message.id,member.user_id)
    loop perform messaging.signal(recipient.user_id); end loop;
  end if;$after$),
    ('messaging.maintenance()'::regprocedure,
      $before$  delete from messaging.conversations c using public.calendar e where e.id=c.event_id and current_date>coalesce(e.end_date,e.start_date)::date+90;$before$,
      $after$  delete from messaging.conversations c using public.calendar e
  where e.id=c.event_id and current_date>coalesce(e.end_date,e.start_date)::date+90
    and (c.kind<>'event_announcements' or (c.updated_at<now()-interval '1 day'
      and not messaging.has_current_event_announcement(e.id,null)));$after$)
  ) changes(routine,previous,replacement) loop
    definition:=pg_get_functiondef(patch.routine);
    if cardinality(string_to_array(definition,patch.previous))<>2 then
      raise exception 'Unexpected past-event announcement predecessor in %',patch.routine
        using errcode='55000',detail=left(btrim(patch.previous),150);
    end if;
    execute replace(definition,patch.previous,patch.replacement);
  end loop;
end;
$migration$;

notify pgrst,'reload schema';
