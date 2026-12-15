import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

/// A line of text read on a page, with its box in the page's unit square (origin at the bottom left, as Vision gives it).
public struct RecognizedLine: Equatable, Sendable {
    public let text: String
    public let box: CGRect

    public init(text: String, box: CGRect) {
        self.text = text
        self.box = box
    }
}

/// A scan ready to send: a searchable PDF and its page count.
public struct ScannedDocument: Sendable {
    public let pdf: Data
    public let pages: Int
}

public enum ScanError: Error {
    case noPages
    case unreadablePage
    case pdfFailed
}

private let pageWidth: CGFloat = 612
private let maxSide = 2000
private let jpegQuality = 0.6

/// Turns the scanned pages into a searchable PDF: every page is shrunk to at most 2000 px and stored as JPEG, and the text read on the device lies invisible over it, so the PDF can be searched and its text copied.
public func makeDocument(from images: [CGImage]) throws -> ScannedDocument {
    guard !images.isEmpty else { throw ScanError.noPages }
    let pages = try images.map { image -> (CGImage, [RecognizedLine]) in
        guard let page = jpegPage(image) else { throw ScanError.unreadablePage }
        return (page, try recognizeLines(in: page))
    }
    guard let pdf = searchablePDF(pages) else { throw ScanError.pdfFailed }
    return ScannedDocument(pdf: pdf, pages: pages.count)
}

/// Reads the text of a page on the device, in Spanish and English.
public func recognizeLines(in image: CGImage) throws -> [RecognizedLine] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["es-ES", "en-US"]
    request.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { observation in
        observation.topCandidates(1).first.map { RecognizedLine(text: $0.string, box: observation.boundingBox) }
    }
}

/// The page shrunk to at most `maxSide` pixels and backed by JPEG data, which a PDF context embeds as is.
func jpegPage(_ image: CGImage) -> CGImage? {
    let scale = min(1, CGFloat(maxSide) / CGFloat(max(image.width, image.height)))
    let width = max(1, Int((CGFloat(image.width) * scale).rounded()))
    let height = max(1, Int((CGFloat(image.height) * scale).rounded()))
    guard let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { return nil }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let shrunk = context.makeImage() else { return nil }

    let jpeg = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(jpeg as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(destination, shrunk, [kCGImageDestinationLossyCompressionQuality as String: jpegQuality] as CFDictionary)
    guard CGImageDestinationFinalize(destination), let provider = CGDataProvider(data: jpeg as CFData) else { return nil }
    return CGImage(jpegDataProviderSource: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
}

func searchablePDF(_ pages: [(CGImage, [RecognizedLine])]) -> Data? {
    let data = NSMutableData()
    var mediaBox = CGRect(x: 0, y: 0, width: pageWidth, height: pageWidth)
    guard let consumer = CGDataConsumer(data: data as CFMutableData), let context = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else { return nil }
    for (image, lines) in pages {
        let box = CGRect(x: 0, y: 0, width: pageWidth, height: pageWidth * CGFloat(image.height) / CGFloat(image.width))
        let boxData = withUnsafeBytes(of: box) { Data($0) } as CFData
        context.beginPDFPage([kCGPDFContextMediaBox as String: boxData] as CFDictionary)
        context.draw(image, in: box)
        context.setTextDrawingMode(.invisible)
        lines.forEach { draw($0, over: box, in: context) }
        context.endPDFPage()
    }
    context.closePDF()
    return data as Data
}

private func draw(_ line: RecognizedLine, over page: CGRect, in context: CGContext) {
    let frame = CGRect(x: line.box.minX * page.width, y: line.box.minY * page.height, width: line.box.width * page.width, height: line.box.height * page.height)
    guard frame.width > 1, frame.height > 1 else { return }
    let font = CTFontCreateWithName("Helvetica" as CFString, frame.height * 0.8, nil)
    let text = NSAttributedString(string: line.text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
    let ctLine = CTLineCreateWithAttributedString(text)
    let natural = CGFloat(CTLineGetTypographicBounds(ctLine, nil, nil, nil))
    context.saveGState()
    context.textMatrix = .identity
    context.translateBy(x: frame.minX, y: frame.minY + frame.height * 0.2)
    if natural > 0 { context.scaleBy(x: frame.width / natural, y: 1) }
    context.textPosition = .zero
    CTLineDraw(ctLine, context)
    context.restoreGState()
}
