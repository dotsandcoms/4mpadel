-- Look up an existing direct chat even when its history was cleared on this account.
create function messaging.find_direct_conversation(p_player_id bigint) returns uuid
language plpgsql security definer set search_path='' set timezone='Africa/Johannesburg' as $$
declare
  caller_id uuid := messaging.actor();
  conversation_id uuid;
begin
  select c.id into conversation_id
  from messaging.accounts recipient
  join messaging.conversations c
    on c.pair_key = least(caller_id::text, recipient.user_id::text) || ':' || greatest(caller_id::text, recipient.user_id::text)
  where recipient.player_id = p_player_id
    and recipient.user_id <> caller_id
    and c.kind = 'direct'
    and c.state in ('pending', 'accepted')
    and messaging.can_read(c.id, caller_id);

  return conversation_id;
end
$$;

create function public.messaging_find_direct_conversation(p_player_id bigint) returns uuid
language sql security invoker set search_path='' as $$
  select messaging.find_direct_conversation(p_player_id)
$$;

revoke all on function messaging.find_direct_conversation(bigint), public.messaging_find_direct_conversation(bigint)
  from public, anon, authenticated, service_role;
grant execute on function messaging.find_direct_conversation(bigint), public.messaging_find_direct_conversation(bigint)
  to authenticated;

notify pgrst, 'reload schema';
