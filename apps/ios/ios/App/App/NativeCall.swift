import AVFoundation
import JarvisVoice
import os
import UIKit
import UserNotifications

/// The call in the app itself, so it goes on with the screen locked or in another app: the microphone,
/// the reply and the socket live here, and the web only shows what this reports. Controls come from the
/// main queue; the call runs on its own queue.
final class NativeCall {
    static let shared = NativeCall()

    enum StartError: Error {
        case denied, unavailable

        var code: String { self == .denied ? "denied" : "unavailable" }

        var message: String {
            self == .denied
                ? "No tengo permiso para usar el micrófono. Habilitalo en Ajustes › JARVIS."
                : "No pude abrir el audio del iPhone para la llamada."
        }
    }

    /// Every change of the call, on the main queue.
    var onStatus: ((CallStatus) -> Void)?
    /// The microphone's and the reply's levels, on the main queue, while the app is on screen.
    var onLevels: ((Float, Float) -> Void)?
    /// The latest status, read on the main queue; nil when no call ran since launch.
    private(set) var status: CallStatus?

    private static let log = Logger(subsystem: "com.lminervino18.jarvis", category: "call")
    private static let farewellSeconds = 15.0

    private let queue = DispatchQueue(label: "com.lminervino18.jarvis.call", qos: .userInteractive)
    private var session: CallSession?
    private var connection: CallConnection?
    private var audio: CallAudio?
    private var levels: DispatchSourceTimer?
    private var closing = false

    private init() {
        CallControls.shared.start = { [weak self] in try await self?.startFromOutside() }
        CallControls.shared.handler = { [weak self] command in
            switch command {
            case .hangUp: self?.hangUp()
            case .mute(let muted): self?.setMuted(muted)
            }
        }
        let center = NotificationCenter.default
        _ = center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.queue.async { self?.showLevels(true) }
        }
        _ = center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.queue.async { self?.showLevels(false) }
        }
    }

    /// Joins `conversationId` on `server` in a call; a call already running is kept. `opener` is said
    /// for the owner once the call is up, or in the call already running, so JARVIS speaks first.
    func start(server: URL, conversationId: String?, opener: String? = nil, completion: @escaping (Result<Void, StartError>) -> Void) {
        let visible = UIApplication.shared.applicationState == .active
        AVAudioApplication.requestRecordPermission { granted in
            guard granted else { return DispatchQueue.main.async { completion(.failure(.denied)) } }
            self.queue.async {
                let result = self.open(server: server, conversationId: conversationId)
                if case .success = result {
                    self.showLevels(visible)
                    if let opener { self.session?.say(opener) }
                }
                DispatchQueue.main.async { completion(result) }
            }
        }
    }

    /// A call asked for from a widget, a control or Siri, with the app in the background and no web view:
    /// it joins the conversation the server has open. Throws what the owner has to fix when it cannot start.
    @MainActor
    func startFromOutside() async throws {
        if UIApplication.shared.applicationState == .active, AppActions.shared.onAction != nil {
            return AppActions.shared.request(.call)
        }
        guard let server = GatewayCredentials.read()?.origin else { throw TalkError.signedOut }
        guard AVAudioApplication.shared.recordPermission == .granted else { throw TalkError.microphone }
        CallActivity.shared.endLeftovers()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            start(server: server, conversationId: nil) { result in
                continuation.resume(with: result.mapError { $0 == .denied ? TalkError.microphone : TalkError.unavailable })
            }
        }
    }

    func hangUp() {
        queue.async { self.session?.hangUp() }
    }

    func setMuted(_ muted: Bool) {
        queue.async { self.session?.setMuted(muted) }
    }

    func finishUtterance() {
        queue.async { self.session?.finishUtterance() }
    }

    func stopReply() {
        queue.async { self.session?.stopReply() }
    }

    private func open(server: URL, conversationId: String?) -> Result<Void, StartError> {
        guard session == nil else { return .success(()) }
        let model: Silero
        do {
            model = try Silero.bundled()
        } catch {
            Self.log.error("voice detector missing from the app")
            return .failure(.unavailable)
        }
        let audio = CallAudio(
            queue: queue,
            onFrame: { [weak self] in self?.session?.microphone($0) },
            onDrained: { [weak self] in self?.drained() },
            onFailure: { [weak self] in self?.session?.fail(.unavailable) }
        )
        do {
            try audio.start()
        } catch {
            Self.log.error("call audio did not start")
            audio.shutDown()
            return .failure(.unavailable)
        }
        let connection = CallConnection(server: server, conversationId: conversationId, queue: queue) { [weak self] in self?.handle($0) }
        self.audio = audio
        self.connection = connection
        closing = false
        let transcriber = PhoneTranscription.shared.transcriber(queue: queue)
        Self.log.notice("call transcribes on the \(transcriber == nil ? "server" : "iPhone", privacy: .public)")
        session = CallSession(link: connection, speaker: audio, detectors: sileroDetectors(model), transcriber: transcriber) { [weak self] in self?.changed($0) }
        connection.connect()
        Self.log.notice("call started")
        return .success(())
    }

    private func handle(_ event: CallConnection.Event) {
        guard let session else { return }
        switch event {
        case .ready(let conversationId, let tts, let sampleRate):
            if let sampleRate { audio?.prepare(sampleRate: sampleRate) }
            session.connected(conversationId: conversationId, tts: tts)
        case .message(let message):
            session.receive(message)
        case .audio(let turnId, let pcm):
            session.receiveAudio(turnId: turnId, pcm: pcm)
        case .dropped:
            session.disconnected()
        case .signedOut:
            session.fail(.signedOut)
        }
    }

    private func changed(_ status: CallStatus) {
        DispatchQueue.main.async {
            self.status = status
            self.onStatus?(status)
            CallActivity.shared.show(status)
            if status.ended == .voiceUnavailable, UIApplication.shared.applicationState != .active { Self.notify(status.hint) }
        }
        guard let ended = status.ended, !closing else { return }
        closing = true
        Self.log.info("call ended: \(ended.rawValue, privacy: .public)")
        if ended == .farewell, audio?.turnId != nil {
            queue.asyncAfter(deadline: .now() + Self.farewellSeconds) { [weak self] in self?.close() }
        } else {
            queue.asyncAfter(deadline: .now() + 0.4) { [weak self] in self?.close() }
        }
    }

    /// Says why the call ended when the app is not on screen to show it, as with a call started from Siri.
    private static func notify(_ text: String?) {
        let content = UNMutableNotificationContent()
        content.title = "J.A.R.V.IS"
        content.body = text ?? "Corté la llamada porque la voz de JARVIS no está disponible."
        content.userInfo = ["url": "/"]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { _ in }
    }

    private func drained() {
        if closing { return close() }
        session?.speakerDrained()
    }

    private func close() {
        guard session != nil else { return }
        connection?.close()
        audio?.shutDown()
        showLevels(false)
        session = nil
        connection = nil
        audio = nil
    }

    private func showLevels(_ visible: Bool) {
        levels?.cancel()
        levels = nil
        guard visible, session != nil else { return }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(50))
        timer.setEventHandler { [weak self] in
            guard let self, let session = self.session else { return }
            let input = session.inputLevel
            let output = self.audio?.outputLevel ?? 0
            DispatchQueue.main.async { self.onLevels?(input, output) }
        }
        timer.resume()
        levels = timer
    }
}
