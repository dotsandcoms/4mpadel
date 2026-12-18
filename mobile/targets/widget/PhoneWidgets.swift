import SwiftUI
import WidgetKit
import AppIntents

@main
struct FourMPhoneWidgets: WidgetBundle {
  var body: some Widget {
    NextUpWidget()
    CourtCallActivity()
    ProLiveScoreWidget()
  }
}

struct NextUpWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(
      kind: "FourMNextUp",
      intent: ScheduleConfiguration.self,
      provider: ScheduleTimeline(read: { PhoneWidgetStore.read() }, loadPhotos: { await PhoneWidgetStore.photos($0) })
    ) { ScheduleWidgetView(entry: $0) }
      .configurationDisplayName("4M Match Day")
      .description("Your court, countdown, live scores and next event. Tap the arrow to browse.")
      .contentMarginsDisabled()
      .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
  }
}

private struct ScheduleWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: ScheduleEntry

  var body: some View {
    PhoneSmartCard(entry: entry)
      .privacySensitive()
      .widgetURL(entry.next?.destination ?? URL(string: "fourmpadel:///calendar"))
      .containerBackground(for: .widget) {
        if family == .systemSmall || family == .systemMedium { PhoneSmartCard.background(entry.next) }
        else { Color(red: 0.04, green: 0.04, blue: 0.04) }
      }
  }
}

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
