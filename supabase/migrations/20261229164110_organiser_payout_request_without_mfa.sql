-- Exempt submission and the requester's own pending-request notification
-- from fresh MFA. Neither action can change or reveal banking details.
-- Keep the existing role, event, account version and processing checks intact.
DO $payout_request$
DECLARE
    source text := pg_get_functiondef('banking_private.manage(text,uuid,jsonb)'::regprocedure);
    old_check constant text := $old$IF p_action NOT IN ('summary','list','list_payouts') THEN$old$;
    new_check constant text := $new$IF p_action NOT IN ('summary','list','list_payouts','request')
       AND NOT (p_action = 'notification' AND v_request.requested_by = v_actor) THEN$new$;
BEGIN
    IF length(source) - length(replace(source, old_check, '')) <> length(old_check) THEN
        RAISE EXCEPTION 'Expected exactly one payout stages MFA check in banking_private.manage';
    END IF;
    EXECUTE replace(source, old_check, new_check);
END
$payout_request$;
