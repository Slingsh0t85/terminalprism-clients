import AppKit
import ImageIO
import UniformTypeIdentifiers

enum ImagePaste {
  static let types: [NSPasteboard.PasteboardType] = [
    .png, .tiff, .init(UTType.jpeg.identifier), .init(UTType.heic.identifier),
    .init(UTType.webP.identifier)
  ]

  static func validHost(_ host: String) -> Bool {
    let parts = host.split(separator: "@", omittingEmptySubsequences: false)
    guard parts.count <= 2, let name = parts.last, name.utf8.count <= 255 else { return false }
    if parts.count == 2,
      parts[0].range(of: #"\A[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,63}\z"#, options: .regularExpression) == nil
    { return false }
    var address = in6_addr()
    return name.range(of: #"\A[a-zA-Z0-9_][a-zA-Z0-9_.-]*\z"#, options: .regularExpression) != nil
      || (!name.utf8.contains(0) && inet_pton(AF_INET6, String(name), &address) == 1)
  }

  // Render only the first frame and leave clipboard metadata behind.
  static func png(_ bytes: Data) -> Data? {
    guard bytes.count <= 128 * 1024 * 1024,
      let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 4096
    ]
    let data = NSMutableData()
    guard let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
      let output = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(output, bitmap, nil)
    guard CGImageDestinationFinalize(output), data.length <= 16 * 1024 * 1024 else { return nil }
    return data as Data
  }

  // Only locally generated ASCII goes into the remote command or back into the PTY.
  // A second SSH channel keeps binary data out of the interactive shell and tmux.
  struct Upload {
    let directory = "/tmp/prism-" + UUID().uuidString
    var path: String { directory + "/image.png" }

    func arguments(host: String, size: Int) -> [String] {
      let command = """
        sh -c 'umask 077
        mkdir \(directory) || exit 1
        if cat > \(path) && [ "$(wc -c < \(path))" -eq \(size) ]; then
          echo \(directory)
        else
          rm -f \(path)
          rmdir \(directory)
          exit 1
        fi'
        """
      return ["-T", "-x", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
              "-o", "ConnectTimeout=10", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no",
              "-o", "PermitLocalCommand=no", "-o", "RemoteCommand=none", "--", host, command]
    }

    func send(_ png: Data, host: String, process: Process, ssh: URL = URL(fileURLWithPath: "/usr/bin/ssh")) -> Bool {
      guard ImagePaste.validHost(host), !png.isEmpty else { return false }
      let input = Pipe(), receipt = Pipe()
      let writer = input.fileHandleForWriting
      // Authentication can fail before SSH reads a single byte.
      guard fcntl(writer.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else { return false }
      process.executableURL = ssh
      process.arguments = arguments(host: host, size: png.count)
      process.standardInput = input
      process.standardOutput = receipt
      process.standardError = FileHandle.nullDevice
      do { try process.run() } catch { return false }
      let timeout = DispatchWorkItem { if process.isRunning { process.terminate() } }
      DispatchQueue.global().asyncAfter(deadline: .now() + 45, execute: timeout)
      defer { timeout.cancel() }
      let written = (try? writer.write(contentsOf: png)) != nil
      try? writer.close()
      process.waitUntilExit()
      guard written, process.terminationStatus == 0 else { return false }
      let reader = receipt.fileHandleForReading
      // Do not wait on descriptors inherited by a persistent SSH master.
      guard fcntl(reader.fileDescriptor, F_SETFL, O_NONBLOCK) == 0,
        let data = try? reader.read(upToCount: 8192) else { return false }
      return data.suffix(directory.utf8.count + 1) == Data((directory + "\n").utf8)
    }
  }
}
