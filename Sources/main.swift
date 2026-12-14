import AppKit
import WebKit

typealias Message = [String: Any]
let root = Bundle.main.resourceURL!
func json(_ object: Any) -> String {
  String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
}

// Local file views can have opaque origins and background-network restrictions.
// Expose only the two desktop operations, with no cookies or HTTP redirects.
final class PairingTransport: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  static let shared = PairingTransport()
  lazy var session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForResource = 12
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

final class PairingHandler: NSObject, WKScriptMessageHandlerWithReply {
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void
  ) {
    guard message.frameInfo.isMainFrame,
      let source = message.frameInfo.request.url, source.isFileURL,
      source.standardizedFileURL.path == root.appendingPathComponent("index.html").standardizedFileURL.path,
      let body = message.body as? [String: String],
      let action = body["action"], ["check", "disable"].contains(action),
      let room = body["room"], room.range(of: "^[A-Za-z0-9_-]{22}$", options: .regularExpression) != nil,
      let proof = body["proof"], proof.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
    else {
      replyHandler(nil, "Invalid desktop pairing request")
      return
    }
    var request = URLRequest(url: URL(string: "https://app.terminalprism.com/api/" + action)!)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    var payload = ["room": room, "proof": proof]
    if let phase = body["phase"], ["connect", "ready", "label", "offline", "unlock"].contains(phase) {
      payload["phase"] = phase
      if body["heartbeat"] == "1" { payload["heartbeat"] = "1" }
      if body["accountAccess"] == "1" { payload["accountAccess"] = "1" }
      if phase == "unlock", let requestID = body["requestId"], requestID.utf8.count == 22,
        let key = body["publicKey"], key.utf8.count == 87,
        let envelope = body["envelope"], envelope.utf8.count <= 600 {
        payload["requestId"] = requestID
        payload["publicKey"] = key
        payload["envelope"] = envelope
      }
      if phase == "label", let sealed = body["sealed"], sealed.utf8.count <= 1517 {
        payload["sealed"] = sealed
      }
    }
    request.httpBody = try? JSONSerialization.data(withJSONObject: payload)
    Task { @MainActor in
      do {
        let (data, response) = try await PairingTransport.shared.session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
          replyHandler(nil, "No HTTP response")
          return
        }
        guard http.statusCode == 200 else {
          replyHandler(nil, "HTTP \(http.statusCode)")
          return
        }
        guard data.count < 4096, let result = try JSONSerialization.jsonObject(with: data) as? Message else {
          replyHandler(nil, "Invalid pairing response")
          return
        }
        replyHandler(result, nil)
      } catch {
        replyHandler(nil, "Network error \((error as NSError).code)")
      }
    }
  }
}

final class ShellView: WKWebView {
  var tab = 0
  var isShareHost = false
  var loaded = false
  var pending: [Message] = []
  func send(_ m: Message) {
    if loaded { evaluateJavaScript("window.receive(\(json(m)))") } else { pending.append(m) }
  }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class TerminalWindow: NSWindow {
  var number = 0
  var active = 0
  var tabs: [Int] = []
  var shell: ShellView? { contentView?.subviews.first as? ShellView }
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }
  override func sendEvent(_ event: NSEvent) {
    // WebKit sometimes reserves control combinations for Cocoa editing.
    if event.type == .keyDown,
      event.modifierFlags.intersection([.command, .option, .control]) == .control,
      let value = event.charactersIgnoringModifiers?.lowercased().utf8.first,
      (97...122).contains(value) || (91...95).contains(value) || value == 32
    {
      shell?.send(["event": "control", "code": Int(value & 31)])
      return
    }
    super.sendEvent(event)
  }
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler,
  WKNavigationDelegate
{
  let core = Process()
  let input = Pipe()
  let output = Pipe()
  let writer = DispatchQueue(label: "app.prismterm.write")
  var windows = [Int: TerminalWindow]()
  var views = [Int: ShellView]()
  var cascade = NSPoint.zero
  var drag: (source: TerminalWindow, tab: Int, start: NSPoint, origin: NSPoint)?
  var dragging = false
  struct WindowDrop {
    let frame: NSRect
    var neighbor: (id: Int, frame: NSRect)?
  }
  var drops = [Int: WindowDrop]()
  var snapPanels = [NSPanel]()
  var highlighted: TerminalWindow?
  var preview: NSPanel?
  var quitting = false
  let fonts = NSFontManager.shared.availableFontFamilies.sorted()

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSWindow.allowsAutomaticWindowTabbing = false
    menu()
    core.executableURL = Bundle.main.executableURL!.deletingLastPathComponent()
      .appendingPathComponent("prism-core")
    if NSEvent.modifierFlags.contains(.shift) {
      var environment = ProcessInfo.processInfo.environment
      environment["PRISM_SKIP_STARTUP"] = "1"
      core.environment = environment
    }
    core.standardInput = input
    core.standardOutput = output
    do { try core.run() } catch {
      NSApp.presentError(error)
      NSApp.terminate(nil)
      return
    }
    DispatchQueue.global().async { [self] in
      var buf = Data()
      while true {
        let chunk = output.fileHandleForReading.availableData
        if chunk.isEmpty { break }
        buf.append(chunk)
        while let i = buf.firstIndex(of: 10) {
          let data = buf[..<i]
          if let obj = try? JSONSerialization.jsonObject(with: data) as? Message {
            DispatchQueue.main.async { self.handle(obj) }
          }
          buf.removeSubrange(...i)
        }
      }
      DispatchQueue.main.async { if !self.quitting { NSApp.terminate(nil) } }
    }
    NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDragged, .leftMouseUp]) { [weak self] e in
      self?.trackDrag(e)
      return e
    }
    NSApp.activate(ignoringOtherApps: true)
  }

  func post(_ m: Message) {
    let data = Data((json(m) + "\n").utf8)
    writer.async { [self] in try? input.fileHandleForWriting.write(contentsOf: data) }
  }
  func applicationWillTerminate(_ notification: Notification) {
    quitting = true
    try? input.fileHandleForWriting.close()
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    if windows.isEmpty { post(["op": "new", "window": true]) }
    return true
  }

  func fitWindow(_ window: TerminalWindow, to frame: NSRect) {
    // A small display may have less than two normal minimum widths or heights.
    window.minSize = NSSize(width: min(480, frame.width), height: min(280, frame.height))
    window.setFrame(frame, display: true)
  }

  func makeWindow(_ id: Int, active: Int) -> TerminalWindow {
    let w = TerminalWindow(
      contentRect: NSRect(x: 0, y: 0, width: 950, height: 590),
      styleMask: [.titled, .miniaturizable, .closable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    w.number = id
    w.isReleasedWhenClosed = false
    w.delegate = self
    w.minSize = NSSize(width: 480, height: 280)
    w.titlebarAppearsTransparent = true
    w.titleVisibility = .hidden
    w.titlebarSeparatorStyle = .none
    w.isMovable = false
    w.collectionBehavior.insert(.fullScreenPrimary)
    w.backgroundColor = NSColor(srgbRed: 0.075, green: 0.082, blue: 0.11, alpha: 1)
    w.appearance = NSAppearance(named: .darkAqua)
    if let drop = drops.removeValue(forKey: active) {
      if let neighbor = drop.neighbor, let anchor = windows[neighbor.id] {
        fitWindow(anchor, to: neighbor.frame)
      }
      fitWindow(w, to: drop.frame)
    } else if cascade == .zero {
      w.center()
      cascade = NSPoint(x: w.frame.minX + 24, y: w.frame.maxY - 24)
    } else {
      cascade = w.cascadeTopLeft(from: cascade)
    }
    windows[id] = w
    return w
  }
  func makeView(_ id: Int, frame: NSRect) -> ShellView {
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = .nonPersistent()
    if #available(macOS 14.0, *) { cfg.preferences.inactiveSchedulingPolicy = .none }
    cfg.userContentController.add(self, name: "prism")
    cfg.userContentController.addScriptMessageHandler(PairingHandler(), contentWorld: .page, name: "prismPair")
    cfg.userContentController.addScriptMessageHandler(WorkspaceVault(), contentWorld: .page, name: "prismVault")
    let view = ShellView(frame: frame, configuration: cfg)
    view.tab = id
    view.navigationDelegate = self
    view.setValue(false, forKey: "drawsBackground")
    view.autoresizingMask = [.width, .height]
    views[id] = view
    view.send(["event": "init", "id": id, "platform": "mac", "fonts": fonts])
    view.loadFileURL(root.appendingPathComponent("index.html"), allowingReadAccessTo: root)
    return view
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let local =
      action.request.url?.standardizedFileURL.path
      == root.appendingPathComponent("index.html").standardizedFileURL.path
    decisionHandler(local && action.navigationType == .other ? .allow : .cancel)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    guard let shell = webView as? ShellView else { return }
    if shell.isShareHost {
      post(["op":"shareEnd", "id":shell.tab, "reason":"Window sharing stopped. Enable it again to reconnect."])
      return
    }
    post(["op": "linked", "id": shell.tab, "value": false])
    let alert = NSAlert()
    alert.messageText = "The terminal renderer stopped."
    alert.informativeText = "Close this tab to end its shell."
    alert.runModal()
    post(["op": "close", "id": shell.tab])
  }
  // Placement applies to the new windows once. Subsequent tab and profile updates leave them alone.
  func placeWorkspace(_ placement: Message, _ window: TerminalWindow, _ key: Int, _ bounds: NSRect) {
    guard let list = placement["windows"] as? [Message],
      let i = list.firstIndex(where: { $0["id"] as? Int == key }) else { return }
    var rect = window.frame
    switch placement["layout"] as? String {
    case "saved":
      guard let frame = list[i]["frame"] as? [String: Double], let x = frame["x"], let y = frame["y"],
        let w = frame["width"], let h = frame["height"], w > 0, h > 0 else { return }
      rect = NSRect(x: x, y: y, width: w, height: h)
    case "tile":
      let cols = Int(ceil(sqrt(Double(list.count))))
      let rows = (list.count + cols - 1) / cols
      let width = bounds.width / CGFloat(cols), height = bounds.height / CGFloat(rows)
      rect = NSRect(x: bounds.minX + CGFloat(i % cols) * width,
        y: bounds.maxY - CGFloat(i / cols + 1) * height, width: width, height: height).insetBy(dx: 3, dy: 3)
    default: return
    }
    let screen = NSScreen.screens.first(where: { NSMouseInRect(NSPoint(x:rect.midX,y:rect.midY),$0.frame,false) })?.visibleFrame ?? bounds
    rect.size.width = min(max(rect.width, window.minSize.width), screen.width)
    rect.size.height = min(max(rect.height, window.minSize.height), screen.height)
    rect.origin.x = max(screen.minX, min(screen.maxX - rect.width, rect.minX))
    rect.origin.y = max(screen.minY, min(screen.maxY - rect.height, rect.minY))
    window.setFrame(rect, display: false)
  }
  func handle(_ m: Message) {
    guard m["event"] as? String == "layout", let list = m["windows"] as? [Message],
      let tabs = m["tabs"] as? [String: Message]
    else {
      if let id = m["id"] as? Int {
        if m["event"] as? String == "shareHost" {
          let host = makeView(id, frame: NSRect(x: 0, y: 0, width: 1, height: 1))
          host.isShareHost = true
        }
        views[id]?.send(m)
      }
      return
    }
    let focus = m["focus"] as? Int
    let bounds = (NSApp.keyWindow?.screen ?? NSScreen.main)?.visibleFrame
    let placement = m["placement"] as? Message
    refreshWorkspaceMenu(m["settings"] as? Message)
    for item in list {
      let id = item["id"] as! Int
      let active = item["active"] as! Int
      let isNew = windows[id] == nil
      let w = windows[id] ?? makeWindow(id, active: active)
      if isNew, let placement, let bounds { placeWorkspace(placement, w, id, bounds) }
      let t = tabs[String(active)]!
      let name = item["name"] as! String
      let tab = t["name"] as! String
      w.title = !name.isEmpty ? name : (!tab.isEmpty ? tab : (t["title"] as! String))
      w.tabs = item["tabs"] as! [Int]
      let container = w.contentView!
      for k in w.tabs where views[k] == nil { _ = makeView(k, frame: container.bounds) }
      let view = views[active]!
      if w.shell !== view {
        w.shell?.removeFromSuperview()
        view.removeFromSuperview()
        view.frame = container.bounds
        container.addSubview(view)
        w.makeFirstResponder(view)
      }
      w.active = active
      if isNew && focus != active { w.orderFront(nil) }
      if focus == active {
        if w.isMiniaturized { w.deminiaturize(nil) }
        w.makeKeyAndOrderFront(nil)
        w.makeFirstResponder(view)
      }
    }
    if placement != nil, let focus, let target = windows.values.first(where: { $0.active == focus }) {
      target.makeKeyAndOrderFront(nil)
    }
    drops = drops.filter { tabs[String($0.key)] != nil }
    for (k, w) in windows where !list.contains(where: { $0["id"] as? Int == k }) {
      w.delegate = nil
      w.close()
      windows.removeValue(forKey: k)
    }
    let hosts = Set(list.compactMap { ($0["share"] as? Message)?["host"] as? Int })
    for (k, v) in views {
      if tabs[String(k)] == nil && !hosts.contains(k) {
        if v.isShareHost {
          v.send(["event":"shareEnd"])
          // Allow the closing renderer to finish its asynchronous revoke request.
          DispatchQueue.main.asyncAfter(deadline: .now() + 3) { _ = v.isLoading }
        }
        v.configuration.userContentController.removeScriptMessageHandler(forName: "prism")
        v.removeFromSuperview()
        views.removeValue(forKey: k)
      } else {
        v.send(m)
      }
    }
  }
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if let w = sender as? TerminalWindow {
      if w.shell?.loaded == true {
        w.shell?.send(["event": "action", "action": "closeWindow"])
      } else {
        post(["op": "closeWindow", "id": w.active])
      }
    }
    return false
  }
  func windowDidBecomeKey(_ notification: Notification) {
    (notification.object as? TerminalWindow)?.shell?.send(["event": "focus"])
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, let v = message.webView as? ShellView,
      let m = message.body as? Message, let op = m["op"] as? String
    else { return }
    let w = v.window as? TerminalWindow
    if op.hasPrefix("share") && (m["id"] as? Int != v.tab ||
       v.isShareHost != ["shareState", "shareInput", "shareEnd"].contains(op)) { return }
    switch op {
    case "loaded":
      v.loaded = true
      v.pending.forEach { v.send($0) }
      v.pending = []
    case "captureWorkspace":
      var frames = [String:Message]()
      for (key, window) in windows {
        let f = window.frame
        frames[String(key)] = ["x":f.minX, "y":f.minY, "width":f.width, "height":f.height]
      }
      post(["op":op, "id":v.tab, "frames":frames])
    case "browser":
      if let raw = m["url"] as? String, let url = URL(string: raw),
        url.scheme == "https", url.user == nil, url.password == nil,
        url.fragment?.hasPrefix("enable=") == true
      {
        NSWorkspace.shared.open(url)
      }
    case "copy":
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(m["text"] as? String ?? "", forType: .string)
    case "paste":
      v.send(["event": "paste", "text": NSPasteboard.general.string(forType: .string) ?? ""])
    case "drag":
      if let w = w, NSEvent.pressedMouseButtons & 1 != 0 {
        drag = (w, m["tab"] as? Int ?? 0, NSEvent.mouseLocation, w.frame.origin)
      }
    case "zoom": w?.zoom(nil)
    case "debug": NSLog("Prism: %@", m["text"] as? String ?? "")
    default: post(m)
    }
  }

  func showSnap(_ drop: WindowDrop?) {
    guard let drop, let neighbor = drop.neighbor else {
      for panel in snapPanels { panel.orderOut(nil) }
      return
    }
    for (i, rect) in [neighbor.frame, drop.frame].enumerated() {
      if snapPanels.count <= i {
        let panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.ignoresMouseEvents = true
        panel.level = .floating
        panel.hasShadow = false
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.contentView?.wantsLayer = true
        let layer = panel.contentView?.layer
        let color = NSColor.controlAccentColor
        layer?.backgroundColor = color.withAlphaComponent(i == 0 ? 0.08 : 0.22).cgColor
        layer?.borderColor = color.withAlphaComponent(0.9).cgColor
        layer?.borderWidth = 2
        layer?.cornerRadius = 10
        snapPanels.append(panel)
      }
      let panel = snapPanels[i]
      panel.setFrame(rect.insetBy(dx: 2, dy: 2), display: true)
      if !panel.isVisible { panel.orderFrontRegardless() }
    }
  }

  func snapDrop(at point: NSPoint, source: TerminalWindow, moving: Bool,
                candidates: [TerminalWindow]) -> WindowDrop? {
    guard !source.styleMask.contains(.fullScreen) else { return nil }
    let cursor = CGPoint(x: point.x, y: -point.y)
    for anchor in candidates {
      if anchor === source && moving { continue }
      guard !anchor.styleMask.contains(.fullScreen),
        let screen = anchor.screen,
        screen.frame.contains(point),
        let edge = SnapEdge.near(cursor, anchor: anchor.frame.flippedScreenY,
                                 moving: moving ? source.frame.flippedScreenY : nil)
      else { continue }
      let frames = edge.frames(anchor: anchor.frame.flippedScreenY, incoming: source.frame.size,
                               bounds: screen.visibleFrame.flippedScreenY,
                               minimum: NSSize(width: 480, height: 280))
      return WindowDrop(frame: frames.incoming.flippedScreenY,
                        neighbor: (anchor.number, frames.anchor.flippedScreenY))
    }
    return nil
  }

  func trackDrag(_ event: NSEvent) {
    guard let d = drag else { return }
    let p = NSEvent.mouseLocation
    let dx = p.x - d.start.x
    let dy = p.y - d.start.y
    let end = event.type == .leftMouseUp
    defer {
      if end {
        drag = nil
        dragging = false
        preview?.close()
        preview = nil
        showSnap(nil)
        highlighted?.shell?.send(["event": "drop", "show": false])
        highlighted = nil
      }
    }
    if !dragging && hypot(dx, dy) < 5 { return }
    dragging = true
    let w = d.source
    let moving = w.tabs.count == 1 || d.tab == 0
    if moving {
      w.setFrameOrigin(NSPoint(x: d.origin.x + dx, y: d.origin.y + dy))
    } else if !end {
      if preview == nil {
        let panel = NSPanel(
          contentRect: NSRect(x: 0, y: 0, width: 138, height: 30),
          styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.ignoresMouseEvents = true
        panel.level = .floating
        panel.backgroundColor = .clear
        panel.isOpaque = false
        let label = NSTextField(labelWithString: "↗   Move tab")
        label.alignment = .center
        label.textColor = .white
        label.font = .systemFont(ofSize: 14, weight: .medium)
        label.frame = NSRect(x: 0, y: 6, width: 138, height: 20)
        panel.contentView?.wantsLayer = true
        panel.contentView?.layer?.backgroundColor = NSColor.darkGray.cgColor
        panel.contentView?.layer?.cornerRadius = 10
        panel.contentView?.addSubview(label)
        panel.orderFrontRegardless()
        preview = panel
      }
      preview?.setFrameOrigin(NSPoint(x: p.x + 9, y: p.y - 37))
    }
    // A tab aimed at the centre still merges. A drop near an edge tiles instead.
    guard d.tab != 0, w.tabs.contains(d.tab) else { return }
    let visible = NSApp.orderedWindows.compactMap { $0 as? TerminalWindow }.filter {
      $0.isVisible && !$0.isMiniaturized && $0.isOnActiveSpace && (!moving || $0 !== w)
    }
    let under = visible.first { $0.frame.contains(p) }
    let inStrip = under.map { $0.frame.maxY - p.y < 48 } ?? false
    let reorder = inStrip && (under?.frame.maxY ?? 0) - p.y > 9
    let snap = reorder ? nil : snapDrop(at: p, source: w, moving: moving,
                                        candidates: under.map { [$0] } ?? visible)
    let target = snap == nil && (under !== w || inStrip) ? under : nil
    if !end {
      showSnap(snap)
      if snap != nil { preview?.orderOut(nil) }
      else if preview?.isVisible == false { preview?.orderFrontRegardless() }
    }
    if highlighted !== target {
      highlighted?.shell?.send(["event": "drop", "show": false])
      target?.shell?.send(["event": "drop", "show": true])
      highlighted = target
    }
    if end {
      if let snap {
        if moving {
          if let neighbor = snap.neighbor, let anchor = windows[neighbor.id] {
            fitWindow(anchor, to: neighbor.frame)
          }
          fitWindow(w, to: snap.frame)
        } else {
          drops[d.tab] = snap
          post(["op": "place", "id": d.tab, "target": 0])
        }
      } else if let target = target {
        target.shell?.send([
          "event": "place", "tab": d.tab, "target": target.number, "x": p.x - target.frame.minX,
          "y": target.frame.maxY - p.y,
        ])
      } else if !moving && !w.frame.contains(p) {
        var rect = w.frame
        rect.origin = NSPoint(x: p.x - 120, y: p.y + 20 - rect.height)
        if let bounds = NSScreen.screens.first(where: { $0.frame.contains(p) })?.visibleFrame {
          rect.size.width = min(rect.width, bounds.width)
          rect.size.height = min(rect.height, bounds.height)
          rect.origin.x = max(bounds.minX, min(rect.minX, bounds.maxX - rect.width))
          rect.origin.y = max(bounds.minY, min(rect.minY, bounds.maxY - rect.height))
        }
        drops[d.tab] = WindowDrop(frame: rect)
        post(["op": "place", "id": d.tab, "target": 0])
      }
    }
  }

  var workspaceMenu: NSMenu?
  var workspaceItems = [String]()
  func refreshWorkspaceMenu(_ settings: Message?) {
    guard let menu = workspaceMenu else { return }
    let list = settings?["workspaces"] as? [Message] ?? []
    let keys = list.map { ($0["id"] as? String ?? "") + "|" + ($0["name"] as? String ?? "") }
    if keys == workspaceItems { return }
    workspaceItems = keys
    while menu.numberOfItems > 1 { menu.removeItem(at: 1) }
    if !list.isEmpty { menu.addItem(.separator()) }
    for (index, ws) in list.enumerated() {
      guard let key = ws["id"] as? String, let name = ws["name"] as? String else { continue }
      let item = menu.addItem(withTitle:name, action:#selector(openWorkspace(_:)), keyEquivalent:index < 9 ? String(index + 1) : "")
      item.target = self
      item.keyEquivalentModifierMask = [.command, .shift]
      item.representedObject = key
    }
  }
  @objc func openWorkspace(_ item: NSMenuItem) {
    guard let key = item.representedObject as? String else { return }
    let tab = (NSApp.keyWindow as? TerminalWindow)?.active ?? windows.values.first?.active ?? 0
    post(["op":"launchWorkspace", "id":tab, "key":key])
  }
  @objc func action(_ item: NSMenuItem) {
    guard let name = item.representedObject as? String else { return }
    if let w = NSApp.keyWindow as? TerminalWindow {
      w.shell?.send(["event": "action", "action": name])
    } else if ["new", "fresh", "tab"].contains(name) {
      post(["op": "new", "window": true])
    }
  }
  func menu() {
    let bar = NSMenu()
    func group(_ title: String) -> NSMenu {
      let m = NSMenu(title: title)
      let i = NSMenuItem()
      i.submenu = m
      bar.addItem(i)
      return m
    }
    func item(
      _ m: NSMenu, _ title: String, _ op: String, _ key: String,
      _ flags: NSEvent.ModifierFlags = .command
    ) {
      let i = m.addItem(withTitle: title, action: #selector(action(_:)), keyEquivalent: key)
      i.keyEquivalentModifierMask = flags
      i.target = self
      i.representedObject = op
    }
    let shift: NSEvent.ModifierFlags = [.command, .shift]
    let app = group("Prism")
    app.addItem(
      withTitle: "About Prism", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
      keyEquivalent: "")
    item(app, "Profiles…", "profiles", ",")
    app.addItem(.separator())
    app.addItem(
      withTitle: "Hide Prism", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(
      withTitle: "Quit Prism", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let file = group("Shell")
    item(file, "New Tab", "tab", "t")
    item(file, "New Window", "new", "n")
    item(file, "New Default Window", "fresh", "n", shift)
    item(file, "New tmux Tab", "tmux", "t", shift)
    file.addItem(.separator())
    item(file, "Rename Tab…", "rename", "i")
    item(file, "Name Window…", "windowName", "i", shift)
    item(file, "Move Tab to New Window", "split", "d", shift)
    item(file, "Enable Remotely…", "link", "l", shift)
    file.addItem(.separator())
    item(file, "Close Tab", "close", "w")
    item(file, "Close Window", "closeWindow", "w", shift)
    let saved = group("Workspaces")
    workspaceMenu = saved
    item(saved, "Saved Workspaces…", "workspaces", "b", shift)
    let edit = group("Edit")
    for (title, sel, key) in [
      ("Undo", "undo:", "z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"),
      ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a"),
    ] {
      edit.addItem(withTitle: title, action: NSSelectorFromString(sel), keyEquivalent: key)
    }
    item(edit, "Find…", "find", "f")
    item(edit, "Clear Scrollback", "clear", "k")
    let view = group("View")
    item(view, "Switch Session…", "sessions", "p", shift)
    item(view, "Change Profile…", "picker", "p")
    item(view, "Larger Text", "larger", "=")
    item(view, "Smaller Text", "smaller", "-")
    item(view, "Actual Size", "reset", "0")
    item(view, "Next Tab", "next", "]", shift)
    item(view, "Previous Tab", "prev", "[", shift)
    let window = group("Window")
    window.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
    window.addItem(withTitle: "Zoom", action: #selector(NSWindow.zoom(_:)), keyEquivalent: "")
    NSApp.windowsMenu = window
    NSApp.mainMenu = bar
  }
}
let application = NSApplication.shared
let delegate = App()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
