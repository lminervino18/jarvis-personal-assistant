import AppIntents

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
