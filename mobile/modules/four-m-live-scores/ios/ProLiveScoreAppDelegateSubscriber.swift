import ActivityKit
import ExpoModulesCore
import Foundation
import UIKit
import WidgetKit

extension Notification.Name {
  static let proLiveScoreRemoteChange = Self("4MProLiveScoreRemoteChange")
}

public final class ProLiveScoreAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    if #available(iOS 17.0, *) { ProLiveScoreActivityMonitor.shared.start() }
    return true
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    if #available(iOS 17.0, *) { ProLiveScoreActivityMonitor.shared.refresh() }
  }
}

@available(iOS 17.0, *)
@MainActor
final class ProLiveScoreActivityMonitor {
  static let shared = ProLiveScoreActivityMonitor()
  typealias Pin = Activity<ProMatchScoreAttributes>

  private struct Device: Codable {
    let installation: String
    let endpoint: URL
  }

  private struct Capability: Codable {
    let pin: String
    let stopKey: String
    let endpoint: URL
  }

  private let defaults = UserDefaults.standard
  private let deviceKey = "4m.liveScores.nativeDevice"
  private let manualKey = "4m.liveScores.nativeManual"
  private let pendingKey = "4m.liveScores.nativeRevocations"
  private var activities: Task<Void, Never>?
  private var observations: [String: Task<Void, Never>] = [:]
  private var scoreObservers: [String: Task<Void, Never>] = [:]
  private let widget = UserDefaults(suiteName: "group.com.fourmpadel.app.schedule")

  // Only a pin reconciled to the signed-in account may populate its Home Screen.
  // Never serialize remote credentials, push tokens or revocation keys here.
  func setWidgetPins(_ owners: [String: String]) {
    guard let widget, let account = widget.string(forKey: "schedule-account") else { return }
    let allowed = owners.filter { $0.value == account }.keys.sorted()
    guard allowed != widget.stringArray(forKey: "widget-pins") else { return }
    widget.set(allowed, forKey: "widget-pins")
    let current = widget.dictionary(forKey: "widget-scores") ?? [:]
    widget.set(current.filter { allowed.contains($0.key) }, forKey: "widget-scores")
    for activity in activePins() { mirror(activity) }
    WidgetCenter.shared.reloadTimelines(ofKind: "FourMNextUp")
  }

  private struct ScoreSnapshot: Encodable {
    let pin: String
    let match: Int
    let players: [[ProMatchScoreAttributes.Player]]?
    let matchInfo: ProMatchScoreAttributes.MatchInfo?
    let state: ProMatchScoreAttributes.ContentState
  }

  private func mirror(_ activity: Pin) {
    let attrs = activity.attributes
    guard let widget, widget.stringArray(forKey: "widget-pins")?.contains(attrs.pin) == true else { return }
    let roster = attrs.players?.map { pair in pair.map {
      ProMatchScoreAttributes.Player(name: $0.name, label: $0.label, flag: $0.flag, photoUrl: nil)
    } }
    let score = ScoreSnapshot(pin: attrs.pin, match: attrs.match, players: roster, matchInfo: attrs.matchInfo, state: activity.content.state)
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    guard let data = try? encoder.encode(score) else { return }
    var scores = widget.dictionary(forKey: "widget-scores") ?? [:]
    guard scores[attrs.pin] as? Data != data else { return }
    scores[attrs.pin] = data
    widget.set(scores, forKey: "widget-scores")
    WidgetCenter.shared.reloadTimelines(ofKind: "FourMNextUp")
  }
  private var tokenUpdates: [String: Task<Void, Never>] = [:]
  private var pendingTokens: Set<String> = []
  private var registeredTokens: [String: Data] = [:]
  private var flushing = false

  func start() {
    guard activities == nil else { return }
    activities = Task {
      for await activity in Pin.activityUpdates { observe(activity) }
    }
    refresh()
  }

  func refresh() {
    for activity in Pin.activities where isActive(activity) {
      mirror(activity)
      observe(activity)
      if let token = activity.pushToken { register(activity, token: token) }
    }
    Task { await flush() }
  }

  func activePins() -> [Pin] {
    Pin.activities.filter(isActive)
  }

  func configure(installation: String, endpoint: String) async {
    if UUID(uuidString: installation) != nil, let url = requestURL(endpoint) {
      write(Device(installation: installation, endpoint: url), key: deviceKey)
    } else {
      defaults.removeObject(forKey: deviceKey)
    }
    for activity in Pin.activities where isActive(activity) && activity.attributes.remote != nil {
      if capability(for: activity) == nil { await activity.end(nil, dismissalPolicy: .immediate) }
    }
    refresh()
  }

  func remember(_ activity: Pin, stopKey: String, endpoint: String) {
    guard let url = requestURL(endpoint) else { return }
    var pins = manualCapabilities()
    pins[activity.attributes.pin] = Capability(pin: activity.attributes.pin, stopKey: stopKey, endpoint: url)
    write(pins, key: manualKey)
    observe(activity)
  }

  private func observe(_ activity: Pin) {
    guard observations[activity.id] == nil, isActive(activity) else { return }
    guard let access = capability(for: activity) else {
      if activity.attributes.remote != nil {
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
      }
      return
    }
    mirror(activity)
    scoreObservers[activity.id] = Task {
      for await _ in activity.contentUpdates { mirror(activity) }
    }
    observations[activity.id] = Task {
      for await state in activity.activityStateUpdates where state == .dismissed || state == .ended {
        scoreObservers.removeValue(forKey: activity.id)?.cancel()
        if state == .ended { mirror(activity) }
        tokenUpdates.removeValue(forKey: activity.id)?.cancel()
        registeredTokens.removeValue(forKey: activity.id)
        observations.removeValue(forKey: activity.id)
        await revoke(access)
        notify()
        break
      }
    }
    if activity.attributes.remote == nil {
      tokenUpdates[activity.id] = Task {
        for await _ in activity.pushTokenUpdates { notify() }
      }
      return
    }
    tokenUpdates[activity.id] = Task {
      if let token = activity.pushToken { await sendToken(token, for: activity, access: access) }
      for await token in activity.pushTokenUpdates {
        await sendToken(token, for: activity, access: access)
      }
    }
    // iOS wakes the app for this push, so portraits can be cached without loading React.
    Task {
      let presentation = LiveScorePresentation(players: activity.attributes.players, matchInfo: activity.attributes.matchInfo)
      _ = await presentation.prepare(for: activity.attributes.pin)
      WidgetCenter.shared.reloadTimelines(ofKind: "FourMNextUp")
    }
  }

  private func register(_ activity: Pin, token: Data) {
    guard activity.attributes.remote != nil, let access = capability(for: activity) else { return }
    Task { await sendToken(token, for: activity, access: access) }
  }

  private func sendToken(_ token: Data, for activity: Pin, access: Capability) async {
    guard isActive(activity), registeredTokens[activity.id] != token, pendingTokens.insert(activity.id).inserted else { return }
    defer { pendingTokens.remove(activity.id) }
    for attempt in 0..<3 {
      guard !Task.isCancelled, isActive(activity), capability(for: activity) != nil else { return }
      let response = try? await request("remote_token", access: access, token: FourMLiveScoresModule.hex(token))
      if response?["active"] as? Bool == true {
        guard isActive(activity), activity.pushToken == token else { return }
        registeredTokens[activity.id] = token
        notify()
        return
      }
      if response?["active"] as? Bool == false {
        await activity.end(nil, dismissalPolicy: .immediate)
        return
      }
      if attempt < 2 { try? await Task.sleep(for: .seconds(1)) }
    }
  }

  private func revoke(_ access: Capability) async {
    let pending: [Capability] = read(pendingKey) ?? []
    if !pending.contains(where: { $0.pin == access.pin }) {
      write(Array((pending + [access]).suffix(20)), key: pendingKey)
    }
    var pins = manualCapabilities()
    if pins.removeValue(forKey: access.pin) != nil { write(pins, key: manualKey) }
    await flush()
  }

  private func flush() async {
    guard !flushing else { return }
    flushing = true
    defer { flushing = false }
    while let pending: [Capability] = read(pendingKey), let next = pending.first {
      guard (try? await request("revoke", access: next)) != nil else { return }
      let latest: [Capability] = read(pendingKey) ?? []
      write(latest.filter { $0.pin != next.pin }, key: pendingKey)
    }
  }

  private func request(_ action: String, access: Capability, token: String? = nil) async throws -> [String: Any] {
    var request = URLRequest(url: access.endpoint, timeoutInterval: 5)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    var body = ["action": action, "pin": access.pin, "stopKey": access.stopKey]
    body["token"] = token
    request.httpBody = try JSONEncoder().encode(body)
    let (data, response) = try await URLSession.shared.data(for: request)
    guard let response = response as? HTTPURLResponse, response.statusCode == 200,
          let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw URLError(.badServerResponse)
    }
    return result
  }

  private func isActive(_ activity: Pin) -> Bool {
    activity.activityState == .active || activity.activityState == .stale
  }

  private func capability(for activity: Pin) -> Capability? {
    if let remote = activity.attributes.remote {
      guard let device: Device = read(deviceKey),
            device.installation.lowercased() == remote.installation.lowercased() else { return nil }
      return Capability(pin: activity.attributes.pin, stopKey: remote.stopKey, endpoint: device.endpoint)
    }
    return manualCapabilities()[activity.attributes.pin]
  }

  private func manualCapabilities() -> [String: Capability] {
    if let pins: [String: Capability] = read(manualKey) { return pins }
    guard let previous: Capability = read(manualKey) else { return [:] }
    return [previous.pin: previous]
  }

  private func requestURL(_ value: String) -> URL? {
    guard let url = URL(string: value), url.scheme == "https", url.host != nil else { return nil }
    return url
  }

  private func notify() {
    NotificationCenter.default.post(name: .proLiveScoreRemoteChange, object: nil)
  }

  private func read<T: Decodable>(_ key: String) -> T? {
    guard let data = defaults.data(forKey: key) else { return nil }
    return try? JSONDecoder().decode(T.self, from: data)
  }

  private func write<T: Encodable>(_ value: T, key: String) {
    defaults.set(try? JSONEncoder().encode(value), forKey: key)
  }
}
