-- Tour membership is a publishing decision, independent of tier and sponsor tags.
alter table public.calendar
  add column is_sapa_pro_tour boolean not null default false;

-- Calendar RLS also permits organisers to edit their own events. Only platform
-- admins can change the tour designation through those same client APIs.
create function private.guard_sapa_pro_tour()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if not new.is_sapa_pro_tour then return new; end if;
  elsif new.is_sapa_pro_tour is not distinct from old.is_sapa_pro_tour then
    return new;
  end if;

  if current_user in ('anon', 'authenticated') and (
    auth.uid() is null or public.account_is_active() is not true
    or public.is_super_admin(auth.email()) is not true
  ) then
    raise exception 'Only an active super admin can change SAPA Pro Tour membership' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_sapa_pro_tour() from public, anon, authenticated;

create trigger guard_sapa_pro_tour before insert or update of is_sapa_pro_tour
on public.calendar for each row execute function private.guard_sapa_pro_tour();
