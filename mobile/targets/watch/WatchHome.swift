import SwiftUI

struct WatchHome: View {
  let snapshot: ScheduleSnapshot
  var workoutActive = false
  var games: WatchGames?
  @Environment(\.scenePhase) private var phase
  @State private var draft: WatchGameCache.Draft?
  @State private var now = Date()

  // Render at actual schedule transitions. SwiftUI runs the countdown itself.
  private var dates: [Date] {
    let edges = snapshot.items.flatMap(\.boundaries).map { Date(timeIntervalSince1970: $0 / 1000) }
    let stale = snapshot.updated.addingTimeInterval(86401)
    let calendar = WatchScheduleRoute.calendar
    let midnights = (1...2).compactMap { calendar.date(byAdding: .day, value: $0, to: calendar.startOfDay(for: now)) }
    return [now] + (edges + midnights + [stale]).filter { $0 > now }.sorted()
  }

  var body: some View {
    GeometryReader { screen in
      let roomy = screen.size.width >= 184
      TimelineView(.explicit(dates)) { context in
        let date = context.date
        let item = WatchScheduleRoute.spotlight(in: snapshot, at: date)
        let stale = snapshot.signedIn && snapshot.isStale(at: date)
        let today = WatchScheduleRoute.today(in: snapshot, at: date)
        ScrollView {
          VStack(spacing: 4) {
            NavigationLink(value: destination(item)) {
              WatchCourtCall(item: item, date: date, stale: stale, signedIn: snapshot.signedIn, roomy: roomy)
            }.buttonStyle(.plain)
            if let draft, snapshot.signedIn, draft.scope == snapshot.watchScope {
              shortcut(.resumeScore, "Resume score", icon: "play.fill",
                       detail: "\(draft.rally.first)–\(draft.rally.second)", primary: true)
            }
            if workoutActive { shortcut(.workout, "Workout", icon: "heart.fill", primary: draft == nil) }
            if today.isEmpty {
              shortcut(.schedule, "My schedule", icon: "calendar", primary: draft == nil && !workoutActive)
            } else {
              shortcut(.matchDay, "Match day", icon: "calendar", primary: draft == nil && !workoutActive)
            }
            if let games, games.scope == snapshot.watchScope, draft == nil {
              WatchGameShortcut(store: games)
            } else { shortcut(.americano, "Americano", icon: "sportscourt.fill") }
            if !today.isEmpty { shortcut(.schedule, "My schedule", icon: "calendar") }
            if !workoutActive { shortcut(.workout, "Workout", icon: "heart.fill") }
            if snapshot.signedIn {
              shortcut(.profile, "Profile", icon: "person.crop.circle")
              if let profile = snapshot.profile, !profile.results.isEmpty || !profile.awards.isEmpty {
                shortcut(.recap, "Match recap", icon: "chart.bar.fill")
              }
            }
          }
          .padding(.horizontal, 4).padding(.bottom, 4)
        }
      }
    }
    .watchPage().navigationTitle("").navigationBarTitleDisplayMode(.inline)
    .onAppear { loadHome() }
    .onChange(of: phase) { _, value in if value == .active { loadHome() } }
    .onChange(of: snapshot.updatedAt) { _, _ in loadHome() }
  }

  private func loadHome() {
    now = Date()
    draft = snapshot.signedIn ? snapshot.watchScope.flatMap { WatchGameCache.read(scope: $0) } : nil
  }

  private func destination(_ item: ScheduleItem?) -> WatchDestination {
    guard let item else { return .schedule }
    return item.kind == "event" ? .event(item.id) : .match(item.id)
  }

  private func shortcut(_ destination: WatchDestination, _ title: String, icon: String,
                        detail: String? = nil, primary: Bool = false) -> some View {
    NavigationLink(value: destination) {
      HStack(spacing: 6) {
        Image(systemName: icon).frame(width: 18)
        Text(title).fontWeight(.semibold)
        Spacer(minLength: 0)
        if let detail {
          Text(detail).monospacedDigit().bold().fixedSize()
        } else {
          Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold))
        }
      }
      .font(.system(size: detail == nil ? 14 : 12)).lineLimit(1).minimumScaleFactor(0.74)
      .padding(.horizontal, detail == nil ? 11 : 8).frame(maxWidth: .infinity, minHeight: 40)
      .foregroundStyle(primary ? Color.white : WatchTheme.ink)
      .background(primary ? WatchTheme.ink : MatchDayPalette.panel, in: Capsule())
    }.buttonStyle(.plain)
  }
}

private struct WatchGameShortcut: View {
  @ObservedObject var store: WatchGames
  var body: some View {
    NavigationLink(value: WatchDestination.americano) {
      HStack(spacing: 6) {
        Image(systemName: "sportscourt.fill").frame(width: 18)
        VStack(alignment: .leading, spacing: 0) {
          Text("Americano").fontWeight(.semibold)
          if let turn = store.game?.rotation {
            Text("R\(turn.round) · Court \(turn.court)").font(.system(size: 11, weight: .medium))
          }
        }
        Spacer(minLength: 0)
        Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold))
      }.font(.system(size: 14)).lineLimit(1).minimumScaleFactor(0.8)
        .padding(.horizontal, 11).frame(maxWidth: .infinity, minHeight: 40)
        .background(MatchDayPalette.panel, in: Capsule())
    }.buttonStyle(.plain)
  }
}

private struct WatchCourtCall: View {
  let item: ScheduleItem?
  let date: Date
  let stale: Bool
  let signedIn: Bool
  let roomy: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed
  @Environment(\.scenePhase) private var phase
  @State private var ready = false

  private var moved: Bool { !stale && item?.moved(at: date) == true }
  private var countdown: Date? {
    guard !stale, let item, item.personal, !item.allDay, let start = item.start,
          start > date, start.timeIntervalSince(date) <= 21600 else { return nil }
    return start
  }
  private var heading: String {
    if stale { return "CHECK SYNC" }
    if moved { return "COURT CHANGE" }
    if countdown != nil { return "STARTS IN" }
    guard let item else { return "PADEL" }
    if item.kind == "event" { return item.isLive(at: date) ? "UNDERWAY" : "NEXT EVENT" }
    return "NEXT MATCH"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 5) {
        WatchMark(width: roomy ? 28 : 24)
        Text(heading).font(.system(size: roomy ? 10 : 9, weight: .heavy)).tracking(0.7)
          .foregroundStyle(moved || stale ? WatchTheme.danger : WatchTheme.accent)
        Spacer(minLength: 0)
        Image(systemName: "chevron.right.circle.fill").font(.system(size: 14)).foregroundStyle(WatchTheme.accent)
      }
      HStack(spacing: 0) {
        VStack(alignment: .leading, spacing: 2) {
          if let countdown {
            Text(timerInterval: date...countdown, countsDown: true)
              .font(.system(size: roomy ? 31 : 26, weight: .bold)).monospacedDigit()
              .lineLimit(1).minimumScaleFactor(0.62)
          } else if let item {
            Text(item.isLive(at: date) ? item.status : item.datePart("d MMM"))
              .font(.system(size: roomy ? 22 : 19, weight: .bold)).lineLimit(2).minimumScaleFactor(0.7)
          } else {
            Text(signedIn ? "Let’s play" : "Sign in").font(.system(size: 18, weight: .bold))
              .lineLimit(1).minimumScaleFactor(0.74)
          }
          if let item {
            Text(subtitle(item)).font(.system(size: roomy ? 12 : 11, weight: .semibold))
              .lineLimit(item.kind == "event" || item.court.count > 9 ? 2 : 1).minimumScaleFactor(0.76)
              .foregroundStyle(moved ? WatchTheme.danger : WatchTheme.ink)
          } else {
            Text(signedIn ? "No matches" : "On iPhone").font(.system(size: 11, weight: .medium)).foregroundStyle(WatchTheme.muted)
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
        PadelCourt(court: item?.court ?? "", changed: moved)
          .frame(width: roomy ? 80 : 68)
          .scaleEffect(ready ? 1 : 0.88)
          .rotation3DEffect(.degrees(ready ? 0 : -18), axis: (x: 0, y: 1, z: 0))
          .task(id: phase) {
            let animate = !reduceMotion && !dimmed
            if phase != .active { ready = !animate; return }
            withAnimation(animate ? .smooth(duration: 0.48) : nil) { ready = true }
          }
      }
      if roomy, let teams = item?.teams, teams.count == 2 {
        WatchLineup(teams: teams).padding(.bottom, 3)
      }
      if stale {
        Text("Refresh on iPhone").font(.caption2).foregroundStyle(WatchTheme.danger)
      }
    }
    .padding(.horizontal, 5)
    .contentShape(Rectangle()).accessibilityElement(children: .combine)
    .accessibilityHint(item?.title ?? "My schedule")
  }

  private func subtitle(_ item: ScheduleItem) -> String {
    if moved, let old = item.oldCourt {
      let number = old.hasPrefix("Court ") && item.court.hasPrefix("Court ") ? String(item.court.dropFirst(6)) : item.court
      return old + " → " + number
    }
    if item.kind == "event" { return item.title }
    let time = item.allDay ? "Time TBC" : item.datePart("HH:mm")
    return [item.court, time].filter { !$0.isEmpty }.joined(separator: " · ")
  }
}
