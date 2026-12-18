import Foundation
import UserNotifications

/// The buttons under JARVIS's notifications. The web hands their sets when the app opens
/// (`apps/web/src/native/notification-buttons.ts`) and the server names a set in each notification,
/// so a new button needs no new version of the app; «Responder» and «Ignorar» are there before the
/// web answers. Words a button sends ask to unlock the iPhone first, since they are the owner's orders,
/// and go to `/api/phone/capture` with the phone token without opening the app: the owner's words
/// start a turn, and the notification's text is context, never an order.
enum NotificationReply {
    struct Button: Codable {
        let id: String
        let title: String
        /// `input` asks for words, `say` sends `words`, `open` opens `path` in the app, `dismiss` only closes.
        let kind: String
        var words: String?
        var path: String?
        var placeholder: String?
        var send: String?
    }

    struct ButtonSet: Codable {
        let id: String
        let buttons: [Button]
    }

    static let category = "jarvis.reply"
    private static let storeKey = "notificationButtons"
    private static let maxWords = 2_000
    private static let builtIn = ButtonSet(id: category, buttons: [
        Button(id: "reply", title: "Responder", kind: "input", placeholder: "Escribile a JARVIS", send: "Mandar"),
        Button(id: "ignore", title: "Ignorar", kind: "dismiss"),
    ])

    /// The sets the web handed last, and the built-in reply after them.
    static var sets: [ButtonSet] {
        let stored = UserDefaults.standard.data(forKey: storeKey).flatMap { try? JSONDecoder().decode([ButtonSet].self, from: $0) } ?? []
        return stored + [builtIn]
    }

    /// Keeps the sets the web handed and shows them from now on; false when they cannot be read.
    static func save(_ data: Data) -> Bool {
        guard let decoded = try? JSONDecoder().decode([ButtonSet].self, from: data), !decoded.isEmpty else { return false }
        UserDefaults.standard.set(data, forKey: storeKey)
        register()
        return true
    }

    /// Tells iOS every set of buttons; the first one with an id wins.
    static func register() {
        var seen = Set<String>()
        let categories = sets.filter { seen.insert($0.id).inserted }.map { set in
            UNNotificationCategory(identifier: set.id, actions: set.buttons.map(action), intentIdentifiers: [], options: [])
        }
        UNUserNotificationCenter.current().setNotificationCategories(Set(categories))
    }

    private static func action(_ button: Button) -> UNNotificationAction {
        switch button.kind {
        case "input":
            return UNTextInputNotificationAction(
                identifier: button.id,
                title: button.title,
                options: [.authenticationRequired],
                textInputButtonTitle: button.send ?? "Mandar",
                textInputPlaceholder: button.placeholder ?? ""
            )
        case "say":
            return UNNotificationAction(identifier: button.id, title: button.title, options: [.authenticationRequired])
        case "open":
            return UNNotificationAction(identifier: button.id, title: button.title, options: [.foreground])
        default:
            return UNNotificationAction(identifier: button.id, title: button.title, options: [])
        }
    }

    /// Does what the tapped button says; false when the tap was on no button, so it opens the app.
    static func handle(_ response: UNNotificationResponse, open: @escaping (String) -> Void, completion: @escaping () -> Void) -> Bool {
        let setId = response.notification.request.content.categoryIdentifier
        guard let button = sets.first(where: { $0.id == setId })?.buttons.first(where: { $0.id == response.actionIdentifier }) else { return false }
        let key = "\(button.id)-\(response.notification.request.identifier)"
        switch button.kind {
        case "input":
            send((response as? UNTextInputNotificationResponse)?.userText ?? "", key: key, to: response.notification, completion: completion)
        case "say":
            send(button.words ?? button.title, key: key, to: response.notification, completion: completion)
        case "open":
            DispatchQueue.main.async {
                open(button.path ?? "/")
                completion()
            }
        default:
            completion()
        }
        return true
    }

    /// Sends the owner's words; the completion runs once the server answered or the request failed, and a failure leaves a notification saying so.
    private static func send(_ words: String, key: String, to notification: UNNotification, completion: @escaping () -> Void) {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return completion() }
        guard let credentials = GatewayCredentials.read() else { return failed(completion) }
        var request = URLRequest(url: credentials.origin.appendingPathComponent("api/phone/capture"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try? JSONSerialization.data(withJSONObject: [
            "action": "reply",
            "note": String(trimmed.prefix(maxWords)),
            "text": notification.request.content.body,
        ])
        URLSession.shared.dataTask(with: request) { _, response, _ in
            if (response as? HTTPURLResponse)?.statusCode == 202 { completion() } else { failed(completion) }
        }.resume()
    }

    private static func failed(_ completion: @escaping () -> Void) {
        let content = UNMutableNotificationContent()
        content.title = "J.A.R.V.IS"
        content.body = "No le pude mandar tu respuesta. Abrí la app y escribile desde el chat."
        content.userInfo = ["url": "/"]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { _ in
            completion()
        }
    }
}
