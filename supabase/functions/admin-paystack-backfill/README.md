# Reviewed Paystack receipt recovery

This source matches the deployed 4M Admin receipt recovery handler and entry point. The shared Paystack module provides the same live key selection used by the deployed bundle.

The function requires a current platform administrator and uses the service-role-only `public.admin_paystack_receipt_backfill(uuid, jsonb, jsonb, text)` database routine. Confirm that the target project has the reviewed database routine and its grants before an authorised service release. This source change does not install the routine or deploy the function.

`node --test tests/adminPaystackBackfill.test.mjs` verifies the handler using a synthetic gateway and ledger. The fixture makes no provider requests and creates no payment or licence records.
