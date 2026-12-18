import Foundation

/// What the call sends to the server over its WebSocket.
public protocol CallLink: AnyObject {
    @discardableResult func send(_ message: [String: Any]) -> Bool
    @discardableResult func sendAudio(turnId: UUID, pcm: Data) -> Bool
}

/// The reply's voice: plays PCM s16le, one turn at a time, and reports when a turn drained.
public protocol CallSpeaker: AnyObject {
    /// The turn being played, nil when silent.
    var turnId: UUID? { get }
    /// How much of the current turn was heard, to tell the server where the owner cut it.
    var heardMs: Int? { get }
    func begin(turnId: UUID, sampleRate: Int)
    func enqueue(turnId: UUID, pcm: Data)
    /// The turn's audio is complete: play what is scheduled, then report it drained.
    func end(turnId: UUID)
    func stop()
    func duck(_ ducked: Bool)
}

/// Transcribes the owner's utterances on the phone, one at a time, so the server does not have to. It
/// calls `done` on the queue the session runs on; text for an utterance that was cancelled is harmless.
public protocol CallTranscriber: AnyObject {
    func begin(turnId: UUID)
    func feed(_ frame: [Int16])
    /// What it heard of the current utterance up to now; `final` also ends the utterance.
    func checkpoint(final: Bool, done: @escaping (String) -> Void)
    func cancel()
}

public enum CallEnd: String {
    case hangup, farewell, signedOut, unavailable, voiceUnavailable
}

/// Where the call is, for the screen, the Live Activity and the island.
public struct CallStatus: Equatable {
    public enum Phase: String {
        case connecting, listening, hearing, thinking, speaking, ended
    }

    public var phase: Phase
    /// The same state the web shows (`AssistantState`).
    public var state: String
    public var muted: Bool
    public var ended: CallEnd?
    /// What the server asked the owner to change (a noisy room), a reply that could not be said, or
    /// why the call ended when JARVIS's voice is out.
    public var hint: String?
}

/**
 * The call of `apps/web/src/conversation/session.ts`, for the native app: the microphone's frames
 * become utterances (`VoiceLoop`), the server's messages and audio drive the reply, and speech over
 * the reply is a candidate until it lasts or the server hears words. It is not thread-safe: the
 * owner calls it from one queue.
 */
public final class CallSession: VoiceLoopHandlers {
    private static let input: [String: Any] = ["encoding": "pcm_s16le", "sampleRate": 16000, "channels": 1]
    private static let remembered = 32

    private weak var link: CallLink?
    private let speaker: CallSpeaker
    private let transcriber: CallTranscriber?
    private let onChange: (CallStatus) -> Void
    private var loop: VoiceLoop?
    private var conversationId: String?
    private var replyMode = "text"
    private var serverState = "idle"
    private var activeTurn: UUID?
    private var captureTurn: UUID?
    /// Samples of the current utterance the server got, which is what each of the phone's texts covers.
    private var captureSamples = 0
    private var bargeCandidate: UUID?
    private var silenced: [UUID] = []
    private var muted = false
    private var ended: CallEnd?
    private var hint: String?
    private var published: CallStatus?
    private var pendingWords: String?
    /// When the owner went quiet in the current utterance, the moment a turn closed at that pause counts from.
    private var pausedAt: TimeInterval?
    private var timings: [UUID: TurnTiming] = [:]
    public private(set) var inputLevel: Float = 0
    /// Seconds on a monotonic clock; the call's timings are differences of it.
    public var clock: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }

    /// What the web reports as `client.metrics` for one of the owner's turns.
    private struct TurnTiming {
        var inputEndedAt: TimeInterval
        var firstTextMs: Int?
        /// When the reply itself is first heard; an acknowledgment before it does not count.
        var firstAudioMs: Int?
        /// The server said the next audio is the reply itself (`audio.reply`).
        var replyNext = false
        var queuedMs = 0
        var sampleRate = 24000
    }

    public init(link: CallLink, speaker: CallSpeaker, detectors: @escaping DetectorFactory, transcriber: CallTranscriber? = nil, onChange: @escaping (CallStatus) -> Void) {
        self.link = link
        self.speaker = speaker
        self.transcriber = transcriber
        self.onChange = onChange
        loop = VoiceLoop(handlers: self, detectors: detectors)
        publish()
    }

    public var status: CallStatus {
        CallStatus(phase: phase, state: state, muted: muted, ended: ended, hint: hint)
    }

    /// The connection is ready on `conversationId`; `tts` says whether replies can be spoken. The server
    /// is asked whether JARVIS's voice can speak, and the call ends with the reason when it cannot.
    public func connected(conversationId: String, tts: Bool) {
        guard ended == nil else { return }
        self.conversationId = conversationId
        replyMode = tts ? "voice" : "text"
        serverState = "idle"
        link?.send(["type": "call.state", "active": true])
        link?.send(["type": "voice.check"])
        publish()
        if let words = pendingWords {
            pendingWords = nil
            say(words)
        }
    }

    /// Sends `words` as the owner's turn, as if said aloud, so the reply is spoken; a reply playing
    /// is cut, and before the connection is ready the words wait for it.
    public func say(_ words: String) {
        guard ended == nil else { return }
        guard let conversationId else {
            pendingWords = words
            return
        }
        if activeTurn != nil || speaker.turnId != nil { interrupt("superseded") }
        let turnId = UUID()
        let message: [String: Any] = ["type": "user.text", "conversationId": conversationId, "turnId": turnId.wire, "text": words, "replyMode": replyMode]
        guard link?.send(message) == true else {
            pendingWords = words
            return
        }
        activeTurn = turnId
        serverState = "thinking"
        timings[turnId] = TurnTiming(inputEndedAt: clock())
        publish()
    }

    /// The connection dropped: whatever was half done is dropped too, and the call waits for it.
    public func disconnected() {
        conversationId = nil
        timings.removeAll()
        loop?.cancel()
        transcriber?.cancel()
        captureTurn = nil
        bargeCandidate = nil
        speaker.stop()
        loop?.setPlaying(false)
        serverState = "idle"
        activeTurn = nil
        publish()
    }

    public func microphone(_ frame: [Int16]) {
        guard ended == nil, !muted else {
            inputLevel = 0
            return
        }
        inputLevel = level(of: frame)
        loop?.push(frame)
    }

    public func receive(_ message: [String: Any]) {
        let turnId = (message["turnId"] as? String).flatMap(UUID.init(uuidString:))
        switch message["type"] as? String {
        case "state":
            let state = message["state"] as? String ?? "idle"
            if state == "transcribing", let turnId { utteranceClosed(turnId) }
            serverState = state
            if let turnId { activeTurn = turnId }
            if state == "idle" { activeTurn = nil }
        case "turn.end":
            guard let turnId else { break }
            if turnId == captureTurn { utteranceClosed(turnId) }
            reportTiming(turnId, completed: message["status"] as? String == "completed")
            if turnId == bargeCandidate { dropBargeCandidate() }
            if turnId == activeTurn { activeTurn = nil }
        case "transcript":
            guard let turnId, message["final"] as? Bool == true else { break }
            if turnId == captureTurn { utteranceClosed(turnId) }
            let words = (message["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if turnId == bargeCandidate && !words.isEmpty { confirmBargeIn() }
        case "audio.begin":
            guard let turnId, accepts(turnId) else { break }
            let format = message["format"] as? [String: Any]
            let sampleRate = format?["sampleRate"] as? Int ?? 24000
            speaker.begin(turnId: turnId, sampleRate: sampleRate)
            timings[turnId]?.sampleRate = sampleRate
            loop?.setPlaying(true)
        case "audio.reply":
            if let turnId, accepts(turnId) { timings[turnId]?.replyNext = true }
        case "assistant.delta":
            if let turnId, let timing = timings[turnId], timing.firstTextMs == nil { timings[turnId]?.firstTextMs = elapsed(since: timing.inputEndedAt) }
        case "audio.end":
            if let turnId { speaker.end(turnId: turnId) }
        case "conversation.end":
            finish(.farewell)
        case "voice.status":
            if message["available"] as? Bool == false { voiceLost(message["reason"] as? String) }
        case "notice":
            let code = message["code"] as? String
            if code == "noisy_turn" || code == "voice_failed" { hint = message["message"] as? String }
        default:
            break
        }
        publish()
    }

    public func receiveAudio(turnId: UUID, pcm: Data) {
        guard accepts(turnId) else { return }
        let alreadyHeard = speaker.heardMs ?? 0
        speaker.enqueue(turnId: turnId, pcm: pcm)
        guard speaker.turnId == turnId, var timing = timings[turnId] else { return }
        if timing.replyNext {
            timing.replyNext = false
            timing.firstAudioMs = elapsed(since: timing.inputEndedAt) + max(0, timing.queuedMs - alreadyHeard)
        }
        timing.queuedMs += pcm.count / 2 * 1000 / max(1, timing.sampleRate)
        timings[turnId] = timing
    }

    /// The reply finished playing.
    public func speakerDrained() {
        if bargeCandidate != nil { speaker.duck(false) }
        loop?.setPlaying(false)
        publish()
    }

    public func setMuted(_ muted: Bool) {
        guard ended == nil, muted != self.muted else { return }
        self.muted = muted
        if muted {
            if let captureTurn { interrupt("user_stop", target: captureTurn) }
            captureTurn = nil
            loop?.cancel()
            transcriber?.cancel()
        }
        publish()
    }

    /// The owner tapped «Listo»: their turn ends now, without waiting for silence.
    public func finishUtterance() {
        endUtterance("manual")
    }

    /// Stops the reply that is playing and goes back to listening, without hanging up.
    public func stopReply() {
        guard speaker.turnId != nil || serverState == "speaking" else { return }
        interrupt("user_stop")
        publish()
    }

    public func hangUp() {
        guard ended == nil else { return }
        let target = captureTurn ?? activeTurn ?? speaker.turnId
        loop?.cancel()
        captureTurn = nil
        interrupt("user_stop", target: target)
        finish(.hangup)
    }

    /// Ends the call for a reason the connection found (signed out, calls unavailable).
    public func fail(_ reason: CallEnd) {
        guard ended == nil else { return }
        speaker.stop()
        finish(reason)
    }

    /// JARVIS's voice cannot speak: the call never goes on in silence or in another voice.
    private func voiceLost(_ reason: String?) {
        guard ended == nil else { return }
        hint = "Corté la llamada porque la voz de JARVIS no está disponible: \(reason ?? "no dijo por qué"). El chat por escrito sigue funcionando."
        fail(.voiceUnavailable)
    }

    public func voiceStarted(duringPlayback: Bool) -> Bool {
        guard let conversationId, ended == nil else { return false }
        let overReply = speaker.turnId != nil
        let turnId = UUID()
        var begin: [String: Any] = [
            "type": "audio.begin", "conversationId": conversationId, "turnId": turnId.wire, "format": Self.input, "replyMode": replyMode,
        ]
        if overReply { begin["duringPlayback"] = true }
        if transcriber != nil { begin["transcriber"] = "device" }
        guard link?.send(begin) == true else { return false }
        captureTurn = turnId
        captureSamples = 0
        pausedAt = nil
        hint = nil
        transcriber?.begin(turnId: turnId)
        if overReply {
            bargeCandidate = turnId
            speaker.duck(true)
        }
        publish()
        return true
    }

    public func voiceFrame(_ frame: [Int16]) {
        guard let captureTurn else { return }
        if link?.sendAudio(turnId: captureTurn, pcm: AudioFrame.bytes(of: frame)) == true {
            captureSamples += frame.count
            transcriber?.feed(frame)
            return
        }
        loop?.cancel()
        transcriber?.cancel()
        self.captureTurn = nil
        publish()
    }

    public func voiceHint() {
        guard let captureTurn else { return }
        link?.send(["type": "audio.pause", "turnId": captureTurn.wire, "tentative": true])
        transcribe(captureTurn, final: false)
    }

    public func voicePaused() {
        guard let captureTurn else { return }
        pausedAt = clock()
        link?.send(["type": "audio.pause", "turnId": captureTurn.wire])
        transcribe(captureTurn, final: false)
    }

    public func voiceResumed() {
        pausedAt = nil
        if let captureTurn { link?.send(["type": "audio.resume", "turnId": captureTurn.wire]) }
    }

    public func voiceConfirmed() {
        confirmBargeIn()
    }

    public func voiceEnded() {
        endUtterance("silence")
    }

    private var phase: CallStatus.Phase {
        if ended != nil { return .ended }
        if conversationId == nil { return .connecting }
        if captureTurn != nil { return .hearing }
        if speaker.turnId != nil { return .speaking }
        return serverState == "idle" ? .listening : .thinking
    }

    private var state: String {
        if ended != nil { return "idle" }
        if conversationId == nil { return "connecting" }
        if captureTurn != nil { return "listening" }
        if speaker.turnId != nil { return "speaking" }
        return serverState == "idle" ? "listening" : serverState
    }

    /// Long speech over the reply cuts it here.
    private func confirmBargeIn() {
        guard bargeCandidate != nil else { return }
        bargeCandidate = nil
        interrupt("barge_in")
        speaker.duck(false)
        publish()
    }

    private func dropBargeCandidate() {
        bargeCandidate = nil
        speaker.duck(false)
    }

    private func utteranceClosed(_ turnId: UUID) {
        guard captureTurn == turnId else { return }
        loop?.cancel()
        transcriber?.cancel()
        captureTurn = nil
        if bargeCandidate == turnId { return }
        activeTurn = turnId
        serverState = "transcribing"
        timings[turnId] = TurnTiming(inputEndedAt: pausedAt ?? clock())
    }

    private func endUtterance(_ reason: String) {
        guard let turnId = captureTurn else { return }
        captureTurn = nil
        hint = nil
        loop?.cancel()
        link?.send(["type": "audio.end", "turnId": turnId.wire, "reason": reason])
        transcribe(turnId, final: true)
        activeTurn = turnId
        serverState = "transcribing"
        timings[turnId] = TurnTiming(inputEndedAt: clock())
        publish()
    }

    /// Sends what the phone heard of `turnId`, when it transcribes the call itself.
    private func transcribe(_ turnId: UUID, final: Bool) {
        let audioMs = captureSamples * 1000 / 16000
        transcriber?.checkpoint(final: final) { [weak self] text in
            var message: [String: Any] = ["type": "audio.transcript", "turnId": turnId.wire, "text": String(text.prefix(4000)), "audioMs": audioMs]
            if final { message["final"] = true }
            self?.link?.send(message)
        }
    }

    private func interrupt(_ reason: String, target: UUID? = nil) {
        let cancelled = target ?? activeTurn
        let speaking = speaker.turnId
        let heard = speaking != nil && speaking == cancelled ? speaker.heardMs : nil
        speaker.stop()
        loop?.setPlaying(false)
        if let speaking { silence(speaking) }
        if let cancelled, cancelled != speaking { silence(cancelled) }
        if let cancelled {
            var cancel: [String: Any] = ["type": "turn.cancel", "turnId": cancelled.wire, "reason": reason]
            if let heard { cancel["heardMs"] = heard }
            link?.send(cancel)
        }
        activeTurn = nil
        serverState = "idle"
    }

    private func finish(_ reason: CallEnd) {
        guard ended == nil else { return }
        loop?.cancel()
        transcriber?.cancel()
        captureTurn = nil
        link?.send(["type": "call.state", "active": false])
        ended = reason
        publish()
    }

    private func elapsed(since start: TimeInterval) -> Int {
        max(0, Int(((clock() - start) * 1000).rounded()))
    }

    /// Sends the web's `client.metrics` for a turn that completed, once.
    private func reportTiming(_ turnId: UUID, completed: Bool) {
        guard let timing = timings.removeValue(forKey: turnId), completed, timing.firstAudioMs != nil || timing.firstTextMs != nil else { return }
        var metrics: [String: Any] = ["type": "client.metrics", "turnId": turnId.wire]
        if let firstAudioMs = timing.firstAudioMs { metrics["firstAudioMs"] = firstAudioMs }
        if let firstTextMs = timing.firstTextMs { metrics["firstTextMs"] = firstTextMs }
        link?.send(metrics)
    }

    private func accepts(_ turnId: UUID) -> Bool {
        !silenced.contains(turnId)
    }

    private func silence(_ turnId: UUID) {
        silenced.append(turnId)
        if silenced.count > Self.remembered { silenced.removeFirst() }
    }

    private func publish() {
        let current = status
        guard current != published else { return }
        published = current
        onChange(current)
    }
}
