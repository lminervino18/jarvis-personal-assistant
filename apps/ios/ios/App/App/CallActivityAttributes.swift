import ActivityKit
import Foundation

/// The call's Live Activity. Only the app moves it, while the call runs.
struct CallActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        /// `CallStatus.Phase` of `JarvisVoice`: connecting, listening, hearing, thinking, speaking.
        var phase: String
        var muted: Bool
    }

    var startedAt: Date
}
