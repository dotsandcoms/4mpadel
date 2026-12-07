-- Installed clients read native draws and their children directly. Apply the
-- Calendar route visibility rules at the parent so direct reads agree with it.
CREATE FUNCTION private.native_draw_has_public_scope(p_event_id bigint, p_division_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.calendar c
        JOIN public.tournament_divisions v ON v.event_id = c.id AND v.id = p_division_id
        WHERE c.id = p_event_id
          AND c.is_visible IS DISTINCT FROM false
          AND c.cancelled_at IS NULL
          AND lower(coalesce(c.event_status, '')) NOT IN ('draft', 'pending', 'private', 'withdrawn', 'cancelled', 'canceled')
          AND coalesce(nullif(c.registration_access, ''), 'public') = 'public'
          AND coalesce(nullif(c.sanction_status, ''), 'approved') = 'approved'
          AND v.cancelled_at IS NULL
    );
$$;

REVOKE ALL ON FUNCTION private.native_draw_has_public_scope(bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.native_draw_has_public_scope(bigint, uuid) TO anon, authenticated;

ALTER POLICY "Public read published native draws" ON public.draws
TO anon, authenticated
USING (
    status IN ('published', 'in_progress', 'completed')
    AND private.native_draw_has_public_scope(event_id, division_id)
);

-- Child policies already look up their exact parent through draws RLS. Notices
-- can also be event-wide. When scoped, require the named draw or division.
ALTER POLICY "Public read native draw announcements" ON public.native_draw_announcements
TO anon, authenticated
USING (
    is_active AND EXISTS (
        SELECT 1
        FROM public.draws d
        WHERE d.event_id = native_draw_announcements.event_id
          AND (native_draw_announcements.division_id IS NULL OR d.division_id = native_draw_announcements.division_id)
          AND (native_draw_announcements.draw_id IS NULL OR d.id = native_draw_announcements.draw_id)
          AND d.status IN ('published', 'in_progress', 'completed')
    )
);
