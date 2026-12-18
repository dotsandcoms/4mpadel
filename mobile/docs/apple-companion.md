# Apple companion

Native SwiftUI Apple Watch app, WidgetKit Smart Stack/complications, and iPhone
Home Screen/Lock Screen widgets. These are separate native targets, not WebViews.
Android keeps the existing React Native app and safely skips Apple-only calls.

## Match Day and Quick Americano

The existing `FourMNextUp` widget now appears as **4M Match Day**. Existing
installations keep their category choices. Both targets use the 4M portion of
the Home logo and the current lightBrand palette.

### iPhone

- Your court change takes priority, followed by a match starting within six
  hours or a personal live score. The widget also shows pinned or followed pro
  matches, recent results, entries, saved events and your SAPA ranking. The
  ranking delta compares snapshots of the same player and division for one day.
- The schedule comes from the signed-in Home feed. Published draw and entry IDs
  determine side order. Only unambiguous player IDs can attach a directory
  portrait or nationality. A missing identity keeps the published label and
  initials. Rotating draws without public player IDs keep their supplied names.
  Pro portraits use the pro player ID. No sample profiles ship.
- WidgetKit timelines handle countdowns, registration changes, SAST midnight,
  expiry and score freshness. Home, app activation and relevant foreground
  notifications refresh the data. The iOS background task requests a 15-minute
  minimum interval. iOS controls actual execution and widget reloads. A delayed
  score shows its observation time. A scheduled start alone never implies play.
- **Settings → Live Activities → My court countdown** is opt-in. Open the
  app in the hour before a confirmed match with a court to start it. The
  countdown goes stale at kickoff. Pinned pro scores retain their existing
  ActivityKit push channel. Only account-authorized pins can enter Match Day.
  The app group contains display data, with push tokens and stop keys excluded.

### Apple Watch

The home court opens the featured match or event. It follows the full
agenda even when My schedule has a saved filter. The countdown runs on the
Watch and the court marker uses the published assignment. For an hour after
a reassignment, or until kickoff, the previous and new courts appear together.
After a day without an update, Home prompts for a refresh. **Resume score**
opens a paused local Americano tally for the current account.

**Match day** appears on Home for today's fixtures and active or upcoming
entries in South African time. Recent court changes come first. My schedule
stays available below the match-day shortcut and keeps its own filter.

**Profile** shows the player's public identity, club, SAPA main rank and
points, playing preferences, skill rating, saved career record, recent form
and milestones when available. Ranking movement compares consecutive snapshots
for the same player and division and expires after 24 hours. Match recap
uses up to five completed 4M results, including newly confirmed personal draws.
Set scores put the owner's side first. SAPA event credits come from the
published ranking breakdown. They are separate from match and Americano scores.
Career totals and competition results can cover different periods.

**Time to leave** is optional on timed matches and entered events with a
venue. Confirm a Maps result to enable a local alert for the estimated
drive plus 15 minutes. The Watch checks the route on activation and roughly
every five minutes while the app is active. The last scheduled notification
can still fire while the app is closed. A venue change or cancellation clears
the old alert on sync. The Watch stores the selected destination and ETA
locally. The player's location is never sent to 4M.

**Workout** requests Health access only when the player taps Start workout.
The Watch records padel as Other with 4M Padel metadata, with indoor and
outdoor options. The player can pause, resume and end the session while
continuing to score in 4M. Heart rate and active energy depend on permission
and sensor availability. Health samples stay outside the companion payload.

**My schedule** defaults to **All**. Switch to **Matches** or **Events** to filter the list.
The Watch remembers the selection. A confirmed match within six hours comes
first, followed by personal commitments and saved events. Tap an item for
participants, time, venue and directions where available. Matches with no
confirmed start stay visible as TBC and do not trigger court reminders.

The Watch receives up to ten matches and ten events per sync. Registered,
paid and payment-pending entries have priority over bookmarks, including
partner entries and paid participants. A withdrawn entry cannot reappear
as paid through an old participant record.

Match portraits, initials and country badges use the widget's published
draw entries and public player IDs. Only matching fixture IDs enrich the
Watch agenda. Missing portraits fall back to initials and unknown flags
are omitted. Long payloads drop optional artwork before dropping identities.

Open **Americano** to start a game or select a recent game. Use Find in 4M
to pick a profile, or add a guest. Choose 4–64 players, 1–99 total points per
match, courts and rounds. Watch-created games have no club association. For a
club game, create it on iPhone and open it from My games on Watch.

The paired, signed-in iPhone reuses Quick Americano's existing APIs and rotation
engine. Setup, search, opening games and saving require a reachable phone with
connectivity. One round, sit-outs and standings travel in each game reply.
When the group needs rotating rests, standings use average points. The active
round refreshes every 30 seconds while the screen is active and no edit is pending.
Americano uses the game roster's slot IDs for scoring. Profile IDs and
nationalities come from the game response or the verified Watch setup
for that game in the current phone session. Guests and older games may
have no country data.

When the server supplies the player's own slot, the active game shows the
partner, opposing pair, court and wave. A resting player sees their next
assignment. A new confirmed round triggers a wrist cue in the active app.
The Watch retains the open game while navigating. Its 30-second refresh
runs silently and yields to score entry. Each confirmed personal result
shows the round score, rally points earned and current standing.

Tap the winning pair for each point or enter the first pair's final total.
Undo reverses the latest edit. Pause preserves one unsaved tally on the Watch
through a disconnect or restart. Resume and explicitly save once connected.
The host can correct a score. Other players can score their own unscored match.
The phone checks the game version before saving and treats an identical retry
as already saved. A conflicting score reloads for review. A new account scope
invalidates outstanding requests and clears the Watch draft on sync.

On a paired physical Watch, check round transitions from a second scorer,
reconnection during a draft, permissions declined and granted, a rescheduled
departure, and a workout started before scoring and saved afterwards.
Verify HealthKit signing for the Watch app target on the device build.

Run `npm run check` in mobile and the native checks below. The first check
uses Xcode's iOS and watchOS SDKs to verify that shared sources compile
in the iPhone app without importing widget-only types. It then checks both
widget extensions and the Watch app separately. A paired-device
test should cover an interrupted score save, a competing phone edit, a court
change, sign-out and remote Live Activity updates.

```sh
bash scripts/test-apple-targets.sh
xcrun swiftc -module-cache-path /tmp/4m-watch-module-cache targets/watch/AmericanoGame.swift scripts/test-watch-americano.swift -o /tmp/4m-watch-americano-tests
/tmp/4m-watch-americano-tests
```

## Previous Watch and widget update — November 2026

The Watch now follows the phone's V2 design system: `#F5F6F3` canvas,
white cards, `#16251F` text, `#52625A` secondary copy and `#386018` actions.
Payment warnings use `#B7352D`. The low-contrast toolbar tools circle is removed.
The November release covered schedules, match details and court reminders.

Match cards now open the supplied player names, court, start time and venue.
Complications and reminders open that exact match; removed matches show an
unavailable state. Court reminders are an explicit Watch opt-in, at 5, 15 or 30
minutes before confirmed personal match times. Time TBC/date-only items never
get an invented alert. Reconciliation removes obsolete alerts and clears them
on sign-out. Changes to the schedule require a sync from iPhone.

The compact iPhone widget gives event titles two lines, replaces the registration
closed headline with useful start timing, highlights a supplied court, and gives
entered/paid events and scheduled matches priority over saved events. A native
App Intent next-item button browses the currently selected category without
opening the app. Paging is local to the category and resets on a new phone
snapshot; identical-category widgets share that selection. Taps elsewhere still
open the shown item. SAST midnight/start/expiry entries keep dates current.
Date-only items keep Time TBC, and only confirmed starts get a live countdown.
The text-only widget no longer fetches artwork it does not render.

Reference lock and craft decisions:

| Decision | Source | Role |
| --- | --- | --- |
| Existing light canvas, white cards, forest-green date tile | Current Home, `src/theme/tokens.ts`, supplied widget screenshot | Preserve the approved 4M identity |
| Readable two-line title, aligned compact rows and quiet status | User request and Unslop polish workflow | Put event, time and court before chrome |
| Semantic status colours, explicit secondary text | Refero bundled colour guidance | Preserve meaning and contrast |
| Native navigation, WidgetKit controls, timed-only alerts | Existing companion and Apple APIs | Keep actions appropriate to each device |

Direction: personal padel schedule at a glance; calm, practical, precise. The
product world is the date, court and venue. The date tile and confirmed start
are the meaningful accents; the forest-green date tile is the signature.

This polish uses **Unslop by Damir Sokolovsky**
([@heydamir](https://x.com/heydamir), [skill](https://heydamir.design/unslop)),
licensed **CC BY 4.0**, with Refero craft guidance. No generated imagery is needed.

Simulator verification: the current release app was installed on iPhone 18 Pro.
The medium widget shows the entered Rockets event first, cycles from 1/6 to 2/6
without opening the app, and wraps the long SA Grand Open title across two lines.
The Watch shows the light palette with a legible clock and no toolbar tools circle.
TypeScript, 75 focused mobile tests, native widget/reminder/navigation/refresh
checks and both simulator builds passed. Physical notification delivery still
depends on Watch notification settings and a confirmed scheduled match.

Native reminders/widget regression checks:

```sh
xcrun swiftc -module-cache-path /tmp/4m-watch-module-cache targets/_shared/Schedule.swift targets/watch/CourtReminder.swift scripts/test-widget-schedule.swift -o /tmp/4m-widget-schedule-tests
/tmp/4m-widget-schedule-tests
```

## What it shows

Watch visual reference: the current native 4M event screen and bundled calendar hero
own the light surfaces, padel photography and forest-green actions. Compact date tiles make
the agenda scannable; red marks payment pending, muted blue-grey marks saved events.
List titles are capped at three lines, with full event titles in the detail view.
Agenda cards and event details put the title, date/time, venue and court before artwork
so the schedule is readable at a glance.
Cards use each event's custom image, poster or image URL (in that order), synced from
the phone. Graphics fit without cropping poster text or sponsors. Shared 4M artwork
is the fallback for missing/loading/failed images. Remote graphics need connectivity.

- Next personal event/match with date, supplied start time, venue and court.
- Saved event / Registered / Entry paid / Payment pending are distinct states.
- Watch shows every synced item in the selected category. A manual filter
  remains selected even when that category has no upcoming items.
- Event titles in the Watch agenda open a native event card with the synced title,
  date/time, city, venue and entry status. Venue links open Apple Maps. Detail cards
  respond to schedule changes/sign-out; registration and payment remain on iPhone.
- Watch venues use MKLocalSearch and native MKMapItem opening, not HTTPS Maps links
  (which watchOS rejects). Search failures remain in-app with retry guidance.
- The phone reserves snapshot space for up to ten matches and ten events so a busy
  match schedule cannot hide upcoming events.
- Last phone-sync time, stale-data warning after a day, signed-out and empty states.
- iPhone widgets open the displayed draw, pro match, event or profile.
- Each widget can be configured to show Matches, Events, or Matches & events via
  Edit Widget → Show. Separate widget instances can use different choices. This also
  applies to Watch widgets; the Watch app's selector remains independent.
- Watch complication/Smart Stack taps select the corresponding category and open
  that exact event's native detail card. Match taps open the corresponding native match detail. Missing events show
  the unavailable state until refreshed. Links use `fourmpadel-watch://schedule` with
  encoded `kind` and `id` parameters; iPhone widgets keep their existing phone routes.
  A complication selection applies to the current app session without replacing the
  user's remembered manual category choice.
- Registration, licence purchase and payments remain on the phone.
- The iPhone widget distinguishes scheduled tournament progress from live scores.
  Date-only start times keep Time TBC.

Date-only events say Time TBC. South African event/RankedIn local times are converted
using SAST rather than the device's timezone. Expired calendar days drop out of
WidgetKit timelines without requiring a phone refresh. The phone can recheck a
previously assigned fixture for six hours after its start for an official result.

## Data and privacy

`src/lib/companion-schedule.ts` creates a bounded agenda. The phone adds
match lineups and court changes in `src/lib/smart-schedule.ts`. No auth token,
email, API key or payment reference is sent to the Watch or stored in the widget group.
The phone refreshes Home on focus/foreground and pull-to-refresh, then publishes the
snapshot through the local `FourMCompanion` Expo module. Failed schedule queries do not
replace the last snapshot with a successful-looking empty schedule.

The module writes the iPhone App Group and calls WidgetKit reload. WatchConnectivity's
`updateApplicationContext` sends the latest snapshot to the paired Watch; delivery is
opportunistic, not real-time. The watch app saves it to its own App Group for its widget.
The same group name does NOT share storage across devices: WatchConnectivity does that.
Watch refresh displays the last phone snapshot immediately and asks the phone
for fresh data. Activation requests an update if the snapshot is over a minute
old. The paired phone handles authentication and publishes a new snapshot after
a successful fetch. Watch game requests also use the paired iPhone session.
Refresh ignores duplicate taps and finishes on a valid reply (including an older or
signed-out snapshot), an empty/invalid reply, a connection error, or a 15-second timeout.
Failures retain the last schedule and give retry guidance; late errors cannot overwrite
a successful sync or a newer refresh.

Sign-out/account changes clear the phone snapshot and queue the cleared Watch state.
An offline Watch can retain its previous snapshot until the next delivery; the UI shows
the sync timestamp. Widget content is marked privacy-sensitive. Older in-flight Watch
snapshots are ignored. Native publishing verifies the current account to reject late
responses from a previous session.

## Source and generation

- `modules/four-m-companion/ios`: native phone bridge.
- `targets/watch`: SwiftUI watch app.
- `targets/watch-widget`: Watch widget entry point.
- `targets/widget`: iPhone widget entry point.
- `targets/_shared`: shared Codable schema and WidgetKit timeline/view.
- `@bacons/apple-targets`: generates targets outside the disposable `ios` directory.

```sh
npx expo prebuild --platform ios --no-install
pod install --project-directory=ios
```

Prebuild can regenerate the iOS folder. Keep source changes in targets/modules/app.json,
not only generated Xcode files. A pre-companion backup of the original native project
and app files was saved locally at `/tmp/4m-ios-before-companion.tgz` for this session.

Watch app/widget minimum: watchOS 10. iPhone widget minimum: iOS 17.
App Group: `group.com.fourmpadel.app.schedule`.
Bundle IDs: `com.fourmpadel.app.watchkitapp`, `.watchkitapp.nextup`, `.nextup`.

Native refresh regression checks (on a Mac with Xcode):

```sh
xcrun swiftc -module-cache-path /tmp/4m-watch-module-cache targets/_shared/Schedule.swift targets/watch/WatchRefreshState.swift scripts/test-watch-refresh.swift -o /tmp/4m-watch-refresh-tests
/tmp/4m-watch-refresh-tests
xcrun swiftc -module-cache-path /tmp/4m-watch-module-cache targets/_shared/Schedule.swift targets/watch/WatchNavigation.swift scripts/test-watch-navigation.swift -o /tmp/4m-watch-navigation-tests
/tmp/4m-watch-navigation-tests
node scripts/test-companion.cjs
```

## Release work still required

Set the existing Apple Developer team in `ios.appleTeamId`; register/enable the App Group
and app/extension IDs for that team, and generate matching distribution profiles. No
developer-portal capabilities, credentials or App Store submission were changed here.
Use normal signing for simulator builds too; disabling signing breaks SecureStore.

Verify with a signed-in account and a paired physical Watch: refresh after entry/payment,
offline launch, account switch/sign-out delivery, expired entries, and widget navigation.
WidgetKit decides refresh timing. Neither widgets nor Watch guarantee instant changes.
