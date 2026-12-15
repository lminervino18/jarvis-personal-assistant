import ActivityKit
import Foundation
import UIKit

/// The Live Activities of JARVIS's long processes. While the app is on screen it reads
/// `/api/phone/work` every few seconds: it starts an activity for each process that has worked for
/// over a minute, moves the running ones and ends those whose process ended. While the app sleeps
/// the server moves them with the push token each one hands over.
@MainActor
final class WorkActivities {
    static let shared = WorkActivities()
    private static let every: Duration = .seconds(15)
    private static let longAfter: TimeInterval = 60
    private static let lingerAfterEnd: TimeInterval = 5 * 60
    private static let shownKey = "workActivityRefs"

    var onToken: ((_ activityId: String, _ token: String, _ ref: String) -> Void)?
    private var followed = Set<String>()
    private var loop: Task<Void, Never>?

    private struct Item: Decodable {
        let ref: String
        let kind: String
        let title: String
        let startedAt: String
        let content: WorkActivityAttributes.ContentState
    }

    private struct Answer: Decodable {
        let items: [Item]
    }

    private init() {}

    /// Follows the activities that outlived the app, and keeps them in step while the app is on screen.
    func start() {
        Activity<WorkActivityAttributes>.activities.forEach(follow)
        let center = NotificationCenter.default
        _ = center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in WorkActivities.shared.run() }
        }
        _ = center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in WorkActivities.shared.loop?.cancel() }
        }
        if UIApplication.shared.applicationState == .active { run() }
    }

    private func run() {
        loop?.cancel()
        loop = Task {
            while !Task.isCancelled {
                await sync()
                try? await Task.sleep(for: Self.every)
            }
        }
    }

    private func sync() async {
        guard let items = await fetch() else { return }
        let running = Activity<WorkActivityAttributes>.activities.filter { $0.activityState == .active }
        for item in items {
            if let activity = running.first(where: { $0.attributes.ref == item.ref }) {
                await move(activity, to: item.content)
            } else if item.content.state == "working", !Self.shown(item.ref), let started = Self.date(item.startedAt), Date().timeIntervalSince(started) > Self.longAfter {
                begin(item, startedAt: started)
            }
        }
        for activity in running where !items.contains(where: { $0.ref == activity.attributes.ref }) {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    private func move(_ activity: Activity<WorkActivityAttributes>, to state: WorkActivityAttributes.ContentState) async {
        let content = ActivityContent(state: state, staleDate: nil)
        if state.state != "working" {
            await activity.end(content, dismissalPolicy: .after(.now.addingTimeInterval(Self.lingerAfterEnd)))
        } else if activity.content.state != state {
            await activity.update(content)
        }
    }

    private func begin(_ item: Item, startedAt: Date) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let attributes = WorkActivityAttributes(ref: item.ref, kind: item.kind, title: String(item.title.prefix(80)), startedAt: startedAt)
        guard let activity = try? Activity.request(attributes: attributes, content: ActivityContent(state: item.content, staleDate: nil), pushType: .token) else { return }
        Self.remember(item.ref)
        follow(activity)
    }

    private static func shown(_ ref: String) -> Bool {
        (UserDefaults.standard.stringArray(forKey: shownKey) ?? []).contains(ref)
    }

    private static func remember(_ ref: String) {
        let refs = (UserDefaults.standard.stringArray(forKey: shownKey) ?? []) + [ref]
        UserDefaults.standard.set(Array(refs.suffix(50)), forKey: shownKey)
    }

    private func fetch() async -> [Item]? {
        guard let credentials = GatewayCredentials.read() else { return nil }
        var request = URLRequest(url: credentials.origin.appendingPathComponent("api/phone/work"))
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 10
        guard let answer = try? await URLSession.shared.data(for: request), (answer.1 as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return (try? JSONDecoder().decode(Answer.self, from: answer.0))?.items
    }

    private func follow(_ activity: Activity<WorkActivityAttributes>) {
        guard followed.insert(activity.id).inserted else { return }
        let id = activity.id
        let ref = activity.attributes.ref
        if let token = activity.pushToken { onToken?(id, Self.hex(token), ref) }
        Task { @MainActor in
            for await token in activity.pushTokenUpdates {
                WorkActivities.shared.onToken?(id, Self.hex(token), ref)
            }
        }
    }

    private static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    private static func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }
}
