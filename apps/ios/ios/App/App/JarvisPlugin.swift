import AVFAudio
import Capacitor
import JarvisVoice
import UIKit
import UserNotifications
import WidgetKit

/// What the web app asks of the iPhone: the app's build, notifications, the number on the icon,
/// Construir's Live Activity, the token of the share extension and the call, which runs natively.
/// It also hands the web app what the owner asked from outside it, such as a call from Siri or a
/// control, every token Apple gives that Live Activity, and how the call goes.
@objc(JarvisPlugin)
final class JarvisPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "JarvisPlugin"
    let jsName = "Jarvis"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setNotificationButtons", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pushStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeOpened", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enablePush", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startBuildActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareReady", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keepShareToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCallMuted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishUtterance", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopReply", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "callStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanDocument", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "indexSpotlight", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearSpotlight", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appLock", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAppLock", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickContacts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "runPhoneAction", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "marketSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "locationSharing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "phoneTranscription", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPhoneTranscription", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transcribeDictation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLocationSharing", returnType: CAPPluginReturnPromise),
    ]

    private static var apnsEnvironment: String {
        Bundle.main.infoDictionary?["JarvisAPNsEnvironment"] as? String ?? "production"
    }

    /// Plays the tap the web asks for, even while the call or the dictation records.
    @objc func haptic(_ call: CAPPluginCall) {
        let style = call.getString("style") ?? "light"
        DispatchQueue.main.async {
            let session = AVAudioSession.sharedInstance()
            let restore = !session.allowHapticsAndSystemSoundsDuringRecording
            if restore {
                try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            }
            Self.play(style)
            if restore {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                    try? session.setAllowHapticsAndSystemSoundsDuringRecording(false)
                }
            }
            call.resolve()
        }
    }

    private static func play(_ style: String) {
        switch style {
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
        case "selection": UISelectionFeedbackGenerator().selectionChanged()
        default: UIImpactFeedbackGenerator(style: impact(style)).impactOccurred()
        }
    }

    private static func impact(_ style: String) -> UIImpactFeedbackGenerator.FeedbackStyle {
        switch style {
        case "medium": .medium
        case "heavy": .heavy
        case "soft": .soft
        case "rigid": .rigid
        default: .light
        }
    }

    /// Opens the share sheet with only what the web hands (a text, a link or both); it resolves when the
    /// sheet closes, saying whether the owner completed an action. Opening it never sends anything.
    @objc func share(_ call: CAPPluginCall) {
        var items: [Any] = []
        if let text = call.getString("text"), !text.isEmpty { items.append(text) }
        if let link = call.getString("url"), let url = URL(string: link) { items.append(url) }
        guard !items.isEmpty else { return call.reject("No hay nada para compartir.", "bad_request") }
        DispatchQueue.main.async {
            guard let presenter = self.presenter() else { return call.reject("No pude abrir la hoja de compartir.", "unavailable") }
            let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
            sheet.completionWithItemsHandler = { _, completed, _, _ in call.resolve(["completed": completed]) }
            if let popover = sheet.popoverPresentationController {
                popover.sourceView = presenter.view
                popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.maxY, width: 0, height: 0)
            }
            presenter.present(sheet, animated: true)
        }
    }

    /// Keeps the buttons the web hands for notifications; they show from the next notification on.
    @objc func setNotificationButtons(_ call: CAPPluginCall) {
        guard let sets = call.getArray("sets"), JSONSerialization.isValidJSONObject(sets),
              let data = try? JSONSerialization.data(withJSONObject: sets), NotificationReply.save(data)
        else { return call.reject("Los botones no son válidos.", "bad_request") }
        call.resolve()
    }

    override func load() {
        PushCenter.shared.onOpen = { [weak self] url in
            self?.notifyListeners("pushOpened", data: ["url": url], retainUntilConsumed: true)
        }
        AppActions.shared.onAction = { [weak self] action, opener in
            var data = ["action": action.rawValue]
            if let opener { data["opener"] = opener }
            self?.notifyListeners("appAction", data: data, retainUntilConsumed: true)
        }
        BuildActivities.shared.onToken = { [weak self] activityId, token in
            let data = ["activityId": activityId, "token": token, "environment": Self.apnsEnvironment]
            self?.notifyListeners("activityToken", data: data, retainUntilConsumed: true)
        }
        Task { @MainActor [weak self] in
            WorkActivities.shared.onToken = { activityId, token, ref in
                let data = ["activityId": activityId, "token": token, "environment": Self.apnsEnvironment, "kind": "work", "ref": ref]
                self?.notifyListeners("activityToken", data: data, retainUntilConsumed: true)
            }
            WorkActivities.shared.start()
        }
        PhoneTranscription.shared.prepare()
        DispatchQueue.main.async {
            BuildActivities.shared.resume()
            CallActivity.shared.endLeftovers()
            NativeCall.shared.onStatus = { [weak self] status in
                self?.notifyListeners("callState", data: Self.payload(status))
            }
            NativeCall.shared.onLevels = { [weak self] input, output in
                self?.notifyListeners("callLevels", data: ["input": input, "output": output])
            }
        }
    }

    @objc func info(_ call: CAPPluginCall) {
        let info = Bundle.main.infoDictionary ?? [:]
        call.resolve([
            "apnsEnvironment": Self.apnsEnvironment,
            "version": info["CFBundleShortVersionString"] as? String ?? "",
            "build": info["CFBundleVersion"] as? String ?? "",
            "features": ["call", "scan", "spotlight", "lock", "contacts", "transcription", "dictation", "haptic", "notificationButtons", "share"],
            "phoneActions": PhoneActions.kinds,
        ])
    }

    @objc func pushStatus(_ call: CAPPluginCall) {
        PushCenter.shared.status { call.resolve(["status": $0]) }
    }

    @objc func takeOpened(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(PushCenter.shared.takeOpened().map { ["url": $0] } ?? [:])
        }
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
            WidgetCenter.shared.reloadTimelines(ofKind: "com.lminervino18.jarvis.home.agents")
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

    /// Starts the call in the app on the chat's conversation; the web only shows what `callState` reports.
    @objc func startCall(_ call: CAPPluginCall) {
        guard let conversationId = call.getString("conversationId"), !conversationId.isEmpty, let origin = bridge?.config.serverURL else {
            return call.reject("Falta la conversación.", "bad_request")
        }
        let server = URL(string: "/", relativeTo: origin)?.absoluteURL ?? origin
        let opener = call.getString("opener").map { String($0.prefix(2_000)) }
        DispatchQueue.main.async {
            NativeCall.shared.start(server: server, conversationId: conversationId, opener: opener) { result in
                switch result {
                case .success: call.resolve()
                case .failure(let error): call.reject(error.message, error.code)
                }
            }
        }
    }

    @objc func endCall(_ call: CAPPluginCall) {
        NativeCall.shared.hangUp()
        call.resolve()
    }

    @objc func setCallMuted(_ call: CAPPluginCall) {
        NativeCall.shared.setMuted(call.getBool("muted") ?? false)
        call.resolve()
    }

    @objc func finishUtterance(_ call: CAPPluginCall) {
        NativeCall.shared.finishUtterance()
        call.resolve()
    }

    @objc func stopReply(_ call: CAPPluginCall) {
        NativeCall.shared.stopReply()
        call.resolve()
    }

    /// The call as it is now, for a web view that loaded again while it ran.
    @objc func callStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(NativeCall.shared.status.map(Self.payload) ?? ["active": false])
        }
    }

    @objc func scanDocument(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.presenter() else { return call.reject("No pude abrir el escáner.", "unavailable") }
            DocumentScanner.shared.scan(from: presenter) { result in
                switch result {
                case .success(let document?):
                    call.resolve(["pdf": document.pdf.base64EncodedString(), "pages": document.pages])
                case .success(nil):
                    call.resolve([:])
                case .failure:
                    call.reject("No pude escanear el papel.", "scan_failed")
                }
            }
        }
    }

    /// Replaces what JARVIS has in the iPhone's search with the titles the web sends; `expiresAt` is in seconds since 1970.
    @objc func indexSpotlight(_ call: CAPPluginCall) {
        let items = (call.getArray("items", JSObject.self) ?? []).prefix(500).compactMap { entry -> SpotlightIndex.Item? in
            guard let id = entry["id"] as? String, let title = entry["title"] as? String, let path = entry["path"] as? String, path.hasPrefix("/") else { return nil }
            let expiresAt = (entry["expiresAt"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) }
            return SpotlightIndex.Item(id: id, title: String(title.prefix(200)), detail: String((entry["detail"] as? String ?? "").prefix(200)), path: path, expiresAt: expiresAt)
        }
        SpotlightIndex.replace(with: Array(items)) { error in
            if error == nil { call.resolve() } else { call.reject("No pude actualizar la búsqueda del iPhone.", "spotlight") }
        }
    }

    @objc func clearSpotlight(_ call: CAPPluginCall) {
        SpotlightIndex.clear { _ in call.resolve() }
    }

    /// The contacts the owner taps in the system's picker; none when they close it.
    @objc func pickContacts(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.presenter() else { return call.reject("No pude abrir los contactos.", "unavailable") }
            let opened = ContactPicker.shared.pick(from: presenter) { picked in
                let contacts: [[String: Any]] = picked.map { contact in
                    var entry: [String: Any] = ["name": contact.name, "phones": contact.phones, "emails": contact.emails]
                    if let nickname = contact.nickname { entry["nickname"] = nickname }
                    return entry
                }
                call.resolve(["contacts": contacts])
            }
            if !opened { call.reject("Ya hay contactos abiertos.", "busy") }
        }
    }

    /// The screen on top of the app, when it can show a system picker now: UIKit drops a presentation
    /// from a view off screen or one still dismissing another, and the picker's answer never comes.
    private func presenter() -> UIViewController? {
        var top = bridge?.viewController
        while let presented = top?.presentedViewController {
            if presented.isBeingDismissed { return nil }
            top = presented
        }
        return top?.viewIfLoaded?.window == nil ? nil : top
    }

    @objc func appLock(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let lock = AppLock.shared
            let status = lock.status()
            call.resolve(["biometry": status.biometry, "available": status.available, "enabled": lock.enabled])
        }
    }

    @objc func setAppLock(_ call: CAPPluginCall) {
        let on = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            AppLock.shared.setEnabled(on) { changed in
                if changed {
                    call.resolve(["enabled": on])
                } else {
                    call.reject("No se pudo confirmar que sos vos.", "not_confirmed")
                }
            }
        }
    }

    @objc func runPhoneAction(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let kind = call.getString("kind") else { return call.reject("Falta qué hacer.") }
        let payload = (call.getObject("payload") ?? [:]).mapValues { $0 as Any }
        Task { @MainActor in
            call.resolve(await PhoneActions.shared.run(id: id, kind: kind, payload: payload))
        }
    }

    @objc func marketSession(_ call: CAPPluginCall) {
        Task { @MainActor in
            switch call.getString("action") {
            case "connect":
                guard let presenter = self.presenter() else { return call.reject("No pude abrir Mercado Libre.") }
                MarketLogin.open(from: presenter) { connected in call.resolve(["connected": connected]) }
            case "disconnect":
                guard MarketSession.clear() else { return call.reject("No se pudo borrar la sesión.") }
                call.resolve(["connected": false])
            default:
                call.resolve(["connected": !MarketSession.cookies().isEmpty])
            }
        }
    }

    @objc func locationSharing(_ call: CAPPluginCall) {
        Task { @MainActor in call.resolve(PhoneActions.shared.locationSharing()) }
    }

    @objc func phoneTranscription(_ call: CAPPluginCall) {
        Task { call.resolve(await PhoneTranscription.shared.status()) }
    }

    @objc func setPhoneTranscription(_ call: CAPPluginCall) {
        let on = call.getBool("enabled") ?? true
        Task { call.resolve(await PhoneTranscription.shared.setEnabled(on)) }
    }

    @objc func transcribeDictation(_ call: CAPPluginCall) {
        guard let encoded = call.getString("pcm"), let pcm = Data(base64Encoded: encoded) else { return call.resolve([:]) }
        Task {
            guard let text = await PhoneTranscription.shared.transcribe(pcm: pcm) else { return call.resolve([:]) }
            call.resolve(["text": text])
        }
    }

    @objc func setLocationSharing(_ call: CAPPluginCall) {
        let on = call.getBool("enabled") ?? false
        Task { @MainActor in call.resolve(await PhoneActions.shared.setLocationSharing(on)) }
    }

    private static func payload(_ status: CallStatus) -> [String: Any] {
        var payload: [String: Any] = [
            "active": status.ended == nil,
            "state": status.state,
            "muted": status.muted,
            "capturing": status.phase == .hearing,
        ]
        if let hint = status.hint { payload["hint"] = hint }
        if let ended = status.ended { payload["ended"] = ended.rawValue }
        return payload
    }

    @objc func setBadge(_ call: CAPPluginCall) {
        let count = max(0, call.getInt("count") ?? 0)
        UNUserNotificationCenter.current().setBadgeCount(count) { _ in call.resolve() }
    }
}
