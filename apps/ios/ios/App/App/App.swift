import SwiftUI
import Capacitor
import CoreSpotlight

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var lock = AppLock.shared

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea()
                .accessibilityHidden(lock.covered)
                .overlay {
                    if lock.covered { LockCover(lock: lock) }
                }
                .onChange(of: scenePhase, initial: true) { _, phase in lock.sceneChanged(to: phase) }
                .onOpenURL { url in
                    if url.scheme == "jarvis" {
                        PushCenter.shared.open(url.path.isEmpty ? "/" : url.path)
                    } else {
                        SceneDelegateProxy.shared.handle(openURL: url)
                    }
                }
                .onContinueUserActivity(CSSearchableItemActionType) { activity in
                    let identifier = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String
                    PushCenter.shared.open(identifier.flatMap(SpotlightIndex.path(of:)) ?? "/")
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
