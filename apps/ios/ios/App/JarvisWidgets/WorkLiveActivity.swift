import ActivityKit
import SwiftUI
import WidgetKit

/// One long process (a task, a video, an edit or an app) on the Lock Screen and the Dynamic Island.
struct WorkLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkActivityAttributes.self) { context in
            WorkLockScreen(attributes: context.attributes, state: context.state)
                .activitySystemActionForegroundColor(context.state.tint)
                .widgetURL(context.state.url ?? context.attributes.link)
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    WorkSymbol(kind: context.attributes.kind, state: state).font(.title2).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    WorkMeasure(state: state).font(.headline).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.attributes.title).font(.headline).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    WorkDetail(state: state)
                }
            } compactLeading: {
                WorkSymbol(kind: context.attributes.kind, state: state)
            } compactTrailing: {
                WorkMeasure(state: state).monospacedDigit()
            } minimal: {
                WorkSymbol(kind: context.attributes.kind, state: state)
            }
            .widgetURL(state.url ?? context.attributes.link)
            .keylineTint(state.tint)
        }
    }
}

private struct WorkLockScreen: View {
    let attributes: WorkActivityAttributes
    let state: WorkActivityAttributes.ContentState

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            WorkSymbol(kind: attributes.kind, state: state)
                .font(.title2)
                .frame(width: 44, height: 44)
                .background(state.tint.opacity(0.18), in: Circle())
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text(attributes.title).font(.headline).lineLimit(1)
                    Spacer(minLength: 8)
                    WorkMeasure(state: state).font(.subheadline)
                }
                WorkDetail(state: state)
            }
        }
        .padding(16)
    }
}

private struct WorkDetail: View {
    let state: WorkActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(state.stage)
            if state.state == "working", let fraction = state.fraction {
                ProgressView(value: fraction).tint(state.tint)
            }
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .lineLimit(1)
    }
}

private struct WorkMeasure: View {
    let state: WorkActivityAttributes.ContentState

    var body: some View {
        if let done = state.done, let total = state.total, total > 0 {
            Text("\(done)/\(total)")
        } else if state.state == "working", let progress = state.progress {
            Text(progress, format: .percent.precision(.fractionLength(0)))
        } else {
            Image(systemName: state.state == "failed" ? "xmark" : "checkmark").foregroundStyle(state.tint)
        }
    }
}

private struct WorkSymbol: View {
    let kind: String
    let state: WorkActivityAttributes.ContentState

    var body: some View {
        Image(systemName: state.state == "failed" ? "exclamationmark.triangle.fill" : state.symbol ?? WorkSymbol.name(kind))
            .foregroundStyle(state.tint)
            .contentTransition(.symbolEffect(.replace))
    }

    private static func name(_ kind: String) -> String {
        switch kind {
        case "video": "film"
        case "edit": "scissors"
        case "app": "square.grid.2x2"
        default: "gearshape.2"
        }
    }
}

private extension WorkActivityAttributes {
    var link: URL? {
        switch kind {
        case "task": URL(string: "jarvis:///proyectos")
        case "app": URL(string: "jarvis:///creaciones")
        default: URL(string: "jarvis:///")
        }
    }
}

private extension WorkActivityAttributes.ContentState {
    var tint: Color {
        switch state {
        case "done": .green
        case "failed": .red
        default: .cyan
        }
    }

    var fraction: Double? {
        if let done, let total, total > 0 { return Double(done) / Double(total) }
        return progress.map { min(max($0, 0), 1) }
    }

    var url: URL? {
        link.flatMap { URL(string: "jarvis://\($0)") }
    }
}
