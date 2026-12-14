/// What one 20 ms frame means for the utterance; the same events as `apps/web/src/audio/speech-vad.ts`.
public enum SpeechDecision: Equatable {
    case idle, pending, start, speech, hint, pause, resume, end
}

public struct SpeechVadOptions {
    public var frameMs = 20
    /// Probability that starts (or resumes) speech.
    public var startProbability: Float = 0.5
    /// Probability that keeps an utterance going.
    public var stopProbability: Float = 0.35
    /// Voiced time needed before a candidate becomes speech.
    public var minSpeechMs = 200
    /// Silence inside a candidate that discards it as a blip.
    public var candidateGapMs = 100
    /// Silence after which the server starts transcribing in advance.
    public var hintMs = 250
    /// Silence that reports a pause; the server decides with the words whether the turn ended.
    public var pauseMs = 450
    /// Voiced time after a pause that reports the owner kept talking.
    public var resumeMs = 100
    /// Silence that ends the utterance if the server never decided.
    public var endSilenceMs = 3500
    public var maxUtteranceMs = 115_000

    public init() {}

    /// Stricter start while the reply plays, so a click or residual echo does not open a candidate.
    public static var playback: SpeechVadOptions {
        var options = SpeechVadOptions()
        options.startProbability = 0.6
        options.minSpeechMs = 250
        return options
    }
}

/// Turns per-frame speech probabilities into utterance events, reporting pauses instead of ending the turn.
public final class SpeechVad {
    private enum Phase {
        case idle, pending, speech
    }

    private let options: SpeechVadOptions
    private var phase = Phase.idle
    private var voicedMs = 0
    private var gapMs = 0
    private var utteranceMs = 0
    private var paused = false
    private var hinted = false
    private var resumeRunMs = 0
    public private(set) var voicedTotalMs = 0

    public init(options: SpeechVadOptions = SpeechVadOptions()) {
        self.options = options
    }

    public func reset() {
        phase = .idle
        voicedMs = 0
        gapMs = 0
        utteranceMs = 0
        paused = false
        hinted = false
        resumeRunMs = 0
        voicedTotalMs = 0
    }

    public func push(_ probability: Float) -> SpeechDecision {
        switch phase {
        case .idle: return onIdle(probability)
        case .pending: return onPending(probability)
        case .speech: return onSpeech(probability)
        }
    }

    private func onIdle(_ probability: Float) -> SpeechDecision {
        guard probability >= options.startProbability else { return .idle }
        phase = .pending
        voicedMs = options.frameMs
        gapMs = 0
        return confirmIfLongEnough()
    }

    private func onPending(_ probability: Float) -> SpeechDecision {
        if probability >= options.stopProbability {
            voicedMs += options.frameMs
            gapMs = 0
            return confirmIfLongEnough()
        }
        gapMs += options.frameMs
        if gapMs >= options.candidateGapMs { reset() }
        return phase == .idle ? .idle : .pending
    }

    private func onSpeech(_ probability: Float) -> SpeechDecision {
        utteranceMs += options.frameMs
        if utteranceMs >= options.maxUtteranceMs {
            reset()
            return .end
        }
        if paused {
            resumeRunMs = probability >= options.startProbability ? resumeRunMs + options.frameMs : 0
            if resumeRunMs >= options.resumeMs {
                paused = false
                hinted = false
                gapMs = 0
                voicedTotalMs += resumeRunMs
                resumeRunMs = 0
                return .resume
            }
            gapMs += options.frameMs
            if gapMs >= options.endSilenceMs {
                reset()
                return .end
            }
            return .speech
        }
        if probability >= options.stopProbability {
            gapMs = 0
            voicedTotalMs += options.frameMs
            guard hinted else { return .speech }
            hinted = false
            return .resume
        }
        gapMs += options.frameMs
        if gapMs >= options.pauseMs {
            paused = true
            resumeRunMs = 0
            return .pause
        }
        if gapMs >= options.hintMs && !hinted {
            hinted = true
            return .hint
        }
        return .speech
    }

    private func confirmIfLongEnough() -> SpeechDecision {
        guard voicedMs >= options.minSpeechMs else { return .pending }
        phase = .speech
        utteranceMs = voicedMs
        voicedTotalMs = voicedMs
        gapMs = 0
        return .start
    }
}
