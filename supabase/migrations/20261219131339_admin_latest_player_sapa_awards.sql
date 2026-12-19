-- The Players directory shows the latest profile-visible award for each player
-- on the current page. Reuse the profile reader's publication rules.
create function public.admin_latest_player_sapa_awards(p_player_ids bigint[])
returns jsonb language plpgsql stable security invoker set search_path='' as $$
begin
    if auth.jwt()->>'role' is distinct from 'authenticated' or private.admin_module('players') is distinct from true then
        raise exception 'Players admin access is required.' using errcode='42501';
    end if;
    if p_player_ids is null or cardinality(p_player_ids)>50 or coalesce(array_ndims(p_player_ids),1)<>1
        or exists(select from unnest(p_player_ids) id group by id having id is null or id<1 or count(*)>1) then
        raise exception 'Choose up to 50 distinct player IDs.' using errcode='22023';
    end if;

    return (
        with latest as materialized (
            select id,ordering,public.sapa_profile_event_points(id)->0 as award
            from unnest(p_player_ids) with ordinality as players(id,ordering)
        )
        select coalesce(jsonb_agg(award||jsonb_build_object('playerId',id::text) order by ordering)
            filter (where award is not null),'[]'::jsonb)
        from latest
    );
end $$;

revoke all on function public.admin_latest_player_sapa_awards(bigint[]) from public,anon,authenticated,service_role;
grant execute on function public.admin_latest_player_sapa_awards(bigint[]) to authenticated;
notify pgrst,'reload schema';
