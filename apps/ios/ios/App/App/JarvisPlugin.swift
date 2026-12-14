import Capacitor
import UserNotifications

/// What the web app asks of the iPhone: the app's build, notifications, the number on the icon,
/// Construir's Live Activity and the token of the share extension. It also hands the web app what the owner asked from outside it, such as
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
        CAPPluginMethod(name: "shareReady", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keepShareToken", returnType: CAPPluginReturnPromise),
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

    /// Whether the share extension has a token the server still takes; a revoked one is forgotten.
    @objc func shareReady(_ call: CAPPluginCall) {
        guard let saved = GatewayCredentials.read() else { return call.resolve(["ready": false]) }
        var request = URLRequest(url: saved.origin.appendingPathComponent("api/phone/check"))
        request.setValue("Bearer \(saved.token)", forHTTPHeaderField: "Authorization")
        URLSession.shared.dataTask(with: request) { _, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode
            if status == 401 { GatewayCredentials.clear() }
            call.resolve(["ready": status != 401])
        }.resume()
    }

    /// Keeps the token the web got with the owner's session, for the server this app loads and no other.
    @objc func keepShareToken(_ call: CAPPluginCall) {
        guard let token = call.getString("token"), !token.isEmpty, let origin = bridge?.config.serverURL else {
            return call.reject("Falta el token.", "bad_request")
        }
        let server = URL(string: "/", relativeTo: origin)?.absoluteURL ?? origin
        if GatewayCredentials.save(.init(origin: server, token: token)) {
            call.resolve()
        } else {
            call.reject("No se pudo guardar en el llavero.", "keychain")
        }
    }

    @objc func setBadge(_ call: CAPPluginCall) {
        let count = max(0, call.getInt("count") ?? 0)
        UNUserNotificationCenter.current().setBadgeCount(count) { _ in call.resolve() }
    }
}
