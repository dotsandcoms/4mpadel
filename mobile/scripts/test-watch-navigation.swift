import Foundation

@main
enum WatchNavigationTests {
  static func main() {
    let now = Date(timeIntervalSince1970: 1_791_520_000)
    let timestamp = now.timeIntervalSince1970 * 1000
    func item(_ id: String, kind: String, expires: Double? = nil) -> ScheduleItem {
      ScheduleItem(id: id, kind: kind, title: "Padel event", subtitle: "Cape Town", venue: "Club", court: "",
        startAt: timestamp + 3600000, expiresAt: expires ?? timestamp + 86400000, allDay: false,
        status: "Saved event", imageUrl: nil, registrationOpensAt: nil, registrationClosesAt: nil,
        path: kind == "event" ? "/events/test-event" : "/profile")
    }
    func snapshot(_ items: [ScheduleItem], signedIn: Bool = true) -> ScheduleSnapshot {
      ScheduleSnapshot(version: 1, updatedAt: timestamp, signedIn: signedIn, items: items)
    }
    let event = item("event-42", kind: "event")
    let match = item("match-A / B & C? #é", kind: "match")
    assert(WatchScheduleRoute.category(preference: "") == "all")
    assert(WatchScheduleRoute.category(preference: "invalid") == "all")
    assert(WatchScheduleRoute.category(preference: "match") == "match")
    assert(WatchScheduleRoute.category(preference: "event") == "event")
    let expired = item("expired", kind: "event", expires: timestamp - 1)
    let more = (1...8).map { item("bookmarked-\($0)", kind: "event") }
    let mixed = snapshot([expired, event, match] + more)
    assert(WatchScheduleRoute.agenda(category: "all", snapshot: mixed, at: now).map(\.id) == [match.id, event.id] + more.map(\.id))
    assert(WatchScheduleRoute.agenda(category: "event", snapshot: mixed, at: now).count == 9)
    assert(WatchScheduleRoute.agenda(category: "match", snapshot: mixed, at: now).map(\.id) == [match.id])
    assert(WatchScheduleRoute.agenda(category: "all", snapshot: snapshot([event], signedIn: false), at: now).isEmpty)
    let entry = ScheduleItem(id: "entered", kind: "event", title: "Tournament", subtitle: "", venue: "Club", court: "",
      startAt: timestamp - 3600000, expiresAt: timestamp + 86400000, allDay: true, status: "Registered",
      imageUrl: nil, registrationOpensAt: nil, registrationClosesAt: nil, path: "/events/entered")
    let ordered = WatchScheduleRoute.agenda(category: "all", snapshot: snapshot([event, entry, match]), at: now)
    assert(ordered.map(\.id) == [match.id, entry.id, event.id], "Imminent court before active tournament and bookmarks")
    let agenda = snapshot([entry, match, event])
    assert(WatchScheduleRoute.today(in: agenda, at: now).map(\.id) == [match.id, entry.id])
    assert(WatchScheduleRoute.today(in: agenda, at: now.addingTimeInterval(3600)).map(\.id) == [entry.id])
    assert(WatchScheduleRoute.today(in: snapshot([entry], signedIn: false), at: now).isEmpty)
    assert(WatchScheduleRoute.spotlight(in: agenda, at: now)?.id == match.id)
    assert(WatchScheduleRoute.spotlight(in: agenda, at: now.addingTimeInterval(3600))?.id == entry.id)
    assert(WatchScheduleRoute.spotlight(in: snapshot([match]), at: now.addingTimeInterval(3601)) == nil)
    assert(WatchScheduleRoute.spotlight(in: snapshot([entry], signedIn: false), at: now) == nil)
    assert(WatchScheduleRoute.spotlight(in: snapshot([expired]), at: now) == nil)
    var moved = ScheduleItem(id: "moved", kind: "match", title: "Match", subtitle: "", venue: "Club", court: "Court 8",
      startAt: timestamp + 7200000, expiresAt: timestamp + 86400000, allDay: false, status: "Scheduled match",
      imageUrl: nil, registrationOpensAt: nil, registrationClosesAt: nil, path: "/profile")
    moved.oldCourt = "Court 3"
    moved.changedAt = timestamp - 60000
    assert(WatchScheduleRoute.spotlight(in: snapshot([match, moved]), at: now)?.id == moved.id)
    assert(WatchScheduleRoute.spotlight(in: snapshot([match, moved]), at: now.addingTimeInterval(3550))?.id == match.id)

    let eventRoute = WatchScheduleRoute(url: event.watchDestination)!
    assert(eventRoute.category == "event" && eventRoute.destination == .event(event.id))
    let matchRoute = WatchScheduleRoute(url: match.watchDestination)!
    assert(matchRoute.category == "match" && matchRoute.destination == .match(match.id))
    assert(URLComponents(url: match.watchDestination, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "id" }?.value == match.id)
    let encodedEvent = item("event-A & B / é ? #", kind: "event")
    assert(WatchScheduleRoute(url: encodedEvent.watchDestination)?.destination == .event(encodedEvent.id))
    let home = WatchScheduleRoute(url: URL(string: "fourmpadel-watch://schedule")!)!
    assert(home.category == nil && home.destination == nil)
    assert(WatchScheduleRoute(url: URL(string: "fourmpadel-watch://schedule?kind=event")!)?.category == "event")
    for invalid in [
      "fourmpadel:///events/42", "https://schedule?kind=event&id=42", "fourmpadel-watch://other",
      "fourmpadel-watch://schedule/other", "fourmpadel-watch://schedule?kind=unknown&id=42",
      "fourmpadel-watch://schedule?id=42", "fourmpadel-watch://schedule?kind=event&id=",
      "fourmpadel-watch://schedule?kind=event&kind=match", "fourmpadel-watch://schedule?kind=event&id=1&id=2"
    ] { assert(WatchScheduleRoute(url: URL(string: invalid)!) == nil, "Reject invalid schedule route: \(invalid)") }
    assert(event.destination.scheme == "fourmpadel", "iPhone widget links retain the phone's route")
    print("Watch navigation checks passed: automatic and remembered categories, expiry/sign-out, event/match links, encoded IDs, and invalid links.")
  }
}
