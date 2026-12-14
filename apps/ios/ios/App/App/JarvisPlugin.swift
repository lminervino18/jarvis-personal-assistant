import Capacitor
import UserNotifications

/// What the web app asks of the iPhone: the app's build, notifications and the number on the icon.
/// It also hands the web app what the owner asked from outside it, such as a call from Siri or a control.
@objc(JarvisPlugin)
final class JarvisPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "JarvisPlugin"
    let jsName = "Jarvis"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pushStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enablePush", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise),
    ]

    override func load() {
        PushCenter.shared.onOpen = { [weak self] url in
            self?.notifyListeners("pushOpened", data: ["url": url], retainUntilConsumed: true)
        }
        AppActions.shared.onAction = { [weak self] action in
            self?.notifyListeners("appAction", data: ["action": action.rawValue], retainUntilConsumed: true)
        }
    }

    @objc func info(_ call: CAPPluginCall) {
        let info = Bundle.main.infoDictionary ?? [:]
        call.resolve([
            "apnsEnvironment": info["JarvisAPNsEnvironment"] as? String ?? "production",
            "version": info["CFBundleShortVersionString"] as? String ?? "",
            "build": info["CFBundleVersion"] as? String ?? "",
        ])
    }

    @objc func pushStatus(_ call: CAPPluginCall) {
        PushCenter.shared.status { call.resolve(["status": $0]) }
    }

    @objc func enablePush(_ call: CAPPluginCall) {
        PushCenter.shared.enable { result in
            switch result {
            case .success(let token): call.resolve(["token": token])
            case .failure(let error): call.reject(error.localizedDescription, (error as? PushError)?.code ?? "failed")
            }
        }
    }

    @objc func setBadge(_ call: CAPPluginCall) {
        let count = max(0, call.getInt("count") ?? 0)
        UNUserNotificationCenter.current().setBadgeCount(count) { _ in call.resolve() }
    }
}
