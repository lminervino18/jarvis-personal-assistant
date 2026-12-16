import Foundation
import JarvisVoice
import os
import WebKit

/// The call's own WebSocket to `/ws`, signed in with the web view's session cookie and joined to the
/// chat's conversation, or to the one the server has open when the call starts without the web: the protocol of `packages/contracts/src/protocol.ts`, as the web speaks it.
/// It reconnects by itself until it is closed or the session is no longer valid. Runs on `queue`.
final class CallConnection: NSObject, CallLink, URLSessionWebSocketDelegate {
    enum Event {
        case ready(conversationId: String, tts: Bool, speakerCheck: Bool, sampleRate: Int?)
        case message([String: Any])
        case audio(UUID, Data)
        case dropped
        case signedOut
    }

    private static let pingSeconds = 25
    private static let log = Logger(subsystem: "com.lminervino18.jarvis", category: "call-connection")
    private static let input: [String: Any] = ["encoding": "pcm_s16le", "sampleRate": 16000, "channels": 1]
    private static let outputs: [[String: Any]] = [24000, 16000, 22050, 48000].map { ["encoding": "pcm_s16le", "sampleRate": $0, "channels": 1] }

    private let server: URL
    private var conversationId: String?
    private let queue: DispatchQueue
    private let onEvent: (Event) -> Void
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var ready = false
    private var closed = false
    private var attempts = 0
    private var pinger: DispatchSourceTimer?

    init(server: URL, conversationId: String?, queue: DispatchQueue, onEvent: @escaping (Event) -> Void) {
        self.server = server
        self.conversationId = conversationId
        self.queue = queue
        self.onEvent = onEvent
        super.init()
        let delegates = OperationQueue()
        delegates.underlyingQueue = queue
        delegates.maxConcurrentOperationCount = 1
        let configuration = URLSessionConfiguration.default
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegates)
    }

    func connect() {
        guard !closed else { return }
        Task { @MainActor in
            let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
            self.queue.async { self.open(with: cookies) }
        }
    }

    func close() {
        closed = true
        ready = false
        pinger?.cancel()
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        session?.invalidateAndCancel()
        session = nil
    }

    @discardableResult func send(_ message: [String: Any]) -> Bool {
        guard ready, let task, let data = try? JSONSerialization.data(withJSONObject: message), let text = String(data: data, encoding: .utf8) else { return false }
        task.send(.string(text)) { [weak self] error in
            if error != nil { self?.drop(task) }
        }
        return true
    }

    @discardableResult func sendAudio(turnId: UUID, pcm: Data) -> Bool {
        guard ready, let task else { return false }
        task.send(.data(AudioFrame.encode(kind: AudioFrame.microphone, turnId: turnId, pcm: pcm))) { [weak self] error in
            if error != nil { self?.drop(task) }
        }
        return true
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard webSocketTask === task else { return }
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        var hello: [String: Any] = [
            "type": "hello",
            "protocol": 1,
            "client": ["kind": "web", "version": String("ios-\(version)".prefix(40))],
            "audio": ["input": [Self.input], "output": Self.outputs],
            "history": false,
        ]
        if let conversationId { hello["conversationId"] = conversationId }
        guard let data = try? JSONSerialization.data(withJSONObject: hello), let text = String(data: data, encoding: .utf8) else { return }
        webSocketTask.send(.string(text)) { [weak self] error in
            if error != nil { self?.drop(webSocketTask) }
        }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        guard webSocketTask === task else { return }
        if closeCode.rawValue == 4001 { return signOut() }
        drop(webSocketTask)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard task === self.task else { return }
        let status = (task.response as? HTTPURLResponse)?.statusCode
        if status == 401 || status == 403 { return signOut() }
        drop(task)
    }

    private var origin: String {
        var parts = URLComponents()
        parts.scheme = server.scheme
        parts.host = server.host
        parts.port = server.port
        return parts.string ?? ""
    }

    private func open(with cookies: [HTTPCookie]) {
        guard !closed, task == nil, let session else { return }
        var address = URLComponents(url: server, resolvingAgainstBaseURL: false)
        address?.scheme = server.scheme == "http" ? "ws" : "wss"
        address?.path = "/ws"
        guard let url = address?.url else { return }
        var request = URLRequest(url: url)
        request.httpShouldHandleCookies = false
        request.setValue(origin, forHTTPHeaderField: "Origin")
        let host = server.host ?? ""
        for (field, value) in HTTPCookie.requestHeaderFields(with: cookies.filter { matches($0, host: host) }) {
            request.setValue(value, forHTTPHeaderField: field)
        }
        let task = session.webSocketTask(with: request)
        self.task = task
        task.resume()
        receive(task)
    }

    private func matches(_ cookie: HTTPCookie, host: String) -> Bool {
        if let expires = cookie.expiresDate, expires < Date() { return false }
        let domain = cookie.domain.hasPrefix(".") ? String(cookie.domain.dropFirst()) : cookie.domain
        return host == domain || host.hasSuffix(".\(domain)")
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self, task === self.task, case .success(let message) = result else { return }
            switch message {
            case .string(let text): self.handle(text)
            case .data(let data):
                if let frame = AudioFrame.decode(data), frame.kind == AudioFrame.reply { self.onEvent(.audio(frame.turnId, frame.pcm)) }
            @unknown default: break
            }
            self.receive(task)
        }
    }

    private func handle(_ text: String) {
        guard let message = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any], let type = message["type"] as? String else { return }
        switch type {
        case "ready":
            guard let id = message["conversationId"] as? String else { return }
            let capabilities = message["capabilities"] as? [String: Any] ?? [:]
            let format = capabilities["outputFormat"] as? [String: Any]
            conversationId = id
            ready = true
            attempts = 0
            keepAlive()
            send(["type": "phone.ready", "kinds": PhoneActions.kinds])
            onEvent(.ready(conversationId: id, tts: capabilities["tts"] as? Bool == true, speakerCheck: capabilities["speakerCheck"] as? Bool == true, sampleRate: format?["sampleRate"] as? Int))
        case "pong":
            break
        case "phone.action":
            run(message)
        default:
            onEvent(.message(message))
        }
    }

    /// An action JARVIS asks of the iPhone while the call holds the only live socket, as with the screen locked.
    private func run(_ action: [String: Any]) {
        guard let id = action["id"] as? String, let kind = action["kind"] as? String else { return }
        let payload = action["payload"] as? [String: Any] ?? [:]
        Task { @MainActor in
            let answer = await PhoneActions.shared.run(id: id, kind: kind, payload: payload)
            var result: [String: Any] = ["type": "phone.result", "id": id]
            result.merge(answer) { first, _ in first }
            self.queue.async { self.send(result) }
        }
    }

    private func keepAlive() {
        pinger?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .seconds(Self.pingSeconds), repeating: .seconds(Self.pingSeconds))
        timer.setEventHandler { [weak self] in
            self?.send(["type": "ping", "t": Int(Date().timeIntervalSince1970 * 1000)])
        }
        timer.resume()
        pinger = timer
    }

    /// The socket broke: the call hears about it once, and a new socket comes after a growing, jittered wait.
    private func drop(_ broken: URLSessionTask) {
        queue.async { [self] in
            guard broken === task, !closed else { return }
            task?.cancel()
            task = nil
            ready = false
            pinger?.cancel()
            onEvent(.dropped)
            attempts += 1
            let wait = min(15, 0.5 * pow(2, Double(min(attempts, 5)))) * Double.random(in: 0.7...1.3)
            Self.log.info("call socket dropped, retrying in \(wait, format: .fixed(precision: 1)) s")
            queue.asyncAfter(deadline: .now() + wait) { [weak self] in self?.connect() }
        }
    }

    private func signOut() {
        Self.log.info("call socket refused: signed out")
        close()
        onEvent(.signedOut)
    }
}
