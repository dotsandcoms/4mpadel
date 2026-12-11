# RankedIn history in 4M

The history branch starts from `e0c8aa128` on `main`. The reviewed match, tournament and ranking readers were sourced from PR #141 at `bf898340`. The later PR head `6af5eb04` changes Admin Preview team management. That work has its own branch and review.

## Public read behavior

The website player modal and profile and the app's public player screen use the same saved-history reader in 4M-only mode. The database verifies the exact listed 4M player and provider claim. Older rows that carry numeric provider IDs need a matching unambiguous saved profile identity. Match history excludes provider placeholders, future rows, conflicting identities and unpublished results. The reader keeps verified match archives, separately reviewed tournament results and native completed matches. A complete verified archive takes precedence over a legacy page. A legacy page or a set of reviewed tournament results can support a partial history. Missing, empty and placeholder pages leave coverage unresolved.

The public ranking boards prefer reviewed 4M editions and verified saved SAPA Main editions. When those readers have no publication, 4M can show the newest internally consistent dated cache page for that exact organisation, ranking type and age group. A page with missing rows is labelled partial with its advertised source count. The cache date comes from the ranking rows themselves. Profile details continue to use saved 4M ranking records with the provider disabled. A leaderboard row without an exact profile match can still show its saved standing.

## Read-only coverage audit on 10 December 2026

The existing authorized Supabase connection returned only aggregates. The production legacy match cache exists. The new player archive and reviewed tournament readers and the reviewed ranking edition readers checked in the audit were absent.

The audit found 1,448 uniquely linked public players with one saved past-match page each. Of those, 896 also had an exact, nonconflicting saved numeric profile identity. Within that group, 597 players had 7,834 candidate scored rows. A separate scan found four candidate scored rows with a direct public provider ID and a match or challenge ID. These figures describe stored evidence before all publication, duplicate and date checks in the new reader. They are neither a count of public results after cutover nor a measure of career completeness.

| Scope | 19 Oct 2026 first page | 7 Dec 2026 first page | Evidence still needed |
| --- | ---: | ---: | --- |
| SAPA Main men | 1,000 / 1,373 | 1,000 / 1,462 | Reviewed capture for 373 and 462 missing standings, respectively |
| SAPA Main women | 441 / 441 | 483 / 483 | Saved counts and exact scope agree for both dates. Review is needed to publish a verified edition |
| Broll men | 52 / 52 | 52 / 52 | Saved counts and exact scope agree for both dates. Review is needed to publish a verified edition |
| Broll women | 37 / 37 | 37 / 37 | Saved counts and exact scope agree for both dates. Review is needed to publish a verified edition |
| Grand Tour men 35, 40, 45, 50 | No page located | 9 / 9, 26 / 26, 10 / 10, 6 / 6 | Earlier editions need reviewed capture. Review is needed to publish the saved editions as verified |
| Grand Tour men 55 | No page located | Empty response | Reviewed capture needed |
| SAPA Main mixed | No page located | No page located | Reviewed capture needed |

The inspection covered the standard first-page cache keys and their versioned equivalents. The audit verified row scope, unique provider and participant IDs, row counts and consistent ranking dates for the nonempty pages. The public fallback serves one saved edition per scope. Maintaining a dated edition history beyond the existing saved snapshots requires reviewed capture and publication.

## Verification and release dependencies

Fixture tests use fictional players and disposable PostgreSQL. They cover anonymous readback, exact bigint identity, ambiguous claims, future and placeholder rows, empty evidence, SQL projection, archive precedence and zero provider requests through the public web and app history entry points. The browser fixture exercises the signed-out web player modal.

A release requires authorized rollout of the compatible read migrations, followed by independently approved website and app builds configured for 4M-only mode. The web build uses `VITE_PUBLIC_RANKEDIN_EVENTS=false` and `VITE_PUBLIC_RANKEDIN_RANKINGS=false`. The app build uses `EXPO_PUBLIC_RANKEDIN_EVENTS=false` and `EXPO_PUBLIC_RANKEDIN_RANKINGS=false`. Review and capture unresolved match histories, missing ranking pages and uncaptured editions separately. The patch contains readers and fixtures. Hosted publication, sync jobs, feature flags and release settings have not been changed.
