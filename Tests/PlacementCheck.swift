import Foundation

@main
struct PlacementCheck {
  static func main() throws {
    typealias Display = WindowPlacement.Display
    let main = Display(id: "main", frame: CGRect(x: 0, y: 0, width: 1512, height: 982), scale: 2)
    let left = Display(id: "left", frame: CGRect(x: -1920, y: -200, width: 1920, height: 1080), scale: 1)
    let frame = CGRect(x: -1350, y: -100, width: 900, height: 600)
    let saved = WindowPlacement(frame: frame, displays: [main, left])
    let suite = "PrismTests." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let key = "WindowSize.example"
    defaults.set([710.0, 500.0], forKey: key)
    let legacy = WindowPlacement.load(key, from: defaults)!
    precondition(legacy.frame.size == CGSize(width: 710, height: 500))
    precondition(legacy.screenIndex(on: [main]) == nil)
    saved.save(key, in: defaults)
    let loaded = WindowPlacement.load(key, from: defaults)!
    precondition(loaded.frame == frame)
    precondition(loaded.screenIndex(on: [main, left]) == 1)
    precondition(loaded.screenIndex(on: [left, main]) == 0)
    precondition(loaded.screenIndex(on: [main]) == nil)
    for changed in [
      Display(id: "other", frame: main.frame, scale: main.scale),
      Display(id: main.id, frame: main.frame, scale: 1),
      Display(id: main.id, frame: main.frame.offsetBy(dx: 0, dy: 30), scale: main.scale),
      Display(id: main.id, frame: main.frame.insetBy(dx: 10, dy: 10), scale: main.scale)
    ] {
      precondition(loaded.screenIndex(on: [changed, left]) == nil)
    }
    let outside = WindowPlacement(frame: frame.offsetBy(dx: -3000, dy: 0), displays: [left])
    precondition(outside.screenIndex(on: [left]) == nil)
    let crossing = WindowPlacement(frame: frame.offsetBy(dx: 750, dy: 0), displays: [main, left])
    precondition(crossing.screenIndex(on: [main, left]) == 1)
    let minimum = CGSize(width: 480, height: 280)
    precondition(WindowPlacement.fit(frame, minimum: minimum, to: left.frame) == frame)
    let usable = CGRect(x: -1920, y: -100, width: 1870, height: 940)
    let fit = WindowPlacement.fit(crossing.frame, minimum: minimum, to: usable)
    precondition(fit.maxX == usable.maxX && usable.contains(fit))
    precondition(WindowPlacement.fit(left.frame, minimum: minimum, to: usable) == usable)
    defaults.set(Data([0,1,2]), forKey: key)
    precondition(WindowPlacement.load(key, from: defaults) == nil)
    print("PASS display matching, frame restoration, bounds and legacy size migration")
  }
}
