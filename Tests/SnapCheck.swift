import CoreGraphics
import Foundation

@main
struct SnapCheck {
  struct Cases: Decodable {
    struct Layout: Decodable {
      let name: String
      let edge: String
      let bounds: [CGFloat]
      let anchor: [CGFloat]
      let incoming: [CGFloat]
      let expected: [[CGFloat]]
    }
    struct Hit: Decodable {
      let point: [CGFloat]
      let moving: [CGFloat]?
      let edge: String?
    }
    let layouts: [Layout]
    let hits: [Hit]
  }

  static func rect(_ v: [CGFloat]) -> CGRect {
    CGRect(x: v[0], y: v[1], width: v[2], height: v[3])
  }

  static func main() throws {
    let data = try Data(contentsOf: URL(fileURLWithPath: "Tests/window-snap.json"))
    let cases = try JSONDecoder().decode(Cases.self, from: data)
    for c in cases.layouts {
      let result = SnapEdge(rawValue: c.edge)!.frames(
        anchor: rect(c.anchor), incoming: CGSize(width: c.incoming[0], height: c.incoming[1]),
        bounds: rect(c.bounds), minimum: CGSize(width: 480, height: 280))
      precondition(result.anchor == rect(c.expected[0]), c.name)
      precondition(result.incoming == rect(c.expected[1]), c.name)
      precondition(result.anchor.flippedScreenY.flippedScreenY == result.anchor)
      precondition(result.incoming.flippedScreenY.maxY == -result.incoming.minY)
    }
    for c in cases.hits {
      let hit = SnapEdge.near(CGPoint(x: c.point[0], y: c.point[1]),
                              anchor: CGRect(x: 100, y: 100, width: 600, height: 400),
                              moving: c.moving.map(rect))
      precondition(hit?.rawValue == c.edge, "Incorrect edge at \(c.point)")
    }
    print("PASS \(cases.layouts.count) snap layouts and \(cases.hits.count) edge targets")
  }
}
