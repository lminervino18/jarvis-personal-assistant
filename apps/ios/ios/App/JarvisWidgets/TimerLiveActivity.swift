import AlarmKit
import SwiftUI
import WidgetKit

/// A timer JARVIS set, counting down on the Lock Screen and in the Dynamic Island. AlarmKit runs it
/// and rings it; this is only how the countdown looks.
@available(iOS 26.0, *)
struct TimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<JarvisAlarm>.self) { context in
            TimerLockScreen(title: context.attributes.presentation.alert.title, mode: context.state.mode)
                .activitySystemActionForegroundColor(.orange)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    TimerSymbol().font(.title2).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    TimerClock(mode: context.state.mode).font(.title2.weight(.semibold)).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.attributes.presentation.alert.title).font(.headline).lineLimit(1)
                }
            } compactLeading: {
                TimerSymbol()
            } compactTrailing: {
                TimerClock(mode: context.state.mode).frame(maxWidth: 52).foregroundStyle(.orange)
            } minimal: {
                TimerSymbol()
            }
            .keylineTint(.orange)
        }
    }
}

@available(iOS 26.0, *)
private struct TimerLockScreen: View {
    let title: LocalizedStringResource
    let mode: AlarmPresentationState.Mode

    var body: some View {
        HStack(spacing: 14) {
            TimerSymbol()
                .font(.title2)
                .frame(width: 44, height: 44)
                .background(Color.orange.opacity(0.18), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline).lineLimit(1)
                Text("JARVIS").font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            TimerClock(mode: mode).font(.title.weight(.semibold)).foregroundStyle(.orange)
        }
        .padding(16)
    }
}

private struct TimerSymbol: View {
    var body: some View {
        Image(systemName: "timer").foregroundStyle(.orange)
    }
}

@available(iOS 26.0, *)
private struct TimerClock: View {
    let mode: AlarmPresentationState.Mode

    var body: some View {
        Group {
            switch mode {
            case .countdown(let countdown):
                Text(countdown.fireDate, style: .timer)
            case .paused(let paused):
                Text(Duration.seconds(max(0, paused.totalCountdownDuration - paused.previouslyElapsedDuration)), format: .time(pattern: .minuteSecond))
            default:
                Text("Ya")
            }
        }
        .monospacedDigit()
        .multilineTextAlignment(.trailing)
    }
}
