import ActivityKit
import Foundation

/// A long process JARVIS runs: a task, a video, an edit or an app. The server pushes `ContentState`
/// with exactly these keys (`apps/server/src/push/work-glance.ts`), so renaming one stops its updates.
struct WorkActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var stage: String
        var state: String
        var progress: Double?
        var done: Int?
        var total: Int?
    }

    var ref: String
    var kind: String
    var title: String
    var startedAt: Date
}
