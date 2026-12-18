set local lock_timeout = '3s';

-- Listing an invitation is independent of approval. Retain the draft sanction
-- until the signed decision so draw, settlement and award guards stay closed.
do $calendar$
declare
    original text;
    revised text;
begin
    select pg_get_functiondef(oid) into original from pg_proc
      where oid='private.guard_sapa_event()'::regprocedure
        and md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='fdc6edc88636e7c2a8692708d7064e72';
    revised := replace(original,
        $old$if new.sapa_rules_status <> 'accepted' then$old$,
        $new$if new.sapa_rules_status='pending' then
            new.sanction_status := 'draft';
            -- Host edits cannot unhide a listing. SAPA can still hide it.
            if not elevated then new.is_visible := old.is_visible; end if;
            if new.federation_sanction_status='rejected' then new.is_visible := false; end if;
            return new;
        end if;
        if new.sapa_rules_status <> 'accepted' then$new$);
    if revised is not distinct from original then raise exception 'Unexpected SAPA lifecycle guard'; end if;
    execute revised;

    select pg_get_functiondef(oid) into original from pg_proc
      where oid='private.sapa_host_email_details(public.calendar)'::regprocedure
        and md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='343257181e2f41c1487ca2c6a1f3b3bf';
    revised := replace(original,'and e.is_visible is false and private.sapa_licence','and private.sapa_licence');
    if revised is not distinct from original then raise exception 'Unexpected host invitation check'; end if;
    execute revised;
end $calendar$;

-- Existing pending invitations used to be hidden unconditionally. Restore only
-- upcoming public listings, without changing a decision or sending an email.
-- The normal organiser guard preserves the old flag, so apply this final
-- visibility override only during the migration, after all lifecycle checks.
create function private.list_existing_sapa_invitation() returns trigger
language plpgsql set search_path='' as $$
begin
    new.is_visible := true;
    return new;
end $$;
revoke all on function private.list_existing_sapa_invitation() from public,anon,authenticated,service_role;
create trigger zzzz_list_existing_sapa_invitation before update of is_visible on public.calendar
    for each row when (new.sapa_rules_status='pending' and new.sanction_status='draft'
        and new.event_status='active' and new.cancelled_at is null)
    execute function private.list_existing_sapa_invitation();
update public.calendar c set is_visible=true
    where c.sapa_rules_status='pending' and c.sapa_review_key is not null and c.is_visible is false
      and c.sanction_status='draft' and c.federation_sanction_status is distinct from 'rejected'
      and c.cancelled_at is null and c.event_status='active' and c.pending_changes is null
      and c.start_date >= (now() at time zone 'Africa/Johannesburg')::date
      and coalesce(c.registration_access,'public')='public'
      and private.sapa_licence(c.sapa_status) and c.is_manual and not coalesce(c.is_weekly,false)
      and not coalesce(c.is_league,false) and c.registration_closes_at is not null
      and exists(select from public.organisations o where o.id=c.organisation_id and o.status='approved');
drop trigger zzzz_list_existing_sapa_invitation on public.calendar;
drop function private.list_existing_sapa_invitation();

-- Block direct entry and checkout requests as well as the buttons, including
-- stale tabs. Retain the existing deadline, division and access checks.
do $registration$
declare
    original text;
    revised text;
begin
    select pg_get_functiondef(oid) into original from pg_proc
      where oid='private.assert_registration_deadline(bigint,uuid,text,text)'::regprocedure
        and md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='0353010bf3b958dc99982d8927402c4d';
    revised := replace(original,
        'PERFORM 1 FROM public.calendar WHERE id = p_event_id FOR UPDATE;',
        $new$PERFORM 1 FROM public.calendar WHERE id = p_event_id FOR UPDATE;
    IF EXISTS (SELECT FROM public.calendar WHERE id=p_event_id AND sapa_rules_status IN ('draft','pending','declined')) THEN
        RAISE EXCEPTION 'Registration requires an accepted host agreement.';
    END IF;$new$);
    if revised is not distinct from original then raise exception 'Unexpected registration deadline check'; end if;
    execute revised;

    select pg_get_functiondef(oid) into original from pg_proc
      where oid='public.assert_event_registration_payments_open(jsonb)'::regprocedure
        and md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='3231bba572109d234b7086e64057f075';
    revised := replace(original,
        'FOR entry IN SELECT value FROM jsonb_array_elements(p_rows) LOOP',
        $new$FOR entry IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
        IF EXISTS (SELECT FROM public.calendar WHERE id=(entry->>'event_id')::bigint
                   AND sapa_rules_status IN ('draft','pending','declined')) THEN
            RAISE EXCEPTION 'Registration requires an accepted host agreement.';
        END IF;$new$);
    if revised is not distinct from original then raise exception 'Unexpected registration payment check'; end if;
    execute revised;
end $registration$;
