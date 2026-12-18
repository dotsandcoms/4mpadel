import Foundation
#if canImport(ImageIO)
import ImageIO
import CoreGraphics
#endif

struct WidgetPlayer: Codable {
  let name: String
  var flag: String?
  var photo: String?
  var me: Bool?
  var initials: String { name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased() }
}

struct WidgetScore: Codable {
  let sets: [[Int]]
  let status: String
  let observed: Double
  let freshUntil: Double
  var points: [String]?
  var serving: String?
  var winner: Int?
  var final: Bool { status == "final" }
  func delayed(_ date: Date) -> Bool { !final && date.timeIntervalSince1970 * 1000 >= freshUntil }
  var summary: String { sets.filter { $0.count == 2 }.map { "\($0[0])–\($0[1])" }.joined(separator: "  ") }
}

struct ScheduleItem: Codable, Identifiable {
  let id: String
  let kind: String
  let title: String
  let subtitle: String
  let venue: String
  let court: String
  let startAt: Double?
  let expiresAt: Double?
  let allDay: Bool
  let status: String
  let imageUrl: String?
  let registrationOpensAt: Double?
  let registrationClosesAt: Double?
  let path: String
  var teams: [[WidgetPlayer]]?
  var score: WidgetScore?
  var round: String?
  var oldCourt: String?
  var changedAt: Double?
  var pin: String?
  var personal: Bool { kind == "match" && !id.hasPrefix("pro-") }
  func moved(at date: Date) -> Bool {
    guard let changedAt, let oldCourt, !oldCourt.isEmpty, !court.isEmpty, oldCourt != court, score == nil else { return false }
    let now = date.timeIntervalSince1970 * 1000
    return now < changedAt + 3600000 && now < (startAt ?? .infinity)
  }
  var result: String {
    guard let score, score.final else { return "" }
    if let winner = score.winner, let me = teams?.firstIndex(where: { $0.contains { $0.me == true } }) {
      return me == winner ? "You won" : "Final score"
    }
    return "Final"
  }
  var boundaries: [Double] {
    [startAt, expiresAt, allDay ? nil : startAt.map { $0 - 6 * 3600000 },
     changedAt.map { $0 + (kind == "ranking" ? 86400000 : 3600000) }, registrationOpensAt,
     registrationClosesAt.map { $0 - 86400000 }, registrationClosesAt, score?.freshUntil].compactMap { $0 }
  }
  var start: Date? { startAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
  func isLive(at date: Date) -> Bool {
    guard kind == "event", let startAt, let expiresAt else { return false }
    let now = date.timeIntervalSince1970 * 1000
    return startAt <= now && now < expiresAt
  }
  func countdown(at date: Date) -> (label: String, end: Date)? {
    guard !isLive(at: date) else { return nil }
    let now = date.timeIntervalSince1970 * 1000
    if status == "Saved event", let opens = registrationOpensAt, opens > now {
      return ("Entries open", Date(timeIntervalSince1970: opens / 1000))
    }
    if status == "Saved event", let closes = registrationClosesAt, closes > now {
      return ("Entries close", Date(timeIntervalSince1970: closes / 1000))
    }
    if !allDay, let start, start > date { return ("Starts in", start) }
    return nil
  }
  var destination: URL { URL(string: "fourmpadel://" + path) ?? URL(string: "fourmpadel:///calendar")! }
  var watchDestination: URL {
    var components = URLComponents(string: "fourmpadel-watch://schedule")!
    components.queryItems = [URLQueryItem(name: "kind", value: kind), URLQueryItem(name: "id", value: id)]
    return components.url!
  }
  var mapsDestination: URL? {
    let name = venue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty else { return nil }
    // Event subtitles contain the city; match subtitles contain player names.
    let city = kind == "event" ? subtitle.trimmingCharacters(in: .whitespacesAndNewlines) : ""
    var components = URLComponents(string: "https://maps.apple.com/")!
    components.queryItems = [URLQueryItem(name: "q", value: [name, city].filter { !$0.isEmpty }.joined(separator: ", "))]
    return components.url
  }
  var when: String {
    guard let start else { return "Date and time TBC" }
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_ZA")
    format.timeZone = TimeZone(identifier: "Africa/Johannesburg")
    format.dateFormat = allDay ? "EEE d MMM" : "EEE d MMM · HH:mm"
    return format.string(from: start) + (allDay ? " · Time TBC" : " SAST")
  }
}

struct WatchProfile: Codable {
  struct Career: Codable {
    let wins: Int
    let losses: Int
    let form: String
    let at: Double
    var played: Int { wins + losses }
    var winRate: Double? { played > 0 ? Double(wins) / Double(played) : nil }
    var milestones: [String] {
      let goals = [1, 5, 10, 25, 50, 100, 150, 200, 250, 500, 1000]
      return [goals.last(where: { $0 <= wins }).map { $0 == 1 ? "First win" : "\($0) wins" },
              goals.last(where: { $0 <= played }).map { $0 == 1 ? "First match" : "\($0) matches" },
              form == "WWWWW" ? "Five straight wins" : nil].compactMap { $0 }
    }
  }
  struct Result: Codable {
    let title: String
    var round: String?
    let won: Bool
    var at: Double?
    let opponents: String
    let retired: Bool
    let summary: Bool
    let score: String
  }
  struct Award: Codable {
    let title: String
    let points: Double
    var date: String?
  }
  let name: String
  var photo: String?
  var flag: String?
  var club: String?
  var region: String?
  var hand: String?
  var side: String?
  var racket: String?
  var rating: Double?
  var rank: Int?
  var points: Double?
  var division: String?
  var movement: String?
  var movedAt: Double?
  var career: Career?
  let results: [Result]
  let awards: [Award]
  func change(at date: Date) -> String? {
    guard let movedAt, date.timeIntervalSince1970 * 1000 < movedAt + 86400000 else { return nil }
    return movement
  }
}

struct ScheduleSnapshot: Codable {
  let version: Int
  let updatedAt: Double
  let signedIn: Bool
  let items: [ScheduleItem]
  var watchScope: String? = nil
  var profile: WatchProfile? = nil
  static let empty = ScheduleSnapshot(version: 1, updatedAt: 0, signedIn: false, items: [])
  var updated: Date { Date(timeIntervalSince1970: updatedAt / 1000) }
  func upcoming(at now: Date = Date()) -> [ScheduleItem] {
    guard signedIn else { return [] }
    return items.filter { ($0.expiresAt ?? .greatestFiniteMagnitude) > now.timeIntervalSince1970 * 1000 }
  }
  func isStale(at now: Date = Date()) -> Bool { now.timeIntervalSince(updated) > 86400 }
  var emptyTitle: String { signedIn ? "Nothing scheduled" : "Your next game" }
  var emptyMessage: String { signedIn ? "Save or enter an event in the iPhone app." : "Open 4M on iPhone and sign in to sync your schedule." }
}

/// Widgets lead with a player's own commitments; saved events remain browsable.
enum WidgetSchedule {
  static func smartItems(_ snapshot: ScheduleSnapshot, kind: String?, at date: Date) -> [ScheduleItem] {
    func priority(_ item: ScheduleItem) -> Int {
      if item.moved(at: date) { return 0 }
      if item.personal, item.score == nil, let start = item.start, start > date, start.timeIntervalSince(date) <= 21600 { return 1 }
      if let score = item.score {
        if score.delayed(date) { return 6 }
        if item.personal { return score.final ? 3 : 1 }
        return score.final ? 7 : 2
      }
      if item.status == "Payment pending" { return 4 }
      if item.status == "Saved event", let close = item.registrationClosesAt {
        let remaining = close - date.timeIntervalSince1970 * 1000
        if remaining > 0 && remaining <= 86400000 { return 5 }
      }
      if item.personal, let start = item.start, start <= date { return 8 }
      if item.personal { return 5 }
      if item.kind == "ranking" {
        if let changed = item.changedAt, date.timeIntervalSince1970 * 1000 < changed + 86400000 { return 8 }
        return 11
      }
      return item.status == "Saved event" ? 10 : 9
    }
    return snapshot.upcoming(at: date).filter { kind == nil || $0.kind == kind }.sorted {
      if priority($0) != priority($1) { return priority($0) < priority($1) }
      if let a = $0.score, let b = $1.score, a.observed != b.observed { return a.observed > b.observed }
      if $0.startAt != $1.startAt { return ($0.startAt ?? .infinity) < ($1.startAt ?? .infinity) }
      return $0.id < $1.id
    }
  }

  static func items(_ snapshot: ScheduleSnapshot, kind: String?, at date: Date) -> [ScheduleItem] {
    func priority(_ item: ScheduleItem) -> Int {
      item.kind == "match" || ["Registered", "Entry paid", "Payment pending"].contains(item.status) ? 0 : 1
    }
    return snapshot.upcoming(at: date).filter { kind == nil || $0.kind == kind }.sorted {
      if priority($0) != priority($1) { return priority($0) < priority($1) }
      if $0.startAt != $1.startAt { return ($0.startAt ?? .greatestFiniteMagnitude) < ($1.startAt ?? .greatestFiniteMagnitude) }
      return $0.id < $1.id
    }
  }
  static func selected(_ items: [ScheduleItem], id: String?) -> ScheduleItem? {
    items.first { $0.id == id } ?? items.first
  }
  static func timing(_ item: ScheduleItem, at date: Date) -> String {
    if item.isLive(at: date) { return "Tournament underway" }
    guard let start = item.start else { return "Date and time TBC" }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Africa/Johannesburg")!
    let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: start)).day ?? 0
    let prefix = days == 0 ? "Today" : days == 1 ? "Tomorrow" : days > 1 ? "In \(days) days" : "Check schedule"
    guard !item.allDay else { return prefix + " · Time TBC" }
    let formatter = DateFormatter(); formatter.timeZone = calendar.timeZone; formatter.dateFormat = "HH:mm"
    return prefix + " · " + formatter.string(from: start) + " SAST"
  }
}

enum ScheduleStore {
  static let group = "group.com.fourmpadel.app.schedule"
  static let key = "schedule-v1"
  static func decode(_ text: String) -> ScheduleSnapshot? {
    guard let data = text.data(using: .utf8),
      let value = try? JSONDecoder().decode(ScheduleSnapshot.self, from: data),
      value.version == 1 else { return nil }
    return value
  }
  static func read() -> ScheduleSnapshot {
    guard let text = UserDefaults(suiteName: group)?.string(forKey: key),
      let value = decode(text) else { return .empty }
    return value
  }
  @discardableResult static func save(_ text: String) -> Bool {
    guard let value = decode(text) else { return false }
    // Ignore an older in-flight update that arrives after a newer account/sign-out snapshot.
    if value.updatedAt < read().updatedAt { return false }
    if UserDefaults(suiteName: group)?.string(forKey: key) == text { return false }
    UserDefaults(suiteName: group)?.set(text, forKey: key)
    return true
  }
}

#if canImport(ImageIO)
/** Cache only thumbnails; large posters never become full-resolution bitmaps. */
enum ScheduleArtwork {
  private static let session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 8
    configuration.timeoutIntervalForResource = 12
    configuration.httpShouldSetCookies = false
    configuration.httpMaximumConnectionsPerHost = 3
    return URLSession(configuration: configuration)
  }()
  private static let cache: NSCache<NSString, CGImage> = {
    let cache = NSCache<NSString, CGImage>()
    cache.countLimit = 12
    cache.totalCostLimit = 6 * 1024 * 1024
    return cache
  }()
  static func load(_ text: String?, maxPixels: Int) async -> CGImage? {
    guard let text, let url = URL(string: text), url.scheme == "https" else { return nil }
    let key = "\(text)|\(maxPixels)" as NSString
    if let saved = cache.object(forKey: key) { return saved }
    do {
      let request = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 8)
      let (file, response) = try await session.download(for: request)
      defer { try? FileManager.default.removeItem(at: file) }
      try Task.checkCancellation()
      guard let response = response as? HTTPURLResponse, response.statusCode == 200,
        response.url?.scheme == "https",
        let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 8_000_000,
        let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
        let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceThumbnailMaxPixelSize: maxPixels,
          kCGImageSourceCreateThumbnailWithTransform: true,
          kCGImageSourceShouldCacheImmediately: true
        ] as CFDictionary) else { return nil }
      cache.setObject(image, forKey: key, cost: image.bytesPerRow * image.height)
      return image
    } catch { return nil }
  }
}
#endif
