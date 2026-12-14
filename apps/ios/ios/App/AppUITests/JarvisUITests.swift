import XCTest

/// Walks through the app against the synthetic JARVIS stack (`apps/ios/scripts/test-stack.mjs`),
/// saving a screenshot of every screen into `JARVIS_SHOTS` for review.
final class JarvisUITests: XCTestCase {
    private let app = XCUIApplication()
    private let sections = ["Agenda", "Archivos", "Creaciones", "Trabajo", "Construir", "Configuración"]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testWalkThroughTheApp() throws {
        app.launch()
        shot("01-launch", settle: 0.4)

        let password = app.secureTextFields.firstMatch
        XCTAssertTrue(password.waitForExistence(timeout: 40), "the login never appeared")
        shot("02-login")
        password.tap()
        password.typeText(try environment("JARVIS_PASSWORD"))
        shot("03-login-keyboard")
        app.buttons["Entrar"].tap()

        let composer = app.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 30), "the chat never opened")
        shot("04-home")

        composer.tap()
        composer.typeText("Hola JARVIS")
        shot("05-composer-keyboard")
        app.buttons["Enviar"].tap()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Recibido: Hola JARVIS")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 30), "the reply never arrived")
        shot("06-reply")

        for (index, section) in sections.enumerated() {
            open(section)
            shot(String(format: "%02d-%@", 7 + index, slug(section)))
            if section == "Configuración" {
                app.swipeUp()
                shot("13-configuracion-abajo")
            }
            app.buttons["Listo"].firstMatch.tap()
        }
        shot("14-back-home")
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
