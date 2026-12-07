# Tournament Manager tests

Unit tests run with the other project tests:

```sh
node --test tests/*.test.mjs tests/tournament/*.test.mjs
```

Create an empty `fourm_tournament_integration_test` database on a disposable local PostgreSQL instance and connect as its `postgres` database owner. The suite creates its fixtures inside a transaction and rolls back. It refuses other database names and checks that the schemas are empty before creating any records. `schema.sql` defines the minimum calendar, registration, player and auth schema for the actual draw and timing migrations exercised here.

```sh
node tests/tournament/build-fixtures.mjs
createdb -U postgres -h /private/tmp -p 55439 fourm_tournament_integration_test
psql -X -U postgres -h /private/tmp -p 55439 -d fourm_tournament_integration_test -f tests/tournament/integration.sql -q
```

Assertions exercise:

- authenticated event access and results-only snapshot redaction;
- rejected schedule publication/access escalation/completed corrections for scorers;
- outsiders rejected from event snapshots;
- private drafts not changing public times, followed by complete atomic publication;
- starting and recording a fixed-pair match and advancing its winner;
- registration editing, division creation and all preparation confirmations;
- saved private draws and explicit publication;
- full group results, SQL standings, qualifier creation and preserved elimination bookings;
- event-year and revoked temporary licences, scoped organisation preparation, private Americano and Team Americano drafts, and exact reviewed host qualifiers;
- 201 synthetic registration rows across four Nationals-sized divisions, including a 47-pair bracket, a 19-pair knockout with a Double plate, shared players, a published court schedule, and a finalisation for each division;
- scheduling only the 113 matches that can be played, rejecting omission of a real match, retaining older schedule drafts and withholding scheduling metadata from results-only operators;
- the Major-tier points review blocks all awards until the R64 exits have a selected points rule, and the local ledger enforces award scope, permissions and uniqueness.

Generated synthetic SQL is ignored by Git and can be regenerated. No user data or secrets are included. Hosted RLS, triggers and broader legacy access must also be tested in a development Supabase environment before release.

## Rehearsal inputs

Run [the read-only readiness report](../../scripts/check-tournament-rehearsal.sql) against the isolated project before importing fixtures. Treat the schema as ready when `rehearsal_ready` is `true`. The report lists any missing or mismatched contract by phase and checks declared routine access, prerequisite columns and indexes, the cancellation trigger, and public draw read policies. Follow it with the synthetic acceptance run to verify privileges and workflow behaviour using real test accounts.

To verify the report itself, use an empty database on a disposable local PostgreSQL instance. Adjust the socket directory and port to match that instance. The test rolls back its catalog fixtures.

```sh
createdb -U postgres -h /private/tmp -p 55439 fourm_rehearsal_readiness_test
FOURM_REHEARSAL_CHECK_SOCKET=/private/tmp FOURM_REHEARSAL_CHECK_PORT=55439 \
  node --test tests/tournament/rehearsal-readiness.test.mjs
```

Preview a new rehearsal by choosing its run name and first playing day. The preview has no database connection.

```sh
node scripts/seed-tournament-rehearsal.mjs stage-trial 2027-01-04
mkdir -p .tmp
node scripts/tournament-rehearsal-fixture.mjs stage-trial 2027-01-04 > .tmp/tournament-rehearsal.json
```

The run name and date namespace the event slug and all 196 fictional player emails. The package describes a private event with payments disabled, four divisions, four playing days and 201 test registrations.

After the isolated project passes Account and licensing and Preparation and draws in the readiness report and the hosted import is approved, configure `FOURM_REHEARSAL_DATABASE_URL` with its direct or session-pooler Postgres URL. Use `FOURM_REHEARSAL_CA_FILE` if the client needs a custom trusted CA. The importer checks the exact project reference and verifies the server certificate. It generates the same fictional dataset from the run name and date.

```sh
node scripts/seed-tournament-rehearsal.mjs stage-trial 2027-01-04 --apply ISOLATED_PROJECT_REF
```

The importer creates the event, profiles, complimentary event-year licences and test entries in one transaction. It rejects collisions with existing event, player or sign-in records. It runs the same 16 input checks before committing and returns the new Calendar ID and slug. If the connection drops before a receipt arrives, look up the exact slug before retrying. The imported players have no sign-in accounts. Keep payments off for the fixture and complete the readiness report before the full rehearsal.

For an organiser rehearsal, add `--organiser` to the preview, JSON generator and importer. The preview gives the dedicated test email. Provision that confirmed test user through the isolated project's Auth administration before the approved import, and keep credentials out of the fixture. The user must have no existing staff, tournament or organisation grants. [Supabase Auth administration](https://supabase.com/docs/reference/javascript/auth-admin-createuser)

```sh
node scripts/seed-tournament-rehearsal.mjs stage-trial 2027-01-04 --organiser
node scripts/tournament-rehearsal-fixture.mjs stage-trial 2027-01-04 --organiser > .tmp/tournament-rehearsal.json
node scripts/seed-tournament-rehearsal.mjs stage-trial 2027-01-04 --organiser --apply ISOLATED_PROJECT_REF
```

The approved import creates one fictional organisation, assigns the dedicated sign-in as its owner, and binds the new Calendar event in that transaction. The receipt includes the organisation ID and slug. Use that owner for the organiser workspace and a separate test account for the cross-organisation denial check.

Before creating a draw, independently check the exact Calendar event against the same generated package from a read-only connection to the isolated project. Use the Calendar ID returned by the import.

```sh
PGOPTIONS='-c default_transaction_read_only=on' psql -X -v ON_ERROR_STOP=1 \
  -v rehearsal_event_id=123 -v rehearsal_fixture="$(cat .tmp/tournament-rehearsal.json)" \
  -f scripts/check-tournament-rehearsal-inputs.sql
```

Continue when `rehearsal_inputs_passed` is `true`. The report checks that the event is still private with payments disabled, the four divisions are active knockout divisions, and the fixture players have approved 4M profiles and event-year full licences. It compares the exact entrants and partners by division, verifies the four play days and the requested organiser binding, and detects earlier draws, schedules or awards on the event. Output contains only counts. The disposable Nationals run tests the report against matching inputs and against deliberately altered records.

The local reference has 101 pairs, 113 booked and scored matches, four completed divisions and 94 test awards in Men's Advanced. The test selects the `r32_17` rule for 15 placements that need a decision. Apply that selection only to the fictional exercise. For ranking edition review, choose an edition date on or after the fictional event's last playing day and within its rolling 12-month window. Use the isolated project's synthetic rankings because publishing an edition replaces the current standings for that category.

Set `VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN` for the isolated Admin build once the rehearsal public website uses the same staging project. Supply its HTTPS origin only. Until a rehearsal website is configured, the public event and draw controls stay hidden.

## Verify the stored rehearsal outcome

After completing the rehearsal and making its fictional award sheet publicly readable in the isolated project, run the [read-only outcome report](../../scripts/check-tournament-rehearsal-outcome.sql). Connect to the isolated project as its database operator and use the run's actual Calendar ID and generated slug.

```sh
PGOPTIONS='-c default_transaction_read_only=on' psql -X -v ON_ERROR_STOP=1 \
  -v rehearsal_event_id=123 -v rehearsal_slug=nationals-rehearsal-stage-trial-2027-01-04 \
  -f scripts/check-tournament-rehearsal-outcome.sql
```

Save the report with the app and web test evidence. `stored_outcome_passed` is true when the exact fictional roster, native seeding, published bookings, completed scores, current finalisations, Major award ledger and ranking publication all match the reference. The report compares stored evidence and public points-sheet counts. Exercise organiser and scorer access, signed-out browser visibility and handset readback separately during acceptance.
