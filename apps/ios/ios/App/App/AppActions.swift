import Foundation

/// What the owner asked the app to do from outside it (Siri, a control, Back Tap), held until the web app listens.
final class AppActions {
    static let shared = AppActions()

    enum Action: String {
        case call, morning, evening
    }

    private var pending: Action?

    var onAction: ((Action) -> Void)? {
        didSet { deliver() }
    }

    func request(_ action: Action) {
        pending = action
        deliver()
    }

    private func deliver() {
        guard let action = pending, let onAction else { return }
        pending = nil
        onAction(action)
    }
}
