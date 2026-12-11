# Paid Staging tournament rehearsal

Use a new fictional tournament for the paid run. The fee-free Nationals rehearsal has its own event, roster and results.

## Review the fixture

Run the command without apply arguments to preview the generated slug and the exact fictional Auth emails. Choose a playing day with enough time to complete registration before 07:00 SAST.

~~~sh
node scripts/prepare-paid-staging-tournament.mjs RUN YYYY-MM-DD
~~~

The fixture has one Gold doubles division with four team places, two courts, eight fictional players with complimentary event-year licence coverage, and an empty registration and payment ledger. The first fictional player is the designated payer. The other named Auth account owns the fixture organisation. The seed uses the existing organiser access-code setter and refuses to reuse an event, player, organisation or account with existing grants. The fixture is visible on the isolated Staging backend with access-code-only registration. The new profiles also mirror their complimentary licence in the legacy fields read by Staging's partner lookup.

## Prepare the Staging release

The exact hosted project is `cefmzkwabdqqoagxhekc`. Check the selected run and
day before creating any test accounts or setup rows.

~~~sh
node scripts/prepare-paid-staging-prerequisites.mjs RUN YYYY-MM-DD --check --project cefmzkwabdqqoagxhekc
~~~

The command reads the catalogue over the verified connection in
`FOURM_REHEARSAL_DATABASE_URL`. Set `FOURM_REHEARSAL_CA_FILE` if the connection
needs a custom certificate chain. Use PostgreSQL 16 or newer. A false check
returns exit code 2. The catalogue check covers the draw, scorer, and checkout
adapters, the selected licence season, the six Gold category 1 rules and the
exact fictional payer and organiser accounts.

Prepare the checked database package from the unchanged branch checkout.
The command writes a private file and reports its SHA-256. The draw and
court, scorer, and checkout adapters share one transaction. If any installed
predecessor differs, the package rolls back as a unit. The install verifies
existing Calendar, player, payment, and registration records against their
pre-install contents.

~~~sh
git fetch --no-tags origin cbd4114a6f4ebff9a42d4ef747ab541e655b1da7
node scripts/prepare-paid-staging-database.mjs /tmp/4m-paid-staging-install.sql
~~~

Record the reviewed source commit and package digest with the release
approval. After the separately approved Staging install, the read-only
check reports whether the database adapters are present.

~~~sh
node scripts/prepare-paid-staging-database.mjs /tmp/4m-paid-staging-install.sql --apply --project cefmzkwabdqqoagxhekc --sha256 REVIEWED_DIGEST
~~~

## Prepare the fictional event

Once the adapters are installed and the Staging fixture setup is approved,
prepare the selected year and Gold category 1 rules. The helper adds missing
rows using fictional prices with licence sales closed. Existing conflicting
settings stop the transaction so they can be reviewed in place.

~~~sh
node scripts/prepare-paid-staging-prerequisites.mjs RUN YYYY-MM-DD --apply --project cefmzkwabdqqoagxhekc
~~~

Preview the exact accounts by running the next command without `--apply` and
`--project`. For approved setup, provide generated, distinct passwords via
`FOURM_PAID_STAGING_PAYER_PASSWORD` and
`FOURM_PAID_STAGING_ORGANISER_PASSWORD`. Include
`FOURM_PAID_STAGING_SCORER_PASSWORD` with `--with-scorer`. Set
`FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY` to the Staging service-role JWT and
`FOURM_PAID_STAGING_AUTH_JOURNAL` to a private local file path. Reuse the same
journal and passwords if a response is lost. Finish creating the test
accounts before assigning the organiser or scorer any event access.

~~~sh
node scripts/prepare-paid-staging-auth.mjs RUN YYYY-MM-DD --apply --project cefmzkwabdqqoagxhekc --with-scorer
~~~

The accounts use Supabase Auth's server-side account creation. Keep the
passwords and journal outside source control. The account operation creates
confirmed sign-ins without an invitation email. Provide a separate random
fictional event access code of 20–64 letters, digits, underscores or hyphens
via `FOURM_PAID_STAGING_ACCESS_CODE`, then create the scoped tournament.

~~~sh
node scripts/prepare-paid-staging-tournament.mjs RUN YYYY-MM-DD --apply --project cefmzkwabdqqoagxhekc
~~~

The event receipt records the exact event ID and payer Auth UUID for the
test payment handlers. The new roster has zero registrations and payments.

## Deploy the Staging test payment handlers

Run the separately reviewed Edge release against the exact Staging project.
Use the app and web source from the same checked revision and record the
deployed function versions. The relevant function settings are in their
committed project configs.

| Function | Supabase directory | Gateway JWT verification |
| --- | --- | --- |
| `native-event-checkout` | `mobile/supabase` | Off. Checkout POST authenticates the user inside the function. |
| `confirm-manual-payment` | `supabase` | On. Only the configured fictional payer can verify the receipt. |
| `paystack-webhook` | `supabase` | Off. The handler verifies the raw-body signature and test receipt. |

Set `FOURM_PAID_STAGING_EVENT_ID` and `FOURM_PAID_STAGING_PAYER_ID` from the
fixture receipt. Use the test credential in `PAYSTACK_SECRET_KEY_TEST` and
configure the Paystack test webhook for the exact Staging function. Keep the
general delivery worker unscheduled during the payment rehearsal. The
checked worker disables delivery on Staging, and the paid native build
suppresses notification prompts and push token registration.

For the reviewed division balance rehearsal, deploy `native-entry-balance`
from the same checked revision. Give that function the same enrolled event,
payer and Paystack test key. Set `FOURM_PAID_STAGING_WEB_ORIGIN` to the
HTTPS origin of the isolated player-facing website if you are testing the
browser return. The server only opens a Staging web return at that origin.

Compile the client with `EXPO_PUBLIC_SUPABASE_URL` set to the exact Staging
HTTPS URL, its public key, and `EXPO_PUBLIC_PAID_STAGING_EVENT_ID` set to the
same enrolled event ID. Use a dedicated test device because the public app
and this build share the `fourmpadel://` payment return scheme. Real-device
push delivery uses the [separate one-device rehearsal](staging-device-push-rehearsal.md).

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
sh tests/tournament/staging-paid-full/replay.sh
~~~

With PostgreSQL server tools on PATH, the test starts a disposable socket-only instance. It verifies the access code and roster, rejection without the isolated setup prerequisites, rejection of unconfirmed payers and fixture replay, and preservation of existing event, player, entry and payment rows.
