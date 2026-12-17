import Foundation
import ImageIO
import UniformTypeIdentifiers

// Downsample while decoding so a large wallpaper never becomes a full-size
// bitmap in each tab. Re-encode without the source path or camera metadata.
func wallpaperJPEG(_ url: URL) -> String? {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
  let options: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: 2560
  ]
  let data = NSMutableData()
  guard let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
    let output = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
  else { return nil }
  let settings = [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary
  CGImageDestinationAddImage(output, bitmap, settings)
  guard CGImageDestinationFinalize(output), data.length <= 6 * 1024 * 1024 else { return nil }
  return data.base64EncodedString()
}
