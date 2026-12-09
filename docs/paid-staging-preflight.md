# Paid Staging tournament rehearsal

Use a new fictional tournament for the paid run. The fee-free Nationals rehearsal has its own event, roster and results.

## Review the fixture

Run the command without apply arguments to preview the generated slug and the exact fictional Auth emails. Choose a playing day with enough time to complete registration before 07:00 SAST.

~~~sh
node scripts/prepare-paid-staging-tournament.mjs RUN YYYY-MM-DD
~~~

The fixture has one Gold doubles division with four team places, two courts, eight fictional players with complimentary event-year licence coverage, and an empty registration and payment ledger. The first fictional player is the designated payer. The other named Auth account owns the fixture organisation. The seed uses the existing organiser access-code setter and refuses to reuse an event, player, organisation or account with existing grants. The fixture is visible on the isolated Staging backend with access-code-only registration. The new profiles also mirror their complimentary licence in the legacy fields read by Staging's partner lookup.

## Staging prerequisites

Use the [scoped checkout database package](../scripts/tournament-rehearsal/staging-paid-checkout/README.md) to reproduce the reviewed Staging definitions in a disposable database before any hosted approval.

The 8 December read-only catalog review of project `cefmzkwabdqqoagxhekc` confirmed the standard Calendar payment-method column, code unlock and licence eligibility routines. The project still needs the following before the paid fixture can be prepared.

- The `calendar.paystack_subaccount_checkout` column, the reviewed checkout routines and private holds, and the isolated tournament enrolment table with its draw and schedule bridge.
- The chosen year's licence season, active Gold ranking rules, and the fixture's two dedicated, confirmed Auth accounts from the plan.
- The staged native checkout, payment confirmation, webhook and notification-isolation revisions. A test device needs a native development client configured for the exact Staging project and a Paystack test account.

Once those prerequisites and the separate hosted setup are approved, use the existing Staging connection in `FOURM_REHEARSAL_DATABASE_URL`. Set `FOURM_REHEARSAL_CA_FILE` for a custom certificate chain. Provide a randomly generated fictional access code of 20–64 letters, digits, underscores or hyphens through `FOURM_PAID_STAGING_ACCESS_CODE`. The code is passed as a bound SQL parameter and omitted from printed output. Use a PostgreSQL 16 or newer client.

~~~sh
node scripts/prepare-paid-staging-tournament.mjs RUN YYYY-MM-DD --apply --project cefmzkwabdqqoagxhekc
~~~

The transaction verifies access-code protection, exact tournament enrolment, and zero registrations and payments before committing. It returns the event ID and the payer's Auth UUID for the scoped test checkout configuration.

## Verify the isolated tournament

~~~sh
node scripts/check-paid-staging-preflight.mjs EVENT_ID SLUG PAYER_AUTH_ID --project cefmzkwabdqqoagxhekc
~~~

The preflight verifies Staging through a certificate-checked direct or session-pooler connection and reports boolean catalog evidence. It checks the fixture's access settings, fictional payer, test-only registrations and receipts, approved checkout routines and grants, private tables, and active trigger definitions. An invalid target or failed query exits 1. A completed catalog check exits 2 because the database cannot verify deployed Edge sources, test Paystack credentials or notification routing.

Exercise the real test payment from player 001 for the pair 001 and 002. Verify the receipt and both paid entries before proceeding. Keep retries inside the same fictional event and reconcile them before the handoff. The setup and preflight send no payments or notifications.

## Close registration and prepare public readback

After approval of the isolated Staging run, use the event ID, slug and payer Auth UUID from the setup receipt. Use the same certificate-verified connection.

~~~sh
node scripts/complete-paid-staging-registration.mjs EVENT_ID SLUG PAYER_AUTH_ID --apply --project cefmzkwabdqqoagxhekc
~~~

The transaction requires the nominated pair's verified test receipt, both paid entries, and converted checkout holds. It refuses an unsettled payment, active hold, different roster or existing draw. It adds pairs 003/004, 005/006 and 007/008 as complimentary test entries, closes event and division registration, disables late payment, and opens the fixture's public readback scope together. The original payment, paid entries, code settings and grant stay intact. A repeat with the exact completed state returns a receipt without adding rows.

The organiser can then review licences and the four teams, publish the draw and courts, assign a scorer, and finish the tournament. Run the signed-out points check on or after the fictional playing day, once the native draw and official points are published. The local automated tournament suite separately covers four paid pairs through awards.

## Local validation

~~~sh
node --test tests/paidStaging*.test.mjs tests/stagingPaidCheckoutDb.test.mjs
~~~

With PostgreSQL server tools on PATH, the test starts a disposable socket-only instance. It verifies the access code and roster, rejection without the isolated setup prerequisites, rejection of unconfirmed payers and fixture replay, and preservation of existing event, player, entry and payment rows.
