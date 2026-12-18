import Foundation

struct DepartureReminder {
  static let buffer: TimeInterval = 15 * 60
  let fireAt: Date
  let minutes: Int

  static func eligible(_ item: ScheduleItem, at now: Date = Date()) -> Bool {
    guard !item.allDay, let start = item.start, start > now, !item.venue.trimmingCharacters(in: .whitespaces).isEmpty else { return false }
    return item.personal || (item.kind == "event" && item.status != "Saved event")
  }

  static func make(start: Date, seconds: TimeInterval) -> DepartureReminder? {
    guard seconds.isFinite, seconds > 0, seconds <= 7 * 86400 else { return nil }
    let minutes = Int(ceil(seconds / 60))
    return DepartureReminder(fireAt: start.addingTimeInterval(-buffer - Double(minutes * 60)), minutes: minutes)
  }
}

struct CourtReminder {
  let item: ScheduleItem
  let fireAt: Date
  static func plan(_ snapshot: ScheduleSnapshot, minutes: Int, at now: Date = Date()) -> [CourtReminder] {
    guard snapshot.signedIn, [5, 15, 30].contains(minutes) else { return [] }
    return Array(snapshot.upcoming(at: now).filter { $0.kind == "match" && !$0.allDay }.compactMap { item in
      guard let start = item.start else { return nil }
      let fire = start.addingTimeInterval(-Double(minutes * 60))
      return fire > now ? CourtReminder(item: item, fireAt: fire) : nil
    }.sorted { $0.fireAt < $1.fireAt }.prefix(32))
  }
}
