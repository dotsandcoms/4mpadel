import SwiftUI

struct WatchGameSetup: View {
  @ObservedObject var store: WatchGames
  @State private var id = UUID().uuidString.lowercased()
  @State private var name = "Quick Americano"
  @State private var query = ""
  @State private var players: [WatchRosterPlayer] = []
  @State private var points = 24
  @State private var courtChoice: Int?
  @State private var roundChoice: Int?
  private var text: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var maxCourts: Int { max(1, players.count / 4) }
  private var maxRounds: Int { WatchGame.roundLimit(players.count) }
  private var courts: Int { min(courtChoice ?? maxCourts, maxCourts) }
  private var rounds: Int { min(roundChoice ?? maxRounds, maxRounds) }
  private var canStart: Bool { players.count >= 4 && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  private var canAdd: Bool { !text.isEmpty && text.count <= 80 && !players.contains { $0.name.caseInsensitiveCompare(text) == .orderedSame } }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 8) {
          HStack {
            WatchMark()
            Text("GAME NAME").font(.caption2.bold())
          }
          TextField("Game name", text: $name, prompt: Text("Game name").foregroundColor(WatchTheme.muted))
          Text("PLAYERS · \(players.count)").font(.caption.bold())
          if players.count < 64 {
            TextField("Player name", text: $query, prompt: Text("Player name").foregroundColor(WatchTheme.muted))
              .onChange(of: query) { _, _ in store.results = []; store.error = "" }
            if !text.isEmpty {
              GameButton(title: "Find in 4M", icon: "magnifyingglass") {
                store.send(WatchGameRequest(action: "find", name: text))
              }.disabled(text.count < 2)
              ForEach(store.results.filter { person in !players.contains { $0.key == person.key } }) { person in
                Button { add(person) } label: {
                  VStack(alignment: .leading) {
                    WatchPlayerRow(name: person.name, image: person.image, flag: person.flag)
                    if let club = person.club { Text(club).font(.caption2).foregroundStyle(WatchTheme.muted) }
                  }.gameCard()
                }.buttonStyle(.plain)
              }
              GameButton(title: "Add guest", icon: "person.badge.plus", primary: false) {
                add(WatchRosterPlayer(key: UUID().uuidString, name: text))
              }.disabled(!canAdd)
            }
          }
          if players.count < 4 {
            Text("Add \(4 - players.count) more to play").font(.caption2).foregroundStyle(WatchTheme.muted)
          }
          ForEach(players) { person in
            Button {
              players.removeAll { $0.key == person.key }
            } label: {
              HStack {
                WatchPlayerRow(name: person.name, image: person.image, flag: person.flag)
                Spacer(minLength: 0)
                Image(systemName: "minus.circle").foregroundStyle(WatchTheme.danger)
              }.gameCard()
            }.buttonStyle(.plain).accessibilityLabel("Remove \(person.name)")
          }
          Text("POINTS PER MATCH").font(.caption2.bold())
          HStack(spacing: 3) {
            ForEach([16, 21, 24, 32], id: \.self) { n in
              Button { points = n } label: {
                Text(String(n)).font(.caption.bold()).frame(maxWidth: .infinity, minHeight: 38)
                  .foregroundStyle(points == n ? .white : WatchTheme.ink)
                  .background(points == n ? WatchTheme.ink : WatchTheme.surface, in: Capsule())
              }.buttonStyle(.plain)
            }
          }
          number("Points", points, 99) { points = $0 }
          if players.count >= 4 {
            number("Courts", courts, maxCourts) { courtChoice = $0 }
            number("Rounds", rounds, maxRounds) { roundChoice = $0 }
            let rests = players.count % 4
            if rests > 0 {
              Text("\(rests) resting each round. Ranked by average points.").font(.caption2).foregroundStyle(WatchTheme.muted)
            }
          }
          GameStatus(store: store)
          GameButton(title: "Start game", icon: "play.fill") {
            store.send(WatchGameRequest(action: "start", id: id, name: name, players: players.map {
              WatchRosterPlayer(key: $0.key, name: $0.name, profileId: $0.profileId)
            }, points: points, courts: courts, rounds: rounds))
          }.disabled(!canStart).opacity(canStart ? 1 : 0.45)
          Button("Cancel") { store.setup = false }.foregroundStyle(WatchTheme.muted)
        }.disabled(store.busy).padding(.horizontal, 4)
      }.watchPage().navigationTitle("New game").navigationBarTitleDisplayMode(.inline)
    }.interactiveDismissDisabled(store.busy)
      .onAppear { if players.isEmpty, let host = store.home.host { players = [host] } }
  }

  private func add(_ person: WatchRosterPlayer) {
    guard players.count < 64, !players.contains(where: { $0.key == person.key }) else { return }
    players.append(person)
    query = ""
    store.results = []
  }

  private func number(_ title: String, _ value: Int, _ maxValue: Int, _ change: @escaping (Int) -> Void) -> some View {
    HStack(spacing: 1) {
      Button { change(value - 1) } label: { Image(systemName: "minus").frame(width: 36, height: 42) }
        .disabled(value <= 1).accessibilityLabel("Fewer \(title)")
      Text("\(title) \(value)").font(.caption.bold()).lineLimit(1).minimumScaleFactor(0.75)
        .frame(maxWidth: .infinity)
      Button { change(value + 1) } label: { Image(systemName: "plus").frame(width: 36, height: 42) }
        .disabled(value >= maxValue).accessibilityLabel("More \(title)")
    }.buttonStyle(.plain).background(WatchTheme.surface, in: Capsule())
  }
}
