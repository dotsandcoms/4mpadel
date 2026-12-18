import SwiftUI
import WidgetKit

@main
struct FourMWatchWidgets: WidgetBundle {
  var body: some Widget { NextUpWidget() }
}

struct NextUpWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(
      kind: "FourMWatchNextUp",
      intent: ScheduleConfiguration.self,
      provider: ScheduleTimeline(read: { ScheduleStore.read() })
    ) { ScheduleWidgetView(entry: $0) }
      .configurationDisplayName("Next match or event")
      .description("Your personal matches, entered events and saved events at a glance.")
      .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryInline])
  }
}

private struct ScheduleWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: ScheduleEntry

  var body: some View {
    Group {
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
    }
    .privacySensitive()
    .widgetURL(entry.next?.watchDestination ?? URL(string: "fourmpadel-watch://schedule"))
    .containerBackground(for: .widget) { Color(red: 0.04, green: 0.04, blue: 0.04) }
  }
}
