import Foundation

@main enum WatchAmericanoTests {
  static func main() throws {
    let fixture = WatchGame.Match(id: "court2", court: 2, wave: 1, version: 9, one: ["1", "2"], two: ["3", "4"],
      editable: true, score: nil)
    var taps = RallyCounter(gameID: "game", match: fixture, total: 24)
    assert(taps.submission == nil && !taps.canUndo)
    for _ in 0..<13 { taps.add(toFirst: true) }
    assert(taps.first == 13 && taps.left == 11 && taps.submission == nil)
    let data = try JSONEncoder().encode(taps)
    taps = try JSONDecoder().decode(RallyCounter.self, from: data)
    for _ in 0..<11 { taps.add(toFirst: false) }
    taps.add(toFirst: true)
    assert(taps.first == 13 && taps.second == 11 && taps.complete)
    let request = taps.submission!
    assert(request.id == "game" && request.match == "court2" && request.version == 9 && request.first == 13)
    taps.undo()
    assert(!taps.complete && taps.second == 10 && taps.first == 13)
    taps.finish(first: 25)
    assert(!taps.complete)
    taps.finish(first: 0)
    assert(taps.submission?.first == 0 && taps.second == 24)
    taps.undo()
    assert(taps.first == 13 && taps.second == 10)
    assert([4, 5, 6, 7, 8, 63, 64].map(WatchGame.roundLimit) == [3, 5, 6, 7, 7, 63, 63])
    let before = WatchGame(id: "game", name: "Open", round: 1, rounds: 3, points: 24, left: 3,
      total: 3, average: false, players: [], resting: [], matches: [], activeRound: 1)
    var next = before
    next.rotation = WatchGame.Rotation(id: "next", round: 2, court: 4, wave: 1, partner: "3", opponents: ["2","4"], resting: false)
    assert(!next.newAssignment(after: before), "A preview does not signal an unfinished round")
    next.activeRound = 2
    assert(next.newAssignment(after: before))
    assert(!next.newAssignment(after: next) && !next.newAssignment(after: nil))
    let restored = try JSONDecoder().decode(WatchGame.self, from: JSONEncoder().encode(next))
    assert(restored.rotation?.court == 4 && restored.rotation?.partner == "3")
    print("Americano rally, undo, recovery, edit, submission and rotation limits passed.")
  }
}
