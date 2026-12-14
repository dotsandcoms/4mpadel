# Paid Staging tournament replay

This disposable PostgreSQL replay follows one fictional Gold doubles tournament through the 4M registration, tournament management and points routines. It also repeats the checked 113-match Nationals reference and preserves its 94 published awards.

## Run

Use Node.js 24, Python 3 and PostgreSQL 16 or newer service tools. For a shallow checkout, fetch the pinned fixture and routine sources first.

~~~sh
git fetch --no-tags origin \
  3c9c59a189e36bd4b92f93aadf983745f7c82d98 \
  cbd4114a6f4ebff9a42d4ef747ab541e655b1da7
sh tests/tournament/staging-paid-full/replay.sh
~~~

Set `POSTGRES_BIN` if the server tools are outside PATH. The replay creates a new database with a Unix socket. It stops the local cluster on exit and retains the local logs if an assertion fails. GitHub runs the same replay in the **Checkout through signed-out points** job.

## Evidence

- The test combines the checked [tournament installation](https://github.com/dotsandcoms/4mpadel/pull/105) and [paid registration handoff](https://github.com/dotsandcoms/4mpadel/pull/124). It adapts the copied fixture scripts for the local database and commits the native baseline within the scratch cluster.
- The exact fixture seed starts with an empty roster. The signed-in fictional payer unlocks it with the event code. The payment worker verifies the saved quote and private holds, then the replay simulates Paystack success. The finalizer creates two paid entries. A repeated confirmation creates zero entries.
- The exact handoff adds the other three complimentary pairs and closes both registration deadlines. The test advances the fictional playing date to the current South African day to exercise the same-day finish gate.
- The organiser, scorer and ranking administrator use separate accounts. The replay verifies the draw, court assignments, recorded scores, finish and signed-out points with the new roster. It compares the paid entries, original receipt and prior public results against their saved values.
- The automatic rankings handoff appears only after finish. The replay checks organiser and platform access, scorer and signed-out restrictions, score correction, missing points rules, the recorded state and read-only execution.
- A separate fictional event puts the same four teams into two divisions and uses the Admin scheduler to book six matches across two days. The server rejects a player clash on different courts and prevents schedule publication while a draw is private. The scorer records all six results, the organiser finalises both divisions, and the signed-out points sheet grows from zero to eight to sixteen awards as the platform reviewer publishes each division.
- A separate transaction continues the completed fictional Nationals. A ranking administrator reviews and confirms points in the three other divisions. Signed-out readers see only confirmed divisions and retain the original 94 awards. The transaction rolls back the additional fixture settings and awards before the unchanged preservation check runs.

The provider boundary is simulated. Hosted payment, device checkout, notification delivery and the live switch from RankedIn are separate checks.
