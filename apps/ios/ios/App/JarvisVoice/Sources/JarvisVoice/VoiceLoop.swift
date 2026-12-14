import Foundation

/// Decides speech frame by frame; one detector serves one utterance at a time.
public protocol UtteranceDetector: AnyObject {
    func push(_ frame: [Int16]) -> SpeechDecision
    func reset()
    /// Voiced time inside the current utterance.
    var voicedMs: Int { get }
}

/// Builds the detector for normal listening, or the stricter one used while the reply plays.
public typealias DetectorFactory = (_ playing: Bool) -> UtteranceDetector

/// What the loop reports; the same events as `apps/web/src/audio/voice-loop.ts`.
public protocol VoiceLoopHandlers: AnyObject {
    /// Speech was confirmed. Returning false rejects it (the connection is down).
    func voiceStarted(duringPlayback: Bool) -> Bool
    func voiceFrame(_ frame: [Int16])
    /// A short silence: the server may start transcribing in case the turn is ending.
    func voiceHint()
    /// The owner went quiet inside the utterance; the server decides whether the turn ended.
    func voicePaused()
    func voiceResumed()
    /// Speech over the reply went on long enough to be a real interruption.
    func voiceConfirmed()
    func voiceEnded()
}

/// Feeds 20 ms frames to Silero in 512-sample windows and answers each frame with the latest probability.
public final class SileroDetector {
    private let model: Silero
    private var pending: [Float] = []
    private var latest: Float = 0

    public init(model: Silero) {
        self.model = model
        pending.reserveCapacity(Silero.windowSamples)
    }

    public func push(_ frame: [Int16]) -> Float {
        for sample in frame {
            pending.append(Float(sample) / 32768)
            if pending.count == Silero.windowSamples {
                latest = model.probability(pending)
                pending.removeAll(keepingCapacity: true)
            }
        }
        return latest
    }
}

/// An utterance detector that turns probabilities into events with `SpeechVad`.
public final class ProbabilityDetector: UtteranceDetector {
    private let vad: SpeechVad
    private let probability: ([Int16]) -> Float

    public init(options: SpeechVadOptions, probability: @escaping ([Int16]) -> Float) {
        vad = SpeechVad(options: options)
        self.probability = probability
    }

    public func push(_ frame: [Int16]) -> SpeechDecision {
        vad.push(probability(frame))
    }

    public func reset() {
        vad.reset()
    }

    public var voicedMs: Int { vad.voicedTotalMs }
}

/// Utterance detectors backed by one Silero stream: normal listening, or stricter while the reply plays.
public func sileroDetectors(_ model: Silero) -> DetectorFactory {
    let silero = SileroDetector(model: model)
    return { playing in ProbabilityDetector(options: playing ? .playback : SpeechVadOptions(), probability: silero.push) }
}

/**
 * Turns a stream of 16 kHz microphone frames into utterances: pre-roll so the first syllable is
 * kept, pauses reported to the server instead of ending the turn, and speech over the reply treated
 * as a candidate until it lasts long enough to be a real interruption.
 */
public final class VoiceLoop {
    public struct Options {
        public var prerollMs = 300
        public var frameMs = 20
        /// Voiced time that confirms speech heard over the reply as a real interruption.
        public var confirmMs = 600

        public init() {}
    }

    private weak var handlers: VoiceLoopHandlers?
    private let detectors: DetectorFactory
    private let options: Options
    private var detector: UtteranceDetector
    private var detectorPlaying = false
    private var preroll: [[Int16]] = []
    private var playing = false
    private var overPlayback = false
    private var confirmed = false
    public private(set) var capturing = false

    public init(handlers: VoiceLoopHandlers, detectors: @escaping DetectorFactory, options: Options = Options()) {
        self.handlers = handlers
        self.detectors = detectors
        self.options = options
        detector = detectors(false)
    }

    /// While the reply plays, the stricter detector looks for interruptions.
    public func setPlaying(_ playing: Bool) {
        self.playing = playing
    }

    /// Drops the current utterance without reporting its end.
    public func cancel() {
        capturing = false
        detector.reset()
        preroll.removeAll()
    }

    public func push(_ frame: [Int16]) {
        if !capturing && playing != detectorPlaying { rebuildDetector() }
        let decision = detector.push(frame)
        guard capturing else {
            remember(frame)
            if decision == .start { begin() }
            return
        }
        handlers?.voiceFrame(frame)
        if decision == .hint { handlers?.voiceHint() }
        if decision == .pause { handlers?.voicePaused() }
        if decision == .resume { handlers?.voiceResumed() }
        if overPlayback && !confirmed && detector.voicedMs >= options.confirmMs {
            confirmed = true
            handlers?.voiceConfirmed()
        }
        if decision == .end {
            capturing = false
            handlers?.voiceEnded()
        }
    }

    private func begin() {
        let buffered = preroll
        preroll.removeAll()
        overPlayback = detectorPlaying
        guard handlers?.voiceStarted(duringPlayback: overPlayback) == true else {
            detector.reset()
            return
        }
        capturing = true
        confirmed = false
        for frame in buffered { handlers?.voiceFrame(frame) }
    }

    private func rebuildDetector() {
        detectorPlaying = playing
        detector = detectors(playing)
        preroll.removeAll()
    }

    private func remember(_ frame: [Int16]) {
        preroll.append(frame)
        let maxFrames = (options.prerollMs + options.frameMs - 1) / options.frameMs
        if preroll.count > maxFrames { preroll.removeFirst() }
    }
}

/// The level of a frame from 0 to 1 for visuals: -60 dBFS and below is 0, as on the web.
public func level(of frame: [Int16]) -> Float {
    guard !frame.isEmpty else { return 0 }
    var sum: Float = 0
    for sample in frame {
        let value = Float(sample) / 32768
        sum += value * value
    }
    let rms = (sum / Float(frame.count)).squareRoot()
    guard rms > 0 else { return 0 }
    return min(1, max(0, (20 * log10(rms) + 60) / 60))
}
