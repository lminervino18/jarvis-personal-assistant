import AppIntents

/// What the call's Live Activity and the talk intent ask of the call, on the main queue. The app answers it; the widgets extension only draws the buttons.
final class CallControls {
    static let shared = CallControls()

    /// Starts a call without opening the app; set by the app at launch, nil in the widgets extension.
    var start: (@MainActor () async throws -> Void)?

    enum Command {
        case hangUp
        case mute(Bool)
    }

    var handler: ((Command) -> Void)?
}

/// «Colgar» on the Lock Screen and in the Dynamic Island.
struct HangUpCallIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Colgar"
    static let description = IntentDescription("Termina la llamada con JARVIS.")

    @MainActor
    func perform() async throws -> some IntentResult {
        CallControls.shared.handler?(.hangUp)
        return .result()
    }
}

/// Turns the call's microphone off or back on from the Lock Screen and the Dynamic Island.
struct MuteCallIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Silenciar el micrófono"

    @Parameter(title: "Silenciado")
    var muted: Bool

    init() {}

    init(muted: Bool) {
        self.muted = muted
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        CallControls.shared.handler?(.mute(muted))
        return .result()
    }
}
