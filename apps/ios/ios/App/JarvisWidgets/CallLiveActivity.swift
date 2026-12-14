import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// The call on the Lock Screen and in the Dynamic Island, with its time and buttons to mute and hang up.
struct CallLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: CallActivityAttributes.self) { context in
            CallLockScreen(startedAt: context.attributes.startedAt, state: context.state)
                .activitySystemActionForegroundColor(context.state.tint)
                .widgetURL(CallLiveActivity.link)
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    CallSymbol(state: state).font(.title2).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    CallTime(startedAt: context.attributes.startedAt).font(.headline).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(state.headline).font(.headline).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    CallButtons(state: state, labeled: true).padding(.top, 4)
                }
            } compactLeading: {
                CallSymbol(state: state)
            } compactTrailing: {
                CallTime(startedAt: context.attributes.startedAt).frame(maxWidth: 44).foregroundStyle(state.tint)
            } minimal: {
                CallSymbol(state: state)
            }
            .widgetURL(CallLiveActivity.link)
            .keylineTint(state.tint)
        }
    }

    static let link = URL(string: "jarvis:///")
}

private struct CallLockScreen: View {
    let startedAt: Date
    let state: CallActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 14) {
            CallSymbol(state: state)
                .font(.title2)
                .frame(width: 44, height: 44)
                .background(state.tint.opacity(0.18), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text("JARVIS · \(state.headline)").font(.headline).lineLimit(1)
                CallTime(startedAt: startedAt).font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            CallButtons(state: state, labeled: false)
        }
        .padding(16)
    }
}

private struct CallButtons: View {
    let state: CallActivityAttributes.ContentState
    let labeled: Bool

    var body: some View {
        HStack(spacing: 10) {
            Button(intent: MuteCallIntent(muted: !state.muted)) {
                Label(state.muted ? "Activar micrófono" : "Silenciar", systemImage: state.muted ? "mic.slash.fill" : "mic.fill")
                    .frame(maxWidth: labeled ? .infinity : nil)
            }
            .tint(state.muted ? .orange : .gray)
            .accessibilityLabel(state.muted ? "Activar micrófono" : "Silenciar")
            Button(intent: HangUpCallIntent()) {
                Label("Colgar", systemImage: "phone.down.fill")
                    .frame(maxWidth: labeled ? .infinity : nil)
            }
            .tint(.red)
            .accessibilityLabel("Colgar")
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(labeled ? .capsule : .circle)
        .labelStyle(CallLabelStyle(labeled: labeled))
    }
}

private struct CallLabelStyle: LabelStyle {
    let labeled: Bool

    @ViewBuilder
    func makeBody(configuration: Configuration) -> some View {
        if labeled {
            HStack(spacing: 6) {
                configuration.icon
                configuration.title
            }
        } else {
            configuration.icon.frame(width: 28, height: 28)
        }
    }
}

private struct CallSymbol: View {
    let state: CallActivityAttributes.ContentState

    var body: some View {
        Image(systemName: state.symbol)
            .foregroundStyle(state.tint)
            .contentTransition(.symbolEffect(.replace))
    }
}

private struct CallTime: View {
    let startedAt: Date

    var body: some View {
        Text(startedAt, style: .timer)
            .monospacedDigit()
            .multilineTextAlignment(.trailing)
    }
}

extension CallActivityAttributes.ContentState {
    var headline: String {
        if muted { return "Micrófono apagado" }
        switch phase {
        case "connecting": return "Conectando"
        case "hearing": return "Te escucho"
        case "thinking": return "Pensando"
        case "speaking": return "Hablando"
        default: return "En llamada"
        }
    }

    var symbol: String {
        if muted { return "mic.slash.fill" }
        switch phase {
        case "connecting": return "antenna.radiowaves.left.and.right"
        case "hearing": return "mic.fill"
        case "thinking": return "ellipsis"
        case "speaking": return "speaker.wave.2.fill"
        default: return "waveform"
        }
    }

    var tint: Color {
        if muted { return .orange }
        switch phase {
        case "connecting": return .gray
        case "hearing": return .green
        default: return .cyan
        }
    }
}
