import SwiftUI
import WidgetKit

struct FourMMark: View {
  var width: CGFloat = 30
  var body: some View {
    // Show just the upright 4M above PADEL on the same 200 × 150 asset as Home.
    Image("FourMLogo").renderingMode(.template).resizable()
      .frame(width: width, height: width * 0.75)
      .frame(width: width, height: width * 0.5, alignment: .top).clipped()
      .accessibilityLabel("4M Padel")
  }
}

struct PhoneSmartCard: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var rendering
  @Environment(\.colorScheme) private var scheme
  let entry: ScheduleEntry
  private var medium: Bool { family == .systemMedium }
  private var full: Bool { rendering == .fullColor }
  private var ink: Color { full && scheme == .light ? MatchDayPalette.ink : .primary }
  private var muted: Color { full && scheme == .light ? MatchDayPalette.muted : .secondary }
  private var accent: Color { full ? (scheme == .dark ? MatchDayPalette.panel : MatchDayPalette.action) : .primary }
  private var alert: Color { scheme == .dark ? MatchDayPalette.live : MatchDayPalette.alert }
  private var date: Date { entry.date }

  @ViewBuilder static func background(_ item: ScheduleItem?) -> some View {
    if item?.score != nil { MatchDayPalette.ink }
    else {
      ZStack {
        Color(uiColor: .systemBackground)
        LinearGradient(colors: [.clear, MatchDayPalette.muted.opacity(0.08)], startPoint: .leading, endPoint: .trailing)
      }
    }
  }

  var body: some View {
    Group {
      if family == .accessoryCircular || family == .accessoryInline || family == .accessoryRectangular {
        accessory
      } else if let item = entry.next {
        if let score = item.score { scoreboard(item, score) }
        else if item.personal { call(item) }
        else { event(item) }
      } else {
        VStack(alignment: .leading, spacing: 5) {
          logo
          Text(entry.emptyTitle).font(.headline).minimumScaleFactor(0.8)
          Text(entry.emptyMessage).font(.caption).foregroundStyle(.secondary).lineLimit(3)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(14)
      }
    }
    .foregroundStyle(ink)
    .animation(.easeInOut(duration: 0.25), value: entry.next?.id)
    .animation(.easeInOut(duration: 0.24), value: entry.next?.court)
  }

  private var logo: some View {
    FourMMark().widgetAccentable()
  }

  @ViewBuilder private var browse: some View {
    if let next = entry.next, entry.items.count > 1 {
      Button(intent: NextScheduleItem(category: entry.category, currentID: next.id)) {
        Image(systemName: "chevron.right.circle.fill").font(.system(size: 17, weight: .semibold))
          .frame(width: 32, height: 28).contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityLabel("Next item, \(entry.position + 1) of \(entry.items.count)")
    }
  }

  private func datePart(_ item: ScheduleItem, _ format: String) -> String {
    guard let date = item.start else { return "Time TBC" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_ZA")
    formatter.timeZone = TimeZone(identifier: "Africa/Johannesburg")
    formatter.dateFormat = format
    return formatter.string(from: date)
  }

  private func label(_ text: String) -> some View {
    Text(text.uppercased()).font(.system(size: 10, weight: .bold)).tracking(0.6).lineLimit(1).minimumScaleFactor(0.75)
  }

  private func call(_ item: ScheduleItem) -> some View {
    let moved = item.moved(at: date)
    let interval = item.start?.timeIntervalSince(date) ?? .infinity
    let stale = entry.snapshot.isStale(at: date)
    let soon = !stale && !item.allDay && interval > 0 && interval <= 21600
    let heading = stale ? (medium ? "Check schedule" : "Check 4M") : moved ? (medium ? "Court change" : "Moved") : soon ? "Starts in" :
      (interval <= 0 ? "Scheduled" : item.start == nil ? "Next match" : datePart(item, "EEE d MMM"))
    let court = item.court.isEmpty ? "Court TBC" : item.court
    let fixture = moved ? "Was \(item.oldCourt ?? "")" : court
    let when = item.start == nil || item.allDay ? "Time TBC" : datePart(item, "HH:mm")
    return VStack(spacing: 0) {
      HStack(spacing: 0) {
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: medium ? 7 : 4) {
            logo
            label(heading).foregroundStyle(moved || stale ? alert : accent)
            if !medium { Spacer(minLength: 0); browse.foregroundStyle(accent) }
          }.frame(height: 24)
          Group {
            if moved { Text(court) }
            else if soon, let start = item.start {
              Text(timerInterval: date...start, countsDown: true, showsHours: true).monospacedDigit()
            } else { Text(when) }
          }
          .font(.system(size: medium ? 40 : 33, weight: .bold)).tracking(-1.6).minimumScaleFactor(0.53)
          .frame(maxWidth: .infinity, alignment: .leading).lineLimit(1).contentTransition(.numericText())
          Text((soon || moved) ? "\(fixture) · \(when)" : fixture)
            .font(.system(size: 14, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.7)
          Text(item.venue.isEmpty ? item.title : item.venue).font(.system(size: 12)).foregroundStyle(muted)
            .lineLimit(1).minimumScaleFactor(0.8)
        }.frame(maxWidth: .infinity, alignment: .leading)
        if medium {
          PadelCourt(court: item.court, changed: moved)
            .frame(maxWidth: .infinity).overlay(alignment: .topTrailing) { browse.foregroundStyle(accent) }
        }
      }.padding(.horizontal, medium ? 15 : 12).padding(.vertical, 5).frame(maxHeight: .infinity)
      Divider()
      if let teams = item.teams, teams.count == 2 {
        HStack(spacing: 3) {
          pair(teams[0], team: 0, item: item)
          label("vs").foregroundStyle(.secondary)
          pair(teams[1], team: 1, item: item)
        }.padding(.horizontal, medium ? 12 : 7).frame(height: 42)
      } else {
        Text(item.subtitle.isEmpty ? item.title : item.subtitle)
          .font(.caption.weight(.medium)).lineLimit(2).minimumScaleFactor(0.75)
          .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 39, alignment: .leading)
      }
    }
  }

  private func pair(_ pair: [WidgetPlayer], team: Int, item: ScheduleItem) -> some View {
    HStack(spacing: medium ? 5 : 2) {
      ForEach(pair.indices.prefix(2), id: \.self) { slot in
        let p = pair[slot]
        HStack(spacing: 5) {
          avatar(p, item: item, team: team, slot: slot, size: medium ? 27 : 22)
            .overlay(alignment: .bottomTrailing) {
              if let flag = p.flag, !flag.isEmpty {
                Text(flag).font(.system(size: 10)).offset(x: 3, y: 2)
              }
            }
          if medium {
            Text(p.me == true ? "You" : String(p.name.split(separator: " ").last ?? ""))
              .font(.system(size: 11, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.76)
          }
        }.frame(maxWidth: .infinity)
          .accessibilityElement(children: .ignore).accessibilityLabel(p.name + " " + (p.flag ?? ""))
      }
    }.frame(maxWidth: .infinity)
  }

  private func avatar(_ player: WidgetPlayer, item: ScheduleItem, team: Int, slot: Int, size: CGFloat) -> some View {
    let image = player.photo.flatMap { entry.photos[$0] } ?? PhoneWidgetStore.portrait(item.pin, team: team, slot: slot)
    return ZStack {
      if let image {
        Image(decorative: image, scale: 1).resizable().scaledToFill()
      } else {
        Circle().fill(Color.secondary.opacity(0.17))
        Text(player.initials).font(.system(size: size * 0.39, weight: .bold)).lineLimit(1)
      }
    }.frame(width: size, height: size).clipShape(Circle()).accessibilityHidden(true)
  }

  private func status(_ item: ScheduleItem, _ score: WidgetScore) -> String {
    score.final ? item.result : score.delayed(date) ? "Delayed" : "Live"
  }

  private func scoreboard(_ item: ScheduleItem, _ score: WidgetScore) -> some View {
    let delayed = score.delayed(date)
    let points = score.final || score.points?.count != 2 ? nil : score.points
    let sets = score.sets.filter { $0.count == 2 }
    let columns = Array(sets.indices.suffix(medium ? 3 : 1))
    let teams = item.teams ?? []
    let ink = rendering == .fullColor ? Color.white : Color.primary
    return VStack(spacing: 0) {
      HStack(spacing: 6) {
        if medium { logo; Text(item.title).font(.system(size: 13, weight: .semibold)).lineLimit(1).layoutPriority(-1) }
        else { logo }
        Spacer(minLength: 0)
        if !delayed && !score.final { Circle().fill(MatchDayPalette.live).frame(width: 6, height: 6) }
        label(status(item, score))
        browse
      }.padding(.leading, 13).padding(.trailing, entry.items.count > 1 ? 4 : 12).frame(height: 33).background(MatchDayPalette.label)
      VStack(spacing: 1) {
        HStack(spacing: 3) {
          Group {
            if delayed { Text("As of \(Date(timeIntervalSince1970: score.observed / 1000).formatted(date: .omitted, time: .shortened))") }
            else { Text(medium ? (item.round ?? (item.personal ? item.court : item.subtitle)) : item.title) }
          }.lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity, alignment: .leading)
          ForEach(columns, id: \.self) { col in Text("S\(col + 1)").frame(width: medium ? 26 : 17) }
          if points != nil { Text("Pts").frame(width: medium ? 38 : 24) }
        }.font(.system(size: 10, weight: .medium)).opacity(0.82)
        ForEach(0..<2, id: \.self) { team in
          if team == 1 { Rectangle().fill(ink.opacity(0.15)).frame(height: 1) }
          let serving = !delayed && !score.final && score.serving == "team_\(team + 1)"
          HStack(spacing: 3) {
            if teams.indices.contains(team) {
              VStack(alignment: .leading, spacing: 2) {
                ForEach(teams[team].indices.prefix(2), id: \.self) { slot in
                  let p = teams[team][slot]
                  HStack(spacing: 4) {
                    avatar(p, item: item, team: team, slot: slot, size: medium ? 19 : 15)
                    Text(medium ? p.name : String(p.name.split(separator: " ").last ?? "")).font(.system(size: medium ? 12 : 10, weight: .semibold))
                      .lineLimit(1).minimumScaleFactor(0.74)
                    if let flag = p.flag { Text(flag).font(.system(size: medium ? 11 : 9)) }
                  }
                }
              }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if serving { Image(systemName: "tennisball.fill").font(.caption2).accessibilityLabel("Serving") }
            if score.winner == team { Image(systemName: "checkmark").font(.caption.bold()).accessibilityLabel("Winner") }
            ForEach(columns, id: \.self) { col in
              Text(String(sets[col][team])).font(.system(size: medium ? 20 : 15, weight: .bold))
                .frame(width: medium ? 26 : 17).contentTransition(.numericText())
            }
            if let points {
              Text(points[team]).font(.system(size: medium ? 18 : 12, weight: .bold))
                .lineLimit(1).minimumScaleFactor(0.75).frame(width: medium ? 38 : 24, height: medium ? 32 : 24)
                .background(delayed ? ink.opacity(0.1) : MatchDayPalette.action, in: RoundedRectangle(cornerRadius: 7))
                .contentTransition(.numericText())
            }
          }.monospacedDigit().frame(maxHeight: .infinity)
        }
      }.padding(.horizontal, medium ? 14 : 8).padding(.top, 4).padding(.bottom, 8)
    }.foregroundStyle(ink).animation(.easeInOut(duration: 0.24), value: score.observed)
  }

  private func event(_ item: ScheduleItem) -> some View {
    let ranking = item.kind == "ranking"
    let stale = entry.snapshot.isStale(at: date)
    return VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        logo.foregroundStyle(ink)
        label(stale ? "Check 4M" : ranking ? "My ranking" : "Next event")
        Spacer(minLength: 0)
        browse
      }.foregroundStyle(accent)
      if ranking {
        HStack {
          if let player = item.teams?.first?.first {
            avatar(player, item: item, team: 0, slot: 0, size: 38)
            if let flag = player.flag { Text(flag) }
          }
          Text("#" + item.subtitle).font(.title.bold()).minimumScaleFactor(0.65)
        }
      }
      Text(item.title).font(.system(size: medium ? 18 : 15, weight: .bold)).lineLimit(2).minimumScaleFactor(0.8)
      if !ranking {
        Text(WidgetSchedule.timing(item, at: date)).font(.caption.bold()).foregroundStyle(accent)
        if medium && !item.venue.isEmpty { Text(item.venue).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
      }
      Spacer(minLength: 0)
      if let countdown = item.countdown(at: date), countdown.end.timeIntervalSince(date) < 86400,
         item.status == "Saved event" || countdown.label == "Starts in" {
        HStack(spacing: 4) {
          Text(countdown.label)
          Text(timerInterval: date...countdown.end, countsDown: true).monospacedDigit()
        }.font(.caption.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.73)
      } else {
        let expired = ranking && (item.changedAt ?? 0) + 86400000 <= date.timeIntervalSince1970 * 1000
        Text(expired ? "Current ranking" : item.status).font(.caption.weight(.medium)).foregroundStyle(item.status == "Payment pending" ? alert : accent)
      }
    }.padding(.horizontal, 14).padding(.vertical, 11)
  }

  @ViewBuilder private var accessory: some View {
    if let item = entry.next {
      let headline = item.score.map { status(item, $0) } ?? (item.kind == "ranking" ? "My ranking" : item.moved(at: date) ? "Court change" : entry.category.heading)
      let detail = item.score?.summary ?? (item.kind == "ranking" ? "#" + item.subtitle : WidgetSchedule.timing(item, at: date))
      if family == .accessoryInline { Text("4M · \(headline) · \(item.court) \(detail)") }
      else if family == .accessoryCircular {
        VStack(spacing: 1) {
          FourMMark(width: 20)
          Text(item.score?.sets.last?.map(String.init).joined(separator: "–") ?? (item.kind == "ranking" ? detail : item.court.isEmpty ? datePart(item,"d") : item.court))
            .font(.caption.bold()).lineLimit(1).minimumScaleFactor(0.5)
        }.widgetAccentable()
      } else {
        VStack(alignment: .leading, spacing: 1) {
          Text("4M · \(headline)").font(.caption2.bold()).widgetAccentable()
          Text(item.title).font(.headline).lineLimit(1)
          Text([item.court, detail].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).lineLimit(1)
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
    } else { Text(family == .accessoryCircular ? "4M" : "4M · " + entry.emptyTitle) }
  }
}
