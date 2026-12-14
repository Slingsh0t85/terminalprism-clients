import CoreGraphics
import Foundation

// All geometry here uses screen coordinates with Y increasing downwards.
// AppKit converts at the boundary so displays above or left of the main one work too.
enum SnapEdge: String {
  case left, right, top, bottom

  static func near(_ point: CGPoint, anchor: CGRect, moving: CGRect? = nil) -> SnapEdge? {
    let x = point.x, y = point.y
    var best: (edge: SnapEdge, distance: CGFloat)?
    func consider(_ edge: SnapEdge, _ distance: CGFloat) {
      if distance >= -28 && distance <= 72 && abs(distance) < (best?.distance ?? .infinity) {
        best = (edge, abs(distance))
      }
    }
    if y >= anchor.minY && y <= anchor.maxY {
      consider(.left, anchor.minX - x)
      consider(.right, x - anchor.maxX)
    }
    if x >= anchor.minX && x <= anchor.maxX {
      // Leave the rest of the title strip available for tab reordering.
      if y <= anchor.minY + 9 { consider(.top, anchor.minY - y) }
      consider(.bottom, y - anchor.maxY)
    }
    if let best { return best.edge }
    // A separated window can also be brought alongside by its frame edge.
    guard let moving else { return nil }
    if min(anchor.maxY, moving.maxY) - max(anchor.minY, moving.minY) >= 60 {
      if abs(moving.maxX - anchor.minX) <= 18 { return .left }
      if abs(moving.minX - anchor.maxX) <= 18 { return .right }
    }
    if min(anchor.maxX, moving.maxX) - max(anchor.minX, moving.minX) >= 100 {
      if abs(moving.maxY - anchor.minY) <= 18 { return .top }
      if abs(moving.minY - anchor.maxY) <= 18 { return .bottom }
    }
    return nil
  }

  func frames(anchor: CGRect, incoming: CGSize, bounds: CGRect, minimum: CGSize)
    -> (anchor: CGRect, incoming: CGRect)
  {
    let horizontal = self == .left || self == .right
    let before = self == .left || self == .top
    let start = horizontal ? bounds.minX : bounds.minY
    let space = horizontal ? bounds.width : bounds.height
    var a = horizontal ? anchor.width : anchor.height
    var b = horizontal ? incoming.width : incoming.height
    if a + b > space {
      let limit = min(horizontal ? minimum.width : minimum.height, floor(space / 2))
      a = min(max(floor(space * a / (a + b)), limit), space - limit)
      b = space - a
    }
    let origin = horizontal ? anchor.minX : anchor.minY
    let first = max(start, min(origin - (before ? b : 0), start + space - a - b))
    let posA = first + (before ? b : 0), posB = first + (before ? 0 : a)
    if horizontal {
      let h1 = min(anchor.height, bounds.height), h2 = min(incoming.height, bounds.height)
      let y = max(bounds.minY, min(anchor.minY, bounds.maxY - max(h1, h2)))
      return (CGRect(x: posA, y: y, width: a, height: h1),
              CGRect(x: posB, y: y, width: b, height: h2))
    }
    let w1 = min(anchor.width, bounds.width), w2 = min(incoming.width, bounds.width)
    let x = max(bounds.minX, min(anchor.minX, bounds.maxX - max(w1, w2)))
    return (CGRect(x: x, y: posA, width: w1, height: a),
            CGRect(x: x, y: posB, width: w2, height: b))
  }
}

extension CGRect {
  var flippedScreenY: CGRect { CGRect(x: minX, y: -maxY, width: width, height: height) }
}
