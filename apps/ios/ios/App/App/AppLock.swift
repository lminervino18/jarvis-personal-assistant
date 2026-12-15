import LocalAuthentication
import OSLog
import SwiftUI

/// Face ID before showing JARVIS, when the owner turns it on in Configuración. The app covers itself
/// whenever it leaves the screen, and asks again at launch or after more than a minute away. The
/// passcode is the fallback, so a face that is not read never shuts the owner out.
@MainActor
final class AppLock: ObservableObject {
    static let shared = AppLock()
    private static let key = "appLock"
    private static let grace: TimeInterval = 60
    private static let log = Logger(subsystem: "com.lminervino18.jarvis", category: "lock")

    @Published private(set) var covered = false
    @Published private(set) var locked = false
    private var leftAt: Date?
    private var asking = false
    private var askOnActive = false

    private init() {
        locked = enabled
        covered = enabled
        askOnActive = enabled
    }

    var enabled: Bool { UserDefaults.standard.bool(forKey: Self.key) }

    /// Which sensor the iPhone unlocks with, and whether it can ask at all (it cannot without a passcode).
    func status() -> (biometry: String, available: Bool) {
        let context = LAContext()
        let available = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
        let biometry: String
        switch context.biometryType {
        case .faceID: biometry = "faceID"
        case .touchID: biometry = "touchID"
        case .opticID: biometry = "opticID"
        default: biometry = "none"
        }
        return (biometry, available)
    }

    /// Turns the lock on or off once the owner proves it is them; answers whether it changed.
    func setEnabled(_ on: Bool, completion: @escaping (Bool) -> Void) {
        guard !on || status().available else { return completion(false) }
        authenticate(reason: on ? "Pedir Face ID al abrir JARVIS" : "Dejar de pedir Face ID al abrir JARVIS") { passed in
            if passed { UserDefaults.standard.set(on, forKey: Self.key) }
            completion(passed)
        }
    }

    /// Follows the app on and off the screen; asks by itself only at launch and after the minute away,
    /// so cancelling leaves «Desbloquear» instead of asking again and again.
    func sceneChanged(to phase: ScenePhase) {
        guard enabled, !asking else { return }
        switch phase {
        case .background:
            leftAt = leftAt ?? Date()
            covered = true
        case .inactive:
            covered = true
        case .active:
            if let leftAt, Date().timeIntervalSince(leftAt) > Self.grace {
                locked = true
                askOnActive = true
            }
            leftAt = nil
            if !locked {
                covered = false
            } else if askOnActive {
                askOnActive = false
                unlock()
            }
        @unknown default:
            break
        }
    }

    func unlock() {
        authenticate(reason: "Abrir JARVIS") { [weak self] passed in
            guard let self, passed else { return }
            locked = false
            covered = false
        }
    }

    private func authenticate(reason: String, completion: @escaping (Bool) -> Void) {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return completion(true) }
        asking = true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { passed, error in
            if let error = error as? LAError {
                Self.log.notice("not confirmed: LAError \(error.code.rawValue, privacy: .public)")
            }
            DispatchQueue.main.async {
                self.asking = false
                completion(passed)
            }
        }
    }
}

/// What covers JARVIS while it is locked or out of sight.
struct LockCover: View {
    @ObservedObject var lock: AppLock

    var body: some View {
        ZStack {
            Rectangle().fill(.black).ignoresSafeArea()
            VStack(spacing: 20) {
                Image(systemName: "lock.fill")
                    .font(.system(size: 44, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.85))
                Text("JARVIS")
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(.white)
                if lock.locked {
                    Button("Desbloquear") { lock.unlock() }
                        .modifier(UnlockStyle())
                        .controlSize(.large)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jarvis-lock")
    }
}

private struct UnlockStyle: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.buttonStyle(.glass)
        } else {
            content.buttonStyle(.borderedProminent).tint(.white.opacity(0.18))
        }
    }
}
