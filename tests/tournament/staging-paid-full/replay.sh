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
node "$repository/scripts/prepare-paid-staging-database.mjs" "$workspace/paid-install.sql" >"$workspace/package-receipt.json"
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
first_bridge = "\\set forward_fixed_draw_migration ../reviewed/staging-fixed-draw-forward.sql"
assert driver.count(first_bridge) == 1
driver = driver.split(first_bridge)[0] + "commit;\n"
(scratch / "source/tests/tournament/staging-full-baseline.sql").write_text(driver)

# The rehearsal runs the exact authored package. Give the two fixture readers
# the local database name used by this disposable cluster.
for name in ("prepare-paid-staging-tournament", "bootstrap-paid-staging-prerequisites", "paid-staging-prerequisites-check"):
    seed = (repository / f"scripts/tournament-rehearsal/{name}.sql").read_text()
    assert seed.count("fourm_paid_staging_fixture_test") == 1
    (scratch / f"{name}.sql").write_text(seed.replace("fourm_paid_staging_fixture_test", database))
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
# Force the last adapter guard to fail and verify the earlier two roll back.
db -c "alter table public.calendar add column paystack_subaccount_checkout boolean"
if db -f "$workspace/paid-install.sql" >"$workspace/failed-install.log" 2>&1; then
  printf '%s\n' 'The install unexpectedly accepted a mismatched checkout predecessor.' >&2
  exit 1
fi
grep -q 'isolated paid checkout predecessor needs review' "$workspace/failed-install.log"
test "$(db -c "select to_regclass('private.staging_fixed_pair_forward_events') is null and to_regprocedure('private.tm_staging_opt_in_scorer(bigint)') is null")" = t
db -c "alter table public.calendar drop column paystack_subaccount_checkout"
capture adapter -f "$workspace/paid-install.sql"
grep -q '"checkoutAdapter": true' "$workspace/adapter.log"
capture ranking-handoff-migration --single-transaction \
  -f "$repository/supabase/migrations/20261209070857_native_rankings_handoff_readback.sql"
# The pinned Nationals fixture already has its own current-year pricing. Use
# the next unoccupied season so the live-style bootstrap leaves it untouched.
seed_day=$(db -c "with candidate as (select (now() at time zone 'Africa/Johannesburg')::date+1 as tomorrow)
  select greatest(tomorrow,make_date(years.candidate_year,1,2))::text from candidate
  cross join generate_series(extract(year from tomorrow)::integer,2200) as years(candidate_year)
  where not exists (select from public.license_seasons where license_seasons.year=years.candidate_year)
  order by years.candidate_year limit 1")
test -n "$seed_day"
capture prereq -v paid_run=full-replay -v paid_day="$seed_day" -f "$workspace/bootstrap-paid-staging-prerequisites.sql"
capture actors -v paid_day="$seed_day" -f "$fixture/seed-actors.sql"
capture preflight -v paid_run=full-replay -v paid_day="$seed_day" -f "$workspace/paid-staging-prerequisites-check.sql"
node -e 'const evidence=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(Object.values(evidence).some(value=>value!==true))throw Error(JSON.stringify(evidence))' "$workspace/preflight.log"
capture seed -v paid_run=full-replay -v paid_day="$seed_day" -f "$workspace/prepare-paid-staging-tournament.sql"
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
capture two-day-snapshot -v source_event_id="$fixture_event_id" -v fixture_org_id="$fixture_org_id" \
  -v fixture_owner_id="$fixture_owner_id" -f "$fixture/two-day-draws.sql"
node "$fixture/two-day-plan.mjs" "$workspace/two-day-snapshot.log" >"$workspace/two-day-plan.json"
capture two-day-schedule -v fixture_org_id="$fixture_org_id" -v fixture_owner_id="$fixture_owner_id" \
  -v fixture_plan="$(cat "$workspace/two-day-plan.json")" -f "$fixture/two-day-schedule.sql"
cat "$workspace/two-day-schedule.log"
capture two-day-awards -v fixture_event_id=900120913 -v fixture_org_id="$fixture_org_id" \
  -v fixture_owner_id="$fixture_owner_id" -v fixture_scorer_id="$fixture_scorer_id" \
  -v fixture_platform_id="$fixture_platform_id" -f "$fixture/two-day-awards.sql"
cat "$workspace/two-day-awards.log"
capture nationals-remaining-awards -f "$fixture/nationals-remaining-awards.sql"
cat "$workspace/nationals-remaining-awards.log"
capture preserved -v fixture_event_id="$fixture_event_id" -f "$fixture/preservation.sql"
cat "$workspace/preserved.log"
