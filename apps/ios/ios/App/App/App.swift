import SwiftUI
import Capacitor
import CoreSpotlight

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea()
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
