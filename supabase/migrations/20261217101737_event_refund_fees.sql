-- Existing events keep their negotiated sales rate and pay no refund fee until configured.
-- The existing SELECT-only grant and finance RLS apply to the new column as well.
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.event_organiser_fees
    ADD COLUMN refund_rate_bps integer NOT NULL DEFAULT 0 CHECK (refund_rate_bps BETWEEN 0 AND 10000);

-- Use the same calendar lock as the older sales-only setter. Its upsert changes
-- only rate_bps, so older clients cannot reset the refund rate.
CREATE FUNCTION private.set_event_organiser_fees(
    p_event_id bigint, p_expected_bps integer, p_expected_refund_bps integer,
    p_rate_bps integer, p_refund_rate_bps integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    previous_bps integer;
    previous_refund_bps integer;
    rates jsonb := jsonb_build_object('rate_bps', p_rate_bps, 'refund_rate_bps', p_refund_rate_bps);
BEGIN
    IF auth.uid() IS NULL OR auth.email() IS NULL OR private.permission_actor_active() IS DISTINCT FROM true
        OR public.is_super_admin(auth.email()) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Only active super admins can change 4M fees.' USING ERRCODE = '42501';
    END IF;
    IF p_rate_bps IS NULL OR p_rate_bps NOT BETWEEN 0 AND 10000
        OR p_refund_rate_bps IS NULL OR p_refund_rate_bps NOT BETWEEN 0 AND 10000 THEN
        RAISE EXCEPTION 'Invalid 4M fee percentage.' USING ERRCODE = '22023';
    END IF;
    PERFORM 1 FROM public.calendar WHERE id = p_event_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Event unavailable.' USING ERRCODE = '22023';
    END IF;
    SELECT rate_bps, refund_rate_bps INTO previous_bps, previous_refund_bps
        FROM public.event_organiser_fees WHERE event_id = p_event_id;
    IF NOT FOUND THEN
        previous_bps := 500;
        previous_refund_bps := 0;
    END IF;
    IF previous_bps IS DISTINCT FROM p_expected_bps OR previous_refund_bps IS DISTINCT FROM p_expected_refund_bps THEN
        RAISE EXCEPTION 'The 4M fees changed. Review the latest balance.' USING ERRCODE = '40001';
    END IF;
    IF previous_bps = p_rate_bps AND previous_refund_bps = p_refund_rate_bps THEN RETURN rates; END IF;

    INSERT INTO public.event_organiser_fees(event_id, rate_bps, refund_rate_bps)
        VALUES (p_event_id, p_rate_bps, p_refund_rate_bps)
        ON CONFLICT (event_id) DO UPDATE SET rate_bps = excluded.rate_bps, refund_rate_bps = excluded.refund_rate_bps;
    PERFORM public._insert_event_activity(p_event_id, auth.email(), 'SUPER_ADMIN',
        'organiser_fee_changed', 'FINANCE',
        'Changed 4M fees on entry sales from ' || trim_scale(previous_bps / 100.0) || '% to ' || trim_scale(p_rate_bps / 100.0)
            || '% and on refunds from ' || trim_scale(previous_refund_bps / 100.0) || '% to ' || trim_scale(p_refund_rate_bps / 100.0) || '%',
        rates || jsonb_build_object('previous_bps', previous_bps, 'previous_refund_bps', previous_refund_bps));
    RETURN rates;
END;
$$;

CREATE FUNCTION public.set_event_organiser_fees(
    p_event_id bigint, p_expected_bps integer, p_expected_refund_bps integer,
    p_rate_bps integer, p_refund_rate_bps integer
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
    SELECT private.set_event_organiser_fees(p_event_id, p_expected_bps, p_expected_refund_bps, p_rate_bps, p_refund_rate_bps);
$$;
REVOKE ALL ON FUNCTION private.set_event_organiser_fees(bigint,integer,integer,integer,integer),
    public.set_event_organiser_fees(bigint,integer,integer,integer,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.set_event_organiser_fees(bigint,integer,integer,integer,integer),
    public.set_event_organiser_fees(bigint,integer,integer,integer,integer) TO authenticated;

-- Preserve the existing single, caller-scoped snapshot and its grants.
DO $migration$
DECLARE
    source text := pg_get_functiondef('public.event_finance_overview_source(bigint[])'::regprocedure);
    field text := 'AS organiser_fee_bps';
BEGIN
    IF position(field IN source) = 0 OR position('organiser_refund_fee_bps' IN source) <> 0 THEN
        RAISE EXCEPTION 'Unexpected event finance source. Review the event projection.';
    END IF;
    EXECUTE replace(source, field, field || $projection$,
            coalesce((SELECT refund_rate_bps FROM public.event_organiser_fees WHERE event_id = calendar.id), 0) AS organiser_refund_fee_bps$projection$);
END;
$migration$;

NOTIFY pgrst, 'reload schema';
