@main
struct ShareBridgeCheck {
  static func main() {
    let host = ["shareState", "shareInput", "shareResize", "shareEnd"]
    let tab = ["shareStart", "shareAction", "shareFrame"]
    for op in host + tab + ["shareUnknown"] {
      for isHost in [true, false] {
        let allowed = (isHost ? host : tab).contains(op)
        precondition(allowsShareMessage(op, sender: 9, view: 9, isHost: isHost) == allowed, op)
        precondition(!allowsShareMessage(op, sender: 1, view: 9, isHost: isHost), op)
        precondition(!allowsShareMessage(op, sender: nil, view: 9, isHost: isHost), op)
      }
    }
    print("PASS window share host and tab message routing")
  }
}
