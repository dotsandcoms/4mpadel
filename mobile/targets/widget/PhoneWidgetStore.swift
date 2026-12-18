import ActivityKit
import Foundation
import UIKit

/// The Watch keeps reading schedule-v1. Only iPhone merges active, account-authorized score pins.
enum PhoneWidgetStore {
  private struct Pin: Decodable {
    let pin: String
    let match: Int
    let players: [[ProMatchScoreAttributes.Player]]?
    let matchInfo: ProMatchScoreAttributes.MatchInfo?
    let state: ProMatchScoreAttributes.ContentState

    var item: ScheduleItem? {
      guard match > 0, UUID(uuidString: pin) != nil, state.teams.count == 2,
            ["live", "final"].contains(state.status) else { return nil }
      let final = state.status == "final"
      let scores = state.sets + (final ? [] : state.games.map { [$0] } ?? [])
      let teams = (0..<2).map { team -> [WidgetPlayer] in
        guard let players, players.count == 2, !players[team].isEmpty else {
          return [WidgetPlayer(name: state.teams[team])]
        }
        return players[team].prefix(2).map { WidgetPlayer(name: $0.label.isEmpty ? $0.name : $0.label, flag: $0.flag) }
      }
      let score = WidgetScore(sets: scores.filter { $0.count == 2 }, status: state.status,
        observed: Double(state.timestamp) * 1000, freshUntil: Double(state.freshUntil) * 1000,
        points: state.points, serving: state.serving)
      return ScheduleItem(id: "pro-\(match)", kind: "match", title: matchInfo?.eventName ?? "4M Padel",
        subtitle: matchInfo?.title ?? "Pro match", venue: "", court: "", startAt: nil,
        expiresAt: score.observed + (final ? 3600000 : 1800000), allDay: false, status: final ? "Final" : "Live",
        imageUrl: nil, registrationOpensAt: nil, registrationClosesAt: nil, path: "/pro/match/\(match)",
        teams: teams, score: score, pin: pin)
    }
  }

  static func read() -> ScheduleSnapshot {
    guard let defaults = UserDefaults(suiteName: ScheduleStore.group),
          defaults.string(forKey: "schedule-account") != nil else { return .empty }
    let base = defaults.string(forKey: "smart-schedule-v1").flatMap(ScheduleStore.decode) ?? ScheduleStore.read()
    guard base.signedIn else { return .empty }
    let allowed = Set(defaults.stringArray(forKey: "widget-pins") ?? [])
    guard !allowed.isEmpty else { return base }
    let saved = defaults.dictionary(forKey: "widget-scores") as? [String: Data] ?? [:]
    var pins = saved.compactMap { key, data -> Pin? in
      guard allowed.contains(key), let value = try? JSONDecoder().decode(Pin.self, from: data), value.pin == key else { return nil }
      return value
    }
    // Reconcile the latest push state on a budgeted timeline reload, even after suspension.
    for activity in Activity<ProMatchScoreAttributes>.activities where allowed.contains(activity.attributes.pin) {
      let a = activity.attributes
      if activity.activityState == .dismissed { pins.removeAll { $0.pin == a.pin }; continue }
      pins.append(Pin(pin: a.pin, match: a.match, players: a.players, matchInfo: a.matchInfo, state: activity.content.state))
    }
    var items = base.items
    for item in pins.compactMap(\.item) where (item.expiresAt ?? 0) > Date().timeIntervalSince1970 * 1000 {
      if let index = items.firstIndex(where: { $0.id == item.id }) {
        if let old = items[index].score, let new = item.score,
           (old.final && !new.final || old.observed > new.observed && (old.final || items[index].pin != nil || new.delayed(.now))) { continue }
        items[index] = item
      } else { items.append(item) }
    }
    return ScheduleSnapshot(version: 1, updatedAt: base.updatedAt, signedIn: true, items: items)
  }

  static func photos(_ entries: [ScheduleEntry]) async -> [String: CGImage] {
    let urls = entries.compactMap(\.next).flatMap { ($0.teams ?? []).flatMap { $0.compactMap(\.photo) } }
    var visited = Set<String>()
    return await withTaskGroup(of: (String, CGImage?).self) { group in
      for url in urls where visited.count < 8 && visited.insert(url).inserted {
        group.addTask { (url, await ScheduleArtwork.load(url, maxPixels: 96)) }
      }
      var images: [String: CGImage] = [:]
      for await (url, image) in group { images[url] = image }
      return images
    }
  }

  static func portrait(_ pin: String?, team: Int, slot: Int) -> CGImage? {
    guard let pin, UUID(uuidString: pin) != nil,
          let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: ScheduleStore.group) else { return nil }
    return UIImage(contentsOfFile: root.appendingPathComponent("live-score-portraits/\(pin)/\(team)-\(slot).jpg").path)?.cgImage
  }
}
