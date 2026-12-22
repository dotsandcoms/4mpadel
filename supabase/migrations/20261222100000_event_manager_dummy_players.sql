begin;

create function private.is_dummy_event_player_email(p_email text) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_email ~* '@dummy[.]4mpadel[.]invalid[[:space:]]*$', false)
$$;

create function private.guard_event_dummy_player() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if not (private.is_dummy_event_player_email(new.email)
        or private.is_dummy_event_player_email(new.partner_email)
        or private.is_dummy_event_player_email(new.registered_by)) then
        return new;
    end if;

    if private.is_dummy_event_player_email(new.email) then
        new.pay_token := null;
    end if;

    -- Checked staff operations can register or move an event-only participant.
    if private.permission_actor_active() and public.can_manage_event(new.event_id) then
        return new;
    end if;

    if tg_op = 'UPDATE' then
        -- Billing and withdrawal may keep an existing link. Prevent new links,
        -- transfers between events or divisions, and reactivating withdrawn rows.
        if row(new.event_id, new.division_id, new.division, lower(btrim(new.email)),
            lower(btrim(new.partner_email)), lower(btrim(new.registered_by)))
            is not distinct from row(old.event_id, old.division_id, old.division, lower(btrim(old.email)),
            lower(btrim(old.partner_email)), lower(btrim(old.registered_by)))
            and (old.status is distinct from 'withdrawn' or new.status = 'withdrawn') then
            return new;
        end if;
        -- Preserve system updates that remove a link or redact an account.
        if (private.worker_write() or private.account_deletion_context() or private.verified_email_change_context())
            and (new.event_id, new.division_id, new.division) is not distinct from (old.event_id, old.division_id, old.division)
            and (not private.is_dummy_event_player_email(new.email) or new.email is not distinct from old.email)
            and (not private.is_dummy_event_player_email(new.partner_email) or new.partner_email is not distinct from old.partner_email)
            and (not private.is_dummy_event_player_email(new.registered_by) or new.registered_by is not distinct from old.registered_by)
            and (old.status is distinct from 'withdrawn' or new.status = 'withdrawn') then
            return new;
        end if;
    end if;

    raise exception 'Only an event manager can add or move a dummy player.' using errcode = '42501';
end $$;

create trigger guard_event_dummy_player
before insert or update on public.event_registrations
for each row execute function private.guard_event_dummy_player();

-- Keep the profile gender requirement for every profile-backed entrant. The
-- registration and checkout triggers separately validate reserved identities.
create or replace function private.assert_event_division_gender(
    p_event bigint, p_division uuid, p_name text, p_email text, p_partner_email text
) returns void
language plpgsql set search_path = '' as $$
declare
    required_gender text;
    profile_gender text;
    contact text;
    entrant text;
    label text;
begin
    select private.registration_gender(d.gender) into required_gender
    from public.tournament_divisions d
    where d.event_id = p_event and (
        d.id = p_division or (p_division is null and lower(btrim(d.name)) = lower(btrim(p_name)))
    )
    order by d.id limit 1 for share;

    if not found and exists (
        select 1 from public.tournament_divisions d
        where d.event_id = p_event and d.is_active is distinct from false
            and private.registration_gender(d.gender) is not null
    ) then
        raise exception 'Choose a valid division for this event.';
    end if;
    if required_gender is null then return; end if;

    label := case required_gender when 'male' then 'Men’s' else 'Women’s' end;
    for entrant, contact in
        select 'The player', p_email
        union all
        select 'The partner', p_partner_email where nullif(btrim(p_partner_email), '') is not null
    loop
        contact := lower(btrim(private.canonical_entry_contact(contact, p_event)));
        if private.is_dummy_event_player_email(contact) then continue; end if;

        select case when count(distinct g.value) = 1 then min(g.value) end into profile_gender
        from public.players p
        cross join lateral (values(private.registration_gender(p.gender))) as g(value)
        where lower(btrim(p.email)) = contact;

        if profile_gender is null then
            raise exception '% needs a gender on their player profile before entering this division.', entrant;
        elsif profile_gender <> required_gender then
            raise exception '% is not eligible for this % division.', entrant, label;
        end if;
    end loop;
end $$;

create or replace function private.guard_checkout_hold_division_gender() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if new.state = 'active' and not private.verified_email_change_context() then
        if private.is_dummy_event_player_email(new.email)
            or (private.is_dummy_event_player_email(new.payload->>'partner_email') and not exists (
                select 1 from public.event_registrations r
                where r.event_id = new.event_id and r.status = 'registered'
                    and (r.division_id = new.division_id or (r.division_id is null and r.division = new.division))
                    and lower(btrim(r.email)) = lower(btrim(new.email))
                    and lower(btrim(r.partner_email)) = lower(btrim(new.payload->>'partner_email'))
            )) then
            raise exception 'Only an event manager can add a dummy player.' using errcode = '42501';
        end if;
        perform private.assert_event_division_gender(new.event_id, new.division_id, new.division, new.email, new.payload->>'partner_email');
    end if;
    return new;
end $$;

create function private.guard_dummy_event_online_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if new.payment_type = 'event_entry_fee' and new.payment_method = 'paystack'
        and new.status in ('pending', 'processing') and (
            private.is_dummy_event_player_email(new.metadata->>'registrant_email')
            or private.is_dummy_event_player_email(new.metadata->>'email')
            or exists (
                select 1 from jsonb_array_elements(case when jsonb_typeof(new.metadata->'covers') = 'array'
                    then new.metadata->'covers' else '[]'::jsonb end) item
                where private.is_dummy_event_player_email(item->>'email')
            )
        ) then
        raise exception 'Arrange payment for a dummy player with the event organiser.' using errcode = '42501';
    end if;
    return new;
end $$;

create trigger guard_dummy_event_online_payment
before insert or update of status, metadata, payment_method, payment_type on public.payments
for each row execute function private.guard_dummy_event_online_payment();

revoke all on function private.is_dummy_event_player_email(text), private.guard_event_dummy_player(),
    private.guard_dummy_event_online_payment() from public, anon, authenticated, service_role;

create or replace function private.americano_display_rotation(p_rotation jsonb) returns jsonb
language plpgsql immutable strict set search_path = '' as $$
declare
    roster jsonb := p_rotation->'players';
begin
    if roster is null then return p_rotation; end if;
    if jsonb_typeof(roster) is distinct from 'array' then
        raise exception 'Americano players must be an array' using errcode = '22023';
    end if;
    if exists (
        select from jsonb_array_elements(roster) r(value)
        where jsonb_typeof(r.value->'id') is distinct from 'string'
            or r.value->>'id' !~ '^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}(:partner)?$'
            or jsonb_typeof(r.value->'name') is distinct from 'string'
    ) then
        raise exception 'An Americano roster has an unsupported player key or display name' using errcode = '22023';
    end if;

    -- Older editors save the public roster when recording a score. Retain the
    -- marker on those writes so the published-roster comparison remains strict.
    return jsonb_set(p_rotation, '{players}', coalesce((
        select jsonb_agg(jsonb_build_object('id', r.value->'id', 'name', r.value->'name') ||
            case when private.is_dummy_event_player_email(r.value->>'email') or r.value->'is_dummy' = 'true'::jsonb
                then '{"is_dummy":true}'::jsonb else '{}'::jsonb end order by r.ordinal)
        from jsonb_array_elements(roster) with ordinality r(value, ordinal)
    ), '[]'::jsonb), false);
end $$;

-- The existing invoker writer calls the pure display projection.
grant execute on function private.is_dummy_event_player_email(text) to authenticated, service_role;

commit;
