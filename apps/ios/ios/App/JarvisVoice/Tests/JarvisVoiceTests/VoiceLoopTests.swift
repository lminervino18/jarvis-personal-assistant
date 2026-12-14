import XCTest
@testable import JarvisVoice

private final class Recorder: VoiceLoopHandlers {
    var events: [String] = []
    var frames: [[Int16]] = []
    var accept = true

    func voiceStarted(duringPlayback: Bool) -> Bool {
        events.append(duringPlayback ? "start-over-reply" : "start")
        return accept
    }

    func voiceFrame(_ frame: [Int16]) { frames.append(frame) }
    func voiceHint() { events.append("hint") }
    func voicePaused() { events.append("pause") }
    func voiceResumed() { events.append("resume") }
    func voiceConfirmed() { events.append("confirmed") }
    func voiceEnded() { events.append("end") }
}

final class VoiceLoopTests: XCTestCase {
    private var recorder = Recorder()
    private lazy var loop = VoiceLoop(handlers: recorder, detectors: probabilityDetectors)

    private func feed(_ frame: [Int16], _ count: Int) {
        for _ in 0..<count { loop.push(frame) }
    }

    func testStartsWithPreRollStreamsAndEndsAfterTheLongSilence() {
        feed(probability(0.05), 40)
        feed(probability(0.9), 20)
        XCTAssertEqual(recorder.events, ["start"])
        XCTAssertTrue(loop.capturing)
        XCTAssertEqual(recorder.frames.count, 25)
        feed(probability(0.05), 200)
        XCTAssertEqual(recorder.events, ["start", "hint", "pause", "end"])
        XCTAssertFalse(loop.capturing)
    }

    func testKeepsTheQuietFramesThatPrecededTheSpeech() {
        feed(probability(0.05), 40)
        feed(probability(0.9), 10)
        XCTAssertEqual(recorder.frames.count, 15)
        XCTAssertEqual(recorder.frames.first, probability(0.05))
    }

    func testDoesNotStartWhenTheTurnIsRejected() {
        recorder.accept = false
        feed(probability(0.05), 40)
        feed(probability(0.9), 10)
        XCTAssertEqual(recorder.events.first, "start")
        XCTAssertFalse(loop.capturing)
        XCTAssertTrue(recorder.frames.isEmpty)
    }

    func testCancelDropsTheUtteranceWithoutAnEnd() {
        feed(probability(0.9), 20)
        loop.cancel()
        feed(probability(0.05), 250)
        XCTAssertEqual(recorder.events, ["start"])
        XCTAssertFalse(loop.capturing)
    }

    func testReportsPausesAndResumesInsideOneUtterance() {
        feed(probability(0.9), 20)
        feed(probability(0.05), 25)
        feed(probability(0.9), 10)
        feed(probability(0.05), 25)
        XCTAssertEqual(recorder.events, ["start", "hint", "pause", "resume", "hint", "pause"])
        feed(probability(0.05), 160)
        XCTAssertEqual(recorder.events.last, "end")
    }

    func testSpeechOverTheReplyIsACandidateConfirmedOnlyWhenItLasts() {
        loop.setPlaying(true)
        feed(probability(0.9), 15)
        XCTAssertEqual(recorder.events, ["start-over-reply"])
        feed(probability(0.05), 25)
        XCTAssertEqual(recorder.events, ["start-over-reply", "hint", "pause"])
        loop.cancel()
        feed(probability(0.9), 40)
        XCTAssertEqual(recorder.events, ["start-over-reply", "hint", "pause", "start-over-reply", "confirmed"])
    }

    func testIgnoresShortNoise() {
        feed(probability(0.3), 50)
        feed(probability(0.9), 5)
        feed(probability(0.05), 10)
        XCTAssertEqual(recorder.events, [])
    }

    func testLevelFollowsTheWebScale() {
        XCTAssertEqual(level(of: [Int16](repeating: 0, count: 320)), 0)
        XCTAssertEqual(level(of: [Int16](repeating: 32767, count: 320)), 1, accuracy: 0.001)
        XCTAssertEqual(level(of: [Int16](repeating: 328, count: 320)), 1.0 / 3, accuracy: 0.01)
    }
}
