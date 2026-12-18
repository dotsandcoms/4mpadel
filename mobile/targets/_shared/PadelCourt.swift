import SwiftUI

// Shared with the Watch and mirrored from lightBrand in src/theme/tokens.ts.
enum MatchDayPalette {
  static let ink = Color(red: 22/255, green: 37/255, blue: 31/255)
  static let label = Color(red: 52/255, green: 71/255, blue: 61/255)
  static let muted = Color(red: 82/255, green: 98/255, blue: 90/255)
  static let action = Color(red: 56/255, green: 96/255, blue: 24/255)
  static let page = Color(red: 245/255, green: 246/255, blue: 243/255)
  static let panel = Color(red: 229/255, green: 234/255, blue: 226/255)
  static let alert = Color(red: 183/255, green: 53/255, blue: 45/255)
  static let live = Color(red: 230/255, green: 133/255, blue: 119/255)
}

/// Small isometric diagram. Court identity comes only from the published label.
struct PadelCourt: View {
  let court: String
  let changed: Bool
  private var number: String? {
    let candidate = court.replacingOccurrences(of: #"(?i)^court\s*"#, with: "", options: .regularExpression)
    return !candidate.isEmpty && candidate.count <= 3 ? candidate : nil
  }

  var body: some View {
    GeometryReader { proxy in
      ZStack {
        Canvas { context, size in
          context.scaleBy(x: size.width / 230, y: size.height / 178)
          // Project a 20 x 10 m court into the plane of the card.
          func p(_ x: Double, _ y: Double, _ z: Double = 0) -> CGPoint {
            CGPoint(x: 12 + x * 6.6 + y * 7.4, y: 114 - x * 3.2 + y * 4.1 - z * 9)
          }
          func shape(_ points: [CGPoint], _ fill: Color, _ edge: Color = .clear, _ width: Double = 1) {
            var path = Path()
            path.addLines(points)
            if points.count > 2 { path.closeSubpath() }
            context.fill(path, with: .color(fill))
            context.stroke(path, with: .color(edge), lineWidth: width)
          }
          let steel = MatchDayPalette.ink
          shape([p(0,0),p(0,10),p(20,10),p(20,10,-0.8),p(0,10,-0.8),p(0,0,-0.8)], steel)
          shape([p(0,0),p(20,0),p(20,10),p(0,10)], MatchDayPalette.action, .white, 1.5)
          for x in [3.0, 17] { shape([p(x,0),p(x,10)], .clear, .white, 1.2) }
          shape([p(3,5),p(17,5)], .clear, .white, 1.2)
          func panel(_ x: Double, _ y: Double, _ dx: Double, _ dy: Double, _ height: Double, _ mesh: Bool) {
            let tint = MatchDayPalette.panel
            shape([p(x,y),p(x+dx,y+dy),p(x+dx,y+dy,height),p(x,y,height)],
                  tint.opacity(mesh ? 0.14 : 0.38), steel.opacity(0.88), 1.2)
            if mesh {
              for i in 1..<6 {
                let step = Double(i) / 6
                shape([p(x+step*dx,y+step*dy),p(x+step*dx,y+step*dy,height)], .clear, steel.opacity(0.5), 0.5)
              }
              for i in 1..<10 {
                let h = height * Double(i) / 10
                shape([p(x,y,h),p(x+dx,y+dy,h)], .clear, steel.opacity(0.55), 0.45)
              }
            } else {
              shape([p(x,y),p(x+dx*0.5,y+dy*0.5,height),p(x+dx*0.8,y+dy*0.8,height)], .white.opacity(0.21))
            }
          }
          for i in 0..<5 { panel(20,Double(i*2),0,2,4,false) }
          for side in [0.0, 10] {
            for i in 0..<10 where i != 4 && i != 5 {
              panel(Double(i*2),side,2,0,i < 2 || i >= 8 ? 4 : 3,i >= 2 && i < 8)
            }
          }
          shape([p(10,0),p(10,10),p(10,10,1),p(10,0,1)], steel.opacity(0.82))
          shape([p(10,0,1),p(10,10,1)], .clear, .white, 1.9)
          for i in 0..<5 { panel(0,Double(i*2),0,2,4,false) }
        }
        .shadow(color: .black.opacity(0.2), radius: 4, y: 4)
        if let number {
          let diameter = max(19, proxy.size.width * 0.17)
          Text(number).font(.system(size: diameter * 0.48, weight: .bold))
            .minimumScaleFactor(0.55).lineLimit(1).foregroundStyle(.white)
            .frame(width: diameter, height: diameter)
            .background(changed ? MatchDayPalette.alert : MatchDayPalette.ink, in: Circle())
            .overlay(Circle().stroke(.white, lineWidth: 1.3)).shadow(radius: 2, y: 2)
            .contentTransition(.numericText()).position(x: proxy.size.width * 0.65, y: proxy.size.height * 0.35)
        }
      }
    }.aspectRatio(230.0 / 178, contentMode: .fit).accessibilityHidden(true)
  }
}
