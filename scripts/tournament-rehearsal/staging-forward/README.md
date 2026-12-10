# Isolated Staging tournament replay

This package verifies the Staging draw, court, scorer and tournament-finish
adapters on disposable PostgreSQL. It never connects to Supabase or applies a
hosted migration. The only database listener is a Unix socket inside the
private test directory.

## Run

Use a checkout with Git, Python 3, Node.js, `shasum` and PostgreSQL 17 tools.
Fetch the pinned fixture and release source if they are missing locally.

```sh
git fetch origin refs/heads/brad/shared-tournament-workflow refs/pull/102/head
sh scripts/tournament-rehearsal/staging-forward/replay.sh
```

Set `POSTGRES_BIN` to the directory containing `initdb` and `pg_ctl` when the
tools are outside `PATH`. The runner prints the directory containing the
generated SQL and replay log. It checks that the transaction rolled back and
stops its database. It uses fictional claims and a local PostgreSQL session.

The fixture first completes the 113-match Nationals reference and confirms
94 signed-out awards. A separate enrolled event then publishes its draw and
court booking, grants and revokes a scorer, records a result, and confirms the
owner's finish. The existing Staging points functions publish four Major
awards on the enrolled event. The preceding Nationals score and award evidence
stays intact. A second fictional event verifies an exact Stage 08 reservation
review, qualifier creation, published court times and the distinction between a
fully published timetable and one with unpublished changes. An assigned scorer
records the three elimination results, the organiser finishes the tournament,
and a platform reviewer confirms eight fictional awards. The signed-out check
verifies those points and the unchanged Nationals points. The fixture starts
with paid registration rows and does not contact a payment provider.

## Reviewed group qualification overlay

The draw/schedule bridge and Stage 08 qualifier must already be installed.
Build the separate overlay from a checked revision and record the printed
SHA-256 before requesting a hosted release.

~~~sh
python3 scripts/tournament-rehearsal/staging-forward/assemble.py /tmp/fourm-stage-group-review --group-qualification
~~~

Use only `staging-group-qualification-release.sql` for an approved
installation. The standalone transaction requires the exact 4M Staging
project `cefmzkwabdqqoagxhekc`, an isolated database operator connection
over TLS with certificate and hostname verification, the exact installed
Stage 08 qualifier, and the checked fixed-pair reader. It performs no
installation-time event, timetable, score or award writes. The separate
body file is for the disposable replay. Existing Staging installers keep
their original contents.

After installation, an enrolled organiser's fixed-pair timetable token is
accepted by the existing Stage 08 qualifier. The timetable moves both
revisions together when its published reservations become real matches and
it was fully published before qualification. A separate draft keeps its
earlier published revision. The existing qualifier token and other events
keep their existing behavior.

## Source and Staging status

- The reachable fixture baseline is
  `3c9c59a189e36bd4b92f93aadf983745f7c82d98`. The three files under
  `fixtures/predecessors` are the exact licence readback, Stage 09-era
  scorer grant and tournament finish overlays from
  `6c1f27fe953423c9c3b672d1a31078fe8138082e`. Their reviewed bytes are
  checked by `SHA256SUMS`.
- The draw and court adapter derives from the exact versions of those
  migrations in [#102](https://github.com/dotsandcoms/4mpadel/pull/102)
  at `cbd4114a6f4ebff9a42d4ef747ab541e655b1da7`. The assembler validates
  both input files and both emitted adapters against their SHA-256 digests.
- The draw and court adapter provides the private snapshot required by the
  scorer and finish adapter. Both use the previously reviewed Staging routine,
  permission and Auth guards. The existing Staging ranking and points
  contracts supply the award and signed-out readback steps.
- Before any separately approved hosted rehearsal, confirm the current
  Staging catalog, the dedicated fictional actors and event enrolment, the
  fixture's disabled payment setting and the protected Admin's build target.
