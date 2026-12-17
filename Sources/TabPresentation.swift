import AppKit

// The front view owns input immediately. A transparent WebKit view can take
// several frames to draw, so leave the last painted tab behind it until then.
final class TabPresentation: NSView {
  var current: NSView? { subviews.last }
  private weak var painted: NSView?

  func select(_ view: NSView, alreadyPainted: Bool) {
    guard current !== view else { return }
    // Rapid new-tab requests can supersede a view that never drew a frame.
    for other in subviews where other !== view && (other !== painted || alreadyPainted) {
      other.removeFromSuperview()
    }
    if view.superview !== self {
      view.removeFromSuperview()
      view.frame = bounds
      view.autoresizingMask = [.width, .height]
      addSubview(view)
    }
    if alreadyPainted { painted = view }
  }

  func didPaint(_ view: NSView) {
    guard current === view else { return }
    painted = view
    for other in subviews where other !== view { other.removeFromSuperview() }
  }
}
