import AppIntents

/// Starts a call with JARVIS without opening the app: it shows in the Dynamic Island and on the Lock Screen.
/// From the Lock Screen it asks for Face ID first. Shared with the widgets extension, so the control and the
/// widget run it too; as a Live Activity intent it always runs in the app.
struct TalkIntent: AudioRecordingIntent, LiveActivityIntent {
    static let title: LocalizedStringResource = "Hablar con JARVIS"
    static let description = IntentDescription("Empieza una llamada con JARVIS sin abrir la app.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @MainActor
    func perform() async throws -> some IntentResult {
        guard let start = CallControls.shared.start else { throw TalkError.unavailable }
        try await start()
        return .result()
    }
}

/// Why a call could not start from outside the app, in words Siri and the controls show.
enum TalkError: Error, CustomLocalizedStringResourceConvertible {
    case signedOut, microphone, unavailable

    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .signedOut: "Abrí JARVIS e iniciá sesión para poder hablar sin abrir la app."
        case .microphone: "Abrí JARVIS una vez y permití el micrófono."
        case .unavailable: "No pude abrir el audio del iPhone para la llamada."
        }
    }
}
