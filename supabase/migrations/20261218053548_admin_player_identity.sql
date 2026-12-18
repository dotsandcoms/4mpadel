-- Create the profile and its private birth date atomically. Return only the new ID.
create function private.admin_create_player(p_profile jsonb, p_identity text, p_birth date)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
    p public.players;
    new_id bigint;
    today date := (now() at time zone 'Africa/Johannesburg')::date;
begin
    if auth.uid() is null or private.permission_actor_active() is distinct from true
        or public.is_super_admin(auth.email()) is distinct from true then
        raise exception 'An active super admin is required.' using errcode='42501';
    end if;
    if nullif(btrim(p_identity),'') is null or length(btrim(p_identity)) > 50
        or p_identity ~ '[[:cntrl:]]' or p_birth is null or p_birth not between date '1900-01-01' and today then
        raise exception 'Enter an ID or passport number and a valid birth date.' using errcode='22023';
    end if;
    p := jsonb_populate_record(null::public.players, p_profile);
    if nullif(btrim(p.name),'') is null or p.category not in ('','Beginner','Intermediate','Advanced','Open') then
        raise exception 'Check the player name and playing level.' using errcode='22023';
    end if;
    insert into public.players (
        name, rank_label, points, win_rate, image_url, home_club, club_id, age_group, category, level,
        nationality, bio, sponsors, contact_number, email, gender, approved, region, racket_brand,
        playing_hand, court_side, instagram_link, player_team, id_number, age
    ) values (
        p.name, p.rank_label, p.points, p.win_rate, p.image_url, p.home_club, p.club_id, p.age_group, p.category, p.level,
        p.nationality, p.bio, p.sponsors, p.contact_number, p.email, p.gender, p.approved, p.region, p.racket_brand,
        p.playing_hand, p.court_side, p.instagram_link, p.player_team, btrim(p_identity), extract(year from age(today, p_birth))::integer
    ) returning id into new_id;
    insert into public.player_profile_details (player_id, date_of_birth) values (new_id, p_birth);
    return new_id;
end $$;

create function public.admin_create_player(p_profile jsonb, p_identity text, p_birth date)
returns bigint language sql security invoker set search_path = '' as $$
    select private.admin_create_player(p_profile, p_identity, p_birth);
$$;
revoke all on function private.admin_create_player(jsonb,text,date), public.admin_create_player(jsonb,text,date)
    from public, anon, authenticated, service_role;
grant execute on function private.admin_create_player(jsonb,text,date), public.admin_create_player(jsonb,text,date)
    to authenticated;
