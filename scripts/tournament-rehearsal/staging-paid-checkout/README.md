# Staging paid checkout database package

This package supports the separate fictional, access-code-only tournament in the [paid rehearsal setup](../../../docs/paid-staging-preflight.md). It assembles reviewed checkout definitions from both migration directories, scoped to the exact enrolled test tournament and its fictional payer.

## Replay locally

Run from this checkout with Python 3, Node.js and PostgreSQL 17 server tools. Set `POSTGRES_BIN` to the tool directory if needed.

~~~sh
sh scripts/tournament-rehearsal/staging-paid-checkout/replay.sh
~~~

The runner creates and removes a disposable PostgreSQL instance with a Unix socket and no TCP listener. It compares the existing rows before and after setup, exercises exact code-grant and checkout ownership checks, and verifies atomic payment holds, named references, registration finalisation and repeat callbacks. It also exercises the legacy reservation branch for an unrelated event.

The assembler can render the exact SQL for a separate release review. Use a new output path.

~~~sh
python3 scripts/tournament-rehearsal/staging-paid-checkout/assemble.py /tmp/paid-staging-checkout.sql
shasum -a 256 /tmp/paid-staging-checkout.sql
~~~

## Scope and hosted order

1. Confirm the isolated project and install the separately reviewed tournament enrolment bridge from [#105](https://github.com/dotsandcoms/4mpadel/pull/105).
2. Review the generated SQL digest against the checked revision. A separately approved hosted install must use a certificate-verified connection to 4M Padel Staging. The SQL guard checks the connection target, missing checkout objects, the exact installed legacy reservation trigger, and preservation of existing Calendar, player, payment and registration values.
3. Prepare the separate paid fixture and verify its preflight. Use the Staging-only app and checked test payment handlers. Keep the provider credentials and notification isolation scoped to Staging.

The package excludes the historical unpaid-entry withdrawal and restoration, scheduler jobs, organisation settlement updates, and unrelated licence, roster and policy changes. The existing reservation trigger still handles other events. The test cart holds both places privately and writes entries through the verified worker with the fictional payer's code grant.

Signed-out points require the separately controlled publication step after reconciling checkout, because the installed public points read requires public registration scope. The configured payer can verify their own paid pair. Completing the four-team rehearsal also requires the other fictional teams.
