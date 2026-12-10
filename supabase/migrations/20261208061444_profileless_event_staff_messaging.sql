-- Verified organisers use their own account for exact-event operations. A player
-- profile remains required for personal messages, outreach, groups and consent.
do $profileless_event_staff$
declare
  patch record;
  definition text;
begin
  if (select md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))
      from pg_proc p where p.oid=to_regprocedure('messaging.actor()')) is distinct from '024fd905153a57829983d5f64ebc7385'
    or exists(select from pg_proc p where p.oid in ('messaging.require_manager(bigint)'::regprocedure,
      'messaging.event_directory(text)'::regprocedure) and p.prosrc like '%two-factor authentication%') then
    raise exception 'Install the reviewed Messaging actor and event authority before enabling event staff' using errcode='55000';
  end if;

  alter table messaging.accounts alter column player_id drop not null;
  alter table messaging.accounts add constraint messaging_event_staff_no_player_preferences
    check (player_id is not null or not allow_requests);

  create function messaging.is_event_staff_only(p_user uuid) returns boolean
  language sql stable security definer set search_path='' as $staff$
    select exists(select 1 from messaging.accounts a where a.user_id=p_user and a.player_id is null)
  $staff$;

  -- Recheck the live session as well as the event's current assignment. Reader
  -- and realtime paths can be called independently of a prior successful API call.
  create function messaging.event_staff_scope(p_event bigint,p_user uuid) returns boolean
  language sql stable security definer set search_path='' set timezone='Africa/Johannesburg' as $staff$
    select coalesce(p_user=auth.uid(),false) and exists (
      select 1 from auth.users u join auth.sessions s on s.user_id=u.id
      left join messaging.accounts a on a.user_id=u.id
      where u.id=p_user and u.deleted_at is null and u.email_confirmed_at is not null
        and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now())
        and nullif(btrim(u.email),'') is not null and lower(btrim(u.email))=lower(btrim(auth.jwt()->>'email'))
        and s.id::text=auth.jwt()->>'session_id' and (s.not_after is null or s.not_after>now())
        and not coalesce(a.suspended,false)
    ) and exists(select 1 from public.calendar c where c.id=p_event
      and coalesce(c.end_date,c.start_date)::date>=current_date-90 and messaging.manager(c.id))
  $staff$;

  create function messaging.event_staff_room(p_event bigint,p_user uuid) returns boolean
  language sql stable security definer set search_path='' set timezone='Africa/Johannesburg' as $staff$
    select messaging.event_staff_scope(p_event,p_user) and not exists (
      select 1 from messaging.accounts a join public.player_profile_details d on d.player_id=a.player_id
      where a.user_id=p_user and d.date_of_birth>(current_date-interval '18 years')::date
    )
  $staff$;

  create function messaging.event_staff_rules_accepted(p_user uuid) returns boolean
  language sql stable security definer set search_path='' as $staff$
    select exists(select 1 from messaging.accounts a where a.user_id=p_user and a.rules_version='2026-11-05')
  $staff$;

  create function messaging.event_staff_actor(p_event bigint default null) returns uuid
  language plpgsql security definer set search_path='' set timezone='Africa/Johannesburg' as $staff$
  declare uid uuid:=auth.uid();
  begin
    begin
      return messaging.actor();
    exception when insufficient_privilege then
      if sqlerrm<>'Complete your player profile before using messages.' then raise; end if;
    end;
    -- Ambiguous player profiles stay unlinked. Exact event authority is independent.
    if p_event is not null then
      if not messaging.event_staff_scope(p_event,uid) then
        raise exception 'Event messaging access denied.' using errcode='42501';
      end if;
    elsif not exists(select 1 from public.calendar c
      where coalesce(c.end_date,c.start_date)::date>=current_date-90 and messaging.event_staff_scope(c.id,uid)) then
      if messaging.is_event_staff_only(uid) then
        raise exception 'Event messaging access denied.' using errcode='42501';
      end if;
      raise exception 'Complete your player profile before using messages.' using errcode='42501';
    end if;
    insert into messaging.accounts(user_id,player_id,allow_requests) values(uid,null,false) on conflict(user_id) do nothing;
    if not messaging.is_event_staff_only(uid) then return messaging.actor(); end if;
    if exists(select from messaging.accounts a where a.user_id=uid and a.suspended) then
      raise exception 'Messaging is unavailable for this account.' using errcode='42501';
    end if;
    return uid;
  end
  $staff$;

  create function messaging.event_api_actor(p_action text,p_data jsonb) returns uuid
  language plpgsql security definer set search_path='' as $staff$
  declare target bigint;
  begin
    if p_action in ('status','events','accept_rules') then return messaging.event_staff_actor(); end if;
    if p_action='open_event' then
      target:=(p_data->>'eventId')::bigint;
    elsif p_action in ('read','mark_read','audience','send','pause','pin','remove','approve','entrants','reports','resolve_report','delete') then
      select c.event_id into target from messaging.conversations c
      where c.id=(p_data->>'conversationId')::uuid and c.kind in ('event_announcements','event_discussion');
    end if;
    if target is not null then return messaging.event_staff_actor(target); end if;
    return messaging.actor();
  end
  $staff$;

  revoke all on function messaging.is_event_staff_only(uuid),messaging.event_staff_scope(bigint,uuid),
    messaging.event_staff_room(bigint,uuid),messaging.event_staff_rules_accepted(uuid),
    messaging.event_staff_actor(bigint),messaging.event_api_actor(text,jsonb) from public,anon,authenticated,service_role;

  -- Preserve live action implementations, including idempotency, audience,
  -- delivery, set-up and cutoff handling. Refuse any unreviewed predecessor.
  for patch in select * from (values
    ('messaging.actor()', $old$  return u.id;$old$, $new$  if messaging.is_event_staff_only(u.id) then
    -- Link only a freshly verified unique profile. Preserve its same account,
    -- existing audit records and conservative incoming-message preference.
    begin
      update messaging.accounts a set player_id=profile.id
      from (select min(p.id) id from public.players p
        where lower(btrim(p.email))=lower(btrim(u.email)) having count(*)=1) candidate
      join public.players_public profile on profile.id=candidate.id
      join public.player_profile_details details on details.player_id=profile.id and details.date_of_birth is not null
      where a.user_id=u.id and a.player_id is null and not a.suspended
        and not exists (select 1 from messaging.accounts other where other.player_id=profile.id);
    exception when unique_violation then null;
    end;
    if exists(select 1 from messaging.accounts where user_id=u.id and suspended) then
      raise exception 'Messaging is unavailable for this account.' using errcode='42501';
    end if;
    if messaging.is_event_staff_only(u.id) then
      raise exception 'Complete your player profile before using messages.' using errcode='42501';
    end if;
  end if;
  return u.id;$new$),
    ('messaging.event_directory(text)', 'declare uid uuid:=messaging.actor();', 'declare uid uuid:=messaging.event_staff_actor();'),
    ('messaging.event_analytics(bigint)', 'declare uid uuid:=messaging.actor();', 'declare uid uuid:=messaging.event_staff_actor(p_event);'),
    ('messaging.event_audience(bigint,jsonb)', 'declare uid uuid:=messaging.actor();', 'declare uid uuid:=messaging.event_staff_actor(p_event);'),
    ('public.messaging_event_directory_preview(text,text)', 'uid uuid := messaging.actor();', 'uid uuid := messaging.event_staff_actor();'),
    ('messaging.event_access(bigint,uuid)', $old$u.email_confirmed_at is not null and not a.suspended;$old$,
      $new$u.email_confirmed_at is not null and not a.suspended and a.player_id is not null;$new$),
    ('messaging.api_before_groups(text,jsonb)', 'uid:=messaging.actor();', 'uid:=messaging.event_api_actor(p_action,p_data);'),
    ('messaging.api_before_groups(text,jsonb)', $old$  if p_action='status' then
    return jsonb_build_object('enabled',$old$, $new$  if p_action='status' then
    if messaging.is_event_staff_only(uid) then
      return jsonb_build_object('enabled',messaging.enabled_for(uid),'eventStaffOnly',true,'interactive',false,
        'rulesAccepted',messaging.event_staff_rules_accepted(uid),'supportAllowed',false,'needsBirthDate',false,'junior',false,
        'juniorsEnabled',cfg.juniors_enabled,'allowRequests',false,'consents','[]'::jsonb);
    end if;
    return jsonb_build_object('enabled',$new$),
    ('messaging.api_before_groups(text,jsonb)',
      'insert into messaging.members(conversation_id,user_id) select id,uid from messaging.conversations where event_id=event',
      'insert into messaging.members(conversation_id,user_id,active) select id,uid,not messaging.is_event_staff_only(uid) from messaging.conversations where event_id=event'),
    ('messaging.api_before_groups(text,jsonb)',
      $old$if not cfg.sending_enabled or not messaging.interactive(uid) or (c.kind='direct' and c.state<>'accepted') then$old$,
      $new$if c.kind in ('event_announcements','event_discussion') and not messaging.interactive(uid)
      and messaging.event_staff_room(c.event_id,uid) and not messaging.event_staff_rules_accepted(uid) then
      raise exception 'Complete messaging setup before sending event messages.' using errcode='42501';
    end if;
    if not cfg.sending_enabled or not (messaging.interactive(uid)
      or (c.kind in ('event_announcements','event_discussion') and messaging.event_staff_room(c.event_id,uid)
        and messaging.event_staff_rules_accepted(uid)))
      or (c.kind='direct' and c.state<>'accepted') then$new$),
    ('messaging.api(text,jsonb)',
      $old$if p_action='status' then return messaging.api_before_groups(p_action,p_data)||jsonb_build_object('groupsEnabled',(select groups_enabled from messaging.configuration where singleton)); end if;$old$,
      $new$if p_action='status' then
    result:=messaging.api_before_groups(p_action,p_data);
    return result||jsonb_build_object('groupsEnabled',(select groups_enabled from messaging.configuration where singleton)
      and not coalesce((result->>'eventStaffOnly')::boolean,false));
  end if;$new$),
    ('messaging.snapshot(boolean)',
      $old$rows:=case when status->>'enabled'='true' then messaging.api('list') else '[]'::jsonb end;$old$,
      $new$rows:=case when status->>'enabled'='true' and status->>'eventStaffOnly' is distinct from 'true'
    then messaging.api('list') else '[]'::jsonb end;$new$),
    ('messaging.can_read_before_groups(uuid,uuid)', $old$  if c.id is null then return false; end if;$old$,
      $new$  if c.id is null then return false; end if;
  if messaging.is_event_staff_only(p_user) then
    return c.kind in ('event_announcements','event_discussion') and messaging.event_staff_room(c.event_id,p_user);
  end if;
  if c.kind='event_discussion' and messaging.event_staff_room(c.event_id,p_user) then return true;
  end if;$new$),
    ('messaging.conversation_json_before_groups(uuid,uuid)', $old$    if c.paused then reason:='The organiser has paused this discussion.'; end if;$old$,
      $new$    if c.paused then reason:='The organiser has paused this discussion.'; end if;
    if is_manager and not messaging.interactive(p_user) and not messaging.event_staff_rules_accepted(p_user) then
      can_send:=false;reason:='Accept messaging rules before sending event messages.';
    end if;$new$),
    ('messaging.realtime_can_read_before_groups(text)', 'uid:=messaging.actor();',
      $new$uid:=messaging.event_api_actor('read',jsonb_build_object('conversationId',substring(p_topic from 18)));$new$),
    ('messaging.realtime_can_read(text)', 'declare uid uuid:=messaging.actor(); cid uuid;', 'declare uid uuid; cid uuid;'),
    ('messaging.realtime_can_read(text)', $old$    if exists(select 1 from messaging.groups where conversation_id=cid) then
      return messaging.group_access(cid,uid)$old$, $new$    if exists(select 1 from messaging.groups where conversation_id=cid) then
      if messaging.is_event_staff_only(auth.uid()) then return false; end if;
      uid:=messaging.actor();
      return messaging.group_access(cid,uid)$new$),
    ('messaging.message_json_before_groups(uuid,uuid)', $old$coalesce(p.name,'Former player')$old$,
      $new$coalesce(p.name,case when messaging.is_event_staff_only(m.sender_id) then
      case when m.sender_role='admin' then '4M Admin' when m.sender_role='organiser' then 'Event team' end end,'Former player')$new$),
    ('messaging.message_json_before_groups(uuid,uuid)', $old$coalesce(rp.name,'Former player')$old$,
      $new$coalesce(rp.name,case when messaging.is_event_staff_only(r.sender_id) then
      case when r.sender_role='admin' then '4M Admin' when r.sender_role='organiser' then 'Event team' end end,'Former player')$new$),
    ('messaging.event_analytics(bigint)', $old$coalesce(sender.name,'Former player')$old$,
      $new$coalesce(sender.name,case when messaging.is_event_staff_only(m.sender_id) then
      case when m.sender_role='admin' then '4M Admin' when m.sender_role='organiser' then 'Event team' end end,'Former player')$new$)
  ) changes(signature,old_clause,new_clause) loop
    definition:=pg_get_functiondef(to_regprocedure(patch.signature));
    if definition is null or (length(definition)-length(replace(definition,patch.old_clause,'')))/length(patch.old_clause)<>1 then
      raise exception 'Unexpected Messaging predecessor for %',patch.signature using errcode='55000';
    end if;
    execute replace(definition,patch.old_clause,patch.new_clause);
  end loop;
  notify pgrst,'reload schema';
end;
$profileless_event_staff$;
