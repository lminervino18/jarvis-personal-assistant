import XCTest
@testable import JarvisVoice

private final class FakeLink: CallLink {
    var sent: [[String: Any]] = []
    var audio: [UUID] = []
    var up = true

    func send(_ message: [String: Any]) -> Bool {
        guard up else { return false }
        sent.append(message)
        return true
    }

    func sendAudio(turnId: UUID, pcm: Data) -> Bool {
        guard up else { return false }
        audio.append(turnId)
        return true
    }

    var types: [String] { sent.compactMap { $0["type"] as? String } }

    func last(_ type: String) -> [String: Any]? {
        sent.last { $0["type"] as? String == type }
    }
}

private final class FakeSpeaker: CallSpeaker {
    var turnId: UUID?
    var heardMs: Int? = 1200
    var chunks = 0
    var ducked = false
    var stops = 0
    var ended: UUID?

    func begin(turnId: UUID, sampleRate: Int) { self.turnId = turnId }
    func enqueue(turnId: UUID, pcm: Data) { if turnId == self.turnId { chunks += 1 } }
    func end(turnId: UUID) { ended = turnId }
    func stop() {
        turnId = nil
        stops += 1
    }
    func duck(_ ducked: Bool) { self.ducked = ducked }
}

private final class FakeTranscriber: CallTranscriber {
    var begun: [UUID] = []
    var frames = 0
    var checkpoints: [Bool] = []
    var cancels = 0

    func begin(turnId: UUID) { begun.append(turnId) }
    func feed(_ frame: [Int16]) { frames += 1 }
    func checkpoint(final: Bool, done: @escaping (String) -> Void) {
        checkpoints.append(final)
        done(final ? "Poneme una alarma a las siete" : "Poneme una alarma")
    }
    func cancel() { cancels += 1 }
}

final class CallSessionTests: XCTestCase {
    private let link = FakeLink()
    private let speaker = FakeSpeaker()
    private var phases: [CallStatus.Phase] = []
    private lazy var session = CallSession(link: link, speaker: speaker, detectors: probabilityDetectors) { [unowned self] status in
        if self.phases.last != status.phase { self.phases.append(status.phase) }
    }
    private let conversation = "6f1c0b8e-6f4a-4f8e-9a51-2b7e4f0c1d23"

    private func feed(_ frame: [Int16], _ count: Int) {
        for _ in 0..<count { session.microphone(frame) }
    }

    private func connect() {
        session.connected(conversationId: conversation, tts: true)
    }

    private func reply(_ turnId: UUID = UUID()) -> UUID {
        session.receive(["type": "state", "state": "speaking", "turnId": turnId.wire])
        session.receive(["type": "audio.begin", "turnId": turnId.wire, "format": ["encoding": "pcm_s16le", "sampleRate": 24000, "channels": 1] as [String: Any]])
        session.receiveAudio(turnId: turnId, pcm: Data(count: 960))
        return turnId
    }

    private var captured: UUID? {
        (link.last("audio.begin")?["turnId"] as? String).flatMap(UUID.init(uuidString:))
    }

    func testSaysTheOpenerOnceConnectedSoTheReplyIsSpoken() throws {
        session.say("Buen día. Contame cómo viene mi día.")
        XCTAssertNil(link.last("user.text"))
        connect()
        let opener = try XCTUnwrap(link.last("user.text"))
        XCTAssertEqual(opener["conversationId"] as? String, conversation)
        XCTAssertEqual(opener["text"] as? String, "Buen día. Contame cómo viene mi día.")
        XCTAssertEqual(opener["replyMode"] as? String, "voice")
        XCTAssertEqual(session.status.phase, .thinking)
        let turnId = try XCTUnwrap((opener["turnId"] as? String).flatMap(UUID.init(uuidString:)))
        _ = reply(turnId)
        XCTAssertEqual(speaker.turnId, turnId)
        XCTAssertEqual(session.status.phase, .speaking)
    }

    func testCutsTheReplyPlayingToSayTheNextOpener() throws {
        connect()
        let playing = reply()
        session.say("Cierro el día.")
        XCTAssertEqual(link.last("turn.cancel")?["turnId"] as? String, playing.wire)
        XCTAssertEqual(link.last("turn.cancel")?["reason"] as? String, "superseded")
        XCTAssertNil(speaker.turnId)
        XCTAssertEqual(link.last("user.text")?["text"] as? String, "Cierro el día.")
    }

    func testStreamsAnUtteranceAndLetsTheServerCloseItAtAPause() throws {
        connect()
        XCTAssertEqual(link.last("call.state")?["active"] as? Bool, true)
        feed(probability(0.05), 20)
        feed(probability(0.9), 20)
        let begin = try XCTUnwrap(link.last("audio.begin"))
        XCTAssertEqual(begin["conversationId"] as? String, conversation)
        XCTAssertEqual(begin["replyMode"] as? String, "voice")
        XCTAssertNil(begin["duringPlayback"])
        XCTAssertEqual(link.audio.count, 25)
        feed(probability(0.05), 25)
        XCTAssertEqual(link.sent.filter { $0["type"] as? String == "audio.pause" }.map { $0["tentative"] as? Bool }, [true, nil])
        let turnId = try XCTUnwrap(captured)
        session.receive(["type": "state", "state": "transcribing", "turnId": turnId.wire])
        let sentAudio = link.audio.count
        feed(probability(0.05), 10)
        XCTAssertEqual(link.audio.count, sentAudio)
        XCTAssertEqual(phases, [.connecting, .listening, .hearing, .thinking])
    }

    func testTranscribesOnThePhoneAndSendsTheWordsAtEveryPause() throws {
        let transcriber = FakeTranscriber()
        let session = CallSession(link: link, speaker: speaker, detectors: probabilityDetectors, transcriber: transcriber) { _ in }
        session.connected(conversationId: conversation, tts: true)
        for _ in 0..<20 { session.microphone(probability(0.05)) }
        for _ in 0..<20 { session.microphone(probability(0.9)) }
        let begin = try XCTUnwrap(link.last("audio.begin"))
        XCTAssertEqual(begin["transcriber"] as? String, "device")
        let turnId = try XCTUnwrap(captured)
        XCTAssertEqual(transcriber.begun, [turnId])
        XCTAssertEqual(transcriber.frames, link.audio.count)
        for _ in 0..<25 { session.microphone(probability(0.05)) }
        let words = link.sent.filter { $0["type"] as? String == "audio.transcript" }
        XCTAssertEqual(words.map { $0["text"] as? String }, ["Poneme una alarma", "Poneme una alarma"])
        XCTAssertEqual(words.map { $0["turnId"] as? String }, [turnId.wire, turnId.wire])
        let covered = words.compactMap { $0["audioMs"] as? Int }
        XCTAssertEqual(covered.count, 2)
        XCTAssertGreaterThan(covered[0], 0)
        XCTAssertLessThanOrEqual(covered[0], covered[1])
        XCTAssertLessThanOrEqual(covered[1], link.audio.count * 20)
        XCTAssertTrue(words.allSatisfy { $0["final"] == nil })
        session.receive(["type": "state", "state": "transcribing", "turnId": turnId.wire])
        XCTAssertEqual(transcriber.cancels, 1)
    }

    func testSendsThePhonesWholeUtteranceWhenTheOwnerTapsListo() throws {
        let transcriber = FakeTranscriber()
        let session = CallSession(link: link, speaker: speaker, detectors: probabilityDetectors, transcriber: transcriber) { _ in }
        session.connected(conversationId: conversation, tts: true)
        for _ in 0..<20 { session.microphone(probability(0.05)) }
        for _ in 0..<20 { session.microphone(probability(0.9)) }
        session.finishUtterance()
        XCTAssertEqual(Array(link.types.suffix(2)), ["audio.end", "audio.transcript"])
        let words = try XCTUnwrap(link.last("audio.transcript"))
        XCTAssertEqual(words["text"] as? String, "Poneme una alarma a las siete")
        XCTAssertEqual(words["final"] as? Bool, true)
        XCTAssertEqual(transcriber.checkpoints, [true])
        XCTAssertEqual(transcriber.cancels, 0)
    }

    func testAsksTheServerToTranscribeWhenThePhoneDoesNot() throws {
        connect()
        feed(probability(0.05), 20)
        feed(probability(0.9), 20)
        XCTAssertNil(try XCTUnwrap(link.last("audio.begin"))["transcriber"])
        feed(probability(0.05), 25)
        XCTAssertNil(link.last("audio.transcript"))
    }

    func testPlaysTheReplyAndListensAgainWhenItDrains() {
        connect()
        let turnId = reply()
        XCTAssertEqual(speaker.chunks, 1)
        XCTAssertEqual(session.status.phase, .speaking)
        session.receive(["type": "audio.end", "turnId": turnId.wire, "reason": "complete"])
        XCTAssertEqual(speaker.ended, turnId)
        speaker.turnId = nil
        session.receive(["type": "state", "state": "idle"])
        session.speakerDrained()
        XCTAssertEqual(session.status.phase, .listening)
        XCTAssertEqual(session.status.state, "listening")
    }

    func testSpeechOverTheReplyIsACandidateThatABackchannelDrops() throws {
        connect()
        _ = reply()
        feed(probability(0.9), 15)
        XCTAssertEqual(link.last("audio.begin")?["duringPlayback"] as? Bool, true)
        XCTAssertTrue(speaker.ducked)
        session.receive(["type": "turn.end", "turnId": try XCTUnwrap(captured).wire, "status": "cancelled"])
        XCTAssertFalse(speaker.ducked)
        XCTAssertFalse(link.types.contains("turn.cancel"))
        XCTAssertEqual(speaker.stops, 0)
    }

    func testLongSpeechOverTheReplyCutsItAndSaysHowMuchWasHeard() {
        connect()
        let turnId = reply()
        feed(probability(0.9), 40)
        let cancel = link.last("turn.cancel")
        XCTAssertEqual(cancel?["turnId"] as? String, turnId.wire)
        XCTAssertEqual(cancel?["reason"] as? String, "barge_in")
        XCTAssertEqual(cancel?["heardMs"] as? Int, 1200)
        XCTAssertNil(speaker.turnId)
        XCTAssertFalse(speaker.ducked)
        session.receive(["type": "audio.begin", "turnId": turnId.wire, "format": ["sampleRate": 24000]])
        XCTAssertNil(speaker.turnId)
    }

    func testAsksWhetherJarvisVoiceCanSpeakOnceConnected() {
        connect()
        XCTAssertEqual(Array(link.types.prefix(2)), ["call.state", "voice.check"])
        session.receive(["type": "voice.status", "available": true])
        XCTAssertNil(session.status.ended)
        XCTAssertEqual(session.status.phase, .listening)
    }

    func testEndsTheCallSayingWhyWhenJarvisVoiceIsOut() {
        connect()
        _ = reply()
        session.receive(["type": "voice.status", "available": false, "reason": "ElevenLabs se quedó sin créditos"])
        XCTAssertEqual(session.status.ended, .voiceUnavailable)
        XCTAssertEqual(session.status.hint, "Corté la llamada porque la voz de JARVIS no está disponible: ElevenLabs se quedó sin créditos. El chat por escrito sigue funcionando.")
        XCTAssertEqual(speaker.stops, 1)
        XCTAssertEqual(link.last("call.state")?["active"] as? Bool, false)
        let sent = link.sent.count
        feed(probability(0.9), 40)
        XCTAssertEqual(link.sent.count, sent)
    }

    func testShowsAReplyThatCouldNotBeSaidAndKeepsTheCall() {
        connect()
        session.receive(["type": "notice", "level": "warning", "code": "voice_failed", "message": "No pude decir esta respuesta; quedó escrita en el chat."])
        XCTAssertEqual(session.status.hint, "No pude decir esta respuesta; quedó escrita en el chat.")
        XCTAssertNil(session.status.ended)
        feed(probability(0.9), 10)
        XCTAssertNil(session.status.hint)
    }

    func testReportsWhenTheReplyItselfIsHeardAfterAnAcknowledgment() throws {
        var now = 100.0
        session.clock = { now }
        connect()
        session.say("¿Qué tengo mañana?")
        let turnId = try XCTUnwrap((link.last("user.text")?["turnId"] as? String).flatMap(UUID.init(uuidString:)))
        now += 0.8
        session.receive(["type": "assistant.delta", "turnId": turnId.wire, "text": "Mañana"])
        session.receive(["type": "audio.begin", "turnId": turnId.wire, "format": ["sampleRate": 24000]])
        speaker.heardMs = 0
        session.receiveAudio(turnId: turnId, pcm: Data(count: 48000))
        now += 0.4
        speaker.heardMs = 400
        session.receive(["type": "audio.reply", "turnId": turnId.wire])
        session.receiveAudio(turnId: turnId, pcm: Data(count: 960))
        session.receive(["type": "audio.end", "turnId": turnId.wire, "reason": "complete"])
        XCTAssertNil(link.last("client.metrics"))
        session.receive(["type": "turn.end", "turnId": turnId.wire, "status": "completed"])
        let metrics = try XCTUnwrap(link.last("client.metrics"))
        XCTAssertEqual(metrics["turnId"] as? String, turnId.wire)
        XCTAssertEqual(metrics["firstTextMs"] as? Int, 800)
        XCTAssertEqual(metrics["firstAudioMs"] as? Int, 1800)
    }

    func testNeverPlaysATurnTheOwnerCutBeforeItsAudioStarted() throws {
        connect()
        session.say("Contame algo")
        let cut = try XCTUnwrap((link.last("user.text")?["turnId"] as? String).flatMap(UUID.init(uuidString:)))
        session.say("Mejor otra cosa")
        XCTAssertEqual(link.last("turn.cancel")?["turnId"] as? String, cut.wire)
        session.receive(["type": "audio.begin", "turnId": cut.wire, "format": ["sampleRate": 24000]])
        session.receiveAudio(turnId: cut, pcm: Data(count: 960))
        XCTAssertNil(speaker.turnId)
        XCTAssertEqual(speaker.chunks, 0)
    }

    func testRealWordsOverTheReplyInterruptIt() throws {
        connect()
        let turnId = reply()
        feed(probability(0.9), 15)
        session.receive(["type": "transcript", "turnId": try XCTUnwrap(captured).wire, "text": "pará", "final": true])
        XCTAssertEqual(link.last("turn.cancel")?["turnId"] as? String, turnId.wire)
    }

    func testMutingDropsTheUtteranceAndIgnoresTheMicrophone() throws {
        connect()
        feed(probability(0.9), 20)
        let turnId = try XCTUnwrap(captured)
        session.setMuted(true)
        XCTAssertEqual(link.last("turn.cancel")?["turnId"] as? String, turnId.wire)
        XCTAssertEqual(link.last("turn.cancel")?["reason"] as? String, "user_stop")
        let sent = link.sent.count
        feed(probability(0.9), 40)
        XCTAssertEqual(link.sent.count, sent)
        XCTAssertTrue(session.status.muted)
        XCTAssertEqual(session.inputLevel, 0)
    }

    func testFinishingTheUtteranceEndsItAtOnce() throws {
        connect()
        feed(probability(0.9), 20)
        session.finishUtterance()
        XCTAssertEqual(link.last("audio.end")?["reason"] as? String, "manual")
        XCTAssertEqual(session.status.phase, .thinking)
    }

    func testHangingUpCancelsWhatIsGoingOnAndLeavesTheCall() {
        connect()
        let turnId = reply()
        session.hangUp()
        XCTAssertEqual(link.last("turn.cancel")?["turnId"] as? String, turnId.wire)
        XCTAssertEqual(link.last("call.state")?["active"] as? Bool, false)
        XCTAssertEqual(session.status.ended, .hangup)
        let sent = link.sent.count
        feed(probability(0.9), 40)
        XCTAssertEqual(link.sent.count, sent)
    }

    func testADroppedConnectionStopsTheReplyAndTheCallComesBack() {
        connect()
        _ = reply()
        session.disconnected()
        XCTAssertEqual(session.status.phase, .connecting)
        XCTAssertNil(speaker.turnId)
        feed(probability(0.9), 20)
        XCTAssertFalse(link.types.contains("audio.begin"))
        connect()
        XCTAssertEqual(link.sent.filter { $0["type"] as? String == "call.state" }.count, 2)
        XCTAssertEqual(session.status.phase, .listening)
    }

    func testTheFarewellEndsTheCallWithoutCuttingTheGoodbye() {
        connect()
        _ = reply()
        session.receive(["type": "conversation.end", "reason": "farewell"])
        XCTAssertEqual(session.status.ended, .farewell)
        XCTAssertEqual(speaker.stops, 0)
        XCTAssertEqual(link.last("call.state")?["active"] as? Bool, false)
    }

    func testSendsTurnIdsAsTheServerWritesThem() throws {
        connect()
        feed(probability(0.9), 10)
        let id = try XCTUnwrap(link.last("audio.begin")?["turnId"] as? String)
        XCTAssertEqual(id, id.lowercased())
    }
}

final class AudioFrameTests: XCTestCase {
    func testKeepsTheContractsLayout() throws {
        let turnId = try XCTUnwrap(UUID(uuidString: "00112233-4455-6677-8899-aabbccddeeff"))
        let frame = AudioFrame.encode(kind: AudioFrame.microphone, turnId: turnId, pcm: Data([1, 2, 3, 4]))
        XCTAssertEqual([UInt8](frame), [1, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 1, 2, 3, 4])
        let decoded = try XCTUnwrap(AudioFrame.decode(frame))
        XCTAssertEqual(decoded.kind, AudioFrame.microphone)
        XCTAssertEqual(decoded.turnId, turnId)
        XCTAssertEqual([UInt8](decoded.pcm), [1, 2, 3, 4])
        XCTAssertNil(AudioFrame.decode(Data([2, 0, 1])))
    }

    func testWritesSamplesAsLittleEndianBytes() {
        XCTAssertEqual([UInt8](AudioFrame.bytes(of: [1, -2])), [0x01, 0x00, 0xfe, 0xff])
    }
}
