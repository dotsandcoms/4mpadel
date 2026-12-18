import SwiftUI

struct WatchProfilePage: View {
  let snapshot: ScheduleSnapshot
  var recap = false

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 8) {
        if snapshot.signedIn, let player = snapshot.profile {
          if recap {
            results(player)
            ranking(player)
            awards(player)
            milestones(player)
          } else {
            HStack(spacing: 8) {
              WatchAvatar(player: WidgetPlayer(name: player.name, flag: player.flag, photo: player.photo), size: 42)
              VStack(alignment: .leading, spacing: 2) {
                Text(player.name).font(.headline).lineLimit(2).minimumScaleFactor(0.8)
                if let club = player.club ?? player.region {
                  Text(club).font(.caption2).foregroundStyle(WatchTheme.muted).lineLimit(2)
                }
              }
            }
            ranking(player)
            if let career = player.career {
              record(career)
            } else {
              Text("No verified career record yet.").font(.caption).foregroundStyle(WatchTheme.muted)
            }
            NavigationLink(value: WatchDestination.recap) {
              Label("Match recap", systemImage: "chart.bar.fill").font(.caption.bold())
                .frame(maxWidth: .infinity, minHeight: 42).foregroundStyle(.white)
                .background(WatchTheme.accent, in: Capsule())
            }.buttonStyle(.plain)
            milestones(player)
            if let rating = player.rating { stat("Skill rating", rating.formatted()) }
            if let hand = player.hand { stat("Hand", hand) }
            if let side = player.side { stat("Court side", side) }
            if let racket = player.racket { stat("Racket", racket) }
            if let region = player.region, player.club != nil { stat("Region", region) }
          }
          Text("Synced " + snapshot.updated.formatted(date: .abbreviated, time: .shortened))
            .font(.caption2).foregroundStyle(WatchTheme.muted)
        } else {
          WatchMark()
          Text(snapshot.signedIn ? "Open 4M on iPhone to sync your player profile." : snapshot.emptyMessage).font(.caption)
          NavigationLink("My schedule", value: WatchDestination.schedule)
        }
      }.padding(.horizontal, 4).padding(.bottom, 14)
    }.watchPage().navigationTitle(recap ? "Recap" : "Profile").navigationBarTitleDisplayMode(.inline)
  }

  @ViewBuilder private func ranking(_ player: WatchProfile) -> some View {
    if player.rank != nil || player.points != nil {
      VStack(alignment: .leading, spacing: 3) {
        Text(player.division ?? "SAPA").font(.system(size: 10, weight: .bold)).tracking(0.5)
        HStack(alignment: .firstTextBaseline, spacing: 5) {
          if let rank = player.rank {
            Text("#\(rank)").font(.system(size: 25, weight: .bold, design: .rounded))
          }
          Spacer(minLength: 0)
          if let points = player.points { Text(points.formatted() + " pts").font(.caption.bold()) }
        }.monospacedDigit().lineLimit(1).minimumScaleFactor(0.72)
        if let movement = player.change(at: Date()) {
          Label(movement + " places", systemImage: movement.hasPrefix("Up") ? "arrow.up.right" : "arrow.down.right")
            .font(.system(size: 10, weight: .medium))
        }
      }.padding(10).foregroundStyle(.white).background(WatchTheme.ink, in: RoundedRectangle(cornerRadius: 14))
    }
  }

  private func record(_ career: WatchProfile.Career) -> some View {
    VStack(alignment: .leading, spacing: 7) {
      heading("CAREER")
      HStack(spacing: 8) {
        ZStack {
          Circle().stroke(WatchTheme.border, lineWidth: 5)
          if let rate = career.winRate {
            Circle().trim(from: 0, to: rate).stroke(WatchTheme.accent, style: StrokeStyle(lineWidth: 5, lineCap: .round))
              .rotationEffect(.degrees(-90))
            Text(rate.formatted(.percent.precision(.fractionLength(0)))).font(.system(size: 13, weight: .bold))
          }
        }.frame(width: 44, height: 44).padding(3)
        VStack(alignment: .leading, spacing: 3) {
          Text("\(career.played) played").font(.system(size: 13, weight: .bold))
          Text("\(career.wins)W  \(career.losses)L").font(.system(size: 12, weight: .semibold))
        }.lineLimit(1).minimumScaleFactor(0.75)
      }.accessibilityElement(children: .ignore)
        .accessibilityLabel("\(career.played) played, \(career.wins) wins, \(career.losses) losses")
      if !career.form.isEmpty {
        heading("RECENT FORM")
        HStack(spacing: 4) {
          ForEach(Array(career.form.enumerated()), id: \.offset) { _, mark in
            Text(String(mark)).font(.system(size: 11, weight: .bold))
              .frame(width: 21, height: 21).foregroundStyle(mark == "W" ? Color.white : WatchTheme.ink)
              .background(mark == "W" ? WatchTheme.accent : WatchTheme.surface, in: Circle())
              .accessibilityLabel(mark == "W" ? "Win" : "Loss")
          }
        }
      }
      Text("Saved " + Date(timeIntervalSince1970: career.at / 1000).formatted(date: .abbreviated, time: .omitted))
        .font(.system(size: 10)).foregroundStyle(WatchTheme.muted)
    }.gameCard()
  }

  @ViewBuilder private func results(_ player: WatchProfile) -> some View {
    if player.results.isEmpty {
      Text("No published results yet.").font(.caption).gameCard()
    }
    ForEach(player.results.indices, id: \.self) { index in
      let result = player.results[index]
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          Text(result.won ? "WON" : "LOST").font(.system(size: 10, weight: .heavy)).tracking(1)
          Spacer(minLength: 2)
          if let at = result.at {
            Text(Date(timeIntervalSince1970: at / 1000), format: .dateTime.day().month(.abbreviated)).font(.caption2)
          }
        }.foregroundStyle(result.won ? WatchTheme.accent : WatchTheme.muted)
        if !result.score.isEmpty {
          Text(result.score).font(.system(size: 21, weight: .bold, design: .rounded))
            .monospacedDigit().minimumScaleFactor(0.7).lineLimit(2)
        }
        if result.summary { Text("Match total").font(.caption2) }
        if result.retired { Text("Retirement").font(.caption2) }
        Text("vs " + result.opponents).font(.caption.bold())
        Text([result.title, result.round].compactMap { $0 }.joined(separator: " · "))
          .font(.caption2).foregroundStyle(WatchTheme.muted)
      }.gameCard()
    }
  }

  @ViewBuilder private func awards(_ player: WatchProfile) -> some View {
    heading("EVENT POINTS")
    if player.awards.isEmpty {
      Text("Points appear when published by SAPA.").font(.caption).foregroundStyle(WatchTheme.muted)
    } else {
      ForEach(player.awards.indices, id: \.self) { index in
        let award = player.awards[index]
        VStack(alignment: .leading, spacing: 2) {
          Text(award.points.formatted() + " pts").font(.headline).foregroundStyle(WatchTheme.accent)
          Text(award.title).font(.caption.bold())
          if let date = award.date { Text(date).font(.caption2).foregroundStyle(WatchTheme.muted) }
        }.gameCard()
      }
    }
  }

  @ViewBuilder private func milestones(_ player: WatchProfile) -> some View {
    if let goals = player.career?.milestones, !goals.isEmpty {
      heading("MILESTONES")
      ForEach(goals, id: \.self) { goal in
        Label(goal, systemImage: "trophy.fill").font(.caption.bold()).foregroundStyle(WatchTheme.accent)
      }
    }
  }
  private func heading(_ title: String) -> some View {
    Text(title).font(.system(size: 10, weight: .bold)).tracking(1).foregroundStyle(WatchTheme.muted)
  }
  private func stat(_ label: String, _ value: String) -> some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(label).font(.caption2).foregroundStyle(WatchTheme.muted)
      Text(value).font(.caption.bold())
    }
  }
}
