import SwiftUI
import WidgetKit
import AppIntents

enum ScheduleCategory: String, AppEnum {
  case all, matches, events
  static var typeDisplayRepresentation: TypeDisplayRepresentation = "Schedule"
  static var caseDisplayRepresentations: [ScheduleCategory: DisplayRepresentation] = [
    .all: "Matches & events", .matches: "Matches", .events: "Events"
  ]
  var kind: String? { self == .all ? nil : self == .matches ? "match" : "event" }
  var heading: String { self == .all ? "Next up" : self == .matches ? "Next match" : "Next event" }
  var emptyTitle: String { self == .all ? "Nothing scheduled" : self == .matches ? "No upcoming matches" : "No upcoming events" }
}

@available(iOS 17.0, watchOS 10.0, *)
struct ScheduleConfiguration: WidgetConfigurationIntent {
  static var title: LocalizedStringResource = "Your 4M schedule"
  static var description = IntentDescription("Choose upcoming matches, events, or both.")
  @Parameter(title: "Show", default: .all) var category: ScheduleCategory
}

enum WidgetSelection {
  static func read(_ category: ScheduleCategory, snapshot: ScheduleSnapshot) -> String? {
    let defaults = UserDefaults(suiteName: ScheduleStore.group)
    let key = "widget-selection-" + category.rawValue
    guard defaults?.double(forKey: key + "-snapshot") == snapshot.updatedAt else { return nil }
    return defaults?.string(forKey: key)
  }
  static func save(_ id: String, category: ScheduleCategory, snapshot: ScheduleSnapshot) {
    let defaults = UserDefaults(suiteName: ScheduleStore.group)
    let key = "widget-selection-" + category.rawValue
    defaults?.set(id, forKey: key); defaults?.set(snapshot.updatedAt, forKey: key + "-snapshot")
  }
}

#if os(iOS)
@available(iOS 17.0, *)
struct NextScheduleItem: AppIntent {
  static var title: LocalizedStringResource = "Show next 4M item"
  static var openAppWhenRun = false
  static var isDiscoverable = false
  @Parameter(title: "Schedule") var categoryValue: String
  @Parameter(title: "Current item") var currentID: String
  init() { categoryValue = "all"; currentID = "" }
  init(category: ScheduleCategory, currentID: String) { categoryValue = category.rawValue; self.currentID = currentID }
  func perform() async throws -> some IntentResult {
    guard let category = ScheduleCategory(rawValue: categoryValue) else { return .result() }
    let snapshot = PhoneWidgetStore.read()
    let items = WidgetSchedule.smartItems(snapshot, kind: category.kind, at: Date())
    guard !items.isEmpty else { return .result() }
    let index = items.firstIndex { $0.id == currentID } ?? -1
    WidgetSelection.save(items[(index + 1) % items.count].id, category: category, snapshot: snapshot)
    WidgetCenter.shared.reloadTimelines(ofKind: "FourMNextUp")
    return .result()
  }
}
#endif

struct ScheduleEntry: TimelineEntry {
  let date: Date
  let snapshot: ScheduleSnapshot
  var category: ScheduleCategory = .all
  var selectedID: String? = nil
  #if os(iOS)
  var photos: [String: CGImage] = [:]
  var items: [ScheduleItem] { WidgetSchedule.smartItems(snapshot, kind: category.kind, at: date) }
  #else
  var items: [ScheduleItem] { WidgetSchedule.items(snapshot, kind: category.kind, at: date) }
  #endif
  var next: ScheduleItem? { WidgetSchedule.selected(items, id: selectedID) }
  var position: Int { items.firstIndex { $0.id == next?.id } ?? 0 }
  var emptyTitle: String { snapshot.signedIn ? category.emptyTitle : snapshot.emptyTitle }
  var emptyMessage: String {
    snapshot.signedIn && category == .matches ? "Your scheduled matches appear after syncing with 4M on iPhone." : snapshot.emptyMessage
  }
}

@available(iOS 17.0, watchOS 10.0, *)
struct ScheduleTimeline: AppIntentTimelineProvider {
  private func read() -> ScheduleSnapshot {
    #if os(iOS)
    PhoneWidgetStore.read()
    #else
    ScheduleStore.read()
    #endif
  }
  func recommendations() -> [AppIntentRecommendation<ScheduleConfiguration>] {
    [ScheduleCategory.all, .matches, .events].map { category in
      let configuration = ScheduleConfiguration(); configuration.category = category
      return AppIntentRecommendation(intent: configuration, description: category == .all ? "Matches & events" : category == .matches ? "Matches" : "Events")
    }
  }
  func placeholder(in context: Context) -> ScheduleEntry { ScheduleEntry(date: .now, snapshot: .empty) }
  func snapshot(for configuration: ScheduleConfiguration, in context: Context) async -> ScheduleEntry {
    let snapshot = read()
    return ScheduleEntry(date: .now, snapshot: snapshot, category: configuration.category, selectedID: WidgetSelection.read(configuration.category, snapshot: snapshot))
  }
  func timeline(for configuration: ScheduleConfiguration, in context: Context) async -> Timeline<ScheduleEntry> {
    let now = Date(), snapshot = read()
    let selected = WidgetSelection.read(configuration.category, snapshot: snapshot)
    let changes = (snapshot.items.flatMap(\.boundaries) + [snapshot.updatedAt + 86400001])
      .map { Date(timeIntervalSince1970: $0 / 1000) }.filter { $0 > now && $0 < now.addingTimeInterval(86400) }
    var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone(identifier: "Africa/Johannesburg")!
    let midnight = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now))!
    let dates = Array(Set([now, midnight] + changes)).sorted()
    var entries = dates.map { ScheduleEntry(date: $0, snapshot: snapshot, category: configuration.category, selectedID: $0 == now ? selected : nil) }
    #if os(iOS)
    if context.family == .systemSmall || context.family == .systemMedium {
      let photos = await PhoneWidgetStore.photos(entries)
      for index in entries.indices { entries[index].photos = photos }
      if snapshot.updatedAt != PhoneWidgetStore.read().updatedAt {
        return Timeline(entries: [ScheduleEntry(date: .now, snapshot: read(), category: configuration.category)], policy: .after(now.addingTimeInterval(300)))
      }
    }
    #endif
    #if os(iOS)
    let busy = entries.first?.next.map { $0.score?.final == false || ($0.personal && ($0.start?.timeIntervalSince(now) ?? .infinity) <= 21600) } ?? false
    return Timeline(entries: entries, policy: .after(now.addingTimeInterval(busy ? 300 : 1800)))
    #else
    return Timeline(entries: entries, policy: .after(now.addingTimeInterval(1800)))
    #endif
  }
}

@available(iOS 17.0, watchOS 10.0, *)
struct ScheduleWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: ScheduleEntry
  var body: some View {
    Group {
      #if os(iOS)
      PhoneSmartCard(entry: entry)
      #else
      if family == .accessoryInline {
        if let next = entry.next { Text("4M · \(next.title) · \(next.when)") }
        else { Text(entry.snapshot.signedIn ? "4M · \(entry.emptyTitle)" : "4M · Open iPhone to sync") }
      } else if family == .accessoryCircular {
        VStack(spacing: 1) {
          Image(systemName: entry.next?.kind == "match" ? "tennisball.fill" : "calendar")
          if let date = entry.next?.start { Text(date, format: .dateTime.day()).font(.title3.bold()) }
          else { Text("4M").font(.caption.bold()) }
        }.widgetAccentable()
      } else if family == .accessoryRectangular {
        VStack(alignment: .leading, spacing: 2) {
          Text(entry.snapshot.isStale(at: entry.date) && entry.snapshot.updatedAt > 0 ? "4M · Check iPhone" : "4M · \(entry.category.heading)").font(.caption2.weight(.semibold)).widgetAccentable()
          Text(entry.next?.title ?? entry.emptyTitle).font(.headline).lineLimit(1)
          Text(entry.next?.when ?? "Open 4M on iPhone").font(.caption).lineLimit(1)
          if let next = entry.next { Text(next.court.isEmpty ? next.status : next.court).font(.caption2).lineLimit(1) }
        }.frame(maxWidth: .infinity, alignment: .leading)
      } else { EmptyView() }
      #endif
    }
    .privacySensitive()
    #if os(watchOS)
    .widgetURL(entry.next?.watchDestination ?? URL(string: "fourmpadel-watch://schedule"))
    #else
    .widgetURL(entry.next?.destination ?? URL(string: "fourmpadel:///calendar"))
    #endif
    .containerBackground(for: .widget) { widgetBackground }
  }
  @ViewBuilder private var widgetBackground: some View {
    #if os(iOS)
    if family == .systemSmall || family == .systemMedium { PhoneSmartCard.background(entry.next) }
    else { Color(red: 0.04, green: 0.04, blue: 0.04) }
    #else
    Color(red: 0.04, green: 0.04, blue: 0.04)
    #endif
  }
}

@available(iOS 17.0, watchOS 10.0, *)
struct NextUpWidget: Widget {
  var kind: String {
    #if os(watchOS)
    "FourMWatchNextUp"
    #else
    "FourMNextUp"
    #endif
  }
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: kind, intent: ScheduleConfiguration.self, provider: ScheduleTimeline()) { ScheduleWidgetView(entry: $0) }
      #if os(iOS)
      .configurationDisplayName("4M Match Day")
      .description("Your court, countdown, live scores and next event. Tap the arrow to browse.")
      .contentMarginsDisabled()
      #else
      .configurationDisplayName("Next match or event")
      .description("Your personal matches, entered events and saved events at a glance.")
      #endif
      #if os(watchOS)
      .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryInline])
      #else
      .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
      #endif
  }
}
