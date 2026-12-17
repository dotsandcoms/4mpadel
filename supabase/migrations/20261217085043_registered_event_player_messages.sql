-- Only an authorised event sender can open a private thread with a current
-- entrant. Keep the existing scope, registration, block, age/consent, opt-out,
-- retry, audit and notification checks in messaging.api and create_group.
-- Patch the existing private function, aborting on an unexpected definition.
do $migration$
declare
  definition text := pg_get_functiondef('messaging.create_group(jsonb,text,text)'::regprocedure);
  patch record;
begin
  for patch in
    select * from (values
      ('v_global boolean;',
       $new$v_global boolean;
  v_event_direct boolean := p_source='admin_direct' and p_scope ~ '^event:[1-9][0-9]*$';$new$),

      -- A real message can use the normal body limit. Invitations keep theirs.
      ($old$or body is null or char_length(body) not between 1 and 300 then raise exception 'Write a group name and an introduction of up to 300 characters.'; end if;$old$,
       $new$or body is null
     or char_length(body) not between 1 and (case when v_event_direct then 4000 else 300 end) then
    if v_event_direct then raise exception 'Write a message of up to 4,000 characters.'; end if;
    raise exception 'Write a group name and an introduction of up to 300 characters.';
  end if;$new$),

      -- admin_send splits a batch into one call per recipient. The preceding
      -- provision_request_recipient and scope_player checks validate each player.
      ($old$select * into g from messaging.groups where creator_id=uid and client_id=key;$old$,
       $new$if v_event_direct and (cardinality(users) <> 1 or not messaging.interactive(users[1])) then
    raise exception 'Messaging is unavailable for this player.' using errcode='42501';
  end if;
  select * into g from messaging.groups where creator_id=uid and client_id=key;$new$),

      ($old$return jsonb_build_object('id',g.conversation_id,'status','requested');$old$,
       $new$return jsonb_build_object('id',g.conversation_id,'status',case when v_event_direct then 'sent' else 'requested' end);$new$),

      -- Serialize with respond/leave on an older invitation. Only an eligible
      -- new send can open a pending thread. Never reopen a declined thread.
      ($old$if exists(select 1 from messaging.group_members where conversation_id=cid and user_id=users[1] and status='invited') then return jsonb_build_object('id',cid,'status','waiting'); end if;$old$,
       $new$if v_event_direct then
        perform pg_advisory_xact_lock(hashtextextended(cid::text,7024));
        update messaging.group_members set status='accepted'
          where conversation_id=cid and user_id=users[1] and status='invited';
      elsif exists(select 1 from messaging.group_members where conversation_id=cid and user_id=users[1] and status='invited') then
        return jsonb_build_object('id',cid,'status','waiting');
      end if;$new$),

      -- Membership determines inbox placement and push policy. Keep the first
      -- message ID for visibility and retry checks without advancing read_seq.
      ($old$select cid,value,'invited' from unnest(users) value;$old$,
       $new$select cid,value,case when v_event_direct then 'accepted' else 'invited' end from unnest(users) value;$new$),
      ($old$return jsonb_build_object('id',cid,'status','requested');$old$,
       $new$return jsonb_build_object('id',cid,'status',case when v_event_direct then 'sent' else 'requested' end);$new$)
    ) as changes(old_clause, new_clause)
  loop
    if (length(definition)-length(replace(definition,patch.old_clause,'')))/length(patch.old_clause) <> 1 then
      raise exception 'Unexpected messaging.create_group definition at %', left(patch.old_clause,64);
    end if;
    definition := replace(definition,patch.old_clause,patch.new_clause);
  end loop;
  execute definition;
end $migration$;
