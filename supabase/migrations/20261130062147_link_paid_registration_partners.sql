-- A signed-in player can combine their existing paid entry with an eligible
-- paid partner in the same division without rewriting either payment.
CREATE OR REPLACE FUNCTION private.manage_registration_team(
    p_action text, p_registration_id uuid, p_other_registration_id uuid, p_division_key text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    first_entry public.event_registrations;
    second_entry public.event_registrations;
    entry public.event_registrations;
    division_key text;
    locked_event_id bigint;
    change_details jsonb;
    player_link boolean := p_action = 'link_paid';
    viewer text := lower(trim(auth.email()));
    target_event public.calendar;
    target_division public.tournament_divisions;
BEGIN
    IF auth.uid() IS NULL OR NOT COALESCE(public.account_is_active(), false) THEN
        RAISE EXCEPTION 'Sign in with an active event-manager account.';
    END IF;
    IF p_action IS NULL OR p_action NOT IN ('merge', 'split', 'link_paid') THEN
        RAISE EXCEPTION 'Choose merge or split.';
    END IF;
    IF p_registration_id IS NULL OR p_other_registration_id IS NULL OR p_registration_id = p_other_registration_id THEN
        RAISE EXCEPTION 'Select two different registrations.';
    END IF;
    SELECT * INTO first_entry FROM public.event_registrations WHERE id = p_registration_id;
    IF player_link THEN
        IF NOT FOUND OR NOT private.permission_actor_active()
            OR viewer IS NULL OR lower(trim(first_entry.email)) IS DISTINCT FROM viewer THEN
            RAISE EXCEPTION 'Choose your own active paid entry.' USING ERRCODE = '42501';
        END IF;
    ELSIF NOT FOUND OR NOT COALESCE(public.can_manage_event(first_entry.event_id), false) THEN
        RAISE EXCEPTION 'You cannot manage entries for this event.';
    END IF;

    -- Match the lock order used by paid-partner replacement. Serialise team edits
    -- and re-read the roster so two managers cannot pair the same player twice.
    locked_event_id := first_entry.event_id;
    SELECT * INTO target_event FROM public.calendar WHERE id = locked_event_id FOR UPDATE;
    IF NOT FOUND OR target_event.event_status = 'cancelled' THEN
        RAISE EXCEPTION 'This event is unavailable or cancelled.';
    END IF;
    PERFORM 1 FROM public.event_registrations WHERE event_id = first_entry.event_id ORDER BY id FOR UPDATE;
    SELECT * INTO first_entry FROM public.event_registrations WHERE id = p_registration_id;
    SELECT * INTO second_entry FROM public.event_registrations WHERE id = p_other_registration_id;
    IF first_entry.id IS NULL OR second_entry.id IS NULL OR first_entry.event_id IS DISTINCT FROM locked_event_id
        OR first_entry.event_id IS DISTINCT FROM second_entry.event_id THEN
        RAISE EXCEPTION 'Both entries must belong to the same event. Refresh and try again.';
    END IF;
    division_key := private.registration_team_division_key(first_entry);
    IF division_key = 'name:' OR division_key IS DISTINCT FROM p_division_key
        OR division_key IS DISTINCT FROM private.registration_team_division_key(second_entry) THEN
        RAISE EXCEPTION 'Both entries must still be in the same division. Refresh and try again.';
    END IF;
    IF lower(COALESCE(first_entry.status, '')) = 'withdrawn' OR lower(COALESCE(second_entry.status, '')) = 'withdrawn' THEN
        RAISE EXCEPTION 'Withdrawn entries cannot be merged or split. Refresh and try again.';
    END IF;
    IF NULLIF(trim(first_entry.email), '') IS NULL OR NULLIF(trim(second_entry.email), '') IS NULL
        OR lower(trim(first_entry.email)) = lower(trim(second_entry.email)) THEN
        RAISE EXCEPTION 'Select two different players with email addresses.';
    END IF;

    IF player_link THEN
        IF lower(trim(first_entry.email)) IS DISTINCT FROM viewer
            OR first_entry.status IS DISTINCT FROM 'registered'
            OR second_entry.status IS DISTINCT FROM 'registered'
            OR first_entry.payment_status IS DISTINCT FROM 'paid'
            OR second_entry.payment_status IS DISTINCT FROM 'paid'
            OR coalesce(first_entry.is_test,false) IS DISTINCT FROM coalesce(second_entry.is_test,false) THEN
            RAISE EXCEPTION 'Both players need active paid entries in this division.' USING ERRCODE = '42501';
        END IF;

        SELECT d.* INTO target_division FROM public.tournament_divisions d
        WHERE d.event_id = locked_event_id AND 'id:' || d.id::text = division_key;
        IF NOT FOUND OR target_event.is_manual IS DISTINCT FROM true OR target_event.sanction_status IN ('pending','rejected')
            OR NOT coalesce(target_division.is_active,true)
            OR target_division.cancelled_at IS NOT NULL THEN
            RAISE EXCEPTION 'This event or division is unavailable.';
        END IF;
        IF target_event.registration_opens_at > clock_timestamp()
            OR target_event.registration_closes_at <= clock_timestamp()
            OR target_division.entries_close_at <= clock_timestamp() THEN
            RAISE EXCEPTION 'Partner changes are outside the registration period.';
        END IF;

        IF (nullif(trim(first_entry.partner_email),'') IS NULL AND nullif(trim(first_entry.partner_name),'') IS NOT NULL)
            OR (nullif(trim(second_entry.partner_email),'') IS NULL AND nullif(trim(second_entry.partner_name),'') IS NOT NULL)
            OR (nullif(trim(first_entry.partner_email),'') IS NOT NULL AND lower(trim(first_entry.partner_email)) <> lower(trim(second_entry.email)))
            OR (nullif(trim(second_entry.partner_email),'') IS NOT NULL AND lower(trim(second_entry.partner_email)) <> viewer) THEN
            RAISE EXCEPTION 'A selected player is already linked to another partner. Refresh and try again.';
        END IF;
    END IF;

    -- A one-way reservation between the selected two is repairable. A complete
    -- mutual team is already merged; links to third players remain blocked below.
    IF p_action IN ('merge', 'link_paid')
        AND lower(trim(COALESCE(first_entry.partner_email, ''))) = lower(trim(second_entry.email))
        AND lower(trim(COALESCE(second_entry.partner_email, ''))) = lower(trim(first_entry.email)) THEN
        IF player_link THEN
            RETURN jsonb_build_object('registration_ids', jsonb_build_array(first_entry.id, second_entry.id), 'division_key', division_key);
        END IF;
        RAISE EXCEPTION 'These players are already linked as a team. Refresh and try again.';
    END IF;

    FOR entry IN SELECT * FROM public.event_registrations WHERE id IN (first_entry.id, second_entry.id)
    LOOP
        IF EXISTS (
            SELECT 1 FROM public.event_registrations r
            WHERE r.event_id = first_entry.event_id AND r.id <> entry.id
                AND lower(COALESCE(r.status, '')) <> 'withdrawn'
                AND private.registration_team_division_key(r) = division_key
                AND lower(trim(r.email)) = lower(trim(entry.email))
        ) THEN RAISE EXCEPTION 'A player has duplicate active entries in this division. Resolve them before changing teams.'; END IF;
        IF EXISTS (
            SELECT 1 FROM public.event_registrations r
            WHERE r.event_id = first_entry.event_id AND r.id <> entry.id
                AND r.id NOT IN (first_entry.id, second_entry.id)
                AND lower(COALESCE(r.status, '')) <> 'withdrawn'
                AND private.registration_team_division_key(r) = division_key
                AND (lower(trim(r.email)) = lower(trim(entry.partner_email))
                     OR lower(trim(r.partner_email)) = lower(trim(entry.email)))
        ) THEN RAISE EXCEPTION 'A selected player is already linked to another active entry. Refresh and try again.'; END IF;
    END LOOP;
    IF p_action = 'split'
        AND lower(trim(COALESCE(first_entry.partner_email, ''))) <> lower(trim(second_entry.email))
        AND lower(trim(COALESCE(second_entry.partner_email, ''))) <> lower(trim(first_entry.email)) THEN
        RAISE EXCEPTION 'These players are no longer a team. Refresh and try again.';
    END IF;

    -- Draw entries are snapshots. Require the existing draw to be cleared first.
    IF EXISTS (
        SELECT 1 FROM public.draws d WHERE d.event_id = first_entry.event_id AND d.status <> 'archived'
            AND (('id:' || d.division_id::text) = division_key OR EXISTS (
                SELECT 1 FROM public.draw_entries e WHERE e.draw_id = d.id
                    AND e.source_registration_id IN (first_entry.id, second_entry.id)
            ))
    ) THEN RAISE EXCEPTION 'This division already has a generated draw. Clear or archive the draw before changing teams.'; END IF;

    change_details := jsonb_build_object(
        'registration_ids', jsonb_build_array(first_entry.id, second_entry.id),
        'division_key', division_key,
        'previous_partners', jsonb_build_array(
            jsonb_build_object('registration_id', first_entry.id, 'partner_name', first_entry.partner_name, 'partner_email', first_entry.partner_email),
            jsonb_build_object('registration_id', second_entry.id, 'partner_name', second_entry.partner_name, 'partner_email', second_entry.partner_email))
    );
    IF p_action IN ('merge', 'link_paid') THEN
        UPDATE public.event_registrations SET partner_name = second_entry.full_name,
            partner_email = second_entry.email, partner_payment_status = second_entry.payment_status
        WHERE id = first_entry.id;
        UPDATE public.event_registrations SET partner_name = first_entry.full_name,
            partner_email = first_entry.email, partner_payment_status = first_entry.payment_status
        WHERE id = second_entry.id;
    ELSE
        UPDATE public.event_registrations SET partner_name = NULL, partner_email = NULL, partner_payment_status = NULL
        WHERE id IN (first_entry.id, second_entry.id);
    END IF;
    INSERT INTO public.event_activity_log(event_id, actor_email, actor_role, action, category, summary, details)
    VALUES (first_entry.event_id, auth.email(), CASE WHEN player_link THEN 'PLAYER' ELSE 'ADMIN' END,
        CASE WHEN player_link THEN 'registration.paid_partners_linked' WHEN p_action = 'merge' THEN 'admin.team_merged' ELSE 'admin.team_split' END,
        CASE WHEN player_link THEN 'PLAYER' ELSE 'ADMIN' END,
        CASE WHEN player_link THEN 'Linked ' WHEN p_action = 'merge' THEN 'Merged ' ELSE 'Split ' END || first_entry.full_name || ' & ' || second_entry.full_name,
        change_details);
    RETURN change_details;
END;
$$;

NOTIFY pgrst, 'reload schema';
