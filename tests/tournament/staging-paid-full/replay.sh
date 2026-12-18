#!/bin/sh
# Replay exact tournament and paid Staging source on a new, socket-only cluster.
set -eu
umask 077

fixture=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repository=$(git -C "$fixture" rev-parse --show-toplevel)
forward="$repository/scripts/tournament-rehearsal/staging-forward"
baseline=3c9c59a189e36bd4b92f93aadf983745f7c82d98
database=fourm_staging_paid_checkout_test
port=5432

if [ -n "${POSTGRES_BIN:-}" ]; then
  PATH="$POSTGRES_BIN:$PATH"
  export PATH
fi
for tool in initdb pg_ctl psql createdb python3 node shasum; do
  command -v "$tool" >/dev/null || { printf 'Missing %s for the disposable tournament replay.\n' "$tool" >&2; exit 1; }
done
if ! git -C "$repository" cat-file -e "$baseline^{commit}" 2>/dev/null; then
  printf '%s\n' 'Fetch the pinned tournament fixture and #102 source before replaying.' >&2
  exit 1
fi

workspace=$(mktemp -d /tmp/fourm-paid-full.XXXXXX)
cluster="$workspace/data"
started=0
cleanup() {
  if [ "$started" -eq 1 ]; then pg_ctl -D "$cluster" -m fast -w stop >/dev/null; fi
  if [ "$1" -eq 0 ]; then rm -rf "$workspace"; else
    printf 'Failed disposable replay logs retained at %s\n' "$workspace" >&2
  fi
}
trap 'cleanup "$?"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

(
  cd "$forward"
  shasum -a 256 -c SHA256SUMS >/dev/null
)
python3 "$forward/assemble.py" "$workspace/reviewed"
python3 "$repository/scripts/tournament-rehearsal/staging-paid-checkout/assemble.py" "$workspace/paid-checkout.sql"
mkdir "$workspace/source" "$workspace/socket"
git -C "$repository" archive "$baseline" | tar -xf - -C "$workspace/source"
cp -R "$forward/fixtures" "$workspace/fixtures"
cp "$workspace/fixtures/predecessors/event-manager-licence-readback.sql" "$workspace/source/scripts/tournament-rehearsal/"
cp "$workspace/fixtures/predecessors/finish-tournament.sql" "$workspace/source/scripts/tournament-rehearsal/"
cp "$workspace/fixtures/predecessors/organiser-scoring-access.sql" "$workspace/source/supabase/migrations/20261208074137_organiser_scoring_access.sql"

# Adapt only the pinned fixture driver's local DB name and final transaction
# boundary, plus the synthetic seed's local DB name. Authored routines are exact.
python3 - "$workspace" "$repository" "$database" <<'PY'
from pathlib import Path
import sys

scratch, repository, database = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
driver = (scratch / "fixtures/driver.sql").read_text()
assert driver.count("fourm_rehearsal_finish_tournament_test") == 2
driver = driver.replace("fourm_rehearsal_finish_tournament_test", database)
end = "rollback;\n\\echo 'Staging organiser finalisation and same-day public points fixture passed'"
assert driver.count(end) == 1
driver = driver.replace(end, "commit;\n\\echo 'Staging organiser finalisation and same-day public points fixture passed'")
(scratch / "source/tests/tournament/staging-full-baseline.sql").write_text(driver)
for name in ("same-day-draw-bridge-fixture.sql", "staging-scorer-finish-fixture.sql"):
    path = scratch / "fixtures" / name
    case = path.read_text()
    assert case.count("fourm_rehearsal_finish_tournament_test") == 1
    path.write_text(case.replace("fourm_rehearsal_finish_tournament_test", database))

seed = (repository / "scripts/tournament-rehearsal/prepare-paid-staging-tournament.sql").read_text()
assert seed.count("fourm_paid_staging_fixture_test") == 1
(scratch / "fixture-seed.sql").write_text(seed.replace("fourm_paid_staging_fixture_test", database))
PY

unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
# Use the same UTC session settings as the pinned result fingerprints.
export PGOPTIONS='-c fourm.disposable_fixture=on -c timezone=UTC'
export FOURM_PAID_STAGING_ACCESS_CODE='full-replay-fictional-code'
initdb -U postgres -D "$cluster" --no-locale --encoding=UTF8 --auth-local=trust --auth-host=reject >"$workspace/init.log" 2>&1
pg_ctl -D "$cluster" -l "$workspace/postgres.log" -o "-h '' -k '$workspace/socket' -p $port" -w start >/dev/null
started=1
createdb -U postgres -h "$workspace/socket" -p "$port" "$database"

db() {
  psql -X -qAt --no-password -v ON_ERROR_STOP=1 -U postgres -h "$workspace/socket" -p "$port" -d "$database" "$@"
}
capture() {
  step=$1
  shift
  if ! db "$@" >"$workspace/$step.log" 2>&1; then
    tail -55 "$workspace/$step.log" >&2
    return 1
  fi
}
cd "$workspace/source"
capture native -f tests/tournament/staging-full-baseline.sql
sed -n "/PASS:/p; /Staging organiser finalisation/p" "$workspace/native.log"
capture checkout-schema -f "$fixture/checkout-schema.sql"
capture adapter -f "$workspace/paid-checkout.sql"
seed_day=$(db -c "select ((now() at time zone 'Africa/Johannesburg')::date+1)::text")
capture actors -v paid_day="$seed_day" -f "$fixture/seed-actors.sql"
capture seed -v paid_run=full-replay -v paid_day="$seed_day" -f "$workspace/fixture-seed.sql"
fixture_event_id=$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(!r.eventId || r.registrations!==0) process.exit(1); process.stdout.write(r.eventId)' "$workspace/seed.log")
fixture_slug="paid-rehearsal-full-replay-$seed_day"
fixture_owner_id='f0100000-0000-4000-8000-000000000001'
fixture_payer_id='f0100000-0000-4000-8000-000000000002'
fixture_scorer_id='f0100000-0000-4000-8000-000000000003'
fixture_platform_id=$(db -c "select id from auth.users where email='platform@example.test'")
fixture_division_id=$(db -v fixture_id="$fixture_event_id" <<'SQL'
select id from public.tournament_divisions where event_id=:'fixture_id'::bigint;
SQL
)
fixture_org_id=$(db -v fixture_id="$fixture_event_id" <<'SQL'
select organisation_id from public.calendar where id=:'fixture_id'::bigint;
SQL
)
capture paid -v fixture_event_id="$fixture_event_id" -v fixture_division_id="$fixture_division_id" \
  -v fixture_payer_id="$fixture_payer_id" -f "$fixture/verified-payment.sql"
cat "$workspace/paid.log"
capture handoff -v handoff_event_id="$fixture_event_id" -v handoff_slug="$fixture_slug" \
  -v handoff_payer_auth_id="$fixture_payer_id" -f "$repository/scripts/tournament-rehearsal/complete-paid-staging-registration.sql"
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(r.paid!==2||r.comped!==6||r.teams!==4||!r.registrationClosed||r.alreadyCompleted)process.exit(1)' "$workspace/handoff.log"
capture elapsed -v fixture_event_id="$fixture_event_id" -f "$fixture/playing-day.sql"
capture competition -v fixture_event_id="$fixture_event_id" -v fixture_division_id="$fixture_division_id" \
  -v fixture_org_id="$fixture_org_id" -v fixture_owner_id="$fixture_owner_id" -v fixture_scorer_id="$fixture_scorer_id" \
  -v fixture_platform_id="$fixture_platform_id" -f "$fixture/competition.sql"
cat "$workspace/competition.log"
capture preserved -v fixture_event_id="$fixture_event_id" -f "$fixture/preservation.sql"
cat "$workspace/preserved.log"
