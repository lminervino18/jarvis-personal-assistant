import ActivityKit
import Foundation

enum BuildActivityError: Error {
    case disabled
}

/// Starts Construir's Live Activity and passes on every push token Apple gives it, so the server can move it.
final class BuildActivities {
    static let shared = BuildActivities()

    var onToken: ((_ activityId: String, _ token: String) -> Void)?
    private var followed = Set<String>()

    /// Follows the activities that outlived the app again, since Apple may give them new tokens.
    func resume() {
        Activity<BuildActivityAttributes>.activities.forEach(follow)
    }

    /// The activity already running, or a new one for this request. Throws when the owner turned Live Activities off.
    func start(request: String) throws -> String {
        if let running = Activity<BuildActivityAttributes>.activities.first(where: { $0.activityState == .active }) {
            follow(running)
            return running.id
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { throw BuildActivityError.disabled }
        let queued = BuildActivityAttributes.ContentState(status: "queued", activity: "", done: 0, total: 0)
        let activity = try Activity.request(
            attributes: BuildActivityAttributes(request: request, startedAt: .now),
            content: ActivityContent(state: queued, staleDate: nil),
            pushType: .token
        )
        follow(activity)
        return activity.id
    }

    #if DEBUG
    /// Moves the running activities with an update shaped exactly like the server's, for the simulator walk.
    func apply(serverUpdate json: String) {
        guard let state = try? JSONDecoder().decode(BuildActivityAttributes.ContentState.self, from: Data(json.utf8)) else { return }
        for activity in Activity<BuildActivityAttributes>.activities {
            Task { await activity.update(ActivityContent(state: state, staleDate: nil)) }
        }
    }
    #endif

    private func follow(_ activity: Activity<BuildActivityAttributes>) {
        guard followed.insert(activity.id).inserted else { return }
        let id = activity.id
        if let token = activity.pushToken { onToken?(id, hex(token)) }
        Task { @MainActor [weak self] in
            for await token in activity.pushTokenUpdates {
                guard let self else { return }
                self.onToken?(id, self.hex(token))
            }
        }
    }

    private func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }
}
