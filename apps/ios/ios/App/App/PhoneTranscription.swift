import AVFAudio
import CoreMedia
import Foundation
import JarvisVoice
import os
import Speech

/// «Transcribir en el iPhone»: whether the call's words are transcribed on the phone, and the Spanish
/// model that does it, installed ahead of the call so no call waits for a download. On by default; the
/// audio still reaches the server for it to transcribe whatever the phone cannot.
final class PhoneTranscription {
    static let shared = PhoneTranscription()
    private static let key = "phoneTranscription"
    private static let log = Logger(subsystem: "com.lminervino18.jarvis", category: "transcription")
    private static let spanish = ["es-AR", "es-419", "es-US", "es-MX", "es-ES"]

    private struct Model {
        let locale: Locale
        let format: AVAudioFormat
    }

    private let lock = NSLock()
    private var model: Model?
    private var supported: Bool?

    var enabled: Bool {
        UserDefaults.standard.object(forKey: Self.key) as? Bool ?? true
    }

    /// The setting, and whether this iPhone can transcribe Spanish at all.
    func status() async -> [String: Bool] {
        ["enabled": enabled, "available": await available()]
    }

    func setEnabled(_ enabled: Bool) async -> [String: Bool] {
        UserDefaults.standard.set(enabled, forKey: Self.key)
        if enabled { prepare() }
        return await status()
    }

    /// Gets the Spanish model ready, downloading it once if iOS has not yet.
    func prepare() {
        guard enabled, #available(iOS 26.0, *) else { return }
        Task.detached(priority: .utility) {
            await self.load()
        }
    }

    /// A transcriber for a call starting now, or nil when the phone leaves it to the server.
    func transcriber(queue: DispatchQueue) -> CallTranscriber? {
        guard enabled, #available(iOS 26.0, *), let ready = locked({ model }) else { return nil }
        return PhoneTranscriber(locale: ready.locale, format: ready.format, queue: queue)
    }

    /// A dictation's words, from its whole recording (16 kHz mono Int16), or nil when the phone cannot
    /// transcribe it and the server has to.
    func transcribe(pcm: Data) async -> String? {
        guard enabled, #available(iOS 26.0, *), let ready = locked({ model }) else {
            prepare()
            return nil
        }
        let utterance = Utterance(locale: ready.locale, format: ready.format)
        let samples = pcm.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
        var start = 0
        while start < samples.count {
            let end = min(start + 16000, samples.count)
            utterance.feed(Array(samples[start..<end]))
            start = end
        }
        let text = await utterance.text(through: utterance.heardUntil, final: true)
        if text == nil { utterance.cancel() }
        return text
    }

    private func available() async -> Bool {
        guard #available(iOS 26.0, *) else { return false }
        if let known = locked({ supported }) { return known }
        let found = SpeechTranscriber.isAvailable ? await Self.locale() != nil : false
        locked { supported = found }
        return found
    }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    @available(iOS 26.0, *)
    private func load() async {
        guard SpeechTranscriber.isAvailable, locked({ model }) == nil, let locale = await Self.locale() else { return }
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        do {
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                Self.log.notice("downloading the Spanish speech model")
                try await request.downloadAndInstall()
            }
        } catch {
            Self.log.error("the Spanish speech model did not install")
            return
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return }
        locked { model = Model(locale: locale, format: format) }
        Self.log.notice("the call transcribes on the iPhone in \(locale.identifier, privacy: .public)")
    }

    @available(iOS 26.0, *)
    private static func locale() async -> Locale? {
        for identifier in spanish {
            if let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) { return locale }
        }
        return nil
    }
}

/// The call's words transcribed by Apple's on-device model, one analyzer per utterance, so a new
/// utterance never waits for the last one to finish. Its texts reach the call on `queue`; when it
/// cannot tell what was said it sends nothing, and the server transcribes the audio instead.
@available(iOS 26.0, *)
private final class PhoneTranscriber: CallTranscriber {
    private let locale: Locale
    private let format: AVAudioFormat
    private let queue: DispatchQueue
    private var current: Utterance?

    init(locale: Locale, format: AVAudioFormat, queue: DispatchQueue) {
        self.locale = locale
        self.format = format
        self.queue = queue
    }

    func begin(turnId: UUID) {
        current?.cancel()
        current = Utterance(locale: locale, format: format)
    }

    func feed(_ frame: [Int16]) {
        current?.feed(frame)
    }

    func checkpoint(final: Bool, done: @escaping (String) -> Void) {
        guard let utterance = current else { return }
        if final { current = nil }
        let through = utterance.heardUntil
        let queue = queue
        Task {
            guard let text = await utterance.text(through: through, final: final) else { return }
            queue.async { done(text) }
        }
    }

    func cancel() {
        current?.cancel()
        current = nil
    }
}

/// One utterance's analysis: the call's 16 kHz frames go in as they come, and at a pause or at the end
/// the analyzer finalizes what it heard up to there.
@available(iOS 26.0, *)
private final class Utterance: @unchecked Sendable {
    private static let input = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    /// After a pause's finalize, how long its last words may take to come out of the results.
    private static let pauseWait: Duration = .milliseconds(120)
    private static let endWait: Duration = .milliseconds(800)

    private let transcriber: SpeechTranscriber
    private let analyzer: SpeechAnalyzer
    private let audio: AsyncStream<AnalyzerInput>.Continuation
    private let stream: AsyncStream<AnalyzerInput>
    private let format: AVAudioFormat
    private let converter: AVAudioConverter?
    private let lock = NSLock()
    private var segments: [String] = []
    private var finalizedUntil = CMTime.zero
    private var ended = false
    private var failed = false
    private var started: Task<Void, Never>?
    /// How much audio went in, read and written on the call's queue only.
    private var samples: Int64 = 0

    init(locale: Locale, format: AVAudioFormat) {
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        self.transcriber = transcriber
        analyzer = SpeechAnalyzer(modules: [transcriber], options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .lingering))
        let input = AsyncStream.makeStream(of: AnalyzerInput.self)
        stream = input.stream
        audio = input.continuation
        self.format = format
        converter = format == Self.input ? nil : AVAudioConverter(from: Self.input, to: format)
        Task { await self.collect() }
        started = Task { await self.start() }
    }

    var heardUntil: CMTime {
        CMTime(value: samples, timescale: 16000)
    }

    func feed(_ frame: [Int16]) {
        guard !frame.isEmpty, let buffer = AVAudioPCMBuffer(pcmFormat: Self.input, frameCapacity: AVAudioFrameCount(frame.count)),
              let channel = buffer.int16ChannelData else { return }
        buffer.frameLength = AVAudioFrameCount(frame.count)
        frame.withUnsafeBufferPointer { channel[0].update(from: $0.baseAddress!, count: frame.count) }
        samples += Int64(frame.count)
        guard let converted = convert(buffer) else { return }
        audio.yield(AnalyzerInput(buffer: converted))
    }

    /// Everything said up to `through`, or nil when the analyzer failed.
    func text(through: CMTime, final: Bool) async -> String? {
        await started?.value
        do {
            if final {
                audio.finish()
                try await analyzer.finalizeAndFinish(through: through)
            } else {
                try await analyzer.finalize(through: through)
            }
        } catch {
            return nil
        }
        let deadline = ContinuousClock.now + (final ? Self.endWait : Self.pauseWait)
        while ContinuousClock.now < deadline, !locked({ failed || ended || CMTimeCompare(finalizedUntil, through) >= 0 }) {
            try? await Task.sleep(for: .milliseconds(15))
        }
        return locked { failed ? nil : Self.joined(segments) }
    }

    func cancel() {
        audio.finish()
        let analyzer = analyzer
        Task { try? await analyzer.finalizeAndFinishThroughEndOfInput() }
    }

    private func start() async {
        do {
            try await analyzer.prepareToAnalyze(in: format)
            try await analyzer.start(inputSequence: stream)
        } catch {
            locked { failed = true }
        }
    }

    private func collect() async {
        do {
            for try await result in transcriber.results where result.isFinal {
                let words = String(result.text.characters)
                locked {
                    segments.append(words)
                    finalizedUntil = CMTimeMaximum(finalizedUntil, result.resultsFinalizationTime)
                }
            }
            locked { ended = true }
        } catch {
            locked { failed = true }
        }
    }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let converter else { return buffer }
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * format.sampleRate / Self.input.sampleRate).rounded(.up)) + 1
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var consumed = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, state in
            if consumed {
                state.pointee = .noDataNow
                return nil
            }
            consumed = true
            state.pointee = .haveData
            return buffer
        }
        return status == .error ? nil : output
    }

    private static func joined(_ segments: [String]) -> String {
        segments.joined(separator: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}
