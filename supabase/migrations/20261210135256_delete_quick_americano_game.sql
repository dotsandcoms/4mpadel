-- Requires the Quick Americano games migration. Keep the game table RPC-only.
begin;

create function private.delete_quick_americano(p_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.own_profile_actor();
begin
  delete from public.quick_americano_games
  where id = p_id and owner_id = v_actor;
  return found;
end;
$$;

create function public.delete_quick_americano(p_id uuid)
returns boolean
language sql security invoker set search_path = '' as $$
  select private.delete_quick_americano(p_id);
$$;

revoke all on function private.delete_quick_americano(uuid), public.delete_quick_americano(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.delete_quick_americano(uuid), public.delete_quick_americano(uuid)
  to authenticated;

notify pgrst, 'reload schema';
commit;
