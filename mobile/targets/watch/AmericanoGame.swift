import Foundation

struct WatchRosterPlayer: Codable, Identifiable {
  let key: String
  let name: String
  var profileId: Int?
  var club: String?
  var image: String?
  var flag: String?
  var id: String { key }
}

struct WatchGame: Codable, Identifiable {
  struct Rotation: Codable {
    let id: String
    let round: Int
    let court: Int
    let wave: Int
    let partner: String
    let opponents: [String]
    let resting: Bool
  }
  struct Recap: Codable {
    let round: Int
    let earned: Int
    let against: Int
  }
  struct Player: Codable, Identifiable {
    let id: String
    let name: String
    let position: Int
    let points: Int
    let average: Double?
    let played: Int
    let image: String?
    var flag: String?
  }
  struct Match: Codable, Identifiable {
    let id: String
    let court: Int
    let wave: Int
    let version: Int
    let one: [String]
    let two: [String]
    let editable: Bool
    let score: [Int]?
  }
  let id: String
  let name: String
  let round: Int
  let rounds: Int
  let points: Int
  let left: Int
  let total: Int
  let average: Bool
  let players: [Player]
  let resting: [String]
  let matches: [Match]
  var rotation: Rotation?
  var recap: Recap?
  var activeRound: Int?
  var mySlot: String?

  func newAssignment(after previous: WatchGame?) -> Bool {
    guard let previous, previous.id == id, let rotation, let activeRound, let before = previous.activeRound else { return false }
    return activeRound > before && (rotation.round == activeRound || rotation.resting)
  }

  func names(_ ids: [String]) -> String {
    ids.compactMap { id in players.first { $0.id == id }?.name }.joined(separator: " & ")
  }
  static func roundLimit(_ count: Int) -> Int { max(1, count.isMultiple(of: 4) ? count - 1 : count) }
}

struct WatchGameRequest: Encodable {
  let action: String
  var id: String?
  var name: String?
  var players: [WatchRosterPlayer]?
  var points: Int?
  var courts: Int?
  var rounds: Int?
  var round: Int?
  var match: String?
  var version: Int?
  var first: Int?
}

struct WatchGameReply: Decodable {
  struct Summary: Decodable, Identifiable {
    let id: String
    let name: String
    let players: Int
    let host: Bool
  }
  var games: [Summary]?
  var results: [WatchRosterPlayer]?
  var host: WatchRosterPlayer?
  var game: WatchGame?
  var error: String?
  var conflict: String?
}

// Rally taps never publish a partial score. Hold the server version from the
// start of the edit so another player's correction can't be overwritten.
struct RallyCounter: Codable {
  let gameID: String
  let matchID: String
  let version: Int
  let total: Int
  private(set) var first: Int
  private(set) var second: Int
  private var history: [[Int]] = []
  var left: Int { total - first - second }
  var canUndo: Bool { !history.isEmpty }
  var complete: Bool { total > 0 && left == 0 && first >= 0 && second >= 0 }
  init(gameID: String, match: WatchGame.Match, total: Int) {
    self.gameID = gameID
    self.matchID = match.id
    self.version = match.version
    self.total = total
    self.first = match.score?.first ?? 0
    self.second = match.score?.last ?? 0
  }
  mutating func add(toFirst: Bool) {
    guard left > 0 else { return }
    record()
    if toFirst { first += 1 } else { second += 1 }
  }
  mutating func finish(first score: Int) {
    guard score >= 0 && score <= total else { return }
    record()
    first = score
    second = total - score
  }
  private mutating func record() {
    if history.count >= 100 { history.removeFirst() }
    history.append([first, second])
  }
  mutating func undo() {
    guard let previous = history.popLast() else { return }
    first = previous[0]
    second = previous[1]
  }
  var submission: WatchGameRequest? {
    guard complete else { return nil }
    return WatchGameRequest(action: "score", id: gameID, match: matchID, version: version, first: first)
  }
}

enum WatchGameCache {
  private static let key = "4m.rally.v1"
  struct Draft: Codable {
    let scope: String
    let game: WatchGame
    let rally: RallyCounter
  }
  static func save(scope: String, game: WatchGame, rally: RallyCounter) {
    let draft = Draft(scope: scope, game: game, rally: rally)
    if let data = try? JSONEncoder().encode(draft) { UserDefaults.standard.set(data, forKey: key) }
  }
  static func read(scope: String) -> Draft? {
    guard let data = UserDefaults.standard.data(forKey: key),
      let draft = try? JSONDecoder().decode(Draft.self, from: data), draft.scope == scope else { return nil }
    return draft
  }
  static func clear() { UserDefaults.standard.removeObject(forKey: key) }
}
