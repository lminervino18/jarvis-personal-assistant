import Foundation

/// What the owner asked the app to do from outside it (Siri, a control, Back Tap), held until the web app listens.
final class AppActions {
    static let shared = AppActions()

    enum Action: String {
        case call, morning, evening
    }

    private var pending: (action: Action, opener: String?)?

    var onAction: ((Action, String?) -> Void)? {
        didSet { deliver() }
    }

    /// `opener` is what the call opens with, such as the owner's words from «Pedile a JARVIS».
    func request(_ action: Action, opener: String? = nil) {
        pending = (action, opener)
        deliver()
    }

    private func deliver() {
        guard let pending, let onAction else { return }
        self.pending = nil
        onAction(pending.action, pending.opener)
    }
}
