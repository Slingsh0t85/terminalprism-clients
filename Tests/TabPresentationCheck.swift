import AppKit

@main
struct TabPresentationCheck {
  @MainActor static func main() {
    let surface = TabPresentation(frame: NSRect(x: 0, y: 0, width: 900, height: 600))
    let original = NSView(), next = NSView(), last = NSView()
    surface.select(original, alreadyPainted: false)
    surface.didPaint(original)
    surface.select(next, alreadyPainted: false)
    precondition(surface.subviews == [original, next])
    precondition(surface.current === next && next.frame == surface.bounds)
    precondition(surface.hitTest(NSPoint(x: 20, y: 20)) === next)

    // Switching again during startup keeps the last visible frame. A late
    // callback from the superseded renderer must leave the new pair alone.
    surface.select(last, alreadyPainted: false)
    surface.didPaint(next)
    precondition(surface.subviews == [original, last] && next.superview == nil)
    surface.setFrameSize(NSSize(width: 740, height: 460))
    precondition(original.frame == surface.bounds && last.frame == surface.bounds)
    surface.didPaint(last)
    precondition(surface.subviews == [last] && original.superview == nil)
    surface.select(original, alreadyPainted: true)
    precondition(surface.subviews == [original])

    for _ in 0..<100 {
      surface.select(NSView(), alreadyPainted: false)
      precondition(surface.subviews.count == 2 && surface.subviews.first === original)
    }
    surface.select(original, alreadyPainted: true)
    precondition(surface.subviews == [original])

    let detached = TabPresentation(frame: NSRect(x: 0, y: 0, width: 540, height: 360))
    surface.select(next, alreadyPainted: false)
    detached.select(next, alreadyPainted: false)
    surface.didPaint(next)
    detached.didPaint(next)
    precondition(surface.subviews == [original] && detached.subviews == [next])
    precondition(next.frame == detached.bounds)
    print("PASS cold tab, rapid changes, stale callbacks, resize, reselect and detach")
  }
}
