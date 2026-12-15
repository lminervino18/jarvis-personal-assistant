import ActivityKit
import SwiftUI
import WidgetKit

/// Construir on the Lock Screen and the Dynamic Island while it works; the server moves it through APNs.
struct BuildLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: BuildActivityAttributes.self) { context in
            BuildLockScreen(request: context.attributes.request, state: context.state)
                .activitySystemActionForegroundColor(context.state.tint)
                .widgetURL(BuildLiveActivity.link)
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    BuildSymbol(state: state).font(.title2).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    BuildSteps(state: state).font(.headline).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(state.headline).font(.headline).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 8) {
                        BuildDetail(request: context.attributes.request, state: state)
                        BuildStopButton(state: state)
                    }
                }
            } compactLeading: {
                BuildSymbol(state: state)
            } compactTrailing: {
                BuildCompactTrailing(startedAt: context.attributes.startedAt, state: state)
            } minimal: {
                BuildSymbol(state: state)
            }
            .widgetURL(BuildLiveActivity.link)
            .keylineTint(state.tint)
        }
    }

    static let link = URL(string: "jarvis:///construir")
}

private struct BuildLockScreen: View {
    let request: String
    let state: BuildActivityAttributes.ContentState

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            BuildSymbol(state: state)
                .font(.title2)
                .frame(width: 44, height: 44)
                .background(state.tint.opacity(0.18), in: Circle())
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Construir · \(state.headline)").font(.headline).lineLimit(1)
                    Spacer(minLength: 8)
                    BuildSteps(state: state).font(.subheadline)
                }
                BuildDetail(request: request, state: state)
                BuildStopButton(state: state)
            }
        }
        .padding(16)
    }
}

private struct BuildDetail: View {
    let request: String
    let state: BuildActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if state.status == "waiting", let resumeAt = state.resumeAt {
                Text("Sigue a las \(Date(timeIntervalSince1970: resumeAt), style: .time), cuando vuelva el plan")
            } else {
                Text(state.detail(request: request))
            }
            if state.status == "working", state.total > 0 {
                ProgressView(value: Double(state.done), total: Double(state.total)).tint(state.tint)
            }
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .lineLimit(2)
    }
}

/// «Detener» while Construir works, waits or reconnects; it stops Construir without opening the app.
private struct BuildStopButton: View {
    let state: BuildActivityAttributes.ContentState

    var body: some View {
        if state.status != "idle" {
            Button(intent: StopBuildIntent()) {
                Label("Detener", systemImage: "stop.fill").font(.subheadline.weight(.semibold))
            }
            .buttonStyle(.bordered)
            .tint(.red)
            .accessibilityLabel("Detener Construir")
        }
    }
}

private struct BuildSymbol: View {
    let state: BuildActivityAttributes.ContentState

    var body: some View {
        Image(systemName: state.symbol)
            .foregroundStyle(state.tint)
            .contentTransition(.symbolEffect(.replace))
    }
}

private struct BuildCompactTrailing: View {
    let startedAt: Date
    let state: BuildActivityAttributes.ContentState

    var body: some View {
        if state.total > 0 {
            BuildSteps(state: state)
        } else if state.finished {
            Text(state.headline).font(.caption).foregroundStyle(state.tint)
        } else {
            Text(startedAt, style: .timer)
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: 44)
                .foregroundStyle(state.tint)
        }
    }
}

private struct BuildSteps: View {
    let state: BuildActivityAttributes.ContentState

    var body: some View {
        if state.total > 0 {
            Text("\(state.done)/\(state.total)")
                .monospacedDigit()
                .foregroundStyle(state.tint)
        }
    }
}

extension BuildActivityAttributes.ContentState {
    private var publishing: Bool { publication == "queued" || publication == "running" }

    var finished: Bool { status == "idle" && !publishing }

    var headline: String {
        if publishing { return "Publicando" }
        switch status {
        case "working": return "Trabajando"
        case "queued": return "En cola"
        case "waiting": return "En pausa"
        case "offline": return "Reconectando"
        default:
            if publication == "published" { return "Publicado" }
            if publication == "failed" { return "No se publicó" }
            return "Listo"
        }
    }

    func detail(request: String) -> String {
        if publishing { return "Pasó la revisión: lo estoy subiendo." }
        switch status {
        case "working": return activity.isEmpty ? request : activity
        case "offline": return "Se cortó el contacto con el agente; sigue solo cuando vuelve."
        default:
            if publication == "failed" { return "La publicación falló: te lo cuento en Construir." }
            return request
        }
    }

    var symbol: String {
        if publishing { return "arrow.up.circle.fill" }
        switch status {
        case "working": return "hammer.fill"
        case "queued": return "clock.fill"
        case "waiting": return "pause.circle.fill"
        case "offline": return "wifi.exclamationmark"
        default: return publication == "failed" ? "exclamationmark.triangle.fill" : "checkmark.circle.fill"
        }
    }

    var tint: Color {
        if publishing { return .cyan }
        switch status {
        case "working", "queued": return .cyan
        case "waiting", "offline": return .orange
        default: return publication == "failed" ? .red : .green
        }
    }
}
