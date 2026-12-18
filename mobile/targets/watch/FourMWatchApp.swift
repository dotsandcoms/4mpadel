import SwiftUI
import WatchConnectivity
import WidgetKit
import MapKit

final class WatchSchedule: NSObject, ObservableObject, WCSessionDelegate {
  @Published var snapshot = ScheduleStore.read()
  @Published private var refreshState = WatchRefreshState()
  var message: String { refreshState.message }
  var isRefreshing: Bool { refreshState.isRefreshing }
  override init() {
    super.init()
    if WCSession.isSupported() {
      WCSession.default.delegate = self
      WCSession.default.activate()
    }
  }
  private func receive(_ context: [String: Any], replyingTo requestID: UUID? = nil) {
    DispatchQueue.main.async {
      guard let text = context[ScheduleStore.key] as? String,
        ScheduleStore.decode(text) != nil else {
        if let requestID { self.refreshState.finish(requestID, outcome: .emptyReply) }
        return
      }
      if ScheduleStore.save(text) {
        let next = ScheduleStore.read()
        if self.snapshot.watchScope != next.watchScope { WatchGameCache.clear() }
        self.snapshot = next
        WidgetCenter.shared.reloadTimelines(ofKind: "FourMWatchNextUp")
      }
      // A valid older reply also completes refresh; keep the newer stored snapshot.
      self.refreshState.receivedSnapshot()
    }
  }
  func refresh(force: Bool = false) {
    guard let requestID = refreshState.begin(canReachPhone:
      WCSession.default.activationState == .activated && WCSession.default.isReachable) else { return }
    WCSession.default.sendMessage(["request": "schedule", "force": force], replyHandler: { self.receive($0, replyingTo: requestID) }, errorHandler: { _ in
      DispatchQueue.main.async { self.refreshState.finish(requestID, outcome: .unavailable) }
    })
    DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
      self?.refreshState.finish(requestID, outcome: .unavailable)
    }
  }
  func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    receive(session.receivedApplicationContext)
    DispatchQueue.main.async { self.refresh() }
  }
  func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) { receive(applicationContext) }
}

@main
struct FourMWatchApp: App {
  @StateObject private var schedule = WatchSchedule()
  @StateObject private var reminders = WatchReminders()
  @StateObject private var workout = WatchWorkout()
  @StateObject private var travel = WatchTravel()
  @State private var games: WatchGames?
  @AppStorage("schedule-category") private var preferredCategory = ""
  @State private var linkedCategory: String?
  @State private var navigationPath: [WatchDestination] = []
  @Environment(\.scenePhase) private var scenePhase
  var body: some Scene {
    WindowGroup {
      NavigationStack(path: $navigationPath) {
        WatchHome(snapshot: schedule.snapshot, workoutActive: workout.active, games: games)
        .navigationDestination(for: WatchDestination.self) { destination in
          switch destination {
          case .event(let id): WatchEventCard(schedule: schedule, eventID: id)
          case .match(let id): WatchMatchCard(schedule: schedule, matchID: id)
          case .reminders: WatchReminderSettings(reminders: reminders, snapshot: schedule.snapshot)
          case .schedule: agenda
          case .matchDay: matchDay
          case .profile, .recap: WatchProfilePage(snapshot: schedule.snapshot, recap: destination == .recap)
          case .workout: WatchWorkoutPage(workout: workout)
          case .americano, .resumeScore:
            if let games, games.scope == schedule.snapshot.watchScope, schedule.snapshot.signedIn {
              WatchAmericano(store: games, resume: destination == .resumeScore).id(games.scope)
            } else {
              Text("Sign in to 4M on iPhone and refresh your schedule.").font(.caption).watchPage()
            }
          }
        }
      }.environmentObject(travel).preferredColorScheme(.light)
        .tint(WatchTheme.accent).onChange(of: scenePhase) { _, phase in if phase == .active { schedule.refresh() } }
        .task { reminders.reconcile(schedule.snapshot) }
        .task(id: scenePhase) {
          guard scenePhase == .active else { return }
          while !Task.isCancelled {
            travel.reconcile(schedule.snapshot, active: true)
            do { try await Task.sleep(for: .seconds(300)) } catch { return }
          }
        }
        .onChange(of: schedule.snapshot.updatedAt) { _, _ in
          reminders.reconcile(schedule.snapshot)
          travel.reconcile(schedule.snapshot, active: scenePhase == .active)
        }
        .task(id: scenePhase) {
          guard scenePhase == .active else { return }
          while !Task.isCancelled {
            games?.refreshActiveGame()
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
          }
        }
        .onChange(of: schedule.snapshot.watchScope, initial: true) { old, new in
          games = new.map { WatchGames(scope: $0) }
          guard old != new else { return }
          if old != nil || !schedule.snapshot.signedIn { navigationPath = [] }
        }
        .onChange(of: navigationPath) { _, path in
          if path.isEmpty { linkedCategory = nil }
        }
        .onChange(of: reminders.destination) { _, url in if let url { open(url); reminders.destination = nil } }
        .onOpenURL { url in
          open(url)
        }
    }
  }
  private func open(_ url: URL) {
    guard let route = WatchScheduleRoute(url: url) else { return }
    linkedCategory = route.category
    navigationPath = [.schedule] + (route.destination.map { [$0] } ?? [])
  }

  private var matchDay: some View {
    TimelineView(.periodic(from: .now, by: 60)) { context in
      let today = WatchScheduleRoute.today(in: schedule.snapshot, at: context.date)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 8) {
          if today.isEmpty { Text("No more scheduled play today.").font(.caption) }
          ForEach(today) { item in scheduleLink(item, featured: item.id == today.first?.id) }
          NavigationLink("My schedule", value: WatchDestination.schedule)
        }.padding(.horizontal, 4).padding(.bottom, 16)
      }.watchPage().navigationTitle("Match day").navigationBarTitleDisplayMode(.inline)
    }
  }

  private var agenda: some View {
    TimelineView(.animation(minimumInterval: 60, paused: scenePhase != .active)) { context in
      let category = WatchScheduleRoute.category(preference: linkedCategory ?? preferredCategory)
      let items = WatchScheduleRoute.agenda(category: category, snapshot: schedule.snapshot, at: context.date)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 9) {
          HStack(spacing: 3) {
            categoryButton("All", kind: "all", selected: category)
            categoryButton("Matches", kind: "match", selected: category)
            categoryButton("Events", kind: "event", selected: category)
          }
          if let next = items.first {
            scheduleLink(next, featured: true)
          } else {
            VStack(alignment: .leading, spacing: 4) {
              Text(schedule.snapshot.signedIn ? (category == "match" ? "No upcoming matches" :
                category == "event" ? "No upcoming events" : "Nothing scheduled") : "Your schedule").font(.headline)
              Text(schedule.snapshot.signedIn
                   ? (category == "match" ? "Your matches appear when the draw is published." : "Save or enter an event in 4M on iPhone.")
                   : schedule.snapshot.emptyMessage).font(.caption).foregroundStyle(WatchTheme.muted)
            }.gameCard()
          }
          if items.count > 1 {
            HStack {
              Text("COMING UP").font(.system(size: 10, weight: .bold)).tracking(1.2)
              Spacer()
              Text("\(items.count - 1)").monospacedDigit()
            }.font(.caption2).foregroundStyle(WatchTheme.muted).padding(.top, 4)
            ForEach(items.dropFirst()) { item in
              scheduleLink(item, featured: false)
            }
          }
          if let next = items.first, !next.venue.isEmpty { WatchVenueButton(item: next, concise: true) }
          NavigationLink(value: WatchDestination.reminders) {
            Label("Court reminders", systemImage: "bell").font(.caption.bold())
              .frame(maxWidth: .infinity, minHeight: 44).foregroundStyle(WatchTheme.accent)
              .background(WatchTheme.surface, in: Capsule())
          }.buttonStyle(.plain)
          Divider().overlay(WatchTheme.border)
          VStack(spacing: 10) {
          if schedule.snapshot.updatedAt > 0 {
            VStack(spacing: 2) {
              Text("Synced \(schedule.snapshot.updated.formatted(date: .omitted, time: .shortened))")
              if !Calendar.current.isDate(schedule.snapshot.updated, inSameDayAs: context.date) {
                Text(schedule.snapshot.updated, format: .dateTime.day().month(.abbreviated))
              }
            }.font(.caption2).foregroundStyle(WatchTheme.muted)
            if schedule.snapshot.isStale(at: context.date) { Text("Schedule may have changed. Open 4M on iPhone.").font(.caption2).foregroundStyle(WatchTheme.danger) }
          }
          if !schedule.message.isEmpty { Text(schedule.message).font(.caption2).foregroundStyle(WatchTheme.muted) }
          Button { schedule.refresh(force: true) } label: {
            Label(schedule.isRefreshing ? "Refreshing…" : "Refresh", systemImage: "arrow.clockwise")
              .font(.caption.bold()).lineLimit(1)
              .frame(maxWidth: .infinity, minHeight: 44)
              .background(WatchTheme.surface, in: Capsule())
          }.buttonStyle(.plain).foregroundStyle(WatchTheme.accent).disabled(schedule.isRefreshing)
            .accessibilityLabel("Refresh schedule from iPhone")
          Text("Entries & payments\non iPhone").font(.caption2).foregroundStyle(WatchTheme.muted)
          }.multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.bottom, 24)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 3)
      }.watchPage().id(category).navigationTitle("My schedule").navigationBarTitleDisplayMode(.inline)
    }
  }

  @ViewBuilder private func scheduleLink(_ item: ScheduleItem, featured: Bool) -> some View {
    if item.kind == "event" {
      NavigationLink(value: WatchDestination.event(item.id)) {
        WatchScheduleCard(item: item, featured: featured)
      }.buttonStyle(.plain)
        .accessibilityLabel((["View event: " + item.title, item.when, item.venue, item.court, item.status]
          .filter { !$0.isEmpty }).joined(separator: ", "))
    } else {
      NavigationLink(value: WatchDestination.match(item.id)) { WatchScheduleCard(item: item, featured: featured) }
        .buttonStyle(.plain).accessibilityLabel(["View match", item.title, item.when, item.court, item.venue].filter { !$0.isEmpty }.joined(separator: ", "))
    }
  }

  private func categoryButton(_ title: String, kind: String, selected: String) -> some View {
    Button { preferredCategory = kind; linkedCategory = nil } label: {
      Text(title).font(.system(size: 12, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.78)
        .frame(maxWidth: kind == "all" ? 34 : .infinity, minHeight: 36)
        .foregroundStyle(selected == kind ? Color.white : WatchTheme.ink)
        .background(selected == kind ? WatchTheme.accent : WatchTheme.surface, in: Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected == kind ? .isSelected : [])
  }
}

private struct WatchMatchCard: View {
  @ObservedObject var schedule: WatchSchedule
  let matchID: String
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 6) {
        if schedule.snapshot.signedIn, let item = schedule.snapshot.items.first(where: { $0.id == matchID && $0.kind == "match" }) {
          VStack(alignment: .leading, spacing: 2) {
            Text(item.title).font(.system(size: 15, weight: .bold)).lineLimit(2).minimumScaleFactor(0.85)
            TimelineView(.periodic(from: .now, by: 60)) { context in
              let moved = item.moved(at: context.date)
              let court = moved ? [item.oldCourt, item.court].compactMap { $0 }.joined(separator: " → ") : item.court
              Text([court, item.allDay ? "Time TBC" : item.datePart("HH:mm")].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.system(size: 12, weight: .semibold)).foregroundStyle(moved ? WatchTheme.danger : WatchTheme.accent)
            }
          }
          if let teams = item.teams, teams.count == 2 {
            WatchLineup(teams: teams, expanded: true)
          } else if !item.subtitle.isEmpty {
            Text(item.subtitle).font(.caption).fixedSize(horizontal: false, vertical: true)
          }
          Text(item.when).font(.caption).foregroundStyle(WatchTheme.accent).padding(.top, 3)
          TimelineView(.periodic(from: .now, by: 60)) { context in
            if !item.allDay, let start = item.start, start > context.date, start.timeIntervalSince(context.date) <= 21600 {
              Text(timerInterval: context.date...start, countsDown: true)
                .font(.title3.bold()).monospacedDigit().accessibilityLabel("Time until match")
            }
          }
          if !item.venue.isEmpty { WatchVenueButton(item: item) }
          WatchTravelButton(item: item)
          WatchStatus(item: item)
          Text("Schedule synced " + schedule.snapshot.updated.formatted(date: .abbreviated, time: .shortened)).font(.caption2).foregroundStyle(WatchTheme.muted)
        } else {
          Text("Match unavailable").font(.headline)
          Text("Open 4M on iPhone to refresh your schedule.").font(.caption).foregroundStyle(WatchTheme.muted)
        }
      }.padding(.horizontal, 4).padding(.bottom, 20)
    }.watchPage().navigationTitle("Match")
  }
}

private struct WatchEventCard: View {
  @ObservedObject var schedule: WatchSchedule
  let eventID: String

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        if schedule.snapshot.signedIn,
           let event = schedule.snapshot.items.first(where: { $0.id == eventID && $0.kind == "event" }) {
          Text(event.title).font(.system(.headline, design: .rounded, weight: .bold))
            .fixedSize(horizontal: false, vertical: true)
          HStack(spacing: 10) {
            WatchDateTile(item: event)
            VStack(alignment: .leading, spacing: 4) {
              Text(event.datePart("EEEE")).font(.caption.bold())
              WatchEventTiming(item: event)
            }
          }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(WatchTheme.surface, in: RoundedRectangle(cornerRadius: 14))
          WatchStatus(item: event)
          WatchLiveBadge(item: event)
          VStack(alignment: .leading, spacing: 4) {
            Text("VENUE").font(.system(size: 9, weight: .bold)).tracking(1.3).foregroundStyle(WatchTheme.muted)
            if !event.venue.isEmpty { WatchVenueButton(item: event) }
            else { Text("To be confirmed").font(.caption) }
            if !event.subtitle.isEmpty { Text(event.subtitle).font(.caption2).foregroundStyle(WatchTheme.muted) }
          }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(WatchTheme.surface, in: RoundedRectangle(cornerRadius: 14))
          WatchTravelButton(item: event)
          WatchHero(item: event)
          Text("Manage your entry and payments in 4M on iPhone.")
            .font(.caption2).foregroundStyle(WatchTheme.muted)
          Text("Synced \(schedule.snapshot.updated.formatted(date: .abbreviated, time: .shortened))")
            .font(.caption2).foregroundStyle(WatchTheme.muted)
        } else {
          Text("Event unavailable").font(.headline)
          Text("Open 4M on iPhone to refresh your schedule.").font(.caption).foregroundStyle(WatchTheme.muted)
        }
      }.padding(.horizontal, 4).padding(.bottom, 24)
    }.watchPage().navigationTitle("Event").navigationBarTitleDisplayMode(.inline)
  }
}

private struct WatchVenueButton: View {
  let item: ScheduleItem
  var concise = false
  @State private var searching = false
  @State private var failure: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      Button {
        Task { await openVenue() }
      } label: {
        HStack(spacing: 6) {
          if searching { ProgressView().controlSize(.mini) }
          else { Image(systemName: "mappin.and.ellipse") }
          Text(searching ? "Finding venue…" : concise ? "Open venue in Maps" : item.venue)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 0)
          Image(systemName: "arrow.up.right").font(.caption2)
        }.font(.caption).foregroundStyle(WatchTheme.accent)
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .contentShape(Rectangle())
      }.buttonStyle(.plain).disabled(searching)
        .accessibilityLabel("Open \(item.venue) in Maps")
      if let failure { Text(failure).font(.caption2).foregroundStyle(WatchTheme.danger) }
    }
  }

  @MainActor private func openVenue() async {
    guard !searching else { return }
    searching = true
    failure = nil
    defer { searching = false }
    let request = MKLocalSearch.Request()
    request.naturalLanguageQuery = [item.venue, item.kind == "event" ? item.subtitle : ""]
      .filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.joined(separator: ", ")
    do {
      let response = try await MKLocalSearch(request: request).start()
      guard !response.mapItems.isEmpty else {
        failure = "Venue not found in Maps. Check the location in 4M on iPhone."
        return
      }
      // Pass native places to Maps. watchOS cannot open the HTTPS search page.
      if !MKMapItem.openMaps(with: Array(response.mapItems.prefix(5)), launchOptions: nil) {
        failure = "Maps couldn’t open. Please try again."
      }
    } catch {
      failure = "Couldn’t find the venue. Check your connection and tap to retry."
    }
  }
}

extension ScheduleItem {
  var statusColor: Color {
    status == "Payment pending" ? WatchTheme.danger
      : status == "Saved event" ? WatchTheme.muted : WatchTheme.accent
  }
  var statusIcon: String {
    status == "Payment pending" ? "exclamationmark.circle.fill"
      : status == "Saved event" ? "bookmark.fill" : "checkmark.circle.fill"
  }
  func datePart(_ pattern: String) -> String {
    guard let start else { return "TBC" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_ZA")
    formatter.timeZone = TimeZone(identifier: "Africa/Johannesburg")
    formatter.dateFormat = pattern
    return formatter.string(from: start)
  }
}

private struct WatchDateTile: View {
  let item: ScheduleItem
  var body: some View {
    VStack(spacing: 0) {
      Text(item.datePart("dd")).font(.system(size: 26, weight: .bold, design: .rounded)).monospacedDigit()
      Text(item.datePart("MMM").uppercased()).font(.system(size: 9, weight: .heavy)).tracking(1)
    }.foregroundStyle(WatchTheme.accent).frame(width: 44, height: 52)
      .background(WatchTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
      .accessibilityLabel(item.when)
  }
}

private struct WatchStatus: View {
  let item: ScheduleItem
  var body: some View {
    Label(item.status, systemImage: item.statusIcon)
      .font(.system(size: 11, weight: .semibold))
      .foregroundStyle(item.statusColor).padding(.horizontal, 8).padding(.vertical, 6)
      .background(item.statusColor.opacity(0.12), in: Capsule())
      .fixedSize(horizontal: false, vertical: true)
  }
}

private struct WatchHero: View {
  let item: ScheduleItem
  var compact = false
  @State private var artwork: CGImage?
  @Environment(\.scenePhase) private var scenePhase
  var body: some View {
    Group {
      if let artwork {
            // Event posters contain text and sponsor marks: preserve the full graphic.
            Image(decorative: artwork, scale: 1).resizable().scaledToFit()
              .frame(maxWidth: .infinity).frame(height: compact ? 100 : 145)
              .background(WatchTheme.surface)
      } else { fallback }
    }.clipShape(RoundedRectangle(cornerRadius: 16))
      .accessibilityLabel("Event graphic for \(item.title)")
      .task(id: scenePhase == .active ? item.imageUrl : nil) {
        guard scenePhase == .active else { return }
        artwork = nil
        let image = await ScheduleArtwork.load(item.imageUrl, maxPixels: 600)
        if !Task.isCancelled { artwork = image }
      }
  }
  private var fallback: some View {
    ZStack(alignment: .bottomLeading) {
      GeometryReader { geometry in
        Image("PadelHero").resizable().scaledToFill()
          .frame(width: geometry.size.width, height: geometry.size.height).clipped()
      }
      LinearGradient(colors: [.clear, .black.opacity(0.8)], startPoint: .top, endPoint: .bottom)
      HStack(alignment: .bottom) {
        Spacer()
        WatchMark(width: 40).foregroundStyle(.white)
      }.padding(10)
    }.frame(height: compact ? 80 : 100)
  }
}

private struct WatchScheduleCard: View {
  let item: ScheduleItem
  let featured: Bool

  private var timing: String {
    guard item.start != nil else { return "Date and time TBC" }
    return item.allDay ? item.datePart("EEE d MMM") + " · Time TBC" : item.datePart("EEE d MMM · HH:mm")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 4) {
        Image(systemName: item.kind == "match" ? "sportscourt" : item.statusIcon)
        Text(item.kind == "match" ? (item.round ?? "Your match") : item.status)
          .lineLimit(1).minimumScaleFactor(0.8)
        Spacer(minLength: 0)
        Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold))
      }.font(.system(size: 11, weight: .semibold))
        .foregroundStyle(featured ? WatchTheme.page : item.statusColor)
      Text(item.title).font(.system(size: featured ? 16 : 14, weight: .bold, design: .rounded))
        .lineLimit(2).minimumScaleFactor(0.82)
      if let teams = item.teams, teams.count == 2 {
        WatchLineup(teams: teams).padding(.vertical, 3)
      }
      Text(timing).font(.system(size: 12, weight: .semibold)).monospacedDigit()
        .foregroundStyle(featured ? WatchTheme.page : WatchTheme.accent)
      if item.moved(at: Date()), let old = item.oldCourt {
        Text(old + " → " + item.court).font(.caption.bold())
          .foregroundStyle(featured ? MatchDayPalette.live : WatchTheme.danger)
      }
      if !item.court.isEmpty || !item.venue.isEmpty {
        Text([item.court, item.venue].filter { !$0.isEmpty }.joined(separator: " · "))
          .font(.system(size: 12, weight: .medium)).lineLimit(2)
          .foregroundStyle(featured ? WatchTheme.border : WatchTheme.muted)
      }
    }
    .padding(.horizontal, 10).padding(.vertical, 9).frame(maxWidth: .infinity, alignment: .leading)
    .foregroundStyle(featured ? Color.white : WatchTheme.ink)
    .background(featured ? WatchTheme.ink : WatchTheme.card, in: RoundedRectangle(cornerRadius: 16))
    .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(WatchTheme.border, lineWidth: featured ? 0 : 0.5))
  }
}

private struct WatchLiveBadge: View {
  let item: ScheduleItem
  @Environment(\.scenePhase) private var scenePhase
  var body: some View {
    TimelineView(.animation(minimumInterval: 60, paused: scenePhase != .active)) { context in
      if item.isLive(at: context.date) {
        HStack(spacing: 5) {
          Circle().fill(WatchTheme.accent).frame(width: 5, height: 5)
          Text("LIVE").font(.system(size: 10, weight: .heavy)).tracking(1)
        }.foregroundStyle(WatchTheme.accent).padding(.horizontal, 8).padding(.vertical, 5)
          .background(WatchTheme.accent.opacity(0.1), in: Capsule())
          .accessibilityLabel("Tournament underway, based on event dates")
      }
    }
  }
}

private struct WatchEventTiming: View {
  let item: ScheduleItem
  @Environment(\.scenePhase) private var scenePhase
  var body: some View {
    TimelineView(.animation(minimumInterval: 60, paused: scenePhase != .active)) { context in
      if item.isLive(at: context.date) {
        Text("Tournament underway").font(.caption2).foregroundStyle(WatchTheme.accent)
      } else if let countdown = item.countdown(at: context.date) {
        let seconds = max(0, Int(countdown.end.timeIntervalSince(context.date)))
        let days = seconds / 86400
        let hours = (seconds % 86400) / 3600
        let minutes = (seconds % 3600) / 60
        VStack(alignment: .leading, spacing: 7) {
          Text(countdown.label == "Entries close" ? "Registration closes in" : countdown.label == "Entries open" ? "Registration opens in" : "Starts in")
            .font(.caption2).foregroundStyle(WatchTheme.muted)
          if seconds < 60 {
            Text("Less than a minute").font(.caption.bold()).foregroundStyle(WatchTheme.accent)
          } else {
            HStack(spacing: 6) {
              if days > 0 { unit(days, label: days == 1 ? "day" : "days") }
              unit(hours, label: "hrs")
              unit(minutes, label: "min")
            }.accessibilityElement(children: .ignore)
              .accessibilityLabel("\(days) days, \(hours) hours, \(minutes) minutes remaining")
          }
        }
      } else {
        Label(item.allDay ? "Time TBC" : item.datePart("HH:mm") + " SAST", systemImage: "clock")
          .font(.caption2).foregroundStyle(WatchTheme.muted)
      }
    }
  }

  private func unit(_ value: Int, label: String) -> some View {
    VStack(spacing: 2) {
      Text(String(value)).font(.system(size: 20, weight: .bold, design: .rounded)).monospacedDigit().foregroundStyle(WatchTheme.accent)
      Text(label).font(.system(size: 9, weight: .medium)).foregroundStyle(WatchTheme.muted)
    }.frame(maxWidth: .infinity).padding(.vertical, 7)
      .background(WatchTheme.accent.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
  }
}
