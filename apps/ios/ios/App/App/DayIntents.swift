import AppIntents
import Foundation

/// «Buen día»: for the automation that runs when the owner stops the alarm. JARVIS opens in a call and
/// tells how the day comes, then keeps listening.
struct DayStartIntent: AppIntent {
    static let title: LocalizedStringResource = "Buen día"
    static let description = IntentDescription("Abre JARVIS en una llamada y te cuenta cómo viene el día.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        AppActions.shared.request(.morning)
        return .result()
    }
}

/// «Cierre del día»: for the automation that runs when the owner plugs the charger in at night.
/// JARVIS opens in a call with tomorrow and what was left pending.
struct DayCloseIntent: AppIntent {
    static let title: LocalizedStringResource = "Cierre del día"
    static let description = IntentDescription("Abre JARVIS en una llamada con lo de mañana y lo que quedó pendiente.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        AppActions.shared.request(.evening)
        return .result()
    }
}

/// «Pedile a JARVIS»: JARVIS opens in a call that starts with the owner's words, for Siri or any shortcut
/// the owner builds, so a new routine needs no new version of the app.
struct AskIntent: AppIntent {
    static let title: LocalizedStringResource = "Pedile a JARVIS"
    static let description = IntentDescription("Abre JARVIS en una llamada que empieza con lo que le pedís.")
    static let openAppWhenRun = true

    @Parameter(title: "Pedido", requestValueDialog: "¿Qué le pedís a JARVIS?")
    var words: String

    @MainActor
    func perform() async throws -> some IntentResult {
        AppActions.shared.request(.call, opener: words)
        return .result()
    }
}

/// «Mandale a JARVIS»: sends the owner's words without opening the app, for automations such as
/// arriving home. JARVIS answers in the chat.
struct SendIntent: AppIntent {
    static let title: LocalizedStringResource = "Mandale a JARVIS"
    static let description = IntentDescription("Le manda un mensaje a JARVIS sin abrir la app; te contesta en el chat.")

    @Parameter(title: "Mensaje", requestValueDialog: "¿Qué le mandás a JARVIS?")
    var words: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await PhoneMessage.send(words)
        return .result(dialog: "Listo, se lo mandé a JARVIS.")
    }
}

/// The owner's own words to JARVIS through `/api/phone/capture`, with the phone token the share sheet uses.
enum PhoneMessage {
    enum Failure: Error, CustomLocalizedStringResourceConvertible {
        case noToken
        case refused

        var localizedStringResource: LocalizedStringResource {
            switch self {
            case .noToken: "Abrí JARVIS una vez para poder mandarle mensajes desde acá."
            case .refused: "No le pude mandar el mensaje a JARVIS. Probá de nuevo en un rato."
            }
        }
    }

    private static let maxWords = 2_000

    static func send(_ words: String) async throws {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guard let credentials = GatewayCredentials.read() else { throw Failure.noToken }
        var request = URLRequest(url: credentials.origin.appendingPathComponent("api/phone/capture"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("ask-\(UUID().uuidString)", forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["action": "ask", "note": String(trimmed.prefix(maxWords))])
        let response = try? await URLSession.shared.data(for: request).1
        guard (response as? HTTPURLResponse)?.statusCode == 202 else { throw Failure.refused }
    }
}
