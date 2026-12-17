import Foundation
import ImageIO

@main
struct ImagePasteCheck {
  static func main() throws {
    for host in ["nbfs", "dev@host.example", "_alias-1", "user@::1", "2001:db8::1"] {
      precondition(ImagePaste.validHost(host), host)
    }
    for host in ["", "-F", "foo bar", "a@b@c", "@host", "a@", "x\n", "x;id", "user@-o",
                 "example.com:42", "a$(id)", "::1\0bad", "a'"] {
      precondition(!ImagePaste.validHost(host), host)
    }
    let bytes = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")!
    let png = ImagePaste.png(bytes)!
    precondition(png.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]))
    precondition(ImagePaste.png(Data("not an image".utf8)) == nil)

    let fm = FileManager.default
    let folder = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try fm.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? fm.removeItem(at: folder) }
    let ssh = folder.appendingPathComponent("ssh")
    func stub(_ body: String) throws {
      try ("#!/bin/sh\n" + body + "\n").write(to: ssh, atomically: true, encoding: .utf8)
      try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: ssh.path)
    }
    try stub("""
      while [ "$1" != "--" ]; do shift || exit 1; done
      [ "$2" = dev@host ] || exit 1
      exec /bin/sh -c "$3"
      """)
    let upload = ImagePaste.Upload()
    precondition(upload.send(png, host: "dev@host", process: Process(), ssh: ssh))
    defer { try? fm.removeItem(atPath: upload.directory) }
    let received = try Data(contentsOf: URL(fileURLWithPath: upload.path))
    precondition(received == png)
    for path in [upload.directory, upload.path] {
      let attributes = try fm.attributesOfItem(atPath: path)
      precondition((attributes[.posixPermissions] as! Int) & 0o077 == 0)
    }
    // Exclusive creation prevents replacement. Unexpected stdout is never pasted.
    precondition(!upload.send(png, host: "dev@host", process: Process(), ssh: ssh))
    try stub("cat >/dev/null; echo unexpected")
    precondition(!upload.send(png, host: "host", process: Process(), ssh: ssh))
    try stub("exit 255")
    precondition(!upload.send(Data(count: 2_000_000), host: "host", process: Process(), ssh: ssh))
    print("PASS image conversion, SSH arguments, private file, receipt and failed transfers")
  }
}
