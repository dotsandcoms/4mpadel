import Foundation

@main enum WidgetScheduleTests {
  static func main() {
    let now = ISO8601DateFormatter().date(from: "2026-11-12T12:00:00Z")!
    let timestamp = now.timeIntervalSince1970 * 1000
    func item(_ id: String, kind: String = "event", status: String = "Saved event", offset: Double = 86400000, allDay: Bool = true) -> ScheduleItem {
      ScheduleItem(id: id, kind: kind, title: "The Durban Open–CHANGAN SA GRAND TOUR", subtitle: "Durban", venue: "Sibaya Casino", court: kind == "match" ? "Court 2" : "",
        startAt: timestamp + offset, expiresAt: timestamp + offset + 86400000, allDay: allDay, status: status,
        imageUrl: nil, registrationOpensAt: nil, registrationClosesAt: timestamp - 1000, path: "/events/durban")
    }
    let saved = item("saved"), entered = item("entered", status: "Registered", offset: 5 * 86400000)
    let match = item("match", kind: "match", status: "Scheduled match", offset: 3 * 86400000, allDay: false)
    let snapshot = ScheduleSnapshot(version: 1, updatedAt: timestamp, signedIn: true, items: [saved, entered, match])
    let items = WidgetSchedule.items(snapshot, kind: nil, at: now)
    assert(items.map(\.id) == ["match", "entered", "saved"], "Own matches and entries lead, with saved events still available")
    assert(WidgetSchedule.items(snapshot, kind: "event", at: now).map(\.id) == ["entered", "saved"])
    assert(WidgetSchedule.items(snapshot, kind: "match", at: now).map(\.id) == ["match"])
    assert(WidgetSchedule.selected(items, id: "saved")?.id == "saved")
    assert(WidgetSchedule.selected(items, id: "removed")?.id == "match")
    assert(WidgetSchedule.items(.empty, kind: nil, at: now).isEmpty)
    assert(WidgetSchedule.timing(saved, at: now) == "Tomorrow · Time TBC", "Registration closed must not replace useful start timing")
    assert(WidgetSchedule.timing(match, at: now) == "In 3 days · 14:00 SAST")
    let lateUTC = ISO8601DateFormatter().date(from: "2026-11-12T23:00:00Z")!
    assert(WidgetSchedule.timing(saved, at: lateUTC) == "Today · Time TBC", "Relative dates follow SAST, independently of the simulator timezone")
    let timed = item("timed", kind: "match", status: "Scheduled match", offset: 3600000, allDay: false)
    let unknown = item("tbc", kind: "match", offset: 3600000, allDay: true)
    let soon = item("soon", kind: "match", offset: 60000, allDay: false)
    assert(DepartureReminder.eligible(timed, at: now) && !DepartureReminder.eligible(unknown, at: now))
    assert(!DepartureReminder.eligible(saved, at: now) && !DepartureReminder.eligible(timed, at: now.addingTimeInterval(3601)))
    let drive = DepartureReminder.make(start: timed.start!, seconds: 601)!
    assert(drive.minutes == 11 && drive.fireAt == now.addingTimeInterval(34 * 60))
    assert(DepartureReminder.make(start: now, seconds: .infinity) == nil)
    assert(DepartureReminder.make(start: now, seconds: 0) == nil)
    let career = WatchProfile.Career(wins: 53, losses: 48, form: "WWWWW", at: timestamp)
    assert(career.played == 101 && career.winRate == 53.0 / 101)
    assert(career.milestones == ["50 wins", "100 matches", "Five straight wins"])
    assert(WatchProfile.Career(wins: 0, losses: 0, form: "", at: timestamp).winRate == nil)
    let profile = WatchProfile(name: "Player", movement: "Up 3", movedAt: timestamp, results: [], awards: [])
    assert(profile.change(at: now) == "Up 3" && profile.change(at: now.addingTimeInterval(86400)) == nil)
    let reminders = ScheduleSnapshot(version: 1, updatedAt: timestamp, signedIn: true, items: [timed, unknown, soon, saved])
    let plan = CourtReminder.plan(reminders, minutes: 15, at: now)
    assert(plan.count == 1 && plan[0].item.id == "timed")
    assert(plan[0].fireAt == now.addingTimeInterval(2700))
    assert(CourtReminder.plan(reminders, minutes: 0, at: now).isEmpty)
    assert(CourtReminder.plan(.empty, minutes: 15, at: now).isEmpty)
    assert(WidgetSchedule.items(snapshot, kind: nil, at: now.addingTimeInterval(7 * 86400)).isEmpty)
    var pro = item("pro-42", kind: "match", offset: 0)
    pro.score = WidgetScore(sets: [[6, 4], [2, 3]], status: "live", observed: timestamp, freshUntil: timestamp + 180000)
    var changed = match
    changed.oldCourt = "Court 1"
    changed.changedAt = timestamp
    func smart(_ items: [ScheduleItem], after seconds: Double = 0, kind: String? = nil) -> [String] {
      let data = ScheduleSnapshot(version: 1, updatedAt: timestamp, signedIn: true, items: items)
      return WidgetSchedule.smartItems(data, kind: kind, at: now.addingTimeInterval(seconds)).map(\.id)
    }
    assert(smart([saved, pro, timed, changed]) == ["match", "timed", "pro-42", "saved"])
    assert(smart([pro, match]).first == "pro-42")
    assert(smart([pro, match], after: 180).first == "match", "A delayed score yields to a personal fixture")
    assert(smart([saved, match, pro], kind: "event") == ["saved"])
    assert(smart([timed, changed], after: 3600).first == "match")
    assert(!changed.moved(at: now.addingTimeInterval(3600)) && changed.boundaries.contains(timestamp + 3600000))
    assert(pro.score!.delayed(now.addingTimeInterval(180)) && pro.boundaries.contains(timestamp + 180000))
    assert(pro.score!.summary == "6–4  2–3" && timed.boundaries.contains(timestamp - 5 * 3600000))
    var result = timed
    result.teams = [[WidgetPlayer(name: "First")], [WidgetPlayer(name: "You", me: true)]]
    result.score = WidgetScore(sets: [[1, 6]], status: "final", observed: timestamp, freshUntil: timestamp, winner: 1)
    assert(result.result == "You won" && !result.score!.delayed(now.addingTimeInterval(300)))
    assert(smart([result], after: 90000).isEmpty)
    let out = ScheduleSnapshot(version: 1, updatedAt: timestamp, signedIn: false, items: [pro, result])
    assert(WidgetSchedule.smartItems(out, kind: nil, at: now).isEmpty)
    print("Widget and reminder checks passed: entry priority, category filtering, browsing fallback, expiry, SAST relative dates, Time TBC, confirmed-only reminders and sign-out.")
  }
}
