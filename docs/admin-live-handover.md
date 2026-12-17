# Admin on the public domain

The public site, new Admin and legacy Admin ship from the same commit. The new Admin uses its own Vite entry and CSS. Its 21 reviewed module variants use the .admin suffix so legacy Event Manager, finance and draw imports still resolve to their original implementations. The source for the Admin entry and fixed-pair tournament release is 2129c079327075452d10b51c213b6e9d192d04de, integrated onto 2117430eac2992eb9a3f595dec6b533640d6d70e.

- Open [/admin](https://4mpadel.co.za/admin) for the new workspace. Super admins can open legacy Admin and RankedIn from the live banner.
- Use [/legacy-admin](https://4mpadel.co.za/legacy-admin) only when you need the legacy dashboard. Its sidebar links back to the new workspace.
- The former `/admin-legacy` address now redirects to `/admin`. Old tab links such as `/admin?tab=event-mgmt&event=42` open the corresponding new workspace, in this case `/admin/event?event=42`.
- Both versions read and save the same live records. Opening the fallback does not undo edits. Do not edit a draw or registration in both versions at once. A restored web deployment also does not undo database writes.
- RankedIn feed settings, existing public event and ranking pages, and installed phone builds remain in place.

## Initial tournament release

Run `npm run check:web`, `npm --prefix mobile run check`, `npm run test:data-api` and the database contract tests described in the project workflow. Run `node tests/liveAdminOrderDb.mjs` with local PGHOST and PGPORT and a new empty local fourm_prod_finish_fixture. It rolls back the disposable fixture and compares tournament, finance, result and public points data across the release.

Use [the read-only preflight](../scripts/tournament-rehearsal/live-tournament-release-preflight.sql) on the selected hosted project. Compare the predecessor checks before release. The intended wave is the 25 fixed-pair files in preflight order excluding 20261208152547 (Americano roster privacy) and 20261210111926 (name alignment and finance compatibility). Keep RankedIn handover and feed retirement separate. Do not replay the migration directory.

When submitted as a single transaction named live_admin_fixed_pair_tournaments, the hosted history records one release with its own timestamp. Check its name and all 25 routine markers before deciding whether to install anything. Never replay a migration on the basis of the original timestamp alone. After release, verify the legacy and new routes, deep links, database markers, public pages and the source of the deployment serving the domain. Use fictional records for write testing.

## Organiser rotations, paid names and Admin inbox

The initial production release came from bd12cea349739830ca99fd87c3c5d32b503c7c2a, deployment dpl_EkXAK5fhNBeYR3RQiaeiSpbCABxa. Keep that fixed-pair wave installed. Check for the separate live_admin_rotations_inbox_and_registration_names migration before any follow-up work.

1. Check both Admin entries and run the web, mobile, Data API and liveAdminOrderDb tests with fictional data. Confirm that the generated event-finance-summary bundle matches the browser settlement rules.
2. Publish the reviewed event-finance-summary function with its existing caller checks. Apply only 20261208152547, 20261210111926, 20261215083000 and 20261215084000 in that order in a single transaction. Stop on any predecessor mismatch. Never replay the migration directories. The private roster table preserves frozen player details. The displayed name repair is an explicit operator action and runs no batch edits.
3. Confirm the three organiser procedures, the private roster, the registration_alignment_payment_metadata helper and the inbox procedure. Publish the website through the checked main PR. Record the deployment ID and merge SHA alongside the PR. An older web deployment can still use the original routes. Keep the private rosters in place when rolling back a web build.

The super admin bell refreshes while the page is visible and when it regains focus. Reading an item updates only the current operator’s read receipt. The counts in navigation track unresolved work independently. The inbox shows up to 50 outstanding items and 20 recent updates. Navigation totals include the entire queue.

Migration review and Player history review use the separate RankedIn handover services. No external roster sync, history capture or feed cutover is part of this release.
