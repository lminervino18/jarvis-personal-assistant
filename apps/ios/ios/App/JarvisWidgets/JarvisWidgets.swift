import AppIntents
import SwiftUI
import WidgetKit

@main
struct JarvisWidgets: WidgetBundle {
    var body: some Widget {
        TalkControl()
        TalkWidget()
        AgentsWidget()
        ProjectsWidget()
        IdeaWidget()
        BuildLiveActivity()
        WorkLiveActivity()
        CallLiveActivity()
        if #available(iOS 26.0, *) {
            TimerLiveActivity()
        }
    }
}

/// «Hablar con JARVIS» for the Control Center, the Lock Screen and the Action button.
struct TalkControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.lminervino18.jarvis.talk") {
            ControlWidgetButton(action: TalkIntent()) {
                Label("Hablar con JARVIS", systemImage: "waveform")
            }
        }
        .displayName("Hablar con JARVIS")
        .description("Abre JARVIS en una llamada.")
    }
}
