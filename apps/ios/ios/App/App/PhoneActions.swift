import AlarmKit
import CoreLocation
import EventKit
import OSLog
import SwiftUI

/// What JARVIS asks the iPhone to do (`docs/iphone/native.md`): alarms and timers that ring like the
/// Clock, reminders in Apple's Reminders that iOS fires at a place, and one reading of where the
/// iPhone is once the owner turned that on. An action answers once per id: when the web app and the
/// call both hand over the same one, or the server sends it again, the first answer comes back.
@MainActor
final class PhoneActions {
    static let shared = PhoneActions()
    private static let log = Logger(subsystem: "com.lminervino18.jarvis", category: "phone")
    private static let answersKey = "phoneActionAnswers"
    private static let keptAnswers = 100
    private static let placeRadius: Double = 150
    /// The address is a bonus: past this the reading goes without it, so the server never waits for Apple's geocoder.
    private static let addressDeadline: Duration = .milliseconds(2500)

    /// The kinds this iPhone runs; alarms need iOS 26.
    nonisolated static var kinds: [String] {
        var kinds = ["place_reminder", "location", "market_read"]
        if #available(iOS 26.0, *) { kinds += ["alarm", "timer", "alarm_cancel"] }
        return kinds
    }

    private var running: [String: Task<[String: Any], Never>] = [:]
    private let location = OneLocation()

    private init() {}

    /// Runs an action and answers `ok` with its `result`, or `ok: false` with an `error` the owner can act on.
    func run(id: String, kind: String, payload: [String: Any]) async -> [String: Any] {
        if let answer = answered(id) { return answer }
        if let task = running[id] { return await task.value }
        let task = Task { await self.perform(id: id, kind: kind, payload: payload) }
        running[id] = task
        let answer = await task.value
        running[id] = nil
        if kind != "location" && kind != "market_read" { remember(id, answer) }
        Self.log.info("\(kind, privacy: .public) \(answer["ok"] as? Bool == true ? "done" : "refused", privacy: .public)")
        return answer
    }

    /// Whether JARVIS may read where the iPhone is, whether iOS refused it or asks again each time
    /// («Permitir una vez»), and whether it gives the exact place or only the area.
    func locationSharing() -> [String: Any] {
        ["enabled": location.shared, "blocked": location.blocked, "askAgain": location.askAgain, "precise": location.precise]
    }

    /// Turns the location on, asking iOS the first time, or off.
    func setLocationSharing(_ on: Bool) async -> [String: Any] {
        await location.setShared(on)
        return locationSharing()
    }

    private func perform(id: String, kind: String, payload: [String: Any]) async -> [String: Any] {
        do {
            let result: [String: Any]
            switch kind {
            case "alarm", "timer", "alarm_cancel":
                guard #available(iOS 26.0, *), let alarmId = UUID(uuidString: kind == "alarm_cancel" ? payload["alarmId"] as? String ?? "" : id) else {
                    throw Refusal("Las alarmas necesitan iOS 26.")
                }
                result = kind == "alarm_cancel" ? try Alarms.cancel(alarmId) : try await Alarms.set(alarmId, timer: kind == "timer", payload: payload)
            case "place_reminder":
                result = try await placeReminder(payload)
            case "market_read":
                result = try await MarketBrowser.read(payload)
            case "location":
                result = try await currentPlace()
            default:
                throw Refusal("Esta versión de la app no sabe hacer eso.")
            }
            return ["ok": true, "result": result]
        } catch let refusal as Refusal {
            return ["ok": false, "error": refusal.message]
        } catch {
            return ["ok": false, "error": "iOS no lo permitió: \(error.localizedDescription)"]
        }
    }

    private func placeReminder(_ payload: [String: Any]) async throws -> [String: Any] {
        guard let text = payload["text"] as? String else { throw Refusal("Falta qué recordar.") }
        let store = EKEventStore()
        guard try await store.requestFullAccessToReminders() else {
            throw Refusal("No tengo permiso para Recordatorios: habilitalo en Ajustes › JARVIS › Recordatorios.")
        }
        let place: (title: String, location: CLLocation)
        if let address = payload["address"] as? String {
            guard let found = try? await CLGeocoder().geocodeAddressString(address).first, let spot = found.location else {
                throw Refusal("No encontré «\(address)» en el mapa.")
            }
            place = (Self.describe(found) ?? address, spot)
        } else {
            let here = try await location.read()
            place = (await Self.address(of: here, within: Self.addressDeadline) ?? "Donde estabas", here)
        }
        let structured = EKStructuredLocation(title: place.title)
        structured.geoLocation = place.location
        structured.radius = Self.placeRadius
        let alarm = EKAlarm()
        alarm.structuredLocation = structured
        alarm.proximity = payload["on"] as? String == "leave" ? .leave : .enter
        let reminder = EKReminder(eventStore: store)
        reminder.title = text
        reminder.calendar = try Self.list(in: store)
        reminder.addAlarm(alarm)
        try store.save(reminder, commit: true)
        return ["place": place.title]
    }

    /// The owner's default list, or a «JARVIS» list on an iPhone that has none yet.
    private static func list(in store: EKEventStore) throws -> EKCalendar {
        if let list = store.defaultCalendarForNewReminders() ?? store.calendars(for: .reminder).first(where: { $0.title == "JARVIS" }) {
            return list
        }
        guard let source = store.sources.first(where: { $0.sourceType == .local }) ?? store.sources.first else {
            throw Refusal("No hay dónde guardar recordatorios: abrí la app Recordatorios una vez.")
        }
        let list = EKCalendar(for: .reminder, eventStore: store)
        list.title = "JARVIS"
        list.source = source
        try store.saveCalendar(list, commit: true)
        return list
    }

    /// Where the iPhone is, how sure iOS is (`accuracyMeters`, `precise`) and when it got the fix (`at`);
    /// the address only when Apple's geocoder answers within `addressDeadline`.
    private func currentPlace() async throws -> [String: Any] {
        let here = try await location.read()
        var result: [String: Any] = [
            "latitude": here.coordinate.latitude,
            "longitude": here.coordinate.longitude,
            "accuracyMeters": Int(here.horizontalAccuracy.rounded()),
            "at": ISO8601DateFormatter().string(from: here.timestamp),
            "precise": location.precise,
        ]
        if let address = await Self.address(of: here, within: Self.addressDeadline) { result["address"] = address }
        return result
    }

    private static func address(of spot: CLLocation, within limit: Duration) async -> String? {
        let geocoder = CLGeocoder()
        let deadline = Task {
            try await Task.sleep(for: limit)
            geocoder.cancelGeocode()
        }
        defer { deadline.cancel() }
        guard let placemark = try? await geocoder.reverseGeocodeLocation(spot).first else { return nil }
        return describe(placemark)
    }

    private static func describe(_ placemark: CLPlacemark) -> String? {
        let parts = [placemark.name, placemark.locality].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    private func answered(_ id: String) -> [String: Any]? {
        let answers = UserDefaults.standard.array(forKey: Self.answersKey) as? [[String: Any]] ?? []
        return answers.first { $0["id"] as? String == id }?["answer"] as? [String: Any]
    }

    private func remember(_ id: String, _ answer: [String: Any]) {
        var answers = UserDefaults.standard.array(forKey: Self.answersKey) as? [[String: Any]] ?? []
        answers.append(["id": id, "answer": answer])
        UserDefaults.standard.set(Array(answers.suffix(Self.keptAnswers)), forKey: Self.answersKey)
    }
}

/// Why an action could not run, in words for the owner.
struct Refusal: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

/// JARVIS's alarms and timers in AlarmKit, under the id the server gave each one.
@available(iOS 26.0, *)
@MainActor
private enum Alarms {
    static func set(_ id: UUID, timer: Bool, payload: [String: Any]) async throws -> [String: Any] {
        guard let text = payload["at"] as? String, let at = ISO8601DateFormatter.withFractions.date(from: text) ?? ISO8601DateFormatter().date(from: text) else {
            throw Refusal("Falta la hora.")
        }
        guard at.timeIntervalSinceNow > 1 else { throw Refusal("Esa hora ya pasó.") }
        try await authorize()
        if try AlarmManager.shared.alarms.contains(where: { $0.id == id }) { return ["scheduled": true] }
        let label = payload["label"] as? String ?? (timer ? "Temporizador" : "Alarma")
        let configuration = AlarmManager.AlarmConfiguration<JarvisAlarm>(
            countdownDuration: timer ? Alarm.CountdownDuration(preAlert: at.timeIntervalSinceNow, postAlert: nil) : nil,
            schedule: timer ? nil : .fixed(at),
            attributes: attributes(label, timer: timer),
            stopIntent: nil,
            secondaryIntent: nil,
            sound: .default
        )
        _ = try await AlarmManager.shared.schedule(id: id, configuration: configuration)
        return ["scheduled": true]
    }

    static func cancel(_ id: UUID) throws -> [String: Any] {
        if try AlarmManager.shared.alarms.contains(where: { $0.id == id }) { try AlarmManager.shared.cancel(id: id) }
        return ["cancelled": true]
    }

    private static func authorize() async throws {
        switch AlarmManager.shared.authorizationState {
        case .authorized: return
        case .notDetermined:
            if try await AlarmManager.shared.requestAuthorization() == .authorized { return }
        default: break
        }
        throw Refusal("No tengo permiso para poner alarmas: habilitalo en Ajustes › JARVIS › Alarmas.")
    }

    private static func attributes(_ label: String, timer: Bool) -> AlarmAttributes<JarvisAlarm> {
        let title = LocalizedStringResource(stringLiteral: label)
        let stop = AlarmButton(text: "Listo", textColor: .white, systemImageName: "checkmark")
        let presentation = AlarmPresentation(
            alert: AlarmPresentation.Alert(title: title, stopButton: stop, secondaryButton: nil, secondaryButtonBehavior: nil),
            countdown: timer ? AlarmPresentation.Countdown(title: title, pauseButton: nil) : nil,
            paused: timer ? AlarmPresentation.Paused(title: title, resumeButton: AlarmButton(text: "Seguir", textColor: .white, systemImageName: "play.fill")) : nil
        )
        return AlarmAttributes(presentation: presentation, metadata: JarvisAlarm(), tintColor: .orange)
    }
}

private extension ISO8601DateFormatter {
    static let withFractions: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
}

/// One reading of where the iPhone is, only while the owner keeps «Saber dónde estoy» on. It never
/// keeps following the location: each reading starts the location service and stops it as soon as it
/// has a precise enough fix or its time is up, keeping the best fix it got. A fix older than two
/// minutes is never used.
@MainActor
private final class OneLocation: NSObject, CLLocationManagerDelegate {
    private static let key = "locationShared"
    private static let timeout: Duration = .seconds(8)
    private static let askTimeout: Duration = .seconds(8)
    private static let goodEnough: CLLocationAccuracy = 25
    private static let freshSeconds: TimeInterval = 15
    private static let oldestSeconds: TimeInterval = 120
    private static let deniedMessage = "iOS no le da la ubicación a JARVIS: habilitala en Ajustes › JARVIS › Ubicación (en la app, Configuración › Saber dónde estoy › Abrir Ajustes)."
    private let manager = CLLocationManager()
    private var reading: CheckedContinuation<CLLocation, Error>?
    private var best: CLLocation?
    private var asking: CheckedContinuation<Void, Never>?
    private var askTimer: Task<Void, Never>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    var shared: Bool { chosen && !blocked }
    var blocked: Bool { [.denied, .restricted].contains(manager.authorizationStatus) }
    /// The owner chose «Permitir una vez»: the permission went back to undecided, so iOS asks again.
    var askAgain: Bool { chosen && manager.authorizationStatus == .notDetermined }
    var precise: Bool { manager.accuracyAuthorization == .fullAccuracy }
    private var chosen: Bool { UserDefaults.standard.bool(forKey: Self.key) }
    private var allowed: Bool { [.authorizedWhenInUse, .authorizedAlways].contains(manager.authorizationStatus) }

    func setShared(_ on: Bool) async {
        if on, manager.authorizationStatus == .notDetermined { await ask(within: .seconds(60)) }
        UserDefaults.standard.set(on && allowed, forKey: Self.key)
    }

    func read() async throws -> CLLocation {
        guard chosen else {
            throw Refusal("La ubicación está apagada: el dueño la activa en Configuración › Saber dónde estoy.")
        }
        if manager.authorizationStatus == .notDetermined {
            await ask(within: Self.askTimeout)
            guard allowed || blocked else {
                throw Refusal("iOS le está pidiendo permiso al dueño (la última vez eligió «Permitir una vez»): que toque «Al usar la app» y lo pida de nuevo.")
            }
        }
        guard allowed else { throw Refusal(Self.deniedMessage) }
        guard reading == nil else { throw Refusal("Ya estoy leyendo la ubicación.") }
        best = nil
        let timer = Task { [weak self] in
            try await Task.sleep(for: Self.timeout)
            self?.timeUp()
        }
        defer { timer.cancel() }
        return try await withCheckedThrowingContinuation { continuation in
            reading = continuation
            manager.startUpdatingLocation()
        }
    }

    private func ask(within limit: Duration) async {
        guard asking == nil else { return }
        await withCheckedContinuation { continuation in
            asking = continuation
            askTimer = Task { [weak self] in
                try? await Task.sleep(for: limit)
                if !Task.isCancelled { self?.answered() }
            }
            manager.requestWhenInUseAuthorization()
        }
    }

    private func answered() {
        askTimer?.cancel()
        askTimer = nil
        guard let asking else { return }
        self.asking = nil
        asking.resume()
    }

    private func consider(_ fixes: [CLLocation]) {
        for fix in fixes where fix.horizontalAccuracy >= 0 && -fix.timestamp.timeIntervalSinceNow <= Self.oldestSeconds {
            if best.map({ fix.horizontalAccuracy < $0.horizontalAccuracy }) ?? true { best = fix }
        }
        guard let best, -best.timestamp.timeIntervalSinceNow <= Self.freshSeconds,
              best.horizontalAccuracy <= Self.goodEnough || !precise else { return }
        finish(.success(best))
    }

    private func timeUp() {
        let cached = manager.location.flatMap { -$0.timestamp.timeIntervalSinceNow <= Self.oldestSeconds ? $0 : nil }
        if let fix = best ?? cached { return finish(.success(fix)) }
        finish(.failure(Refusal("El iPhone no encontró dónde está a tiempo: puede estar sin señal de GPS ni Wi-Fi.")))
    }

    private func finish(_ result: Result<CLLocation, Error>) {
        guard let reading else { return }
        self.reading = nil
        manager.stopUpdatingLocation()
        reading.resume(with: result)
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        Task { @MainActor in self.consider(locations) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let code = (error as? CLError)?.code
        Task { @MainActor in
            if code == .locationUnknown { return }
            self.finish(.failure(Refusal(code == .denied ? Self.deniedMessage : "No pude leer la ubicación: \(error.localizedDescription)")))
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            guard self.manager.authorizationStatus != .notDetermined else { return }
            self.answered()
        }
    }
}
