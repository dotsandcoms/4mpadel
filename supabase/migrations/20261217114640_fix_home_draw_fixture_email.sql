-- The joined calendar.address column must never shadow the signed-in player’s email.
-- Replace the existing reader in place to retain the authenticated-only grant.
create or replace function public.get_my_draw_fixtures() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_actor_email text:=lower(btrim(auth.email()));
begin
  if auth.uid() is null or nullif(v_actor_email,'') is null or private.permission_actor_active() is not true then
    raise exception 'Sign in to see your matches' using errcode='42501';
  end if;
  return (
    with entered as materialized (
      select distinct r.event_id,r.division_id from public.event_registrations r
      where v_actor_email in (lower(btrim(r.email)),lower(btrim(r.partner_email)))
        and coalesce(r.status,'') not in ('withdrawn','cancelled','canceled')
    ), upcoming as (
      select c.id::text as "eventId",c.event_name as "eventName",c.venue,v.id as "divisionId",v.name as division,
        f.match_id as "matchId",f.round_label as round,f.partner,f.opponents,f.starts_at as "startsAt",f.court
      from entered e join public.calendar c on c.id=e.event_id
      join public.tournament_divisions v on v.id=e.division_id and v.event_id=c.id
      join public.draws d on d.event_id=c.id and d.division_id=v.id and d.status in ('published','in_progress')
      cross join lateral private.draw_player_fixtures(d.id) f
      where f.email=v_actor_email and coalesce(c.end_date,c.start_date)>=(now() at time zone 'Africa/Johannesburg')::date
      order by f.starts_at nulls last,c.start_date,f.round_number,f.position_no,f.match_id limit 200
    )
    select coalesce(jsonb_agg(to_jsonb(u)),'[]') from upcoming u
  );
end $$;
