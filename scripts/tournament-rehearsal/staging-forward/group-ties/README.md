# Isolated Staging fixed-group ties

This overlay lets authorised owners and administrators resolve ties in enrolled
fixed-group draws. It uses the reviewed 4M tie calculations and accepts the
decision through the installed Stage 08 qualifier. Draws outside enrolment
continue to use the prior standings calculation.

The assembler verifies the SHA-256 of the checked tie migration, originally
reviewed at `cd9d704b6a8814e31e49eb5c9de2cf9586798127`, and the exact adapter
hooks. On install, the SQL checks the Staging standings, permission, enrolment,
court-lock and finish routines. It preserves the original standings routine's
identity, owner, grants and search path.

```sh
python3 scripts/tournament-rehearsal/staging-forward/group-ties/assemble.py /tmp/4m-stage-group-ties-release.sql
sh scripts/tournament-rehearsal/staging-forward/replay.sh
```

The default SQL output requires the verified Staging project and TLS. The
standard replay assembles a local body, resolves a three-way tie and verifies
that the saved order is used for advancement. It also checks that an unenrolled
draw keeps its previous standings.
