# RankedIn shutdown review for the mobile app

Checked 18 December 2026 against the task base `2f6635fb`, the local profile changes and the deployed Supabase functions. Rechecked mobile API references against `origin/main` at `569a2bed`. This is a source and database audit. It does not identify the exact Expo update installed on each phone.

**Keep the final cutoff on hold.** The approved, uniquely linked accounts have fresh totals. Individual matches, account links and mobile read paths still need reconciliation.

## What is saved

The production capture on 18 December used private archive records. It did not change the public player profiles, native draws, native ranking awards, public ranking publication, accounts or app release.

| Check | Result |
| --- | --- |
| Approved player profiles | 2,347 total. 1,450 have a verified unique link, 22 share 11 provider IDs, and 875 have neither a saved provider ID nor a linked profile URL. |
| Career totals | All 1,450 unique links returned verified doubles and singles records. The prior capture had totals for 1,449. |
| Scored matches against career totals | 1,370 profiles matched both wins and losses, including 274 zero records. 33 were short by a combined 339 player appearances. 47 had 86 extra scored appearances. One match can contribute to multiple players. |
| Event capture | Checked all 1,450 linked event histories, 525 associated tournaments and 1,178 tournament team jobs. Scanned 1,476 league pools for verified roster IDs, with 287 relevant published league fixtures. Some team fixtures do not yield a published score. |
| Match archive | 18,856 match records before the run and 38,881 afterwards. The 20,025 additions include whole event draws, league results and 164 previously published scorecards recovered from a 6 July snapshot. The event no longer publishes its draw. The recovered rows retain their historical source and date in the private archive. |
| Source limits | 45 tournament match feeds were unpublished. 30 of the 33 short profiles participated in at least one of those tournaments. All 80 profiles still out of balance returned placeholder data on the direct match feed. One club league returned no pools and eight participation jobs reported an unknown event type. Original results were retained when a source was incomplete. |
| Points and standings | Checked 2,005 participant and age-group combinations and added 125 point results. Separately saved 1,185 exact category positions and point totals for linked players from SAPA Main, Broll and SA Grand Tour. This is a snapshot of the linked players on those boards. It does not cover every unregistered competitor. |
| SAPA Main profile comparison | Of 1,061 linked players on the two boards, the app projection matched 1,053 exactly. Five displayed rounded points and three had incompatible profile and board categories. One additional profile retained unranked points and was absent from the current board. Another 388 had no SAPA Main value in either comparison. |

No archived matches were deleted to make counts agree. The first phase used the standard upsert worker. It refreshed 18,255 pre-existing match rows, 3,430 ranking-result rows and 1,449 career rows, including their observation timestamps. There was no pre-run content digest, so identical historical payloads cannot be certified for that phase. After the preservation instruction, the remaining imports skipped existing keys. Content and timestamp checksums for 77,246 pre-existing match, ranking-result, event, division, entry and standing rows matched before and after this final phase. The ordinary scheduled jobs have not been disabled.

Keep individual account findings outside version control. Participation in an event with unpublished results does not establish which matches are missing.

## How new 4M events fit

4M already stores fixtures in `draws` and `draw_matches`. The app can read the signed-in player's upcoming fixtures through `get_my_draw_fixtures`. For events without a provider link, native entries and the points sheet have local paths. The signed-in career snapshot still needs a way to incorporate eligible completed 4M results and current form after the cutoff.

At review time, five visible events had both archived RankedIn matches and 14 published or active 4M draws containing 164 finished rows. Two other visible events had only native draws with no finished rows. Choose a single result source per event and division, with an explicit handover for events in progress. Adding both sources would risk counting the same match twice.

4M stored 52 ranking-point awards across two events. Award confirmation, ranking edition confirmation and publication are separate. There were zero native SAPA Main editions, active public editions or published breakdowns in production. The app needs a verified opening ranking edition based on the saved standings, then the published native updates. Completing a draw alone does not prove that the public app has a new ranking.

## What will still try to reach RankedIn

| Surface | What happens today | Before switch-off |
| --- | --- | --- |
| Signed-in Profile, Edit Profile, My Entries and entry help | On main, `mobile/src/lib/profile.ts` and `mobile/src/lib/home.ts` load live profile or match extras even when the screen only needs account data. The local branch removes these requests. | Apply the reviewed private reader, verify the account on a signed-in device, connect verified completed 4M results and then release the mobile changes. Existing installations retain the old code until updated. |
| Public player profiles and followed local fixtures | `mobile/src/app/players/[id].tsx` and `mobile/src/lib/followed-local-matches.ts` call `mobile/src/lib/matches.ts`. It asks for a live profile alongside the database cache and can then request history, events and published tournament fixtures. | Use a privacy-filtered archive reader and published 4M fixtures. Keep the account-only reader private. Show partial history explicitly. |
| Players directory and local ranking lists | `mobile/src/hooks/use-player-hub.ts` and `mobile/src/components/rankings/local-rankings.tsx` call `mobile/src/lib/rankings.ts`. Boards for SAPA, Broll and SA Grand Tour can call the rankings API when the six-hour cache expires or is missing. | Preserve final board snapshots per category, including players without 4M accounts. Read the approved 4M editions and their published breakdowns. |
| Ranking details, public player totals, tournament results and trophies | `mobile/src/lib/player-results.ts` and `mobile/src/components/rankings/ranking-details.tsx` use live participant points through `mobile/src/lib/rankings.ts`. Saved profile rankings do not fully replace these calls. | Serve verified participant and age-group details from the archive, preserving counted and uncounted finishes. |
| Draws, brackets and match updates | `mobile/src/lib/tournament-draw-data.ts` uses cached payloads then invokes the deployed `tournament-draws` function after two minutes. That function requests classes and draw stages from RankedIn. `event-draws.ts` itself only checks local data. | Snapshot all required published stages, keep historical draws readable after cache expiry and route new events through native draws. |
| Tournament entry lists and SAPA points sheets | `mobile/src/lib/event-documents.ts` requests classes and participants for non-manual events. A linked tournament ID also selects live standings and class results for points sheets. | Use stored rosters, standings and publication rules for old events. Keep the native entry and points paths for 4M events. |
| External registration | `mobile/src/app/events/register.tsx` can open the organiser-provided URL. This is an outbound link. | Replace or close legacy links on any reopened event. At audit time there were 67 visible historical non-manual events with RankedIn links and no current or upcoming ones. |
| Following notifications | The deployed `deliver-push` function still looks up local players, events and results through `mobile/supabase/functions/deliver-push/following-activity.ts`. The bell itself reads 4M notification state. | Change the local following source to 4M results and test duplicate suppression. Keep delivery for chat, native events and pro players running. |

## Other services that need a decision

- The deployed `sync-to-rankedin` function is an organiser integration that can push event data. Review callers and retire the outbound integration independently of player history.
- Review the GitHub schedules in `.github/workflows/` for `rankedin-history-sync.yml`, `rankedin-sync.yml`, `sync-player-matches.yml`, `sync_rankings_interday.yml`, `repair_player_rankings.yml` and `scrape_player_info.yml`. Preserve the last good snapshots before disabling the provider-dependent steps.
- No player photo, player gallery or visible event image in the checked database fields pointed directly to a rankedin.com host. External pro results are a separate provider.
- Keep historical IDs and exact owner checks. Shared IDs need review before an account can receive history. A missing ID alone does not establish that a player ever had a RankedIn account.

## Verification before disconnecting

1. Run `scripts/check-profile-career-coverage.sql` with read-only access to the private archive. Reconcile scored appearances, wins and losses independently. Equal counts alone do not prove identical match histories. Avoid merging matches by name alone.
2. Test the candidate release with the RankedIn API and website unreachable, first with a cold cache and again after expiry. Check the screens above, a linked account with known scores, an unlinked account, a duplicate ID, and a player with a zero record.
3. Confirm older installations have an upgrade path. Verify the deployed functions can serve local results and send a single native update without a provider request. Keep historical tournament visibility restrictions.
4. Freeze the verified historical snapshot. If play continues on RankedIn after this capture, reconcile only the changes after the capture before disconnecting. Verify the final inventory before retiring provider jobs and credentials.
