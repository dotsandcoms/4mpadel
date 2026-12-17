-- Keep saved event settings. Only new events default to closing payments with registration.
ALTER TABLE public.calendar ALTER COLUMN allow_payments_after_close SET DEFAULT false;
ALTER TABLE public.tournament_divisions ADD COLUMN allow_payments_after_close boolean;
COMMENT ON COLUMN public.tournament_divisions.allow_payments_after_close IS
    'NULL inherits the event setting. Only existing entries may pay after the division deadline.';

-- Reservations, partner payments, balance payments and checkout initiation share this check.
-- The separate registration deadline still prevents new entries. In-flight confirmations are unchanged.
CREATE OR REPLACE FUNCTION public.assert_event_registration_payments_open(p_rows jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE entry jsonb;
BEGIN
    IF COALESCE(jsonb_typeof(p_rows), '') <> 'array' OR jsonb_array_length(p_rows) > 60 THEN
        RAISE EXCEPTION 'Choose valid registration entries';
    END IF;
    FOR entry IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
        IF EXISTS (
            SELECT 1 FROM public.calendar c LEFT JOIN public.tournament_divisions d
              ON d.event_id = c.id AND (d.id = NULLIF(entry->>'division_id', '')::uuid
                OR (NULLIF(entry->>'division_id', '') IS NULL AND lower(trim(d.name)) = lower(trim(entry->>'division'))))
            WHERE c.id = (entry->>'event_id')::bigint
              AND NOT COALESCE(d.allow_payments_after_close, c.allow_payments_after_close)
              AND COALESCE(d.entries_close_at, c.registration_closes_at) <= clock_timestamp()
        ) THEN
            RAISE EXCEPTION 'Payments have closed. Contact the organiser about your outstanding entry fees.';
        END IF;
    END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.assert_event_registration_payments_open(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_event_registration_payments_open(jsonb) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
