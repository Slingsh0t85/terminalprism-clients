// Run on macOS with swift Tests/FontAudit.swift [path/to/optional-font.ttf ...].
// Additional fonts are registered only in this test process. No font files are copied.
import AppKit
import CoreText

for path in CommandLine.arguments.dropFirst() {
  let url = URL(fileURLWithPath: path)
  var error: Unmanaged<CFError>?
  guard CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error) else {
    fatalError("Cannot register \(path): \(String(describing: error?.takeRetainedValue()))")
  }
}

let manager = NSFontManager.shared
let ascii = Array(UInt16(32)...UInt16(126))
let digits = (48 - 32)..<(58 - 32)
let cap = 72 - 32 // H
// Render directly by glyph ID so a fallback face cannot make an incomplete font pass.
func checkInk(_ font: CTFont, glyphs: [CGGlyph], cell: CGFloat, scale: Int) -> String? {
  let side = Int(CTFontGetSize(font)) * scale * 2 + 4
  let origin = side / 4
  let end = origin + Int(ceil(cell * CGFloat(scale)))
  let pixels = side * side
  var seen = Set<Data>()
  for index in "0123456789OIlH".utf8 {
    var glyph = glyphs[Int(index) - 32]
    var point = CGPoint(x: CGFloat(origin) / CGFloat(scale), y: CGFloat(side / 3) / CGFloat(scale))
    var bitmap = Data(count: pixels)
    bitmap.withUnsafeMutableBytes { buffer in
      let ctx = CGContext(data: buffer.baseAddress, width: side, height: side,
        bitsPerComponent: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(),
        bitmapInfo: CGImageAlphaInfo.none.rawValue)!
      ctx.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
      ctx.setFillColor(gray: 1, alpha: 1)
      CTFontDrawGlyphs(font, &glyph, &point, 1, ctx)
    }
    guard seen.insert(bitmap).inserted else { return "identical digit or letter images" }
    var visible = false
    let overflow = bitmap.withUnsafeBytes { buffer -> Bool in
      for offset in 0..<pixels where buffer[offset] >= 32 {
        visible = true
        if index <= 57 && !(origin..<end).contains(offset % side) { return true }
      }
      return false
    }
    if overflow { return "digit ink outside cell" }
    if !visible { return "blank glyph image" }
  }
  return nil
}

func check(_ family: String, size: Int, weight: Int) -> String? {
  let px = CGFloat(size)
  let traits: NSFontTraitMask = weight >= 8 ? .boldFontMask : []
  guard let face = manager.font(withFamily: family, traits: traits, weight: weight, size: px),
    face.familyName == family
  else { return "unavailable face" }
  let font = face as CTFont
  var glyphs = [CGGlyph](repeating: 0, count: ascii.count)
  CTFontGetGlyphsForCharacters(font, ascii, &glyphs, ascii.count)
  var bounds = [CGRect](repeating: .zero, count: ascii.count)
  CTFontGetBoundingRectsForGlyphs(font, .horizontal, glyphs, &bounds, ascii.count)
  let missing = ascii.indices.filter { glyphs[$0] == 0 || ($0 != 0 && bounds[$0].isEmpty) }
  guard missing.isEmpty else { return "missing ASCII (\(missing.count))" }
  var advances = [CGSize](repeating: .zero, count: ascii.count)
  CTFontGetAdvancesForGlyphs(font, .horizontal, glyphs, &advances, ascii.count)
  let cell = advances[0].width
  guard cell > 0, advances.allSatisfy({ abs($0.width - cell) <= 0.001 }) else {
    return "variable advance"
  }
  guard abs(CTFontGetSlantAngle(font)) < 1 else { return "upright face is slanted" }
  guard Set(glyphs[digits]).count == 10 else { return "duplicate digit glyph" }
  // Allow curved glyph overshoot while rejecting old-style or undersized numbers.
  for box in bounds[digits] {
    guard (0.90...1.15).contains(box.height / bounds[cap].height),
      box.height >= px * 0.60, abs(box.minY) <= px * 0.05,
      box.minX >= -0.001, box.maxX <= cell + 0.001
    else { return "digit size, baseline or overhang" }
  }
  for scale in [1, 2] {
    if let issue = checkInk(font, glyphs: glyphs, cell: cell, scale: scale) {
      return "\(issue) at \(scale)×"
    }
  }
  return nil
}

func audit(_ family: String) -> String {
  if let issue = check(family, size: 14, weight: 5) { return issue }
  // AppKit chooses the closest installed face. Weight requests may resolve to the same face.
  for weight in [3, 5, 6, 8, 9] {
    for size in 8...60 {
      if let issue = check(family, size: size, weight: weight) {
        return "\(issue) at \(size)pt, weight \(weight)"
      }
    }
  }
  return "PASS"
}

for family in manager.availableFontFamilies.sorted() {
  print("\(family)\t\(audit(family))")
}
