# Hosted tournament cutover

The checked Admin build and the reviewed tournament migrations are separate release steps. The hosted Admin preview uses the same data as the current website and app. The isolated tournament rehearsal uses Staging-specific gateways.

## Compare the database with the reviewed release

Run [live-tournament-release-preflight.sql](../../scripts/tournament-rehearsal/live-tournament-release-preflight.sql) in a read-only session on the explicitly selected project. The report gives the migration history and routine presence separately for each stage of the fixed-pair release. A routine found without its migration entry, or an entry with a missing routine, needs reconciliation before deciding what to apply. The legacy fingerprints describe the reviewed starting schema. After installing a migration that replaces one of those routines, compare with the expected replacement from that migration.

- Confirm the live payment-integrity history entry `20261111052200` and its installed guards. The copy used to construct the disposable PostgreSQL fixture is `20261111043810`. Both describe the payment-integrity release.
- Confirm the name-alignment predecessor recorded as `20261120063246`. Its public wrapper has the same signature and definition as the current candidate. Use the private receipt metadata helper and installed private function body to identify whether the paid-entry protection in `20261210111926` is present. Deploy its matching finance readers with that protection.
- For tournament operations, the composed database fixture exercises the exact organiser draw and timetable gateways, scorer access and result writes, tournament finish, points awards, linked plates, frozen seeding and native editions. The later two-division test also runs the Admin scheduler and checks signed-out publication after each division's awards. The `--live-order` database check installs the fixed-pair migration files in timestamp order in a disposable database built from the reviewed production predecessors. It verifies that the existing records and the historical points view stay unchanged before rolling the transaction back. [Backend verification PR #102](https://github.com/dotsandcoms/4mpadel/pull/102) · [Admin verification PR #141](https://github.com/dotsandcoms/4mpadel/pull/141)
- Review `20261208152547` separately for roster privacy. It moves private roster metadata from existing Americano draw JSON into the private schema and checks that the schedule and result fingerprints stay stable. The report counts the rows this would affect without exposing roster details.
- Keep the verified RankedIn history publication and feed retirement separate from the tournament operations rollout. [RankedIn history PR #146](https://github.com/dotsandcoms/4mpadel/pull/146)

## Verify the approved release

1. Record the checked backend source, reviewed migration order and preflight evidence before applying the approved release. Test the organiser, assigned scorer, platform ranking reviewer and signed-out points view against the expected permissions.
2. Match the hosted Admin deployment to the checked source and verify Event Manager, Bronze visibility, registration and finance alongside the tournament path. Keep the current website and installed app compatible throughout the rollout.
3. Before the first live event, confirm the event's division tier and category in Event details. Review scoring and publication controls with an organiser on the designated event.
