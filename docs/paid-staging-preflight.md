# Paid Staging checkout preflight

Use the event ID and generated slug from protected tournament enrolment and
the Auth UUID of the explicitly approved fictional payer. The command accepts
only the existing 4M Padel Staging database. It runs a single read-only
snapshot over a certificate-verified direct or session-pooler connection, and
outputs boolean catalog evidence without printing records or credentials.

Supply the existing Staging connection in `FOURM_REHEARSAL_DATABASE_URL`.
For a custom certificate chain, set `FOURM_REHEARSAL_CA_FILE` to the CA file.

```sh
node scripts/check-paid-staging-preflight.mjs EVENT_ID SLUG PAYER_AUTH_ID --project cefmzkwabdqqoagxhekc
```

A completed report exits 2 because payment admission is still blocked. An
invalid target or failed query exits 1. The checked native checkout currently
rejects the existing protected event and fictional payer. The preflight
requires the event to stay private, free and payment-disabled. The catalog
checks cover the protected enrolment, confirmed payer, prior test-only
entries and receipts, verified checkout functions and grants, private
tables, and trigger bodies on the checkout write surfaces. Trigger
comparison records catalog evidence and requires an explicit review of
new definitions.

A separate release must demonstrate the exact deployed Edge source and
single-event, single-payer admission, provider test credentials and isolated
email, push and other notification delivery. The catalog cannot attest to
those deployment settings. The command does not send a payment, a callback
or a message.
