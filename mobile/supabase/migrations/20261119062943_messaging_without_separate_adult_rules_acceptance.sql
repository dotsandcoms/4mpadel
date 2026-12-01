-- Adults can use messaging as soon as their verified player profile is eligible.
-- Junior messaging still requires current rules and guardian consent.
create or replace function messaging.interactive(p_user uuid) returns boolean language sql stable security definer set search_path='' set timezone='Africa/Johannesburg' as $$
  select exists(select 1 from messaging.accounts a
    join public.player_profile_details d on d.player_id=a.player_id
    join auth.users u on u.id=a.user_id
    where a.user_id=p_user and messaging.enabled_for(p_user) and not a.suspended
    and u.deleted_at is null and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<now())
    and (d.date_of_birth <= (current_date-interval '18 years')::date or (
      a.rules_version='2026-11-05' and (select juniors_enabled from messaging.configuration where singleton)
      and exists(select 1 from messaging.guardian_consents g join messaging.accounts ga on ga.user_id=g.guardian_id
        join auth.users gu on gu.id=ga.user_id join public.player_profile_details gd on gd.player_id=ga.player_id
        where g.junior_id=p_user and g.consented_at is not null and g.revoked_at is null
          and not ga.suspended and gu.deleted_at is null and gu.email_confirmed_at is not null and (gu.banned_until is null or gu.banned_until<now())
          and gd.date_of_birth <= (current_date-interval '18 years')::date)
    )))
$$;
