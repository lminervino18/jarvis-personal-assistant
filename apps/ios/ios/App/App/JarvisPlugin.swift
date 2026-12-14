import Capacitor
import UserNotifications

/// What the web app asks of the iPhone: the app's build, notifications, the number on the icon and
/// Construir's Live Activity. It also hands the web app what the owner asked from outside it, such as
/// a call from Siri or a control, and every token Apple gives that Live Activity.
@objc(JarvisPlugin)
final class JarvisPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "JarvisPlugin"
    let jsName = "Jarvis"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pushStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enablePush", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startBuildActivity", returnType: CAPPluginReturnPromise),
    ]

    private static var apnsEnvironment: String {
        Bundle.main.infoDictionary?["JarvisAPNsEnvironment"] as? String ?? "production"
    }

    override func load() {
        PushCenter.shared.onOpen = { [weak self] url in
            self?.notifyListeners("pushOpened", data: ["url": url], retainUntilConsumed: true)
        }
        AppActions.shared.onAction = { [weak self] action in
            self?.notifyListeners("appAction", data: ["action": action.rawValue], retainUntilConsumed: true)
        }
        BuildActivities.shared.onToken = { [weak self] activityId, token in
            let data = ["activityId": activityId, "token": token, "environment": Self.apnsEnvironment]
            self?.notifyListeners("activityToken", data: data, retainUntilConsumed: true)
        }
        DispatchQueue.main.async { BuildActivities.shared.resume() }
    }

    @objc func info(_ call: CAPPluginCall) {
        let info = Bundle.main.infoDictionary ?? [:]
        call.resolve([
            "apnsEnvironment": Self.apnsEnvironment,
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

    @objc func startBuildActivity(_ call: CAPPluginCall) {
        let request = String((call.getString("request") ?? "").prefix(80))
        DispatchQueue.main.async {
            do {
                let activityId = try BuildActivities.shared.start(request: request)
                call.resolve(["activityId": activityId])
            } catch {
                call.reject("Las actividades en vivo están apagadas para JARVIS.", "disabled")
            }
        }
    }

    @objc func setBadge(_ call: CAPPluginCall) {
        let count = max(0, call.getInt("count") ?? 0)
        UNUserNotificationCenter.current().setBadgeCount(count) { _ in call.resolve() }
    }
}
