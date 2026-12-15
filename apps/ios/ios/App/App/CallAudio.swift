import AVFoundation
import JarvisVoice
import os

/// The call's microphone and JARVIS's voice on one engine with the iPhone's voice processing, which
/// takes the reply out of what the microphone hears. The microphone leaves as 16 kHz frames of 20 ms;
/// the reply plays as it arrives after a short lead, and its clock says how much of it was heard.
/// Everything but the microphone's tap runs on `queue`.
final class CallAudio: CallSpeaker {
    enum AudioError: Error {
        case noMicrophone
    }

    private static let frameSamples = 320
    private static let leadSeconds = 0.12
    private static let sliceSeconds = 0.02
    private static let log = Logger(subsystem: "com.lminervino18.jarvis", category: "call-audio")

    private let queue: DispatchQueue
    private let onFrame: ([Int16]) -> Void
    private let onDrained: () -> Void
    private let onFailure: () -> Void
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let microphoneFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false)!
    private var replyFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24000, channels: 1, interleaved: false)!
    private var observers: [NSObjectProtocol] = []
    private var running = false
    private var waiting: [AVAudioPCMBuffer] = []
    private var waitingSeconds = 0.0
    private var startedAt: TimeInterval?
    private var endsAt: TimeInterval = 0
    private var complete = false
    private var slices: [(until: TimeInterval, level: Float)] = []
    private var unsent: [Int16] = []
    private(set) var turnId: UUID?

    #if DEBUG
    private var scripted: ScriptedMicrophone?
    #endif

    init(queue: DispatchQueue, onFrame: @escaping ([Int16]) -> Void, onDrained: @escaping () -> Void, onFailure: @escaping () -> Void) {
        self.queue = queue
        self.onFrame = onFrame
        self.onDrained = onDrained
        self.onFailure = onFailure
    }

    func start() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try? session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)
        engine.attach(player)
        #if DEBUG
        if let folder = ProcessInfo.processInfo.environment["JARVIS_CALL_INPUT"] {
            scripted = ScriptedMicrophone(folder: URL(fileURLWithPath: folder), format: microphoneFormat) { [weak self] in self?.split($0) }
        }
        #endif
        if !isScripted { try? engine.inputNode.setVoiceProcessingEnabled(true) }
        engine.connect(player, to: engine.mainMixerNode, format: replyFormat)
        try run()
        observe()
        #if DEBUG
        scripted?.start()
        #endif
    }

    func shutDown() {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        #if DEBUG
        scripted?.stop()
        #endif
        stopReply()
        if !isScripted { engine.inputNode.removeTap(onBus: 0) }
        engine.stop()
        running = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// Plays replies at the rate the server chose, so no turn has to reconnect the player.
    func prepare(sampleRate: Int) {
        guard Double(sampleRate) != replyFormat.sampleRate, sampleRate > 0 else { return }
        replyFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(sampleRate), channels: 1, interleaved: false)!
        engine.disconnectNodeOutput(player)
        engine.connect(player, to: engine.mainMixerNode, format: replyFormat)
    }

    var heardMs: Int? {
        guard turnId != nil else { return nil }
        guard let startedAt else { return 0 }
        return Int((min(now, endsAt) - startedAt) * 1000)
    }

    /// How loud the reply is right now, from 0 to 1 on the web's scale.
    var outputLevel: Float {
        let now = self.now
        slices.removeAll { $0.until < now }
        guard let slice = slices.first, slice.until - Self.sliceSeconds <= now else { return 0 }
        return slice.level
    }

    func begin(turnId: UUID, sampleRate: Int) {
        if self.turnId != nil { stopReply() }
        prepare(sampleRate: sampleRate)
        self.turnId = turnId
    }

    func enqueue(turnId: UUID, pcm: Data) {
        guard turnId == self.turnId, !complete, let buffer = replyBuffer(pcm) else { return }
        guard startedAt != nil else {
            waiting.append(buffer)
            waitingSeconds += seconds(of: buffer)
            if waitingSeconds >= Self.leadSeconds { play() }
            return
        }
        schedule(buffer)
    }

    func end(turnId: UUID) {
        guard turnId == self.turnId else { return }
        complete = true
        if startedAt == nil { play() }
        checkDrained(turnId)
    }

    func stop() {
        stopReply()
    }

    func duck(_ ducked: Bool) {
        player.volume = ducked ? 0.2 : 1
    }

    private var isScripted: Bool {
        #if DEBUG
        return scripted != nil
        #else
        return false
        #endif
    }

    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    private func run() throws {
        if !isScripted { try listen() }
        engine.prepare()
        do {
            try engine.start()
            running = true
        } catch where isScripted {
            Self.log.error("audio engine did not start in the simulator; replies play on the clock only")
        }
    }

    private func listen() throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, let converter = AVAudioConverter(from: format, to: microphoneFormat) else {
            throw AudioError.noMicrophone
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self else { return }
            self.split(convert(buffer, with: converter, to: self.microphoneFormat))
        }
    }

    private func split(_ samples: [Int16]) {
        unsent.append(contentsOf: samples)
        while unsent.count >= Self.frameSamples {
            let frame = Array(unsent.prefix(Self.frameSamples))
            unsent.removeFirst(Self.frameSamples)
            queue.async { self.onFrame(frame) }
        }
    }

    private func play() {
        startedAt = now
        endsAt = now
        let buffered = waiting
        waiting = []
        waitingSeconds = 0
        buffered.forEach(schedule)
        if running { player.play() }
    }

    private func schedule(_ buffer: AVAudioPCMBuffer) {
        let start = max(endsAt, now)
        let duration = seconds(of: buffer)
        endsAt = start + duration
        if running { player.scheduleBuffer(buffer) }
        let samples = buffer.floatChannelData![0]
        let perSlice = max(1, Int(replyFormat.sampleRate * Self.sliceSeconds))
        for offset in stride(from: 0, to: Int(buffer.frameLength), by: perSlice) {
            let count = min(perSlice, Int(buffer.frameLength) - offset)
            var sum: Float = 0
            for index in offset..<(offset + count) { sum += samples[index] * samples[index] }
            let rms = (sum / Float(count)).squareRoot()
            let level = rms > 0 ? min(1, max(0, (20 * log10(rms) + 60) / 60)) : 0
            slices.append((start + Double(offset + count) / replyFormat.sampleRate, level))
        }
    }

    private func checkDrained(_ turnId: UUID) {
        guard turnId == self.turnId, complete else { return }
        let left = endsAt - now
        guard left <= 0 else {
            queue.asyncAfter(deadline: .now() + left + 0.05) { [weak self] in self?.checkDrained(turnId) }
            return
        }
        stopReply()
        onDrained()
    }

    private func stopReply() {
        if running { player.stop() }
        turnId = nil
        startedAt = nil
        complete = false
        waiting = []
        waitingSeconds = 0
        slices = []
        player.volume = 1
    }

    private func replyBuffer(_ pcm: Data) -> AVAudioPCMBuffer? {
        let count = pcm.count / 2
        guard count > 0, let buffer = AVAudioPCMBuffer(pcmFormat: replyFormat, frameCapacity: AVAudioFrameCount(count)) else { return nil }
        let channel = buffer.floatChannelData![0]
        pcm.withUnsafeBytes { raw in
            for index in 0..<count {
                channel[index] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32768
            }
        }
        buffer.frameLength = AVAudioFrameCount(count)
        return buffer
    }

    private func seconds(of buffer: AVAudioPCMBuffer) -> Double {
        Double(buffer.frameLength) / buffer.format.sampleRate
    }

    private func observe() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] note in
                let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:))
                self?.queue.async {
                    if type == .ended {
                        self?.restart()
                    } else {
                        self?.running = false
                    }
                }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
                self?.queue.async { self?.restart() }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async { self?.onFailure() }
            },
        ]
    }

    /// Back after a phone call, Siri or new headphones: the microphone's format may have changed, so the tap starts over.
    private func restart() {
        if !isScripted { engine.inputNode.removeTap(onBus: 0) }
        engine.stop()
        running = false
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            try run()
            if startedAt != nil, running { player.play() }
        } catch {
            Self.log.error("audio engine could not restart")
            onFailure()
        }
    }
}

/// The samples of `buffer` as 16 kHz mono PCM, converted with the stream's own converter.
private func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to format: AVAudioFormat, ending: Bool = false) -> [Int16] {
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 64
    guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return [] }
    var supplied = false
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
        if supplied {
            status.pointee = ending ? .endOfStream : .noDataNow
            return nil
        }
        supplied = true
        status.pointee = .haveData
        return buffer
    }
    guard error == nil, let samples = output.int16ChannelData else { return [] }
    return Array(UnsafeBufferPointer(start: samples[0], count: Int(output.frameLength)))
}

#if DEBUG
/// The simulator has no microphone: with `JARVIS_CALL_INPUT` set, the call hears the audio files
/// dropped into that folder, one after another, and silence in between.
private final class ScriptedMicrophone {
    private let folder: URL
    private let format: AVAudioFormat
    private let deliver: ([Int16]) -> Void
    private let queue = DispatchQueue(label: "com.lminervino18.jarvis.call.scripted")
    private var timer: DispatchSourceTimer?
    private var script: [Int16] = []
    private var ticks = 0

    init(folder: URL, format: AVAudioFormat, deliver: @escaping ([Int16]) -> Void) {
        self.folder = folder
        self.format = format
        self.deliver = deliver
    }

    func start() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(20), leeway: .milliseconds(2))
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        self.timer = timer
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }

    private func tick() {
        ticks += 1
        if ticks % 10 == 0 { load() }
        let count = min(320, script.count)
        var frame = Array(script.prefix(count))
        script.removeFirst(count)
        frame += [Int16](repeating: 0, count: 320 - count)
        deliver(frame)
    }

    private func load() {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        for file in files.filter({ ["aiff", "wav", "caf"].contains($0.pathExtension) }).sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
            defer { try? FileManager.default.moveItem(at: file, to: file.appendingPathExtension("heard")) }
            guard let audio = try? AVAudioFile(forReading: file),
                  let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: AVAudioFrameCount(audio.length)),
                  (try? audio.read(into: buffer)) != nil,
                  let converter = AVAudioConverter(from: audio.processingFormat, to: format) else { continue }
            script += convert(buffer, with: converter, to: format, ending: true)
        }
    }
}
#endif
