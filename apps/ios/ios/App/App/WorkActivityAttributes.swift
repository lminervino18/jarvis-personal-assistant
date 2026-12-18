import ActivityKit
import Foundation

/// A long process JARVIS runs: a task, a video, an edit, an app or any kind the server adds. The server
/// pushes `ContentState` with exactly these keys (`apps/server/src/push/work-glance.ts`), so renaming
/// one stops its updates. `symbol` and `link` come from the server, so a new kind needs no new version.
struct WorkActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var stage: String
        var state: String
        var progress: Double?
        var done: Int?
        var total: Int?
        var symbol: String?
        var link: String?
    }

    var ref: String
    var kind: String
    var title: String
    var startedAt: Date
}
