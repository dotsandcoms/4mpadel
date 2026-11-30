-- Allow verified adults to read an incoming request before they accept the rules.
-- Sending or joining a conversation still requires messaging.interactive().
create function messaging.can_receive_request(p_user uuid) returns boolean
language sql stable security definer set search_path='' set timezone='Africa/Johannesburg' as $$
  select messaging.interactive(p_user) or (
    messaging.enabled_for(p_user) and exists (
      select 1 from messaging.accounts a
      join auth.users u on u.id=a.user_id
      join public.player_profile_details d on d.player_id=a.player_id
      where a.user_id=p_user and not a.suspended
        and u.email_confirmed_at is not null and u.deleted_at is null
        and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now())
        and d.date_of_birth<=(current_date-interval '18 years')::date
    )
  )
$$;

-- Resolve an existing preference first. A verified adult who has never opened
-- the app can be reached through their unique, published player profile.
create function messaging.request_recipient(p_player bigint) returns uuid
language plpgsql stable security definer set search_path='' set timezone='Africa/Johannesburg' as $$
declare account messaging.accounts; recipient uuid;
begin
  select a.* into account from messaging.accounts a where a.player_id=p_player;
  if found then
    if account.allow_requests and messaging.can_receive_request(account.user_id) then return account.user_id; end if;
    return null;
  end if;

  select (array_agg(u.id))[1] into recipient
  from public.players p
  join public.players_public published on published.id=p.id
  join public.player_profile_details d on d.player_id=p.id
  join auth.users u on lower(btrim(u.email))=lower(btrim(p.email))
  cross join messaging.configuration cfg
  where p.id=p_player and cfg.enabled
    and (cardinality(cfg.pilot_player_ids)=0 or p.id=any(cfg.pilot_player_ids))
    and d.date_of_birth<=(current_date-interval '18 years')::date
    and u.email_confirmed_at is not null and u.deleted_at is null
    and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now())
    and nullif(btrim(p.email),'') is not null
    and not exists(select 1 from public.players other where other.id<>p.id and lower(btrim(other.email))=lower(btrim(p.email)))
    and not exists(select 1 from messaging.accounts other where other.user_id=u.id)
  having count(*)=1;
  return recipient;
end $$;

-- Create the inbox record as part of the sender's existing request transaction.
-- Preserve any existing preferences and recheck after a concurrent insert.
create function messaging.provision_request_recipient(p_player bigint) returns uuid
language plpgsql security definer set search_path='' as $$
declare recipient uuid:=messaging.request_recipient(p_player);
begin
  if recipient is null or recipient=auth.uid() or messaging.blocked(auth.uid(),recipient) then return null; end if;
  if not exists(select 1 from messaging.accounts a where a.user_id=recipient) then
    insert into messaging.accounts(user_id,player_id) values(recipient,p_player) on conflict do nothing;
  end if;
  if messaging.request_recipient(p_player)=recipient and
    exists(select 1 from messaging.accounts a where a.user_id=recipient and a.player_id=p_player) then
    return recipient;
  end if;
  return null;
end $$;

revoke all on function messaging.can_receive_request(uuid),messaging.request_recipient(bigint),
  messaging.provision_request_recipient(bigint) from public,anon,authenticated,service_role;

-- Patch the live definitions in place so the unrelated notification, moderation,
-- group, event and tenant access logic remains exactly as previously migrated.
do $migration$
declare patch record; definition text;
begin
  for patch in
    select * from (values
      ('messaging.coach_message_target(uuid)',
        'cfg.sending_enabled and cfg.requests_enabled and recipient.allow_requests and messaging.interactive(coach_account.id)',
        'cfg.sending_enabled and cfg.requests_enabled and messaging.request_recipient(target.player_id)=coach_account.id'),
      ('messaging.api_before_groups(text,jsonb)',
        'select a.user_id into other from messaging.accounts a where a.player_id=target and a.allow_requests and messaging.interactive(a.user_id);',
        'other:=messaging.provision_request_recipient(target);'),
      ('messaging.api_before_groups(text,jsonb)',
        $old$c.requester=uid or not messaging.interactive(uid) then raise exception 'This request is unavailable.'$old$,
        $new$c.requester=uid then raise exception 'This request is unavailable.'$new$),
      ('messaging.api_before_groups(text,jsonb)',
        $old$if response_action not in ('accept','decline') or response_action is null then raise exception 'Choose Accept or Decline.'; end if;$old$,
        $new$if response_action not in ('accept','decline') or response_action is null then raise exception 'Choose Accept or Decline.'; end if;
    if response_action='accept' and not messaging.interactive(uid) then raise exception 'Complete messaging setup before accepting a request.' using errcode='42501'; end if;$new$),
      ('messaging.can_read_before_groups(uuid,uuid)',
        $old$return c.state<>'declined' and messaging.interactive(p_user) and not exists$old$,
        $new$return c.state<>'declined'
      and (messaging.interactive(p_user) or (c.state='pending' and c.requester<>p_user and messaging.can_receive_request(p_user)))
      and not exists$new$),
      ('messaging.group_access(uuid,uuid)',
        'or not messaging.enabled_for(p_user) or not messaging.interactive(p_user)',
        $new$or not messaging.enabled_for(p_user)
    or not (messaging.interactive(p_user) or (member.status='invited' and messaging.can_receive_request(p_user)))$new$),
      ('messaging.group_api(text,jsonb)',
        $old$if answer='accept' and g.source<>'admin_direct'$old$,
        $new$if answer='accept' and not messaging.interactive(uid) then raise exception 'Complete messaging setup before accepting a request.' using errcode='42501'; end if;
    if answer='accept' and g.source<>'admin_direct'$new$),
      ('messaging.create_group(jsonb,text,text)',
        $old$select array_agg(a.user_id order by a.user_id) into users from messaging.accounts a where a.player_id=any(ids) and a.user_id<>uid and a.allow_requests and messaging.interactive(a.user_id) and not messaging.blocked(uid,a.user_id)
    and (p_source='player_group' or v_global or messaging.scope_player(p_scope,a.user_id));$old$,
        $new$select array_agg(a.user_id order by a.user_id) into users
    from unnest(ids) chosen(player_id)
    cross join lateral (select messaging.provision_request_recipient(chosen.player_id) as user_id) a
    where a.user_id is not null and (p_source='player_group' or v_global or messaging.scope_player(p_scope,a.user_id));$new$),
      ('messaging.api(text,jsonb)',
        $old$from messaging.accounts a join public.players p on p.id=a.player_id where a.user_id<>uid and a.allow_requests and messaging.interactive(a.user_id) and not messaging.blocked(uid,a.user_id)
      and position(lower(query) in lower(p.name))>0 order by p.name,p.id limit 30$old$,
        $new$from public.players p cross join lateral (select messaging.request_recipient(p.id) as user_id) a
      where position(lower(query) in lower(p.name))>0 and a.user_id<>uid and not messaging.blocked(uid,a.user_id)
      order by p.name,p.id limit 30$new$),
      ('messaging.api(text,jsonb)',
        $old$a.allow_requests and messaging.interactive(a.user_id)
        and (messaging.scope_player(scope,a.user_id)$old$,
        $new$a.allow_requests and messaging.can_receive_request(a.user_id)
        and (messaging.scope_player(scope,a.user_id)$new$),
      ('messaging.api(text,jsonb)',
        'a.allow_requests and messaging.interactive(a.user_id) and (messaging.scope_player(scope,a.user_id)',
        'a.allow_requests and messaging.can_receive_request(a.user_id) and (messaging.scope_player(scope,a.user_id)')
    ) as patches(signature, old_body, new_body)
  loop
    definition:=pg_get_functiondef(patch.signature::regprocedure);
    if (length(definition)-length(replace(definition,patch.old_body,'')))/length(patch.old_body)<>1 then
      raise exception 'Incoming request migration expected one matching clause in %',patch.signature;
    end if;
    execute replace(definition,patch.old_body,patch.new_body);
  end loop;
end $migration$;
