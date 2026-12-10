-- Resolve photos from the current public profile without publishing linked profile IDs.
create or replace function public.get_quick_americano(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', g.id, 'name', g.name, 'club', g.club_name, 'points', g.points, 'courts', g.courts, 'rounds', g.rounds,
    'players', (select jsonb_agg(jsonb_build_object(
                  'id', r.item->>'id', 'name', r.item->>'name', 'image_url', p.image_url) order by r.slot)
                from jsonb_array_elements(g.roster) with ordinality r(item, slot)
                left join public.players_public p on p.id = (r.item->>'profile_id')::bigint),
    'fixtures', g.fixtures, 'host', coalesce(g.owner_id = (select auth.uid()), false),
    'my_slot', (select r->>'id' from jsonb_array_elements(g.roster) r
                where r->>'profile_id' = (select private.quick_americano_player())::text))
  from public.quick_americano_games g where g.id = p_id
$$;

revoke all on function public.get_quick_americano(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_quick_americano(uuid) to anon, authenticated;
notify pgrst, 'reload schema';
