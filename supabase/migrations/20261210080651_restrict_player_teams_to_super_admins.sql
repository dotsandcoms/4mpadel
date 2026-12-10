create or replace function private.guard_player_team_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.player_team is not distinct from old.player_team then return new; end if;
  if tg_op = 'INSERT' and new.player_team is null then return new; end if;

  if not (private.permission_actor_active()
          and coalesce(public.is_super_admin(lower(auth.email())), false)) then
    raise exception 'Only 4M Padel super admins can change a player team.' using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function private.guard_player_team_assignment() from public, anon, authenticated, service_role;

create or replace trigger guard_player_team_assignment
before insert or update on public.players
for each row execute function private.guard_player_team_assignment();
