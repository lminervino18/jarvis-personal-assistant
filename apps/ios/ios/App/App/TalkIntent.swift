import AppIntents

/// Opens JARVIS straight into a call. Shared with the widgets extension, so the control runs it too.
struct TalkIntent: AppIntent {
    static let title: LocalizedStringResource = "Hablar con JARVIS"
    static let description = IntentDescription("Abre JARVIS en una llamada.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        AppActions.shared.request(.call)
        return .result()
    }
}
