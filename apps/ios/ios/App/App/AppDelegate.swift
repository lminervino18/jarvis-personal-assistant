import UIKit
import Capacitor
import UserNotifications

class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = PushCenter.shared
        NotificationReply.register()
        _ = NativeCall.shared
        #if DEBUG
        if let action = UserDefaults.standard.string(forKey: "JarvisLaunchAction").flatMap(AppActions.Action.init(rawValue:)) {
            AppActions.shared.request(action)
        }
        if let request = ProcessInfo.processInfo.environment["JARVIS_BUILD_ACTIVITY_START"] {
            _ = try? BuildActivities.shared.start(request: request)
        }
        if let update = ProcessInfo.processInfo.environment["JARVIS_BUILD_ACTIVITY_UPDATE"] {
            BuildActivities.shared.apply(serverUpdate: update)
        }
        #endif
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushCenter.shared.didRegister(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PushCenter.shared.didFail(error)
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        if !ShareUploads.handleEvents(identifier, completion: completionHandler) { completionHandler() }
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)
    }
}
