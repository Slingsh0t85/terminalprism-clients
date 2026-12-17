import Foundation

// WorkspaceVault references the app resource root only when handling a WebKit
// message. These checks exercise pure validation without touching the Keychain.
let root = URL(fileURLWithPath: "/")

@main
struct VaultCheck {
  static func main() throws {
    let key = String(repeating: "a", count: 64)
    let verifier = String(repeating: "_", count: 22) + "." + String(repeating: "-", count: 43)
    func valid(_ fields: [String: Any]) -> Bool {
      var record = fields
      record["key"] = key
      let raw = try! JSONSerialization.data(withJSONObject: record)
      return validWorkspaceCredential(String(decoding: raw, as: UTF8.self), key: key)
    }
    precondition(!valid([:]))
    precondition(validWorkspaceCredential(#"{"key":"\#(key)"}"#, key: key, reading: true))
    precondition(valid(["pinVerifier": verifier]))
    let bad: [Any] = [NSNull(), false, 123456, "", [verifier], verifier + "\n",
      verifier.replacingOccurrences(of: ".", with: "/"), verifier.dropLast().description]
    for value in bad { precondition(!valid(["pinVerifier": value])) }
    precondition(!valid(["pin": "123456"]))
    precondition(!validWorkspaceCredential("{}", key: key))
    precondition(!validWorkspaceCredential("invalid", key: key))
    precondition(!valid(["label": String(repeating: "🚀", count: 1024)]))
    print("PASS workspace Keychain validation")
  }
}
