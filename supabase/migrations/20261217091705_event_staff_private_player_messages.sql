-- Staff-only accounts may initiate and manage their own private conversations
-- in an assigned event. Never grant them personal chat, group creation, the
-- global player directory, or access to another organiser's threads.
create function messaging.event_private_staff(p_scope text, p_user uuid) returns boolean
language plpgsql stable security definer set search_path='' set timezone='Africa/Johannesburg' as $$
declare
  v_event_id bigint;
begin
  if p_scope is null or p_scope !~ '^event:[1-9][0-9]*$'
    or not messaging.is_event_staff_only(p_user)
    or not messaging.event_staff_rules_accepted(p_user)
    or not messaging.enabled_for(p_user) then return false; end if;
  v_event_id := substring(p_scope from 7)::bigint;
  if p_user = auth.uid() then
    return messaging.event_staff_room(v_event_id,p_user);
  end if;
  -- A player's reply checks the other member, never the player's authority
  -- to manage the event. Recheck the creator's account and assignment.
  return messaging.admin_scope_for(p_scope,p_user)
    and exists(select 1 from auth.users u where u.id=p_user
      and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false))
    and exists(select 1 from public.calendar e where e.id=v_event_id
      and coalesce(e.end_date,e.start_date)::date >= current_date-90);
end $$;

create function messaging.private_message_actor(p_scope text) returns uuid
language plpgsql security definer set search_path='' as $$
declare uid uuid;
begin
  if p_scope ~ '^event:[1-9][0-9]*$' then
    uid := messaging.event_staff_actor(substring(p_scope from 7)::bigint);
    if messaging.is_event_staff_only(uid) and not messaging.event_private_staff(p_scope,uid) then
      raise exception 'Event messaging access denied.' using errcode='42501';
    end if;
    return uid;
  end if;
  return messaging.actor();
end $$;

revoke all on function messaging.event_private_staff(text,uuid), messaging.private_message_actor(text)
  from public, anon, authenticated, service_role;

-- Preserve the installed delivery, registration, consent, block and retry
-- checks in the existing RPCs. Abort the whole migration on unexpected drift.
do $migration$
declare patch record; definition text;
begin
  for patch in select * from (values
    -- Advertise access on this authorised event only. Do not turn on the
    -- general groupsEnabled or interactive flags for staff-only users.
    ('messaging.event_analytics(bigint)',
     $old$return jsonb_build_object('event',event_json,'summary',summary,$old$,
     $new$return jsonb_build_object('event',event_json,'summary',summary,
    'privateMessaging',(select groups_enabled from messaging.configuration where singleton)
      and (messaging.interactive(uid) or messaging.event_private_staff('event:'||p_event,uid)),$new$),

    ('messaging.api(text,jsonb)',
     $old$  uid:=messaging.actor();$old$,
     $new$  uid:=case when p_action='admin_players'
    or (p_action='admin_send' and coalesce(p_data->>'mode','private')='private')
    then messaging.private_message_actor(p_data->>'scope') else messaging.actor() end;
  if p_action='admin_send' and messaging.is_event_staff_only(uid)
    and jsonb_array_length(p_data->'playerIds') is distinct from 1 then
    raise exception 'Choose a single registered player.' using errcode='42501';
  end if;$new$),
    ('messaging.api(text,jsonb)',
     $old$if not messaging.enabled_for(uid) or not messaging.interactive(uid) then$old$,
     $new$if not messaging.enabled_for(uid) or not (messaging.interactive(uid)
    or messaging.event_private_staff(p_data->>'scope',uid)) then$new$),

    ('messaging.create_group(jsonb,text,text)',
     $old$declare uid uuid:=messaging.actor();$old$,
     $new$declare uid uuid:=case when p_source='admin_direct' then messaging.private_message_actor(p_scope) else messaging.actor() end;$new$),
    ('messaging.create_group(jsonb,text,text)',
     $old$and groups_enabled) or not messaging.interactive(uid) then$old$,
     $new$and groups_enabled) or not (messaging.interactive(uid)
    or (v_event_direct and messaging.event_private_staff(p_scope,uid))) then$new$),

    -- Resolve the event from the stored conversation. Never trust an event
    -- ID supplied by the caller when reading, replying or marking as read.
    ('messaging.event_api_actor(text,jsonb)',
     $old$    if target is not null then return messaging.event_staff_actor(target); end if;$old$,
     $new$    if target is not null then return messaging.event_staff_actor(target); end if;
    if p_action in ('read','mark_read','send','delete') then
      select substring(g.scope from 7)::bigint into target from messaging.groups g
        where g.conversation_id=(p_data->>'conversationId')::uuid and g.creator_id=auth.uid()
          and g.source='admin_direct' and g.scope ~ '^event:[1-9][0-9]*$';
      if target is not null then return messaging.private_message_actor('event:'||target); end if;
    end if;$new$),
    ('messaging.group_api(text,jsonb)',
     $old$declare uid uuid:=messaging.actor();$old$,
     $new$declare uid uuid:=messaging.event_api_actor(p_action,p_data);$new$),
    ('messaging.group_api(text,jsonb)',
     $old$  elsif p_action='send' then$old$,
     $new$  elsif p_action='send' then
    if g.source='admin_direct' and g.scope ~ '^event:[1-9][0-9]*$' and messaging.is_event_staff_only(g.creator_id)
      and not messaging.event_sending_open(substring(g.scope from 7)::bigint) then
      raise exception 'This event conversation is read-only.' using errcode='42501';
    end if;$new$),
    ('messaging.conversation_json(uuid,uuid)',
     $old$'canSend',gm.status='accepted' and exists$old$,
     $new$'canSend',gm.status='accepted' and case
      when g.source='admin_direct' and g.scope ~ '^event:[1-9][0-9]*$' and messaging.is_event_staff_only(g.creator_id)
      then messaging.event_sending_open(substring(g.scope from 7)::bigint) else true end and exists$new$),
    ('messaging.group_access(uuid,uuid)',
     $old$or not (messaging.interactive(p_user) or (member.status='invited'$old$,
     $new$or not (messaging.interactive(p_user)
      or (g.source='admin_direct' and g.creator_id is not distinct from p_user
          and messaging.event_private_staff(g.scope,p_user))
      or (member.status='invited'$new$),

    ('public.messaging_admin_inbox(jsonb)',
     $old$v_uid uuid := messaging.actor();$old$,
     $new$v_uid uuid := messaging.private_message_actor(p_data->>'scope');$new$),
    ('public.messaging_admin_inbox(jsonb)',
     $old$or not messaging.interactive(v_uid) then$old$,
     $new$or not (messaging.interactive(v_uid) or messaging.event_private_staff(v_scope,v_uid)) then$new$),

    ('private.event_communication_counts(bigint)',
     $old$if messaging.actor() = actor and messaging.enabled_for(actor) then$old$,
     $new$if messaging.event_staff_actor(p_event) = actor and messaging.enabled_for(actor) then$new$),
    ('private.event_communication_counts(bigint)',
     $old$and messaging.interactive(actor) and messaging.admin_scope(scope_key)$old$,
     $new$and (messaging.interactive(actor) or messaging.event_private_staff(scope_key,actor))
          and messaging.admin_scope(scope_key)$new$),

    -- A staff-only sender does not have a linked player name.
    ('messaging.message_json_before_groups(uuid,uuid)',
     $old$when m.sender_role='organiser' then 'Event team' end$old$,
     $new$when m.sender_role='organiser' or c.kind='direct' then 'Event team' end$new$),
    ('messaging.message_json_before_groups(uuid,uuid)',
     $old$when r.sender_role='organiser' then 'Event team' end$old$,
     $new$when r.sender_role='organiser' or c.kind='direct' then 'Event team' end$new$)
  ) as changes(signature,old_clause,new_clause)
  loop
    definition := pg_get_functiondef(to_regprocedure(patch.signature));
    if definition is null or (length(definition)-length(replace(definition,patch.old_clause,'')))/length(patch.old_clause) <> 1 then
      raise exception 'Unexpected messaging definition for %',patch.signature using errcode='55000';
    end if;
    execute replace(definition,patch.old_clause,patch.new_clause);
  end loop;
end $migration$;
