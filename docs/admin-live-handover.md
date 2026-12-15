# Admin on the public domain

The public site, new Admin and legacy Admin ship from the same commit. The new Admin uses its own Vite entry and CSS. Its 21 reviewed module variants use the .admin suffix so legacy Event Manager, finance and draw imports still resolve to their original implementations. The source for the Admin entry and fixed-pair tournament release is 2129c079327075452d10b51c213b6e9d192d04de, integrated onto 2117430eac2992eb9a3f595dec6b533640d6d70e.

- Open [/admin](https://4mpadel.co.za/admin) for the new workspace. Its top bar links to legacy Admin and RankedIn.
- Open [/admin-legacy](https://4mpadel.co.za/admin-legacy) for the existing dashboard. Bookmarks such as /admin?tab=event-mgmt keep their parameters and open legacy Admin. The sidebar links back to the new workspace.
- Both versions read and save the same live records. Opening the fallback does not undo edits. Do not edit a draw or registration in both versions at once. A restored web deployment also does not undo database writes.
- RankedIn feed settings, existing public event and ranking pages, and installed phone builds remain in place.

## Tournament release

Run `npm run check:web`, `npm --prefix mobile run check`, `npm run test:data-api` and the database contract tests described in the project workflow. Run `node tests/liveAdminOrderDb.mjs` with local PGHOST and PGPORT and a new empty local fourm_prod_finish_fixture. It rolls back the disposable fixture and compares tournament, finance, result and public points data across the release.

Use [the read-only preflight](../scripts/tournament-rehearsal/live-tournament-release-preflight.sql) on the selected hosted project. Compare the predecessor checks before release. The intended wave is the 25 fixed-pair files in preflight order excluding 20261208152547 (Americano roster privacy) and 20261210111926 (name alignment and finance compatibility). Keep RankedIn handover and feed retirement separate. Do not replay the migration directory.

When submitted as a single transaction named live_admin_fixed_pair_tournaments, the hosted history records one release with its own timestamp. Check its name and all 25 routine markers before deciding whether to install anything. Never replay a migration on the basis of the original timestamp alone. After release, verify the legacy and new routes, deep links, database markers, public pages and the source of the deployment serving the domain. Use fictional records for write testing.
