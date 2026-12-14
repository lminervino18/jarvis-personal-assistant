import XCTest
@testable import JarvisVoice

final class SpeechVadTests: XCTestCase {
    private func run(_ vad: SpeechVad, _ probability: Float, _ ms: Int) -> [SpeechDecision] {
        stride(from: 0, to: ms, by: 20).map { _ in vad.push(probability) }.filter { ![SpeechDecision.idle, .pending, .speech].contains($0) }
    }

    func testStartsAfterVoicedTimeHintsAt250AndPausesAt450() {
        let vad = SpeechVad()
        XCTAssertEqual(run(vad, 0.9, 200), [.start])
        XCTAssertEqual(run(vad, 0.1, 240), [])
        XCTAssertEqual(run(vad, 0.1, 20), [.hint])
        XCTAssertEqual(run(vad, 0.1, 180), [])
        XCTAssertEqual(run(vad, 0.1, 20), [.pause])
    }

    func testResumesWhenTheOwnerTalksAgainBeforeThePause() {
        let vad = SpeechVad()
        _ = run(vad, 0.9, 300)
        XCTAssertEqual(run(vad, 0.1, 300), [.hint])
        XCTAssertEqual(run(vad, 0.9, 40), [.resume])
        XCTAssertEqual(run(vad, 0.1, 460), [.hint, .pause])
    }

    func testResumesAfterAPauseOnlyOnRealVoice() {
        let vad = SpeechVad()
        _ = run(vad, 0.9, 300)
        _ = run(vad, 0.1, 460)
        XCTAssertEqual(run(vad, 0.9, 40), [])
        XCTAssertEqual(run(vad, 0.1, 40), [])
        XCTAssertEqual(run(vad, 0.9, 100), [.resume])
        XCTAssertEqual(vad.voicedTotalMs, 400)
    }

    func testEndsOnlyAfterALongSilence() {
        let vad = SpeechVad()
        _ = run(vad, 0.9, 300)
        XCTAssertEqual(run(vad, 0.1, 3400), [.hint, .pause])
        XCTAssertEqual(run(vad, 0.1, 100), [.end])
    }

    func testKeepsALongTurnGoingWhileTheOwnerTalks() {
        let vad = SpeechVad()
        _ = run(vad, 0.9, 200)
        XCTAssertEqual(run(vad, 0.9, 60_000), [])
    }
}
