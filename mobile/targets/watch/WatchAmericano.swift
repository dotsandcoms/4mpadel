import SwiftUI
import WatchConnectivity
import WatchKit

struct WatchMark: View {
  var width: CGFloat = 24
  var body: some View {
    Image("FourMLogo").renderingMode(.template).resizable()
      .frame(width: width, height: width * 0.75)
      .frame(width: width, height: width * 0.5, alignment: .top).clipped()
      .accessibilityLabel("4M Padel")
  }
}

@MainActor
final class WatchGames: ObservableObject {
  let scope: String
  @Published var home = WatchGameReply()
  @Published var game: WatchGame?
  @Published var results: [WatchRosterPlayer] = []
  @Published var error = ""
  @Published var editing: WatchGame.Match?
  @Published var setup = false
  @Published var draft: WatchGameCache.Draft?
  @Published private var pending: UUID?
  private var background = false
  var busy: Bool { pending != nil && !background }
  init(scope: String) {
    self.scope = scope
    self.draft = WatchGameCache.read(scope: scope)
  }

  func send(_ request: WatchGameRequest, silently: Bool = false) {
    guard !busy, !silently || pending == nil else { return }
    if !silently { error = "" }
    let session = WCSession.default
    guard session.activationState == .activated, session.isReachable,
          let data = try? JSONEncoder().encode(request) else {
      if !silently { error = "Open 4M on your nearby iPhone and retry." }
      return
    }
    let id = UUID()
    background = silently
    pending = id
    session.sendMessage(["scope": scope, "game": String(decoding: data, as: UTF8.self)], replyHandler: { [weak self] response in
      let result = (response["game"] as? String).flatMap {
        try? JSONDecoder().decode(WatchGameReply.self, from: Data($0.utf8))
      } ?? WatchGameReply(error: response["error"] as? String ?? "Update 4M on iPhone and retry.")
      DispatchQueue.main.async { self?.finish(id, request, result) }
    }, errorHandler: { [weak self] _ in
      DispatchQueue.main.async { self?.finish(id, request, WatchGameReply(error: "Check iPhone connection and retry.")) }
    })
    DispatchQueue.main.asyncAfter(deadline: .now() + 17) { [weak self] in
      self?.finish(id, request, WatchGameReply(error: "No reply. Open 4M on iPhone and retry."))
    }
  }

  private func finish(_ id: UUID, _ request: WatchGameRequest, _ reply: WatchGameReply) {
    guard id == pending else { return }
    pending = nil
    if background && (editing != nil || draft != nil || game?.id != request.id || reply.error != nil) { return }
    if let message = reply.error { error = message; return }
    if let result = reply.game {
      let advanced = reply.conflict == nil && result.newAssignment(after: game)
      if request.action == "score" {
        clearDraft()
        editing = nil
        if !advanced { WKInterfaceDevice.current().play(reply.conflict == nil ? .success : .failure) }
      }
      if advanced { WKInterfaceDevice.current().play(.directionUp) }
      error = reply.conflict ?? ""
      game = result
      setup = false
    } else if let found = reply.results {
      results = found
      if found.isEmpty { error = "No matches. Add a guest instead." }
    } else { home = reply }
  }

  func resume() {
    guard let draft else { return }
    game = draft.game
    editing = draft.game.matches.first { $0.id == draft.rally.matchID }
    error = ""
  }
  func clearDraft() {
    draft = nil
    WatchGameCache.clear()
  }
  func refreshActiveGame() {
    guard let game, game.left > 0, editing == nil, draft == nil, error.isEmpty else { return }
    send(WatchGameRequest(action: "open", id: game.id, round: game.round == game.activeRound ? nil : game.round), silently: true)
  }
  func refresh() {
    if let game { send(WatchGameRequest(action: "open", id: game.id, round: game.round == game.activeRound ? nil : game.round)) }
    else { send(WatchGameRequest(action: "home")) }
  }
}

struct WatchAmericano: View {
  @ObservedObject var store: WatchGames
  var resume = false
  @State private var resumed = false

  var body: some View {
    ScrollViewReader { reader in
      ScrollView {
      VStack(alignment: .leading, spacing: 8) {
        if let draft = store.draft {
          GameButton(title: "Resume score", icon: "play.fill") { store.resume() }
          Text("\(draft.game.name) · \(draft.rally.first)–\(draft.rally.second) unsaved").font(.caption2)
          Text("Save or discard this score before starting another.").font(.caption2).foregroundStyle(WatchTheme.muted)
        }
        if let game = store.game {
          WatchRound(store: store, game: game).id("\(game.id)-\(game.round)")
        } else {
          GameButton(title: "New game", icon: "plus") {
            store.error = ""
            store.results = []
            store.setup = true
          }.disabled(store.draft != nil)
          if let games = store.home.games, !games.isEmpty {
            Text("MY GAMES").font(.caption2.bold()).foregroundStyle(WatchTheme.muted)
            ForEach(games) { row in
              Button { store.send(WatchGameRequest(action: "open", id: row.id)) } label: {
                VStack(alignment: .leading, spacing: 3) {
                  Text(row.name).font(.headline).lineLimit(2)
                  Text("\(row.players) players" + (row.host ? " · Host" : ""))
                    .font(.caption2).foregroundStyle(WatchTheme.muted)
                }.gameCard()
              }.buttonStyle(.plain)
            }
          } else if !store.busy {
            Text("Start a game here or open one you joined on iPhone.")
              .font(.caption).foregroundStyle(WatchTheme.muted)
          }
        }
        GameStatus(store: store)
        GameButton(title: "Refresh", icon: "arrow.clockwise", primary: false) { store.refresh() }
        if store.game != nil {
          Button("My games") { store.game = nil; store.refresh() }.font(.caption.bold()).foregroundStyle(WatchTheme.accent)
        }
      }.disabled(store.busy).padding(.horizontal, 4).padding(.bottom, 12).id("game-top")
      }
      .onChange(of: store.game?.activeRound) { old, new in
        if old != nil && old != new { reader.scrollTo("game-top", anchor: .top) }
      }
    }
    .watchPage().navigationTitle("Americano").navigationBarTitleDisplayMode(.inline)
    .task {
      if resume && !resumed && store.draft != nil {
        resumed = true
        store.resume()
      } else if store.game != nil { store.refreshActiveGame() }
      else if store.draft == nil { store.refresh() }
    }
    .sheet(isPresented: $store.setup, onDismiss: { store.results = [] }) { WatchGameSetup(store: store) }
    .sheet(item: $store.editing) { match in
      if let game = store.game { WatchRally(store: store, game: game, match: match) }
    }
  }
}

struct GameStatus: View {
  @ObservedObject var store: WatchGames
  var body: some View {
    if store.busy { ProgressView().tint(WatchTheme.accent).frame(maxWidth: .infinity) }
    if !store.error.isEmpty {
      Text(store.error).font(.caption).foregroundStyle(WatchTheme.danger).fixedSize(horizontal: false, vertical: true)
    }
  }
}

struct GameButton: View {
  let title: String
  let icon: String
  var primary = true
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      Label(title, systemImage: icon).font(.system(size: 14, weight: .semibold))
        .lineLimit(1).minimumScaleFactor(0.75).frame(maxWidth: .infinity, minHeight: 44)
        .foregroundStyle(primary ? .white : WatchTheme.accent)
        .background(primary ? WatchTheme.accent : WatchTheme.surface, in: Capsule())
    }.buttonStyle(.plain)
  }
}

extension View {
  func gameCard() -> some View {
    padding(9).frame(maxWidth: .infinity, alignment: .leading)
      .background(WatchTheme.card, in: RoundedRectangle(cornerRadius: 15))
  }
}
