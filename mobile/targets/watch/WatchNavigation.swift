import Foundation

enum WatchDestination: Hashable {
  case event(String)
  case match(String)
  case reminders
  case americano
  case resumeScore
  case schedule
  case matchDay
  case workout
  case profile
  case recap
}

struct WatchScheduleRoute {
  let category: String?
  let destination: WatchDestination?

  init?(url: URL) {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      components.scheme == "fourmpadel-watch", components.host == "schedule",
      components.path.isEmpty || components.path == "/" else { return nil }
    let query = components.queryItems ?? []
    guard query.filter({ $0.name == "kind" }).count <= 1,
      query.filter({ $0.name == "id" }).count <= 1 else { return nil }
    let kind = query.first { $0.name == "kind" }?.value
    let id = query.first { $0.name == "id" }?.value
    guard kind == nil || kind == "match" || kind == "event" else { return nil }
    if let id, kind == nil || id.isEmpty { return nil }
    category = kind
    destination = kind == "event" ? id.map(WatchDestination.event) : kind == "match" ? id.map(WatchDestination.match) : nil
  }

  static func category(preference: String) -> String {
    ["match", "event"].contains(preference) ? preference : "all"
  }

  static var calendar: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Africa/Johannesburg")!
    return calendar
  }

  static func today(in snapshot: ScheduleSnapshot, at date: Date) -> [ScheduleItem] {
    let day = calendar
    return agenda(category: "all", snapshot: snapshot, at: date).filter { item in
      guard let start = item.start, item.kind == "match" || item.status != "Saved event" else { return false }
      if item.personal { return (item.allDay || start > date) && day.isDate(start, inSameDayAs: date) }
      return item.isLive(at: date) || day.isDate(start, inSameDayAs: date)
    }
  }

  static func spotlight(in snapshot: ScheduleSnapshot, at date: Date) -> ScheduleItem? {
    let items = agenda(category: "all", snapshot: snapshot, at: date)
    return items.first { item in
      item.kind == "event" || (item.personal && (item.allDay || item.start.map { $0 > date } ?? true))
    }
  }

  static func agenda(category: String, snapshot: ScheduleSnapshot, at date: Date) -> [ScheduleItem] {
    let items = snapshot.upcoming(at: date).filter {
      ($0.kind == "match" || $0.kind == "event") && (category == "all" || $0.kind == category)
    }
    // A tournament can start at midnight on the calendar. Keep a confirmed
    // near-term court assignment above its enclosing, already-started event.
    let day = calendar
    func priority(_ item: ScheduleItem) -> Int {
      if item.personal && item.moved(at: date) { return -2 }
      if item.kind == "match", !item.allDay, let start = item.start,
         start > date, start.timeIntervalSince(date) <= 21600 || day.isDate(start, inSameDayAs: date) { return -1 }
      if item.kind == "match", !item.allDay, let start = item.start, start <= date { return 3 }
      if item.status != "Saved event", let start = item.start,
         item.isLive(at: date) || day.isDate(start, inSameDayAs: date) { return 0 }
      return item.status == "Saved event" && item.kind == "event" ? 2 : 1
    }
    return items.sorted {
      if priority($0) != priority($1) { return priority($0) < priority($1) }
      return ($0.startAt ?? .infinity) < ($1.startAt ?? .infinity)
    }
  }
}
