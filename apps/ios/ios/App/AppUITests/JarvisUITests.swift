import XCTest

/// Walks through the app against the synthetic JARVIS stack (`apps/ios/scripts/test-stack.mjs`),
/// saving a screenshot of every screen into `JARVIS_SHOTS` for review.
final class JarvisUITests: XCTestCase {
    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private let sections = ["Agenda", "Archivos", "Creaciones", "Trabajo", "Construir"]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func record(_ issue: XCTIssue) {
        save(app.debugDescription, as: "failure-tree.txt")
        super.record(issue)
    }

    func testWalkThroughTheApp() throws {
        app.launch()
        shot("01-launch", settle: 0.4)
        try logIn()
        chat()
        for (index, section) in sections.enumerated() {
            open(section)
            shot(String(format: "%02d-%@", 8 + index, slug(section)))
            close(section)
        }
        settings()
        openFromNotification()
        callFromOutside()
        try buildActivity()
    }

    private func logIn() throws {
        let password = app.secureTextFields.firstMatch
        XCTAssertTrue(password.waitForExistence(timeout: 40), "the login never appeared")
        shot("02-login")
        password.tap()
        password.typeText(try environment("JARVIS_PASSWORD"))
        shot("03-login-keyboard")
        app.buttons["Entrar"].tap()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 30), "the chat never opened")
        shot("04-home")
    }

    private func chat() {
        let composer = app.textViews.firstMatch
        composer.tap()
        shot("05-composer-focus", settle: 0.3)
        composer.typeText("Hola JARVIS")
        let tip = app.buttons["Continue"]
        if tip.waitForExistence(timeout: 1) { tip.tap() }
        shot("06-composer-keyboard")
        app.buttons["Enviar"].tap()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Recibido: Hola JARVIS")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 30), "the reply never arrived")
        shot("07-reply")
    }

    private func settings() {
        open("Configuración")
        shot("13-configuracion")
        let enable = app.buttons["Activar notificaciones"]
        XCTAssertTrue(enable.waitForExistence(timeout: 10), "notifications are not offered")
        enable.tap()
        let allow = springboard.alerts.buttons["Allow"]
        XCTAssertTrue(allow.waitForExistence(timeout: 10), "iOS never asked for notifications")
        shot("14-permiso", settle: 0.4)
        allow.tap()
        XCTAssertTrue(app.staticTexts["Activadas"].waitForExistence(timeout: 30), "notifications did not turn on")
        shot("15-avisos-activados")
        app.buttons["Mandarme un aviso de prueba"].tap()
        let queued = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "te llega en unos segundos")).firstMatch
        XCTAssertTrue(queued.waitForExistence(timeout: 15), "the server did not take the test notification")
        let logout = app.buttons["Cerrar sesión"]
        for _ in 0..<6 where !logout.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(logout.isHittable, "the end of Configuración cannot be reached")
        XCTAssertTrue(app.staticTexts["App para iPhone"].exists, "Configuración does not show the app's version")
        shot("16-configuracion-abajo")
        close("Configuración")
    }

    private func openFromNotification() {
        XCUIDevice.shared.press(.home)
        markReadyForPush()
        let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "agenda de hoy")).firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 30), "the notification never showed")
        shot("17-aviso", settle: 0.6)
        banner.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "the notification did not open the app")
        XCTAssertTrue(app.buttons["Listo"].firstMatch.waitForExistence(timeout: 10), "the notification did not open the agenda")
        shot("18-agenda-desde-aviso")
    }

    private func callFromOutside() {
        app.terminate()
        app.launchArguments = ["-JarvisLaunchAction", "call"]
        app.launch()
        let microphone = springboard.alerts.buttons["Allow"]
        if microphone.waitForExistence(timeout: 20) {
            shot("19-permiso-microfono", settle: 0.3)
            microphone.tap()
        }
        let hangUp = app.buttons["Colgar"]
        XCTAssertTrue(hangUp.waitForExistence(timeout: 30), "the call did not open")
        shot("20-llamada", settle: 3)
        XCTAssertTrue(hangUp.exists, "the call closed by itself")
        hangUp.tap()
        XCTAssertTrue(hangUp.waitForNonExistence(timeout: 5), "the call did not hang up")
    }

    private func buildActivity() throws {
        app.terminate()
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 30), "the app did not open again")
        open("Construir")
        let composer = app.textViews.matching(NSPredicate(format: "placeholderValue == %@", "¿Qué construimos?")).firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "Construir has no composer")
        composer.tap()
        composer.typeText("Quiero la agenda en modo compacto")
        let send = app.buttons.matching(NSPredicate(format: "label == %@", "Enviar")).allElementsBoundByIndex.first { $0.isEnabled && $0.isHittable }
        try XCTUnwrap(send, "Construir has no send button").tap()
        let request = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Quiero la agenda")).firstMatch
        XCTAssertTrue(request.waitForExistence(timeout: 15), "the request did not reach Construir")
        shot("21-construir-pedido")
        XCUIDevice.shared.press(.home)
        shot("22-isla-en-cola", settle: 1.5)
        XCTAssertTrue(liveActivity("Quiero la agenda").waitForExistence(timeout: 10), "Construir's Live Activity did not start")
        shot("23-actividad-en-cola", settle: 0.6)
        XCUIDevice.shared.press(.home)

        app.terminate()
        app.launchEnvironment["JARVIS_BUILD_ACTIVITY_UPDATE"] = try environment("JARVIS_BUILD_ACTIVITY")
        app.launch()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 30), "the app did not open again")
        XCUIDevice.shared.press(.home)
        shot("24-isla-trabajando", settle: 1.5)
        let working = liveActivity("Probando el cambio")
        XCTAssertTrue(working.waitForExistence(timeout: 10), "the server's update did not reach the Live Activity")
        shot("25-actividad-trabajando", settle: 0.6)
        working.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "the Live Activity did not open the app")
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "the Live Activity did not open Construir")
        shot("26-construir-desde-actividad")
    }

    /// Pulls down the Notification Center, where the Live Activity shows as on the Lock Screen.
    private func liveActivity(_ text: String) -> XCUIElement {
        let top = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.002))
        top.press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.7)))
        return springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func open(_ section: String) {
        let menu = app.buttons["Secciones"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "the sections button is missing")
        menu.tap()
        let entry = app.buttons[section].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "\(section) is missing from the sections")
        shot("drawer", settle: 0.5)
        entry.tap()
        XCTAssertTrue(app.buttons["Listo"].firstMatch.waitForExistence(timeout: 10), "\(section) did not open")
    }

    private func close(_ section: String) {
        app.buttons["Listo"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Listo"].firstMatch.waitForNonExistence(timeout: 5), "\(section) did not close")
    }

    private func markReadyForPush() {
        save("", as: "push-ready")
    }

    private func save(_ text: String, as name: String) {
        guard let dir = ProcessInfo.processInfo.environment["JARVIS_SHOTS"] else { return }
        try? Data(text.utf8).write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
    }

    private func environment(_ name: String) throws -> String {
        try XCTUnwrap(ProcessInfo.processInfo.environment[name], "\(name) is not set")
    }

    private func slug(_ text: String) -> String {
        text.folding(options: .diacriticInsensitive, locale: nil).lowercased()
    }

    private func shot(_ name: String, settle: TimeInterval = 0.8) {
        Thread.sleep(forTimeInterval: settle)
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let dir = ProcessInfo.processInfo.environment["JARVIS_SHOTS"] else { return }
        try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }
}
