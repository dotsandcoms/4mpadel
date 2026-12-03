-- The private request is the source of truth. Queue a partner push only in the
-- transaction that creates the invitation, using the installed app's route.
create function private.notify_native_club_partner_invitation()
returns trigger language plpgsql security definer set search_path='' as $$
declare recipient text;
begin
  select nullif(lower(btrim(p.email)),'') into recipient
  from public.players p
  where p.id=new.partner_id and p.approved is true and p.account_type='player'
    and not exists (
      select 1 from public.players other
      where other.id<>p.id and lower(btrim(other.email))=lower(btrim(p.email))
    );
  if recipient is not null then
    perform public.enqueue_push(recipient,'partner_invite','Club League partner invitation',
      'A doubles invitation was sent. Open 4M to check your entry.',
      '/events/'||new.event_id::text||'?tab=Overview',
      jsonb_build_object('eventId',new.event_id::text,'round',new.round_number,'nativeClubRequestId',new.id));
  end if;
  return new;
end $$;

revoke all on function private.notify_native_club_partner_invitation() from public,anon,authenticated,service_role;
create trigger notify_native_club_partner_invitation
after insert on private.native_club_signup_requests
for each row when (new.status='invited' and new.partner_id is not null)
execute function private.notify_native_club_partner_invitation();

-- The installed worker checks this flag before sending a claimed delivery.
create function private.expire_native_club_partner_invitation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.status='invited' and (tg_op='DELETE' or new.status<>'invited') then
    update public.push_outbox
    set obsolete=true
    where type='partner_invite' and status='pending' and not obsolete
      and data @> jsonb_build_object('nativeClubRequestId',old.id);
  end if;
  return null;
end $$;

revoke all on function private.expire_native_club_partner_invitation() from public,anon,authenticated,service_role;
create trigger expire_native_club_partner_invitation
after update of status or delete on private.native_club_signup_requests
for each row execute function private.expire_native_club_partner_invitation();
