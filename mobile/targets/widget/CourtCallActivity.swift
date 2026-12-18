import ActivityKit
import SwiftUI
import WidgetKit

// Same Codable contract in the phone module and the widget extension.
@available(iOS 17.0, *)
struct CourtCallAttributes: ActivityAttributes {
  let fixture: String
  let path: String
  struct ContentState: Codable, Hashable {
    let title: String
    let venue: String
    let court: String
    let oldCourt: String?
    let start: Date
  }
}

struct CourtCallActivity: Widget {
  typealias Context = ActivityViewContext<CourtCallAttributes>

  var body: some WidgetConfiguration {
    ActivityConfiguration(for: CourtCallAttributes.self) { context in
      card(context)
        .padding(.horizontal, 20).padding(.vertical, 12)
        .activityBackgroundTint(MatchDayPalette.ink)
        .widgetURL(destination(context))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.bottom) { card(context).padding(.horizontal, 6) }
      } compactLeading: {
        FourMMark(width: 22).foregroundStyle(.white)
      } compactTrailing: {
        countdown(context).font(.caption.bold()).frame(width: 51)
      } minimal: {
        if context.isStale { Image(systemName: "clock") }
        else { FourMMark(width: 21).foregroundStyle(.white) }
      }.widgetURL(destination(context))
    }
  }

  private func destination(_ context: Context) -> URL? {
    URL(string: "fourmpadel://" + context.attributes.path)
  }

  @ViewBuilder private func countdown(_ context: Context) -> some View {
    let now = Date()
    if context.isStale || now >= context.state.start { Text("Due") }
    else { Text(timerInterval: now...context.state.start, countsDown: true, showsHours: false).monospacedDigit() }
  }

  private func card(_ context: Context) -> some View {
    let state = context.state
    return HStack {
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          FourMMark(width: 27)
          Text(context.isStale ? "Check schedule" : state.oldCourt == nil ? "Starts in" : "Court change")
            .font(.caption.bold()).foregroundStyle(state.oldCourt == nil ? MatchDayPalette.panel : MatchDayPalette.live)
        }
        HStack {
          Text(state.court)
          if !context.isStale { countdown(context) }
        }.font(.title2.bold()).lineLimit(1).minimumScaleFactor(0.65)
        if let old = state.oldCourt { Text("Was \(old)").font(.caption) }
        Text(state.venue.isEmpty ? state.title : state.venue).font(.caption).lineLimit(1)
      }.frame(maxWidth: .infinity, alignment: .leading)
      PadelCourt(court: state.court, changed: state.oldCourt != nil).frame(width: 104, height: 80)
    }.foregroundStyle(.white).privacySensitive()
  }
}
