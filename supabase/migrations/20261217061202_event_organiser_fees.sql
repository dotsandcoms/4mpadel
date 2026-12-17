-- Keep negotiated rates off the public calendar. One basis point is 0.01%.
SET LOCAL lock_timeout = '3s';
CREATE TABLE public.event_organiser_fees (
    event_id bigint PRIMARY KEY REFERENCES public.calendar(id) ON DELETE CASCADE,
    rate_bps integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000)
);
ALTER TABLE public.event_organiser_fees ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.event_organiser_fees FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.event_organiser_fees TO authenticated;
CREATE POLICY read_event_organiser_fee ON public.event_organiser_fees FOR SELECT TO authenticated
    USING ((SELECT public.account_is_active()) AND event_id IN (SELECT private.finance_event_ids()));

-- Lock the parent even on the first change. A stale review cannot overwrite
-- another admin's change, and the activity record is part of the same write.
CREATE FUNCTION private.set_event_organiser_fee(p_event_id bigint, p_expected_bps integer, p_rate_bps integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    previous_bps integer;
BEGIN
    IF auth.uid() IS NULL OR auth.email() IS NULL OR private.permission_actor_active() IS DISTINCT FROM true
        OR public.is_super_admin(auth.email()) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Only active super admins can change the 4M fee.' USING ERRCODE = '42501';
    END IF;
    IF p_rate_bps IS NULL OR p_rate_bps NOT BETWEEN 0 AND 10000 THEN
        RAISE EXCEPTION 'Invalid 4M fee.' USING ERRCODE = '22023';
    END IF;
    PERFORM 1 FROM public.calendar WHERE id = p_event_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Event unavailable.' USING ERRCODE = '22023';
    END IF;
    SELECT coalesce((SELECT rate_bps FROM public.event_organiser_fees WHERE event_id = p_event_id), 500)
        INTO previous_bps;
    IF p_expected_bps IS DISTINCT FROM previous_bps THEN
        RAISE EXCEPTION 'The 4M fee changed. Review the latest balance.' USING ERRCODE = '40001';
    END IF;
    IF previous_bps = p_rate_bps THEN RETURN previous_bps; END IF;

    INSERT INTO public.event_organiser_fees(event_id, rate_bps) VALUES (p_event_id, p_rate_bps)
        ON CONFLICT (event_id) DO UPDATE SET rate_bps = excluded.rate_bps;
    PERFORM public._insert_event_activity(p_event_id, auth.email(), 'SUPER_ADMIN',
        'organiser_fee_changed', 'FINANCE',
        'Changed the 4M fee from ' || trim_scale(previous_bps / 100.0) || '% to ' || trim_scale(p_rate_bps / 100.0) || '%',
        jsonb_build_object('previous_bps', previous_bps, 'rate_bps', p_rate_bps));
    RETURN p_rate_bps;
END;
$$;

CREATE FUNCTION public.set_event_organiser_fee(p_event_id bigint, p_expected_bps integer, p_rate_bps integer)
RETURNS integer LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
    SELECT private.set_event_organiser_fee(p_event_id, p_expected_bps, p_rate_bps);
$$;
REVOKE ALL ON FUNCTION private.set_event_organiser_fee(bigint,integer,integer),
    public.set_event_organiser_fee(bigint,integer,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.set_event_organiser_fee(bigint,integer,integer),
    public.set_event_organiser_fee(bigint,integer,integer) TO authenticated;

-- Extend only the existing event projection, preserving caller RLS, scope
-- checks, grants and the single snapshot used by reports and the summary worker.
DO $migration$
DECLARE
    source text := pg_get_functiondef('public.event_finance_overview_source(bigint[])'::regprocedure);
    fields text := 'organiser_interim_payments, organiser_settlement_confirmation';
BEGIN
    IF position(fields IN source) = 0 THEN
        RAISE EXCEPTION 'Unexpected event finance source. Review the event projection.';
    END IF;
    EXECUTE replace(source, fields, fields || $projection$,
            coalesce((SELECT rate_bps FROM public.event_organiser_fees WHERE event_id = calendar.id), 500) AS organiser_fee_bps$projection$);
END;
$migration$;

NOTIFY pgrst, 'reload schema';
