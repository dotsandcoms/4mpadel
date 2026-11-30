import ActivityKit
import ExpoModulesCore
import Foundation
import ImageIO
import UniformTypeIdentifiers

// This Codable contract is shared with ProLiveScoreWidget and the APNs score payload.
@available(iOS 17.0, *)
struct ProMatchScoreAttributes: ActivityAttributes {
  let pin: String
  let match: Int
  let players: [[Player]]?
  let matchInfo: MatchInfo?
  let remote: Remote?

  struct Remote: Codable, Hashable {
    let installation: String
    let stopKey: String
  }

  struct Player: Codable, Hashable {
    let name: String
    let label: String
    let flag: String?
    let photoUrl: URL?
  }

  struct MatchInfo: Codable, Hashable {
    let eventName: String?
    let title: String
    let seeds: [String?]
  }

  struct ContentState: Codable, Hashable {
    let teams: [String]
    let games: [Int]?
    let sets: [[Int]]
    let status: String
    let timestamp: Int
    let freshUntil: Int
    let points: [String]?
    let serving: String?
  }
}

public final class FourMLiveScoresModule: Module {
  private var tokens: Task<Void, Never>?
  private var states: Task<Void, Never>?
  private var startTokens: Task<Void, Never>?
  private var remoteUpdates: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("FourMLiveScores")
    Events("onPinChange")
    OnCreate { self.observeRemoteChanges() }
    OnDestroy {
      self.tokens?.cancel()
      self.states?.cancel()
      self.startTokens?.cancel()
      if let observer = self.remoteUpdates { NotificationCenter.default.removeObserver(observer) }
    }
    AsyncFunction("autoStartToken") { () -> [String: Any]? in
      guard #available(iOS 17.2, *), let token = Activity<ProMatchScoreAttributes>.pushToStartToken else { return nil }
      var inputPushToken = false
      if #available(iOS 18.0, *) { inputPushToken = true }
      return ["token": Self.hex(token), "inputPushToken": inputPushToken]
    }.runOnQueue(.main)
    AsyncFunction("configureAutoStart") { (installation: String, endpoint: String) async in
      guard #available(iOS 17.2, *) else { return }
      await ProLiveScoreActivityMonitor.shared.configure(installation: installation, endpoint: endpoint)
    }
    AsyncFunction("availability") { () -> String in
      if #available(iOS 17.0, *), ActivityAuthorizationInfo().areActivitiesEnabled { return "ready" }
      return "disabled"
    }.runOnQueue(.main)
    AsyncFunction("current") { () -> [String: Any]? in
      guard #available(iOS 17.0, *),
            let activity = MainActor.assumeIsolated({ ProLiveScoreActivityMonitor.shared.current() }) else { return nil }
      self.observe(activity)
      var result: [String: Any] = ["pin": activity.attributes.pin, "match": activity.attributes.match]
      if let remote = activity.attributes.remote {
        result["remote"] = ["installation": remote.installation, "stopKey": remote.stopKey]
      } else if let token = activity.pushToken {
        result["token"] = Self.hex(token)
      }
      return result
    }.runOnQueue(.main)
    AsyncFunction("start") { (pin: String, match: Int, score: String, stopKey: String, endpoint: String) async throws in
      guard #available(iOS 17.0, *), ActivityAuthorizationInfo().areActivitiesEnabled else {
        throw Self.pinError("Live Activities are unavailable.")
      }
      let data = Data(score.utf8)
      let state = try JSONDecoder().decode(ProMatchScoreAttributes.ContentState.self, from: data)
      let portraitRequest = try? JSONDecoder().decode(LiveScorePresentation.self, from: data)
      let players = await portraitRequest?.prepare(for: pin)
      try await self.startPin(pin: pin, match: match, state: state, players: players, matchInfo: portraitRequest?.matchInfo,
                              stopKey: stopKey, endpoint: endpoint)
    }
    AsyncFunction("stop") { (pin: String) async in
      guard #available(iOS 17.0, *) else { return }
      for activity in Activity<ProMatchScoreAttributes>.activities where activity.attributes.pin == pin {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }
  }

  @available(iOS 17.0, *)
  @MainActor
  private func startPin(
    pin: String, match: Int, state: ProMatchScoreAttributes.ContentState,
    players: [[ProMatchScoreAttributes.Player]]?, matchInfo: ProMatchScoreAttributes.MatchInfo?,
    stopKey: String, endpoint: String
  ) async throws {
    let existing = Activity<ProMatchScoreAttributes>.activities
    let current = existing.first {
      $0.attributes.pin == pin && ($0.activityState == .active || $0.activityState == .stale)
    }
    for activity in existing where activity.id != current?.id {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
    if let current {
      observe(current)
      return
    }
    do {
      let activity = try Activity<ProMatchScoreAttributes>.request(
        attributes: .init(pin: pin, match: match, players: players, matchInfo: matchInfo, remote: nil),
        content: .init(state: state, staleDate: Date(timeIntervalSince1970: Double(state.freshUntil))),
        pushType: .token
      )
      ProLiveScoreActivityMonitor.shared.remember(activity, stopKey: stopKey, endpoint: endpoint)
      observe(activity)
    } catch ActivityAuthorizationError.targetMaximumExceeded {
      throw Self.pinError("Close an existing Live Activity on your Lock Screen, then try again.")
    }
  }

  private func observeRemoteChanges() {
    remoteUpdates = NotificationCenter.default.addObserver(
      forName: .proLiveScoreRemoteChange, object: nil, queue: .main
    ) { [weak self] _ in self?.sendEvent("onPinChange", ["refresh": true]) }
    if #available(iOS 17.2, *) {
      startTokens = Task { [weak self] in
        for await _ in Activity<ProMatchScoreAttributes>.pushToStartTokenUpdates {
          self?.sendEvent("onPinChange", ["startTokenChanged": true])
        }
      }
    }
  }

  private static func pinError(_ message: String) -> NSError {
    NSError(domain: "4M Live Scores", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
  }

  @available(iOS 17.0, *)
  private func observe(_ activity: Activity<ProMatchScoreAttributes>) {
    tokens?.cancel()
    states?.cancel()
    if activity.attributes.remote == nil {
      tokens = Task { [weak self] in
        for await token in activity.pushTokenUpdates {
          self?.sendEvent("onPinChange", ["pin": activity.attributes.pin, "token": Self.hex(token)])
        }
      }
    }
    states = Task { [weak self] in
      for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
        self?.sendEvent("onPinChange", ["pin": activity.attributes.pin, "ended": true])
        break
      }
    }
  }

  static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
}

@available(iOS 17.0, *)
struct LiveScorePresentation: Decodable {
  let players: [[ProMatchScoreAttributes.Player]]?
  let matchInfo: ProMatchScoreAttributes.MatchInfo?

  private static let session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForResource = 4
    return URLSession(configuration: configuration)
  }()

  func prepare(for pin: String) async -> [[ProMatchScoreAttributes.Player]]? {
    guard let players, !players.isEmpty else { return nil }
    let roster = players.prefix(2).map { Array($0.prefix(2)) }
    if let directory = Self.directory(for: pin) {
      Self.prune(keeping: directory)
      await withTaskGroup(of: Void.self) { tasks in
        for (team, pair) in roster.enumerated() {
          for (slot, player) in pair.enumerated() {
            guard let url = player.photoUrl, url.scheme == "https" else { continue }
            let destination = directory.appendingPathComponent("\(team)-\(slot).jpg")
            tasks.addTask { await Self.cache(url, at: destination) }
          }
        }
      }
    }
    return roster.map { pair in
      pair.map { .init(name: $0.name, label: $0.label, flag: $0.flag, photoUrl: nil) }
    }
  }

  private static func directory(for pin: String) -> URL? {
    guard UUID(uuidString: pin) != nil,
          let group = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: "group.com.fourmpadel.app.schedule"
          ) else { return nil }
    let directory = group.appendingPathComponent("live-score-portraits", isDirectory: true)
      .appendingPathComponent(pin, isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      var cache = directory
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? cache.setResourceValues(values)
      return directory
    } catch {
      return nil
    }
  }

  private static func prune(keeping directory: URL) {
    let keys: Set<URLResourceKey> = [.contentModificationDateKey]
    let root = directory.deletingLastPathComponent()
    let siblings = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: Array(keys))
    let cutoff = Date().addingTimeInterval(-24 * 60 * 60)
    for old in siblings ?? [] where old != directory {
      if let modified = (try? old.resourceValues(forKeys: keys))?.contentModificationDate, modified < cutoff {
        try? FileManager.default.removeItem(at: old)
      }
    }
  }

  private static func cache(_ url: URL, at destination: URL) async {
    let request = URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 3)
    guard let (file, response) = try? await session.download(for: request),
          let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
          http.url?.scheme == "https",
          let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize,
          size > 0, size <= 8_000_000,
          let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 96
          ] as CFDictionary) else { return }
    let data = NSMutableData()
    guard let encoder = CGImageDestinationCreateWithData(data as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else { return }
    CGImageDestinationAddImage(encoder, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
    if CGImageDestinationFinalize(encoder) {
      try? (data as Data).write(to: destination, options: .atomic)
    }
  }
}
