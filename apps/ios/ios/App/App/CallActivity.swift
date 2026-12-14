import ActivityKit
import JarvisVoice

/// Shows the call on the Lock Screen and in the Dynamic Island while it runs. Main queue only.
final class CallActivity {
    static let shared = CallActivity()

    private var activity: Activity<CallActivityAttributes>?
    private var shown: CallActivityAttributes.ContentState?

    /// A call never outlives the app: what a previous launch left on the Lock Screen goes away.
    func endLeftovers() {
        for leftover in Activity<CallActivityAttributes>.activities where leftover.id != activity?.id {
            Task { await leftover.end(nil, dismissalPolicy: .immediate) }
        }
    }

    func show(_ status: CallStatus) {
        guard status.ended == nil else { return end() }
        let state = CallActivityAttributes.ContentState(phase: status.phase.rawValue, muted: status.muted)
        guard state != shown else { return }
        shown = state
        let content = ActivityContent(state: state, staleDate: nil)
        if let activity {
            Task { await activity.update(content) }
            return
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        activity = try? Activity.request(attributes: CallActivityAttributes(startedAt: .now), content: content, pushType: nil)
    }

    private func end() {
        shown = nil
        guard let activity else { return }
        self.activity = nil
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }
}
