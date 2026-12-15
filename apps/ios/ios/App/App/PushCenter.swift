import OSLog
import UIKit
import UserNotifications

enum PushError: LocalizedError {
    case denied
    case timeout

    var code: String {
        switch self {
        case .denied: return "denied"
        case .timeout: return "timeout"
        }
    }

    var errorDescription: String? {
        switch self {
        case .denied: return "Notifications are not allowed"
        case .timeout: return "APNs did not answer"
        }
    }
}

/// Registers the app with APNs and hands notification taps to the web app, holding a tap that
/// opened the app until the web app listens.
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushCenter()

    private var waiting: [(Result<String, Error>) -> Void] = []
    private var attempt = 0
    private static let keepTap: TimeInterval = 60
    private static let log = Logger(subsystem: "com.lminervino18.jarvis", category: "push")
    private var pending: (url: String, at: Date)?

    var onOpen: ((String) -> Void)? {
        didSet {
            guard let onOpen, let url = pending?.url else { return }
            onOpen(url)
        }
    }

    func status(_ completion: @escaping (String) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: completion("granted")
            case .denied: completion("denied")
            default: completion("prompt")
            }
        }
    }

    /// Asks for permission the first time, then answers this device's APNs token.
    func enable(_ completion: @escaping (Result<String, Error>) -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
            DispatchQueue.main.async {
                guard granted else { return completion(.failure(error ?? PushError.denied)) }
                self.waiting.append(completion)
                guard self.waiting.count == 1 else { return }
                self.attempt += 1
                let current = self.attempt
                UIApplication.shared.registerForRemoteNotifications()
                DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
                    if self.attempt == current { self.finish(.failure(PushError.timeout)) }
                }
            }
        }
    }

    func didRegister(_ token: Data) {
        finish(.success(token.map { String(format: "%02x", $0) }.joined()))
    }

    func didFail(_ error: Error) {
        finish(.failure(error))
    }

    private func finish(_ result: Result<String, Error>) {
        attempt += 1
        let callbacks = waiting
        waiting = []
        callbacks.forEach { $0(result) }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        switch response.actionIdentifier {
        case NotificationReply.reply:
            let words = (response as? UNTextInputNotificationResponse)?.userText ?? ""
            return NotificationReply.send(words, to: response.notification, completion: completionHandler)
        case NotificationReply.ignore:
            return completionHandler()
        default:
            break
        }
        let url = response.notification.request.content.userInfo["url"] as? String ?? "/"
        DispatchQueue.main.async {
            self.open(url)
            completionHandler()
        }
    }

    /// Opens a JARVIS path in the web app. The path also waits a minute for a page to take it: iOS may
    /// have reloaded the page while the app was in the background, and the event goes to the old one.
    func open(_ url: String) {
        Self.log.notice("tap opens \(url, privacy: .public)")
        pending = (url, Date())
        onOpen?(url)
    }

    /// The path a tap asked to open in the last minute that no page took yet; taking it clears it.
    func takeOpened() -> String? {
        defer { pending = nil }
        guard let pending, Date().timeIntervalSince(pending.at) < Self.keepTap else { return nil }
        Self.log.notice("a page took the tap")
        return pending.url
    }
}
