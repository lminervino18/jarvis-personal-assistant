import CoreGraphics
import CoreText
import PDFKit
import XCTest
@testable import JarvisScan

final class ScannedDocumentTests: XCTestCase {
    private let receipt = ["FARMACIA DEL CENTRO", "COMPROBANTE 4821", "TOTAL 15300"]

    func testReadsTheTextOfAPage() throws {
        let lines = try recognizeLines(in: page(width: 1200, height: 1600, lines: receipt))
        let text = lines.map(\.text).joined(separator: "\n").uppercased()
        XCTAssertTrue(text.contains("COMPROBANTE 4821"), text)
        XCTAssertTrue(text.contains("FARMACIA"), text)
    }

    func testMakesASearchablePDFWithOnePagePerScan() throws {
        let document = try makeDocument(from: [
            page(width: 1200, height: 1600, lines: receipt),
            page(width: 1600, height: 1200, lines: ["SEGUNDA HOJA 77"]),
        ])
        let pdf = try XCTUnwrap(PDFDocument(data: document.pdf))
        XCTAssertEqual(document.pages, 2)
        XCTAssertEqual(pdf.pageCount, 2)
        let portrait = try XCTUnwrap(pdf.page(at: 0)?.bounds(for: .mediaBox))
        let landscape = try XCTUnwrap(pdf.page(at: 1)?.bounds(for: .mediaBox))
        XCTAssertEqual(portrait.height / portrait.width, 4.0 / 3.0, accuracy: 0.01)
        XCTAssertEqual(landscape.height / landscape.width, 3.0 / 4.0, accuracy: 0.01)
        let text = (pdf.string ?? "").uppercased()
        XCTAssertTrue(text.contains("COMPROBANTE 4821"), text)
        XCTAssertTrue(text.contains("SEGUNDA HOJA 77"), text)
    }

    func testShrinksBigPhotosAndStoresThemAsJPEG() throws {
        let photo = page(width: 3024, height: 4032, lines: receipt)
        let shrunk = try XCTUnwrap(jpegPage(photo))
        XCTAssertEqual(max(shrunk.width, shrunk.height), 2000)
        XCTAssertEqual(shrunk.width, 1500)
        let document = try makeDocument(from: [photo])
        XCTAssertLessThan(document.pdf.count, 1_000_000)
    }

    func testRefusesAScanWithoutPages() {
        XCTAssertThrowsError(try makeDocument(from: [])) { error in
            XCTAssertEqual(error as? ScanError, .noPages)
        }
    }

    private func page(width: Int, height: Int, lines: [String]) -> CGImage {
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        )!
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let size = CGFloat(width) / 16
        let font = CTFontCreateWithName("Helvetica-Bold" as CFString, size, nil)
        for (index, text) in lines.enumerated() {
            let attributed = NSAttributedString(string: text, attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1),
            ])
            context.textPosition = CGPoint(x: size, y: CGFloat(height) - size * CGFloat(2 + index * 2))
            CTLineDraw(CTLineCreateWithAttributedString(attributed), context)
        }
        return context.makeImage()!
    }
}
