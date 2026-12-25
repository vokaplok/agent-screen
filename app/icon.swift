// Draws the app icon: a calm dark tile with four small screens, one of them amber (an agent waits for you).
// usage: icon <out.iconset dir>
import CoreGraphics
import ImageIO
import Foundation
import UniformTypeIdentifiers

func draw(_ px: Int) -> CGImage {
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let c = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let s = CGFloat(px) / 1024
    c.scaleBy(x: s, y: s)
    // macOS icon grid: 824 pt body inside 1024 canvas
    let body = CGRect(x: 100, y: 100, width: 824, height: 824)
    c.setShadow(offset: CGSize(width: 0, height: -10), blur: 28, color: CGColor(gray: 0, alpha: 0.35))
    c.addPath(CGPath(roundedRect: body, cornerWidth: 185, cornerHeight: 185, transform: nil))
    c.setFillColor(CGColor(srgbRed: 0.11, green: 0.11, blue: 0.125, alpha: 1))
    c.fillPath()
    c.setShadow(offset: .zero, blur: 0, color: nil)
    let gap: CGFloat = 44, pad: CGFloat = 150
    let w = (824 - pad * 2 + 100 - gap) / 2, h = w * 11 / 16
    let total = h * 2 + gap, y0 = 512 - total / 2
    for i in 0..<4 {
        let col = CGFloat(i % 2), row = CGFloat(1 - i / 2)
        let r = CGRect(x: 100 + pad - 50 + col * (w + gap), y: y0 + row * (h + gap), width: w, height: h)
        c.addPath(CGPath(roundedRect: r, cornerWidth: 34, cornerHeight: 34, transform: nil))
        if i == 0 { c.setFillColor(CGColor(srgbRed: 1.0, green: 0.70, blue: 0.25, alpha: 1)) }
        else { c.setFillColor(CGColor(srgbRed: 0.86, green: 0.86, blue: 0.88, alpha: 1)) }
        c.fillPath()
        // a header bar inside each screen
        let bar = CGRect(x: r.minX + 30, y: r.maxY - 62, width: r.width * 0.45, height: 24)
        c.addPath(CGPath(roundedRect: bar, cornerWidth: 12, cornerHeight: 12, transform: nil))
        c.setFillColor(i == 0 ? CGColor(srgbRed: 0.45, green: 0.27, blue: 0.0, alpha: 0.55) : CGColor(gray: 0.55, alpha: 0.6))
        c.fillPath()
    }
    return c.makeImage()!
}

let dir = CommandLine.arguments[1]
try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
for base in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(base)x\(base)" + (scale == 2 ? "@2x" : "") + ".png"
        let url = URL(fileURLWithPath: dir).appendingPathComponent(name) as CFURL
        let d = CGImageDestinationCreateWithURL(url, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(d, draw(base * scale), nil)
        CGImageDestinationFinalize(d)
    }
}
