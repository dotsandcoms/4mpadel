import SwiftUI

/// Mirrors the phone's lightBrand tokens in src/theme/tokens.ts.
enum WatchTheme {
  static let page = MatchDayPalette.page
  static let card = Color.white
  static let surface = Color(red: 237/255, green: 240/255, blue: 235/255)
  static let ink = MatchDayPalette.ink
  static let muted = MatchDayPalette.muted
  static let accent = MatchDayPalette.action
  static let border = Color(red: 220/255, green: 226/255, blue: 218/255)
  static let danger = MatchDayPalette.alert
}

extension View {
  func watchPage() -> some View {
    foregroundStyle(WatchTheme.ink)
      .containerBackground(WatchTheme.page, for: .navigation)
      .toolbarBackground(WatchTheme.page, for: .navigationBar)
      .toolbarBackground(.visible, for: .navigationBar)
      .toolbarColorScheme(.light, for: .navigationBar)
  }
}
