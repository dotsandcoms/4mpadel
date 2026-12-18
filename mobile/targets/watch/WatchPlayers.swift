import SwiftUI

struct WatchAvatar: View {
  let player: WidgetPlayer
  var size: CGFloat = 26
  @State private var portrait: (url: String, image: CGImage)?

  var body: some View {
    Group {
      if let portrait, portrait.url == player.photo {
        Image(decorative: portrait.image, scale: 1).resizable().scaledToFill()
      } else {
        Text(player.name == "TBC" ? "?" : player.initials)
          .font(.system(size: size * 0.39, weight: .bold)).foregroundStyle(WatchTheme.ink)
      }
    }
    .frame(width: size, height: size).background(WatchTheme.surface).clipShape(Circle())
    .overlay(Circle().strokeBorder(.white.opacity(0.9), lineWidth: 1))
    .overlay(alignment: .bottomTrailing) {
      if let flag = player.flag, !flag.isEmpty {
        Text(flag).font(.system(size: max(10, size * 0.42))).fixedSize()
          .offset(x: 2, y: 3)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel([player.me == true ? "You" : player.name, player.flag ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
    .task(id: player.photo) {
      portrait = nil
      guard let url = player.photo, let image = await ScheduleArtwork.load(url, maxPixels: 80),
            !Task.isCancelled else { return }
      portrait = (url, image)
    }
  }
}

struct WatchPlayerRow: View {
  let name: String
  let image: String?
  var flag: String?
  var me = false
  var body: some View {
    HStack(spacing: 7) {
      WatchAvatar(player: WidgetPlayer(name: name, flag: flag, photo: image, me: me))
      Text(me ? "You" : name).lineLimit(2).font(.caption.bold()).minimumScaleFactor(0.8)
        .accessibilityHidden(true)
    }.accessibilityElement(children: .combine)
  }
}

struct WatchLineup: View {
  let teams: [[WidgetPlayer]]
  var expanded = false
  var body: some View {
    let layout = expanded ? AnyLayout(VStackLayout(spacing: 2)) : AnyLayout(HStackLayout(spacing: 4))
    layout {
      ForEach(teams.indices, id: \.self) { index in
        if index > 0 {
          HStack(spacing: 4) {
            if expanded { rule }
            Text("VS").font(.system(size: 9, weight: .heavy)).opacity(0.8).accessibilityLabel("versus")
            if expanded { rule }
          }
        }
        HStack(alignment: .top, spacing: 4) {
          ForEach(teams[index].indices, id: \.self) { slot in
            let player = teams[index][slot]
            if expanded {
              VStack(spacing: 2) {
                WatchAvatar(player: player, size: 30)
                Text(player.me == true ? "You" : player.name).font(.system(size: 11, weight: .semibold))
                  .multilineTextAlignment(.center).lineLimit(2).minimumScaleFactor(0.85).accessibilityHidden(true)
              }.frame(maxWidth: .infinity)
            } else {
              WatchAvatar(player: player, size: 24)
            }
          }
        }
      }
    }.frame(maxWidth: .infinity)
  }

  private var rule: some View {
    Rectangle().fill(WatchTheme.border).frame(height: 1)
  }
}
