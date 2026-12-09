# Tournament Manager tests

Unit tests run with the other project tests:

```sh
node --test tests/*.test.mjs tests/tournament/*.test.mjs
```

The database integration suite must run only on the disposable local PostgreSQL instance on port **55439**. It starts a transaction, replaces the test schemas, runs assertions and rolls back. It refuses other ports. Do not run it against a hosted or shared database.

The implementation session created `/private/tmp/4m-tournament-db` with a Unix socket at `/private/tmp`, port 55439. To recreate it on another machine, initialise an empty PostgreSQL data directory and start it on that port. `schema.sql` defines a minimal calendar/registration/player/auth host schema and imports the repository's actual native-draw and timing migrations. It is not a replacement for the full Supabase migration history.

```sh
node tests/tournament/build-fixtures.mjs
psql -h /private/tmp -p 55439 -d postgres -f tests/tournament/integration.sql -q
```

Assertions exercise:

- authenticated event access and results-only snapshot redaction;
- rejected schedule publication/access escalation/completed corrections for scorers;
- outsiders rejected from event snapshots;
- private drafts not changing public times, followed by complete atomic publication;
- starting and recording a fixed-pair match and advancing its winner;
- registration editing, division creation and all preparation confirmations;
- saved private draws and explicit publication;
- full group results, SQL standings, qualifier creation and preserved elimination bookings.

Generated synthetic SQL is ignored by Git and can be regenerated. No user data or secrets are included. Hosted RLS, triggers and broader legacy access must also be tested in a development Supabase environment before release.

## Reviewed tournament completion

Use an empty `fourm_prod_finish_fixture` database on a disposable local PostgreSQL instance over its Unix socket. The test reconstructs the current staff snapshot and public points reader from tracked migrations, uses fictional actors and draws, and rolls back the entire fixture.

```sh
createdb -h /private/tmp -p 55439 -U postgres fourm_prod_finish_fixture
psql -X -q -h /private/tmp -p 55439 -U postgres -d fourm_prod_finish_fixture -f tests/tournament/reviewed-tournament-finish.sql
```

The fixture checks that a partial installation blocks new scorer assignments. It then installs the complete reviewed scoring release and exercises an organiser granting access, the delegated scorer opening the exact public tournament, Start, live scoring, the final result, and organiser revocation. It verifies that hidden tournaments and private draw data stay out of the scorer workspace. Existing platform scorer snapshots, historical points, and same-day points after a reviewed finish are also checked.

## Organiser court scheduling

The scheduling fixture runs the current Tournament Manager alongside the exact
fixed-pair draw preparation migration from PR #71. It creates fictional
entries, playing days and schedules, then rolls back the whole test. It checks
that organisers can save private timetables, publish once their draws are
public, and add make-up dates while protecting previous public bookings. It
also verifies court and player clashes, rest time, exact provisional group
fixtures and the existing platform schedule path.

Run from the repository root using an empty local
`fourm_host_schedule_test` database. Set `draw_preparation` to the absolute
path of the checked draw preparation migration.

```sh
psql -X -h /private/tmp -p 55439 -U postgres -d fourm_host_schedule_test \
  -v draw_preparation=/absolute/path/to/20261208115254_scoped_organiser_fixed_pair_draw_preparation.sql \
  -v "schedule_migration=$PWD/supabase/migrations/20261208123022_scoped_organiser_fixed_pair_court_scheduling.sql" \
  -f tests/tournament/host-schedule.sql
```


## Combined 4M tournament release

From the repository root, use the empty `fourm_prod_finish_fixture` database on
a disposable local PostgreSQL 17 instance. The test runs the reviewed migrations
in timestamp order and rolls back every change.

```sh
PGHOST=/private/tmp PGPORT=55443 PGUSER=postgres node tests/fixedPairMigrationOrderDb.mjs --composed
```

Four fictional payers reserve a place and pay for both partners. The public
roster stays empty while checkout is pending. A local worker simulation checks
the stored amount and finalises each receipt twice. The resulting eight
paid entries supply exactly four draw teams. The fixture then checks licence
coverage, group matches, reserved elimination courts, scorer permissions, a
linked Silver plate, tournament finish and the public points sheet. It makes
no requests to a payment provider. It publishes an edition from those awards
after verifying a fictional saved baseline, then uses the edition to seed the
next draw and review an opening swap. Historical Americano fingerprints and
points are checked before and after the tournament scenario. The fixture also
models the court clock so the reserved handoff can run at any time.

## Isolated fixed-pair browser rehearsal

For the enrolled fictional tournament in 4M Padel Staging, set
`VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID` to that event's ID when building
the protected Admin with `npm run build:admin-review -- --rehearsal <project-ref>`.
The organiser's draw and schedule workspace checks both staging gateways
before enabling saves. If either gateway is missing, the workspace shows
an error. Other events keep their regular routes.
