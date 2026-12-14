import Foundation
import Security
import WebKit

// Keep blocking Keychain calls off the UI thread, serializing edits across tabs.
private actor WorkspaceSecrets {
  static let shared = WorkspaceSecrets()

  func perform(_ action: String, key: String, value: String?) throws -> String {
    // Use the local login keychain, including in ad-hoc signed development builds.
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "app.prismterm.desktop.workspace.v1",
      kSecAttrAccount as String: key,
      kSecAttrSynchronizable as String: false,
    ]
    switch action {
    case "get":
      var lookup = query
      lookup[kSecReturnData as String] = true
      lookup[kSecMatchLimit as String] = kSecMatchLimitOne
      var result: CFTypeRef?
      let status = SecItemCopyMatching(lookup as CFDictionary, &result)
      if status == errSecItemNotFound { return "" }
      guard status == errSecSuccess, let bytes = result as? Data, bytes.count <= 4096,
        let text = String(data: bytes, encoding: .utf8)
      else { throw VaultFailure() }
      return text
    case "put":
      guard let value, value.utf8.count <= 4096 else { throw VaultFailure() }
      let bytes = Data(value.utf8)
      var item = query
      item[kSecValueData as String] = bytes
      item[kSecAttrLabel as String] = "Terminal Prism workspace"
      var status = SecItemAdd(item as CFDictionary, nil)
      if status == errSecDuplicateItem {
        status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: bytes] as CFDictionary)
      }
      guard status == errSecSuccess else { throw VaultFailure() }
    case "delete":
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { throw VaultFailure() }
    default:
      throw VaultFailure()
    }
    return "ok"
  }

  private struct VaultFailure: Error {}
}

final class WorkspaceVault: NSObject, WKScriptMessageHandlerWithReply {
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void
  ) {
    guard message.frameInfo.isMainFrame,
      let source = message.frameInfo.request.url, source.isFileURL,
      source.standardizedFileURL.path == root.appendingPathComponent("index.html").standardizedFileURL.path,
      let body = message.body as? [String: String],
      let action = body["action"], ["get", "put", "delete"].contains(action),
      let key = body["key"], key.utf8.count == 64,
      key.utf8.allSatisfy({ (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) })
    else {
      replyHandler(nil, "Invalid workspace Keychain request")
      return
    }
    Task { @MainActor in
      do {
        let result = try await WorkspaceSecrets.shared.perform(action, key: key.lowercased(), value: body["value"])
        replyHandler(result, nil)
      } catch {
        replyHandler(nil, "Workspace Keychain access failed. Check that your login keychain is unlocked and access is allowed.")
      }
    }
  }
}
