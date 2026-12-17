// A window link runs in a separate renderer. Only that renderer can forward
// viewer requests. The core checks control permission, selection and stream.
func allowsShareMessage(_ op: String, sender: Int?, view: Int, isHost: Bool) -> Bool {
  guard sender == view else { return false }
  switch op {
  case "shareState", "shareInput", "shareResize", "shareEnd": return isHost
  case "shareStart", "shareAction", "shareFrame": return !isHost
  default: return false
  }
}
