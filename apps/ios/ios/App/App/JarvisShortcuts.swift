import AppIntents

/// What Siri, Shortcuts and Back Tap offer without the owner building a shortcut.
struct JarvisShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: TalkIntent(),
            phrases: ["Hablar con \(.applicationName)", "Llamar a \(.applicationName)"],
            shortTitle: "Hablar con JARVIS",
            systemImageName: "waveform"
        )
        AppShortcut(
            intent: DayStartIntent(),
            phrases: ["Buen día, \(.applicationName)", "Buen día con \(.applicationName)"],
            shortTitle: "Buen día",
            systemImageName: "sun.max"
        )
        AppShortcut(
            intent: DayCloseIntent(),
            phrases: ["Cierre del día con \(.applicationName)", "Cerrar el día con \(.applicationName)"],
            shortTitle: "Cierre del día",
            systemImageName: "moon.stars"
        )
        AppShortcut(
            intent: AskIntent(),
            phrases: ["Pedile a \(.applicationName)", "Preguntale a \(.applicationName)"],
            shortTitle: "Pedile a JARVIS",
            systemImageName: "text.bubble"
        )
        AppShortcut(
            intent: SendIntent(),
            phrases: ["Mandale un mensaje a \(.applicationName)", "Avisale a \(.applicationName)"],
            shortTitle: "Mandale a JARVIS",
            systemImageName: "paperplane"
        )
    }
}
