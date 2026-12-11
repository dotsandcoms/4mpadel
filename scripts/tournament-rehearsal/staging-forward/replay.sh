#!/bin/sh
set -eu
umask 077

package=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repository=$(git -C "$package" rev-parse --show-toplevel)
baseline=3c9c59a189e36bd4b92f93aadf983745f7c82d98
postgres_bin=${POSTGRES_BIN:-}

if [ -n "$postgres_bin" ]; then
    PATH="$postgres_bin:$PATH"
    export PATH
fi

for tool in initdb pg_ctl psql createdb python3 node shasum; do
    command -v "$tool" >/dev/null || { printf 'Missing %s. Set POSTGRES_BIN for PostgreSQL tools.\n' "$tool" >&2; exit 1; }
done

if ! git -C "$repository" cat-file -e "$baseline^{commit}" 2>/dev/null; then
    printf '%s\n' 'Fetch refs/heads/brad/shared-tournament-workflow to obtain the reviewed Staging fixture baseline.' >&2
    exit 1
fi

audit=$(mktemp -d "${TMPDIR:-/tmp}/fourm-staging-replay.XXXXXX")
printf 'Local replay files and log %s\n' "$audit"
(
    cd "$package"
    shasum -a 256 -c SHA256SUMS
)
python3 "$package/assemble.py" "$audit/reviewed" --group-qualification
python3 "$package/group-ties/assemble.py" "$audit/reviewed/staging-group-ties-body.sql" --body-only
python3 "$package/group-reopening/assemble.py" "$audit/reviewed/staging-group-reopening-body.sql" --body-only

mkdir "$audit/source" "$audit/socket"
git -C "$repository" archive "$baseline" | tar -xf - -C "$audit/source"
cp -R "$package/fixtures" "$audit/fixtures"
cp "$package/group-ties/fixture.sql" "$audit/fixtures/staging-group-ties.sql"
cp "$package/group-reopening/rehearsal.sql" "$audit/fixtures/staging-group-reopening.sql"
cp "$audit/fixtures/predecessors/event-manager-licence-readback.sql" "$audit/source/scripts/tournament-rehearsal/"
cp "$audit/fixtures/predecessors/finish-tournament.sql" "$audit/source/scripts/tournament-rehearsal/"
cp "$audit/fixtures/predecessors/organiser-scoring-access.sql"     "$audit/source/supabase/migrations/20261208074137_organiser_scoring_access.sql"
cp "$audit/fixtures/driver.sql" "$audit/source/tests/tournament/staging-forward-replay.sql"

# Explicit local connection arguments and a private socket keep this replay
# independent of any configured Supabase or PostgreSQL connection.
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
port=55751
database=fourm_rehearsal_finish_tournament_test
initdb -U postgres -D "$audit/data" --no-locale --encoding=UTF8 --auth=trust > "$audit/init.log" 2>&1
trap 'if [ -f "$audit/data/postmaster.pid" ]; then pg_ctl -D "$audit/data" -m fast -w stop >/dev/null; fi' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
pg_ctl -D "$audit/data" -l "$audit/postgres.log"     -o "-c listen_addresses= -c unix_socket_permissions=0700 -k '$audit/socket' -p $port" -w start
createdb -U postgres -h "$audit/socket" -p "$port" "$database"
cd "$audit/source"
if ! psql -X -q -U postgres -h "$audit/socket" -p "$port" -d "$database"     -f tests/tournament/staging-forward-replay.sql > "$audit/replay.log" 2>&1; then
    tail -40 "$audit/replay.log"
    exit 1
fi
sed -n '/^PASS:/p; /^Staging organiser/p' "$audit/replay.log"
rolled_back=$(psql -X -At -U postgres -h "$audit/socket" -p "$port" -d "$database" -c     "select not exists(select from pg_class where relnamespace='public'::regnamespace)
        and not exists(select from pg_namespace where nspname in ('auth','private'))")
test "$rolled_back" = 't'
printf 'Verified empty local database after replay rollback.\n'
