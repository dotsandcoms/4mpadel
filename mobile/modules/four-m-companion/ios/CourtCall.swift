import ActivityKit
import Foundation
import UIKit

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

@available(iOS 17.0, *)
enum CourtCall {
  private struct Schedule: Decodable {
    let updatedAt: Double
    let items: [Item]
    struct Item: Decodable {
      let fixture: String?
      let startAt: Double?
      let court: String
      let oldCourt: String?
      let changedAt: Double?
      let venue: String
      let title: String
      let path: String
    }
  }
  private static let last = "4m.lastCourtActivity"
  private static var revision = 0

  // Called by the main-queue schedule publisher. Updating an existing activity
  // can work in the background. Starting one requires an active, opted-in app.
  static func sync(_ json: String?, reset: Bool = false) {
    revision += 1
    let current = revision
    if reset { UserDefaults.standard.removeObject(forKey: last) }
    Task { @MainActor in
      guard current == revision else { return }
      let now = Date().timeIntervalSince1970 * 1000
      let schedule = json.flatMap { try? JSONDecoder().decode(Schedule.self, from: Data($0.utf8)) }
      let next = schedule?.items.filter {
        guard let start = $0.startAt, $0.fixture != nil, !$0.court.isEmpty else { return false }
        return start > now && start <= now + 3600000
      }.min { ($0.startAt ?? .infinity) < ($1.startAt ?? .infinity) }
      let active = Activity<CourtCallAttributes>.activities
      for activity in active where activity.attributes.fixture != next?.fixture {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      guard current == revision, let next, let fixture = next.fixture, let time = next.startAt,
        let updated = schedule?.updatedAt, now - updated < 3600000 else { return }
      let start = Date(timeIntervalSince1970: time / 1000)
      let state = CourtCallAttributes.ContentState(title: next.title, venue: next.venue, court: next.court,
        oldCourt: now - (next.changedAt ?? 0) < 3600000 ? next.oldCourt : nil, start: start)
      let content = ActivityContent(state: state, staleDate: start, relevanceScore: 95)
      if let existing = active.first(where: { $0.attributes.fixture == fixture }) {
        if existing.content.state != state { await existing.update(content) }
        return
      }
      // Respect a swipe to dismiss, even if Home synchronizes a minute later.
      guard UIApplication.shared.applicationState == .active, ActivityAuthorizationInfo().areActivitiesEnabled,
            UserDefaults.standard.string(forKey: last) != fixture else { return }
      let attributes = CourtCallAttributes(fixture: fixture, path: next.path)
      if (try? Activity.request(attributes: attributes, content: content)) != nil {
        UserDefaults.standard.set(fixture, forKey: last)
      }
    }
  }
}
