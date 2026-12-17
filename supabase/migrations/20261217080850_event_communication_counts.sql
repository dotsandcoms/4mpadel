-- When the player replies, group_access checks the sender's event rights.
-- Keep the existing scope rules and disambiguate the email from calendar.address.
create or replace function messaging.admin_scope_for(p_scope text,p_user uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
declare v_email text; v_event bigint;
begin
  select lower(trim(u.email)) into v_email from auth.users u join messaging.accounts a on a.user_id=u.id where u.id=p_user and not a.suspended and u.deleted_at is null and (u.banned_until is null or u.banned_until<now());
  if v_email is null then return false; end if;
  if p_scope='platform' then return public.is_super_admin(v_email); end if;
  if p_scope~'^org:[0-9a-f-]{36}$' then
    return exists(select 1 from public.organisations o where o.id=substring(p_scope from 5)::uuid and (public.is_super_admin(v_email)
      or exists(select 1 from public.organisation_members m where m.organisation_id=o.id and lower(trim(m.user_email))=v_email and m.role in ('owner','admin'))
      or exists(select 1 from public.players p where p.id=o.created_by and lower(trim(p.email))=v_email)));
  end if;
  if p_scope~'^event:[1-9][0-9]*$' then
    v_event:=substring(p_scope from 7)::bigint;
    if p_user=auth.uid() then return messaging.manager(v_event); end if;
    return exists(select 1 from public.calendar e where e.id=v_event and (public.is_super_admin(v_email) or lower(trim(e.organiser_email))=v_email
      or v_email=any(select lower(trim(value)) from unnest(e.event_co_admins) value)
      or messaging.admin_scope_for('org:'||e.organisation_id::text,p_user)
      or exists(select 1 from public.admin_sidebar_permissions permission where lower(trim(permission.email))=v_email and coalesce(permission.module_permissions->'event-mgmt'->'allowedEvents','[]') @> jsonb_build_array(v_event))));
  end if;
  return false;
end $$;
revoke all on function messaging.admin_scope_for(text,uuid) from public, anon, authenticated, service_role;

-- Tab badges need totals without opening a conversation, fetching ticket contents
-- or advancing a read receipt. Use the same actor and visibility checks as the inboxes.
create function private.event_communication_counts(p_event bigint) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'Africa/Johannesburg' as $$
declare
  actor uuid := private.help_actor();
  open_requests bigint;
  unread jsonb;
  scope_key text := 'event:' || p_event::text;
begin
  if actor is null or p_event is null or not coalesce(messaging.manager(p_event), false) then
    raise exception 'Event access required.' using errcode = '42501';
  end if;
  if private.help_staff(p_event) then
    select count(*) into open_requests from public.help_requests
      where event_id = p_event and status = 'open';
  end if;

  -- A manager without a usable messaging account may still manage requests.
  begin
    if messaging.actor() = actor and messaging.enabled_for(actor) then
      perform messaging.require_manager(p_event);
      with channels as materialized (
        select c.id, c.kind from messaging.conversations c
        where c.event_id = p_event and c.kind in ('event_announcements', 'event_discussion')
          and messaging.can_read(c.id, actor)
        union all
        select g.conversation_id, 'players' from messaging.groups g
        where g.creator_id = actor and g.scope = scope_key and g.source in ('admin_direct', 'admin_group')
          and (select groups_enabled from messaging.configuration where singleton)
          and messaging.interactive(actor) and messaging.admin_scope(scope_key)
          and messaging.group_access(g.conversation_id, actor)
      ), totals as (
        select c.kind, count(*) as n from channels c
        left join messaging.members member on member.conversation_id = c.id and member.user_id = actor
        join messaging.messages m on m.conversation_id = c.id
        where m.sender_id is distinct from actor and m.deleted_at is null
          and (m.seq > coalesce(member.read_seq, 0) or m.seq >= member.marked_unread_from)
          and messaging.visible(m.id, actor)
        group by c.kind
      )
      select jsonb_build_object(
        'announcements', coalesce(sum(n) filter (where kind = 'event_announcements'), 0),
        'discussions', coalesce(sum(n) filter (where kind = 'event_discussion'), 0),
        'players', coalesce(sum(n) filter (where kind = 'players'), 0)
      ) into unread from totals;
    end if;
  exception when insufficient_privilege then
    unread := null;
  end;
  return jsonb_build_object('eventId', p_event, 'unread', unread, 'openRequests', open_requests);
end $$;

create function public.event_communication_counts(p_event bigint) returns jsonb
language sql security invoker set search_path = '' as $$
  select private.event_communication_counts(p_event)
$$;
revoke all on function private.event_communication_counts(bigint), public.event_communication_counts(bigint)
  from public, anon, authenticated, service_role;
grant execute on function private.event_communication_counts(bigint), public.event_communication_counts(bigint)
  to authenticated;
