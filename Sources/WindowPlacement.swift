import AppKit

struct WindowPlacement: Codable {
  struct Display: Codable, Equatable {
    let id: String?
    let frame: CGRect
    let scale: CGFloat

    static func describe(_ screen: NSScreen) -> Display {
      let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
      let uuid = number.flatMap { CGDisplayCreateUUIDFromDisplayID($0.uint32Value)?.takeRetainedValue() }
      return Display(id: uuid.map { CFUUIDCreateString(nil, $0) as String },
                     frame: screen.frame, scale: screen.backingScaleFactor)
    }
  }

  let frame: CGRect
  let displays: [Display]

  // Compare the entire desktop, independent of the order in which displays were detected.
  // Use current work areas when fitting the frame, since the Dock can move or auto-hide.
  func screenIndex(on current: [Display]) -> Int? {
    guard displays.count == current.count, displays.allSatisfy(current.contains),
          frame.origin.x.isFinite, frame.origin.y.isFinite else { return nil }
    var best: Int?
    var area: CGFloat = 0
    for (index, display) in current.enumerated() {
      let overlap = display.frame.intersection(frame)
      if !overlap.isEmpty && overlap.width * overlap.height > area {
        best = index
        area = overlap.width * overlap.height
      }
    }
    return best
  }

  func save(_ key: String, in defaults: UserDefaults = .standard) {
    if let data = try? PropertyListEncoder().encode(self) {
      defaults.set(data, forKey: key)
    }
  }

  static func load(_ key: String, from defaults: UserDefaults = .standard) -> WindowPlacement? {
    if let data = defaults.data(forKey: key),
       let saved = try? PropertyListDecoder().decode(Self.self, from: data),
       saved.frame.width.isFinite, saved.frame.height.isFinite, !saved.frame.isEmpty {
      return saved
    }
    // Versions through 0.4.6 saved just a width and height.
    guard let pair = defaults.array(forKey: key) as? [Double], pair.count == 2,
          pair.allSatisfy({ $0.isFinite && $0 > 0 }) else { return nil }
    return Self(frame: CGRect(x: 0, y: 0, width: pair[0], height: pair[1]), displays: [])
  }

  static func fit(_ frame: CGRect, minimum: CGSize, to screen: CGRect) -> CGRect {
    var rect = frame
    rect.size.width = min(max(rect.width, minimum.width), screen.width)
    rect.size.height = min(max(rect.height, minimum.height), screen.height)
    rect.origin.x = max(screen.minX, min(screen.maxX - rect.width, rect.minX))
    rect.origin.y = max(screen.minY, min(screen.maxY - rect.height, rect.minY))
    return rect
  }
}
