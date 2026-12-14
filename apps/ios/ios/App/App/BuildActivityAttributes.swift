import ActivityKit
import Foundation

/// Construir's Live Activity. The server pushes `ContentState` with exactly these keys
/// (`apps/server/src/push/live-activities.ts`), so renaming one stops its updates.
struct BuildActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var status: String
        var activity: String
        var done: Int
        var total: Int
        var publication: String?
        var resumeAt: Double?
    }

    var request: String
    var startedAt: Date
}
