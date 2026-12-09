#!/bin/sh
# Run the guarded install and checkout assertions on a new socket-only database.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
if [ -n "${POSTGRES_BIN:-}" ]; then
  PATH="$POSTGRES_BIN:$PATH"
  export PATH
fi
workspace=$(mktemp -d /tmp/fourm-paid-checkout.XXXXXX)
cluster="$workspace/db"
port=5432
started=0
cleanup() {
  if [ "$started" -eq 1 ]; then
    pg_ctl -D "$cluster" -m fast -w stop >/dev/null
  fi
  rm -rf "$workspace"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Discard libpq configuration that could select a different role or service.
unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGDATABASE PGUSER PGPASSWORD PGPASSFILE PGOPTIONS
initdb -D "$cluster" -U postgres --auth-local=trust --auth-host=reject --encoding=UTF8 --no-locale --no-instructions >/dev/null
pg_ctl -D "$cluster" -l "$workspace/server.log" -o "-h '' -k '$workspace' -p $port" -w start >/dev/null
started=1
createdb -h "$workspace" -p "$port" -U postgres fourm_staging_paid_checkout_test
PGUSER=postgres node "$root/tests/tournament/staging-paid-checkout/run.mjs" "$workspace" "$port"
