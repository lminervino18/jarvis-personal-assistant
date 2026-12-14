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
    }
}
