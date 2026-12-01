import ActivityKit
import SwiftUI
import UIKit
import WidgetKit

// This Codable contract is shared with FourMLiveScoresModule and the APNs score payload.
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

struct ProLiveScoreWidget: Widget {
  private let accent = Color(red: 0.67, green: 0.86, blue: 0.50)
  private let live = Color(red: 1, green: 0.55, blue: 0.58)
  private let delayed = Color(red: 0.93, green: 0.79, blue: 0.57)
  private let quiet = Color(red: 0.67, green: 0.73, blue: 0.67)
  typealias MatchContext = ActivityViewContext<ProMatchScoreAttributes>

  var body: some WidgetConfiguration {
    ActivityConfiguration(for: ProMatchScoreAttributes.self) { context in
      VStack(alignment: .leading, spacing: 4) {
        matchHeader(context)
        scoreboard(context)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 7)
      .activityBackgroundTint(Color(red: 0.082, green: 0.157, blue: 0.125))
      .activitySystemActionForegroundColor(.white)
      .widgetURL(url(context.attributes.match))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 3) {
            matchHeader(context, compact: true)
            scoreboard(context, compact: true)
          }
          .padding(.horizontal, 7)
          .padding(.bottom, 3)
        }
      } compactLeading: {
        wordmark.foregroundStyle(context.isStale ? delayed : accent)
      } compactTrailing: {
        compactScore(context)
      } minimal: {
        if let score = currentGames(context) {
          Text(score.map(String.init).joined(separator: "–"))
            .font(.system(size: 10, weight: .bold).monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .contentTransition(.numericText())
            .foregroundStyle(context.isStale ? delayed : accent)
            .accessibilityLabel("Current games, \(score[0]) to \(score[1])")
        } else {
          wordmark.foregroundStyle(accent)
        }
      }
      .keylineTint(accent)
      .widgetURL(url(context.attributes.match))
    }
  }

  private func matchHeader(_ context: MatchContext, compact: Bool = false) -> some View {
    let info = context.attributes.matchInfo
    let eventName = info?.eventName.flatMap { $0.isEmpty ? nil : $0 }
    let details = info?.title ?? ""
    let heading = eventName ?? (details.isEmpty ? "4M Padel" : details)

    return HStack(alignment: .top, spacing: 8) {
      VStack(alignment: .leading, spacing: 1) {
        Text(heading)
          .font(.system(size: compact ? 12 : 13, weight: .semibold))
          .foregroundStyle(.white)
          .lineLimit(1)
          .minimumScaleFactor(0.82)
        if eventName != nil && !details.isEmpty {
          Text(details)
            .font(.system(size: compact ? 9 : 10))
            .foregroundStyle(quiet)
            .lineLimit(1)
            .minimumScaleFactor(0.85)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      status(context).fixedSize()
    }
  }

  private var wordmark: some View {
    Text("4M")
      .font(.system(size: 10, weight: .heavy))
      .accessibilityLabel("4M Padel")
  }

  private func currentGames(_ context: MatchContext) -> [Int]? {
    guard context.state.status != "final", let games = context.state.games, games.count == 2 else { return nil }
    return games
  }

  private func compactScore(_ context: MatchContext) -> some View {
    let games = currentGames(context)
    let text = games.map { $0.map(String.init).joined(separator: "–") } ?? (context.state.status == "final" ? "Final" : "Live")
    let label = games.map { "Current games, \($0[0]) to \($0[1])" } ?? text
    return Text(text)
      .font(.caption.monospacedDigit().weight(.bold))
      .lineLimit(1)
      .contentTransition(.numericText())
      .foregroundStyle(context.isStale ? delayed : .white)
      .accessibilityLabel(context.isStale ? "Updates delayed. \(label)" : label)
  }

  private func status(_ context: MatchContext) -> some View {
    let final = context.state.status == "final"
    let label = final ? "FINAL" : context.isStale ? "DELAYED" : "LIVE"
    let tint = final ? quiet : context.isStale ? delayed : live
    return HStack(spacing: 4) {
      if !final {
        Circle().fill(tint).frame(width: 4, height: 4).accessibilityHidden(true)
      }
      Text(label).font(.system(size: 10, weight: .heavy)).tracking(0.8)
        .accessibilityLabel(context.isStale && !final ? "Updates delayed. Last confirmed score." : label)
    }
    .foregroundStyle(tint)
    .padding(.horizontal, 7)
    .padding(.vertical, 4)
    .background(tint.opacity(0.15), in: Capsule())
  }

  private func scoreboard(_ context: MatchContext, compact: Bool = false) -> some View {
    let games = currentGames(context)
    let sets = context.state.sets + (games.map { [$0] } ?? [])
    let activeColumn = games == nil ? nil : sets.count - 1
    let points = context.state.status == "live" && context.state.points?.count == 2 ? context.state.points : nil
    let server = servingTeam(context)
    let showSeeds = seed(context, team: 0) != nil || seed(context, team: 1) != nil
    let cellWidth: CGFloat = compact ? 24 : 28
    let pointWidth: CGFloat = compact ? 29 : 34
    let spacing: CGFloat = compact ? 3 : 6
    return VStack(alignment: .leading, spacing: compact ? 2 : 3) {
      if !sets.isEmpty || points != nil {
        HStack(spacing: spacing) {
          Spacer(minLength: 0)
          ForEach(sets.indices, id: \.self) { column in
            Text("S\(column + 1)")
              .frame(width: cellWidth)
              .foregroundStyle(column == activeColumn && !context.isStale ? accent : quiet)
          }
          if points != nil {
            Text("Pts").frame(width: pointWidth).foregroundStyle(quiet)
          }
        }
        .font(.system(size: 9, weight: .semibold))
        .padding(.horizontal, 8)
        .accessibilityHidden(true)
      }
      ForEach(0..<2, id: \.self) { team in
        let isServing = team == server
        HStack(spacing: spacing) {
          pair(context, team: team, compact: compact)
            .frame(maxWidth: .infinity, alignment: .leading)
          if compact && isServing {
            Text("Serving")
              .font(.system(size: 9, weight: .medium))
              .foregroundStyle(accent)
              .lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
              .accessibilityHidden(true)
          }
          if showSeeds {
            let value = seed(context, team: team)
            Text(value.map { "[\($0)]" } ?? "")
              .font(.system(size: 9).monospacedDigit())
              .foregroundStyle(quiet)
              .frame(minWidth: 16)
          }
          ForEach(sets.indices, id: \.self) { column in
            let values = sets[column]
            let score = values.indices.contains(team) ? String(values[team]) : "–"
            let active = column == activeColumn
            Text(score)
              .font(.system(size: active ? (compact ? 15 : 18) : 13, weight: active ? .heavy : .semibold).monospacedDigit())
              .foregroundStyle(active ? (context.isStale ? delayed : accent) : .white)
              .frame(width: cellWidth)
              .contentTransition(.numericText())
          }
          if let points {
            Text(points[team])
              .font(.system(size: compact ? 13 : 16, weight: .heavy).monospacedDigit())
              .foregroundStyle(context.isStale ? quiet : .white)
              .frame(width: pointWidth, height: compact ? 21 : 28)
              .background(.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 7))
              .contentTransition(.numericText())
          }
        }
        .padding(.horizontal, 8)
        .padding(.leading, 3)
        .padding(.vertical, compact ? 1 : 2)
        .background(.white.opacity(isServing ? 0.08 : 0.035), in: RoundedRectangle(cornerRadius: 7))
        .overlay(alignment: .leading) {
          if isServing {
            RoundedRectangle(cornerRadius: 2).fill(accent).frame(width: 3)
              .padding(.vertical, 4).padding(.leading, 2)
              .accessibilityHidden(true)
          }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(pairDescription(context, team: team, sets: sets, points: points?[team], serving: isServing))
      }
      if !compact, let server {
        Text("Serving · \(shortPair(context, team: server))")
          .font(.system(size: 10))
          .foregroundStyle(quiet)
          .lineLimit(1)
          .padding(.top, 2)
          .accessibilityHidden(true)
      }
    }
    .animation(.easeInOut(duration: 0.24), value: games)
    .animation(.easeInOut(duration: 0.24), value: points)
    .animation(.easeInOut(duration: 0.24), value: server)
  }

  private func servingTeam(_ context: MatchContext) -> Int? {
    guard context.state.status == "live", !context.isStale else { return nil }
    switch context.state.serving {
    case "team_1": return 0
    case "team_2": return 1
    default: return nil
    }
  }

  private func seed(_ context: MatchContext, team: Int) -> String? {
    guard let seeds = context.attributes.matchInfo?.seeds, seeds.indices.contains(team),
          let seed = seeds[team], !seed.isEmpty else { return nil }
    return seed
  }

  private func shortPair(_ context: MatchContext, team: Int) -> String {
    guard let players = context.attributes.players, players.indices.contains(team),
          !players[team].isEmpty else { return teamName(context, team: team) }
    return players[team].map(\.label).joined(separator: " / ")
  }

  @ViewBuilder
  private func pair(_ context: MatchContext, team: Int, compact: Bool) -> some View {
    let players = context.attributes.players ?? []
    if players.indices.contains(team), !players[team].isEmpty {
      VStack(alignment: .leading, spacing: compact ? 1 : 2) {
        ForEach(players[team].indices, id: \.self) { slot in
          let player = players[team][slot]
          HStack(spacing: 6) {
            portrait(player, pin: context.attributes.pin, team: team, slot: slot, size: compact ? 13 : 16)
            Text(player.label)
              .font(.system(size: compact ? 11 : 12, weight: .semibold))
              .foregroundStyle(.white)
              .lineLimit(1)
              .minimumScaleFactor(0.85)
            if let flag = player.flag, !flag.isEmpty {
              Text(flag).font(.system(size: 10)).accessibilityHidden(true)
            }
          }
        }
      }
    } else {
      Text(teamName(context, team: team))
        .font(.footnote.weight(.semibold))
        .foregroundStyle(.white)
        .lineLimit(1)
    }
  }

  private func portrait(_ player: ProMatchScoreAttributes.Player, pin: String, team: Int, slot: Int, size: CGFloat) -> some View {
    ZStack {
      Circle().fill(accent.opacity(0.16))
      if let image = portraitImage(pin: pin, team: team, slot: slot) {
        Image(uiImage: image).resizable().scaledToFill()
      } else {
        Text(player.name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased())
          .font(.system(size: size * 0.37, weight: .bold))
          .foregroundStyle(accent)
      }
    }
    .frame(width: size, height: size)
    .clipShape(Circle())
    .overlay(Circle().strokeBorder(.white.opacity(0.16)))
    .accessibilityHidden(true)
  }

  private func portraitImage(pin: String, team: Int, slot: Int) -> UIImage? {
    guard UUID(uuidString: pin) != nil,
          let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: "group.com.fourmpadel.app.schedule"
          ) else { return nil }
    let path = container.appendingPathComponent("live-score-portraits", isDirectory: true)
      .appendingPathComponent(pin, isDirectory: true)
      .appendingPathComponent("\(team)-\(slot).jpg")
    return UIImage(contentsOfFile: path.path)
  }

  private func teamName(_ context: MatchContext, team: Int) -> String {
    context.state.teams.indices.contains(team) ? context.state.teams[team] : "Pair"
  }

  private func pairDescription(_ context: MatchContext, team: Int, sets: [[Int]], points: String?, serving: Bool) -> String {
    let players = context.attributes.players ?? []
    let pair = players.indices.contains(team) && !players[team].isEmpty
      ? players[team].map(\.name).joined(separator: " and ")
      : teamName(context, team: team)
    let scores = sets.enumerated().compactMap { column, values in
      values.indices.contains(team) ? "Set \(column + 1), \(values[team])" : nil
    }
    let details = [seed(context, team: team).map { "Seed \($0)" }, points.map { "\($0) points" }, serving ? "Serving" : nil]
    return ([pair] + scores + details.compactMap { $0 }).joined(separator: ", ")
  }

  private func url(_ match: Int) -> URL? { URL(string: "fourmpadel://pro/match/\(match)") }
}
