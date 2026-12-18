import ExpoModulesCore
import WatchConnectivity
import WidgetKit

private let groupID = "group.com.fourmpadel.app.schedule"
private let snapshotKey = "schedule-v1"
private let widgetKey = "smart-schedule-v1"

public final class FourMCompanionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FourMCompanion")
    Events("onWatchGame", "onWatchRefresh")
    OnCreate {
      PhoneScheduleSession.shared.gameRequest = { [weak self] payload in
        self?.sendEvent("onWatchGame", payload)
      }
      PhoneScheduleSession.shared.refreshRequest = { [weak self] in
        self?.sendEvent("onWatchRefresh")
      }
    }
    AsyncFunction("replyGame") { (key: String, response: String) in
      PhoneScheduleSession.shared.replyGame(key, response)
    }.runOnQueue(.main)
    AsyncFunction("setAccount") { (id: String?) in
      PhoneScheduleSession.shared.setAccount(id)
    }.runOnQueue(.main)
    AsyncFunction("publish") { (id: String, json: String) in
      try PhoneScheduleSession.shared.publish(account: id, json: json)
    }.runOnQueue(.main)
    AsyncFunction("readWidget") { (id: String) -> String? in
      PhoneScheduleSession.shared.readWidget(account: id)
    }.runOnQueue(.main)
    AsyncFunction("setCourtCall") { (id: String, enabled: Bool) in
      PhoneScheduleSession.shared.setCourtCall(account: id, enabled: enabled)
    }.runOnQueue(.main)
    AsyncFunction("publishSmart") { (id: String, watch: String, phone: String) in
      try PhoneScheduleSession.shared.publish(account: id, json: watch, phone: phone)
    }.runOnQueue(.main)
  }
}

private final class PhoneScheduleSession: NSObject, WCSessionDelegate {
  static let shared = PhoneScheduleSession()
  private let defaults = UserDefaults(suiteName: groupID)!
  private var session: WCSession?
  var gameRequest: (([String: String]) -> Void)?
  var refreshRequest: (() -> Void)?
  private var pending: [String: ([String: Any]) -> Void] = [:]
  private let scopeKey = "watch-game-scope"
  override private init() {
    super.init()
    if WCSession.isSupported() {
      session = WCSession.default
      session?.delegate = self
      session?.activate()
    }
  }
  func setAccount(_ id: String?) {
    let old = defaults.string(forKey: "schedule-account")
    guard old != id || defaults.string(forKey: snapshotKey) == nil ||
      (id != nil && defaults.string(forKey: scopeKey) == nil) else { return }
    for key in Array(pending.keys) { replyGame(key, "") }
    defaults.set(id == nil ? nil : UUID().uuidString, forKey: scopeKey)
    defaults.removeObject(forKey: "schedule-account")
    for key in [snapshotKey, widgetKey, "widget-pins", "widget-scores", "widget-stamp"] {
      defaults.removeObject(forKey: key)
    }
    defaults.set(id, forKey: "schedule-account")
    UserDefaults.standard.removeObject(forKey: "4m.showCourtCall")
    if #available(iOS 17.0, *) { CourtCall.sync(nil, reset: true) }
    let empty: [String: Any] = ["version": 1, "updatedAt": Date().timeIntervalSince1970 * 1000, "signedIn": id != nil, "items": []]
    if let data = try? JSONSerialization.data(withJSONObject: empty), let json = String(data: data, encoding: .utf8) { save(json) }
  }
  func readWidget(account: String) -> String? {
    guard defaults.string(forKey: "schedule-account") == account else { return nil }
    return defaults.string(forKey: widgetKey) ?? ""
  }
  func setCourtCall(account: String, enabled: Bool) {
    guard defaults.string(forKey: "schedule-account") == account else { return }
    UserDefaults.standard.set(enabled, forKey: "4m.showCourtCall")
    if #available(iOS 17.0, *) {
      CourtCall.sync(enabled ? readWidget(account: account) : nil, reset: !enabled)
    }
  }
  func publish(account: String, json: String, phone: String? = nil) throws {
    guard defaults.string(forKey: "schedule-account") == account else { return }
    guard let data = json.data(using: .utf8), data.count < 60000,
      let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
      object["version"] as? Int == 1, object["signedIn"] as? Bool == true,
      object["items"] is [[String: Any]] else { throw NSError(domain: "FourMCompanion", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid schedule snapshot"]) }
    guard let stamp = object["updatedAt"] as? Double, stamp >= defaults.double(forKey: "widget-stamp") else { return }
    defaults.set(stamp, forKey: "widget-stamp")
    // The Watch receives the owner's display stats and public fixture lineups.
    // Pro matches and pinned scores stay in the separate widget snapshot.
    defaults.set(phone.flatMap { $0.utf8.count < 180000 ? $0 : nil }, forKey: widgetKey)
    if #available(iOS 17.0, *), UserDefaults.standard.bool(forKey: "4m.showCourtCall") {
      CourtCall.sync(phone)
    }
    save(json)
  }
  private func save(_ json: String) {
    // Rotate this opaque Watch session on account changes. No user ID or
    // authentication token needs to cross the pairing boundary.
    var watch = json
    if let scope = defaults.string(forKey: scopeKey),
       var object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] {
      object["watchScope"] = scope
      if let data = try? JSONSerialization.data(withJSONObject: object, options: .withoutEscapingSlashes) {
        watch = String(decoding: data, as: UTF8.self)
      }
    }
    defaults.set(watch, forKey: snapshotKey)
    WidgetCenter.shared.reloadTimelines(ofKind: "FourMNextUp")
    sendLatest()
  }
  private func sendLatest() {
    guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
      let json = defaults.string(forKey: snapshotKey) else { return }
    // The system queues the latest state for delivery when the watch is available.
    do { try session.updateApplicationContext([snapshotKey: json]) }
    catch { NSLog("4M schedule transfer will retry on the next activation/update") }
  }
  func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    DispatchQueue.main.async { self.sendLatest() }
  }
  func sessionWatchStateDidChange(_ session: WCSession) { DispatchQueue.main.async { self.sendLatest() } }
  func sessionDidBecomeInactive(_ session: WCSession) {}
  func sessionDidDeactivate(_ session: WCSession) { session.activate() }
  func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    DispatchQueue.main.async {
      guard let json = message["game"] as? String else {
        // Return the cache immediately. A successful refresh follows via
        // application context, so a slow connection never blanks the wrist.
        replyHandler([snapshotKey: self.defaults.string(forKey: snapshotKey) ?? ""])
        if message["request"] as? String == "schedule",
           self.defaults.string(forKey: "schedule-account") != nil,
           message["force"] as? Bool == true || Date().timeIntervalSince1970 * 1000 - self.defaults.double(forKey: "widget-stamp") > 60000 {
          self.refreshRequest?()
        }
        return
      }
      guard let account = self.defaults.string(forKey: "schedule-account"),
            let scope = self.defaults.string(forKey: self.scopeKey), scope == message["scope"] as? String,
            json.utf8.count <= 32000, self.pending.count < 4, let send = self.gameRequest else {
        replyHandler(["error": "Open 4M on iPhone and refresh your Watch."])
        return
      }
      let key = UUID().uuidString
      self.pending[key] = replyHandler
      send(["key": key, "account": account, "json": json])
      DispatchQueue.main.asyncAfter(deadline: .now() + 15) { self.replyGame(key, "") }
    }
  }
  func replyGame(_ key: String, _ json: String) {
    guard let reply = pending.removeValue(forKey: key) else { return }
    if json.isEmpty || json.utf8.count > 60000 { reply(["error": "Open 4M on iPhone and try again."]) }
    else { reply(["game": json]) }
  }
}
