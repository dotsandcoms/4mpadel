import SwiftUI
import WatchKit

struct WatchRound: View {
  @ObservedObject var store: WatchGames
  let game: WatchGame
  var body: some View {
    if let next = game.rotation {
      VStack(alignment: .leading, spacing: 4) {
        Text(next.resting ? "REST THIS ROUND" : next.round == game.activeRound ? "YOUR COURT" : "UP NEXT")
          .font(.system(size: 10, weight: .heavy)).tracking(0.7).foregroundStyle(WatchTheme.accent)
        Text("R\(next.round) · Court \(next.court)" + (next.wave > 1 ? " · Wave \(next.wave)" : ""))
          .font(.headline).minimumScaleFactor(0.8)
        if let partner = game.players.first(where: { $0.id == next.partner }) {
          WatchPlayerRow(name: partner.name, image: partner.image, flag: partner.flag)
        }
        HStack(spacing: 4) {
          Text("VS").font(.system(size: 10, weight: .bold)).foregroundStyle(WatchTheme.muted)
          ForEach(next.opponents, id: \.self) { id in
            if let opponent = game.players.first(where: { $0.id == id }) {
              WatchAvatar(player: WidgetPlayer(name: opponent.name, flag: opponent.flag, photo: opponent.image), size: 21)
            }
          }
          Text(game.names(next.opponents)).font(.system(size: 12, weight: .medium))
            .lineLimit(2).minimumScaleFactor(0.8)
        }
        if let match = game.matches.first(where: { $0.id == next.id && $0.editable }),
           store.draft == nil, next.round == game.activeRound {
          GameButton(title: "Score my match", icon: "plusminus") {
            store.error = ""
            store.editing = match
          }.disabled(store.busy)
        }
      }.gameCard()
    }
    if let recap = game.recap, let player = game.players.first(where: { $0.id == game.mySlot }) {
      VStack(alignment: .leading, spacing: 4) {
        Text("ROUND \(recap.round) · " + (recap.earned == recap.against ? "DRAW" : recap.earned > recap.against ? "WON" : "LOST"))
          .font(.system(size: 10, weight: .bold)).tracking(0.6)
        Text("\(recap.earned)–\(recap.against)   +\(recap.earned) pts").font(.headline).monospacedDigit()
        Text("#\(player.position) · \(player.points) pts total").font(.caption2)
      }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(.white).background(WatchTheme.ink, in: RoundedRectangle(cornerRadius: 15))
    }
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        WatchMark()
        Text(game.left == 0 ? "Complete" : "\(game.total - game.left) of \(game.total) played")
          .font(.caption2.bold()).lineLimit(1).minimumScaleFactor(0.75)
      }
      Text(game.name).font(.headline).lineLimit(2)
      ProgressView(value: Double(game.total - game.left), total: Double(max(1, game.total))).tint(.white)
    }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
      .foregroundStyle(.white).background(WatchTheme.ink, in: RoundedRectangle(cornerRadius: 16))
    if game.left == 0 { standings }
    HStack(spacing: 2) {
      roundButton(-1)
      Text("Round \(game.round)/\(game.rounds)").font(.caption.bold()).monospacedDigit()
        .lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity)
      roundButton(1)
    }
    ForEach(game.matches) { match in
      VStack(alignment: .leading, spacing: 6) {
        Text("Court \(match.court)" + (game.matches.contains { $0.wave > 1 } ? " · Wave \(match.wave)" : ""))
          .font(.caption2.bold()).foregroundStyle(WatchTheme.accent)
        team(match.one, score: match.score?.first)
        Divider()
        team(match.two, score: match.score?.last)
        if match.editable && store.draft == nil && (match.id != game.rotation?.id || game.round != game.activeRound) {
          GameButton(title: match.score == nil ? "Score" : "Edit score", icon: "plusminus") {
            store.error = ""
            store.editing = match
          }.disabled(store.busy)
        }
      }.gameCard()
    }
    if !game.resting.isEmpty {
      Text("Resting · " + game.names(game.resting)).font(.caption).foregroundStyle(WatchTheme.muted)
    }
    if game.left != 0 { standings }
  }

  private func team(_ ids: [String], score: Int?) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 5) {
        ForEach(ids, id: \.self) { id in
          if let player = game.players.first(where: { $0.id == id }) {
            WatchPlayerRow(name: player.name, image: player.image, flag: player.flag)
          }
        }
      }
      Spacer(minLength: 0)
      if let score { Text(String(score)).font(.title3.bold()).monospacedDigit() }
    }
  }

  private func roundButton(_ delta: Int) -> some View {
    let target = game.round + delta
    return Button { store.send(WatchGameRequest(action: "open", id: game.id, round: target)) } label: {
      Image(systemName: delta < 0 ? "chevron.left" : "chevron.right")
        .frame(width: 37, height: 42).foregroundStyle(WatchTheme.accent)
    }.buttonStyle(.plain).disabled(target < 1 || target > game.rounds)
      .accessibilityLabel(delta < 0 ? "Previous round" : "Next round")
  }

  private var standings: some View {
    NavigationLink {
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 5) {
          Text(game.average ? "Average points" : "Total points").font(.caption.bold())
          ForEach(game.players) { player in
            HStack(spacing: 4) {
              Text(String(player.position)).font(.caption.bold()).foregroundStyle(WatchTheme.accent)
              WatchPlayerRow(name: player.name, image: player.image, flag: player.flag)
              Spacer(minLength: 0)
              Text(game.average ? player.average.map { String(format: "%.1f", $0) } ?? "–" : String(player.points))
                .font(.caption.bold()).monospacedDigit()
            }.gameCard()
          }
        }
      }.watchPage().navigationTitle("Standings")
    } label: {
      Label("Standings", systemImage: "trophy").font(.caption.bold()).frame(maxWidth: .infinity, minHeight: 44)
        .background(WatchTheme.surface, in: Capsule())
    }.buttonStyle(.plain).foregroundStyle(WatchTheme.accent)
  }
}

struct WatchRally: View {
  @ObservedObject var store: WatchGames
  let game: WatchGame
  let match: WatchGame.Match
  @State private var tally: RallyCounter
  @State private var entered = ""
  @State private var discard = false
  @Environment(\.dismiss) private var dismiss

  init(store: WatchGames, game: WatchGame, match: WatchGame.Match) {
    self.store = store
    self.game = game
    self.match = match
    _tally = State(initialValue: store.draft?.rally ?? RallyCounter(gameID: game.id, match: match, total: game.points))
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 6) {
          Text("R\(game.round) · Court \(match.court) · " + (tally.complete ? "Unsaved" : "\(tally.left) left"))
            .font(.system(size: 12, weight: .bold)).foregroundStyle(WatchTheme.muted)
          side(true)
          side(false)
          if tally.complete {
            GameButton(title: "Save score", icon: "checkmark") {
              if let submission = tally.submission { store.send(submission) }
            }
          }
          GameStatus(store: store)
          if tally.canUndo {
            GameButton(title: "Undo point", icon: "arrow.uturn.backward", primary: false) {
              tally.undo()
              persist()
              WKInterfaceDevice.current().play(.click)
            }
          }
          Text("Enter the first pair’s final score").font(.caption2).foregroundStyle(WatchTheme.muted)
          TextField("Score", text: $entered, prompt: Text("0–\(game.points)").foregroundColor(WatchTheme.muted))
          if let score = Int(entered), (0...game.points).contains(score) {
            GameButton(title: "Use \(score)–\(game.points - score)", icon: "plusminus", primary: false) {
              tally.finish(first: score)
              entered = ""
              persist()
            }
          }
          GameButton(title: store.draft == nil ? "Close" : "Pause", icon: store.draft == nil ? "xmark" : "pause", primary: false) { dismiss() }
          if store.draft != nil {
            Button("Discard taps", role: .destructive) { discard = true }.font(.caption.bold())
          }
        }.padding(.horizontal, 3).disabled(store.busy)
      }.watchPage().navigationTitle("Score").navigationBarTitleDisplayMode(.inline)

    }.interactiveDismissDisabled(store.busy)
      .confirmationDialog("Discard this unsaved score?", isPresented: $discard) {
        Button("Discard", role: .destructive) { store.clearDraft(); store.error = ""; dismiss() }
      }
  }

  private func persist() {
    store.error = ""
    let draft = WatchGameCache.Draft(scope: store.scope, game: game, rally: tally)
    store.draft = draft
    WatchGameCache.save(scope: store.scope, game: game, rally: tally)
  }

  private func side(_ first: Bool) -> some View {
    let ids = first ? match.one : match.two
    let pair = game.names(ids)
    let points = first ? tally.first : tally.second
    return Button {
      guard !tally.complete else { return }
      tally.add(toFirst: first)
      persist()
      WKInterfaceDevice.current().play(tally.complete ? .success : .click)
    } label: {
      HStack(spacing: 5) {
        VStack(alignment: .leading, spacing: 3) {
          ForEach(ids, id: \.self) { id in
            if let player = game.players.first(where: { $0.id == id }) {
              HStack(spacing: 5) {
                WatchAvatar(player: WidgetPlayer(name: player.name, flag: player.flag, photo: player.image), size: 19)
                Text(player.name).font(.system(size: 12, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.8)
              }
            }
          }
        }
        Spacer(minLength: 0)
        Text(String(points)).font(.system(size: 28, weight: .bold, design: .rounded))
          .monospacedDigit().contentTransition(.numericText()).animation(.easeOut(duration: 0.15), value: points)
        if !tally.complete { Image(systemName: "plus").font(.caption2.bold()) }
      }.padding(.horizontal, 9).frame(maxWidth: .infinity, minHeight: 50)
        .foregroundStyle(.white).background(first ? WatchTheme.ink : WatchTheme.accent, in: RoundedRectangle(cornerRadius: 15))
    }.buttonStyle(.plain).accessibilityLabel(pair + ", \(points) points")
      .accessibilityHint(tally.complete ? "" : "Add a rally point")
  }
}
