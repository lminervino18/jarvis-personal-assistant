import Foundation
import UserNotifications

/// «Responder» and «Ignorar» on JARVIS's notifications. A reply asks to unlock the iPhone first, since
/// its words are the owner's orders, and then goes to `/api/phone/capture` with the phone token without
/// opening the app: the owner's words start a turn, and the notification's text is context, never an order.
enum NotificationReply {
    static let category = "jarvis.reply"
    static let reply = "reply"
    static let ignore = "ignore"
    private static let maxWords = 2_000

    static var actions: UNNotificationCategory {
        UNNotificationCategory(
            identifier: category,
            actions: [
                UNTextInputNotificationAction(identifier: reply, title: "Responder", options: [.authenticationRequired], textInputButtonTitle: "Mandar", textInputPlaceholder: "Escribile a JARVIS"),
                UNNotificationAction(identifier: ignore, title: "Ignorar", options: []),
            ],
            intentIdentifiers: [],
            options: []
        )
    }

    /// Sends the owner's reply; the completion runs once the server answered or the request failed, and a failure leaves a notification saying so.
    static func send(_ words: String, to notification: UNNotification, completion: @escaping () -> Void) {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return completion() }
        guard let credentials = GatewayCredentials.read() else { return failed(completion) }
        var request = URLRequest(url: credentials.origin.appendingPathComponent("api/phone/capture"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("reply-\(notification.request.identifier)", forHTTPHeaderField: "Idempotency-Key")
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
