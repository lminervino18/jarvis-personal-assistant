import XCTest
@testable import JarvisVoice

final class SileroTests: XCTestCase {
    func testGivesTheWebModelsProbabilityWindowByWindow() throws {
        let model = try Silero.bundled()
        let samples = try golden()
        let expected = try JSONDecoder().decode([Float].self, from: fixture("silero-golden", "json"))
        for (index, want) in expected.enumerated() {
            let window = samples[(index * 512)..<((index + 1) * 512)].map { Float($0) / 32768 }
            XCTAssertEqual(model.probability(window), want, accuracy: 1e-4, "window \(index)")
        }
        XCTAssertGreaterThan(expected.max() ?? 0, 0.9)
    }

    func testStartsOverAfterAReset() throws {
        let model = try Silero.bundled()
        let samples = try golden()
        let windows = (0..<20).map { index in samples[(index * 512)..<((index + 1) * 512)].map { Float($0) / 32768 } }
        let first = windows.map(model.probability)
        model.reset()
        XCTAssertEqual(windows.map(model.probability), first)
    }

    func testReadsTwentyMillisecondFramesInFullWindows() throws {
        let samples = try golden()
        let reference = try Silero.bundled()
        let detector = SileroDetector(model: try Silero.bundled())
        var latest: Float = 0
        for start in stride(from: 0, to: 512 * 10, by: 320) {
            latest = detector.push(Array(samples[start..<min(start + 320, 512 * 10)]))
        }
        let windows = (0..<10).map { index in samples[(index * 512)..<((index + 1) * 512)].map { Float($0) / 32768 } }
        XCTAssertEqual(latest, windows.map(reference.probability).last ?? -1, accuracy: 1e-6)
    }

    private func golden() throws -> [Int16] {
        let data = try fixture("silero-golden", "pcm")
        var samples = [Int16](repeating: 0, count: data.count / 2)
        _ = samples.withUnsafeMutableBytes { data.copyBytes(to: $0) }
        return samples
    }

    private func fixture(_ name: String, _ ext: String) throws -> Data {
        let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: ext, subdirectory: "fixtures"))
        return try Data(contentsOf: url)
    }
}
