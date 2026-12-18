import XCTest

/// Walks through the app against the synthetic JARVIS stack (`apps/ios/scripts/test-stack.mjs`),
/// saving a screenshot of every screen into `JARVIS_SHOTS` for review.
final class JarvisUITests: XCTestCase {
    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
    private let sections = ["Agenda", "Archivos", "Creaciones", "Proyectos", "Construir"]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func record(_ issue: XCTIssue) {
        let test = name.split(separator: " ").last.map { String($0.dropLast()) } ?? "test"
        save(app.debugDescription, as: "failure-\(test)-tree.txt")
        save(springboard.debugDescription, as: "failure-\(test)-springboard.txt")
        shot("failure-\(test)", settle: 0)
        if photos.state == .runningForeground { save(photos.debugDescription, as: "failure-\(test)-photos-tree.txt") }
        super.record(issue)
    }

    func test1SignInAndLookAround() throws {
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
    }

    func test2ScanPaper() throws {
        try launchSignedIn()
        scanPaper()
    }

    func test3ShareFromPhotos() throws {
        try launchSignedIn()
        try shareFromPhotos()
    }

    func test4CallInTheBackground() throws {
        try callInTheBackground()
    }

    func test5OpenFromNotification() throws {
        try launchSignedIn()
        openFromNotification()
    }

    func test6BuildActivity() throws {
        try buildActivity()
    }

    /// «Buen día», as the owner's alarm automation runs it, opens the app in a call where JARVIS speaks first.
    func test7DayStart() throws {
        let input = try callInput()
        app.launchArguments = ["-JarvisLaunchAction", "morning"]
        app.launchEnvironment["JARVIS_CALL_INPUT"] = input.path
        app.launch()
        let microphone = springboard.alerts.buttons["Allow"]
        if microphone.waitForExistence(timeout: 10) { microphone.tap() }
        let hangUp = app.buttons["Colgar"]
        XCTAssertTrue(hangUp.waitForExistence(timeout: 30), "«Buen día» did not open the call")
        shot("38-buen-dia", settle: 3)
        hangUp.tap()
        let reply = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Recibido: Buen día")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 20), "JARVIS never got «Buen día»")
        shot("39-buen-dia-chat")
    }

    /// Picks one of the simulator's sample contacts in the system's picker and JARVIS adds that person.
    func test8PickContacts() throws {
        try launchSignedIn()
        open("Configuración")
        let choose = app.buttons["Elegir contactos del iPhone"]
        reveal(choose, in: "Conexiones")
        XCTAssertTrue(choose.waitForExistence(timeout: 15), "Configuración does not offer the iPhone's contacts")
        for _ in 0..<4 where !choose.isHittable {
            app.swipeUp()
        }
        choose.tap()
        let kate = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Kate Bell")).firstMatch
        if !kate.waitForExistence(timeout: 15), app.staticTexts["No pude abrir los contactos."].exists {
            choose.tap()
        }
        XCTAssertTrue(kate.waitForExistence(timeout: 15), "the contact picker did not open")
        shot("40-contactos", settle: 0.6)
        kate.tap()
        app.buttons["Done"].firstMatch.tap()
        let added = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Sumé 1 persona")).firstMatch
        XCTAssertTrue(added.waitForExistence(timeout: 15), "JARVIS did not add the picked contact")
        shot("41-contactos-sumados")
    }

    /// Turns on «Saber dónde estoy» and lets JARVIS's queue reach the app: a timer that counts down on
    /// the Lock Screen and a reminder for arriving where the simulator is. The workflow queues both on
    /// the server, as the tools do while the iPhone is away, and reports what the app answered.
    func test8RingAndRemind() throws {
        try launchSignedIn()
        open("Configuración")
        let location = app.switches.matching(NSPredicate(format: "label CONTAINS %@", "dónde estoy")).firstMatch
        reveal(location, in: "Cuenta")
        XCTAssertTrue(location.waitForExistence(timeout: 15), "Configuración does not offer the location")
        for _ in 0..<6 where !location.isHittable {
            app.swipeUp()
        }
        shot("42-ubicacion-apagada")
        location.tap()
        let allow = springboard.alerts.buttons["Allow While Using App"]
        if allow.waitForExistence(timeout: 15) {
            shot("43-permiso-ubicacion", settle: 0.4)
            allow.tap()
        }
        let on = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == '1'"), object: location)
        XCTAssertEqual(XCTWaiter.wait(for: [on], timeout: 15), .completed, "the location did not turn on")
        shot("44-ubicacion-activada")
        close("Configuración")

        save("", as: "phone-actions")
        XCTAssertTrue(reported("timer, pending", timeout: 30), "the workflow did not queue the phone actions: \(phoneReport())")
        app.terminate()
        app.launch()
        for step in 0..<3 {
            let alert = springboard.alerts.firstMatch
            guard alert.waitForExistence(timeout: 20) else { break }
            shot("45-permiso-\(step)", settle: 0.4)
            let yes = ["Allow Full Access", "Allow"].map { alert.buttons[$0] }.first { $0.exists }
            yes?.tap()
        }
        XCTAssertTrue(reported("timer, done"), "the timer was not set: \(phoneReport())")
        XCTAssertTrue(reported("place_reminder, done"), "the reminder was not created: \(phoneReport())")
        XCUIDevice.shared.press(.home)
        shot("46-temporizador-isla", settle: 2)
        XCTAssertTrue(liveActivity("Té").waitForExistence(timeout: 10), "the timer does not count down on the Lock Screen")
        allowLiveActivities()
        shot("47-temporizador-bloqueo", settle: 1)
        let video = springboardText("Resumen del viaje")
        if !video.waitForExistence(timeout: 5) { spreadActivityStack() }
        XCTAssertTrue(video.waitForExistence(timeout: 20), "the video being made has no Live Activity")
        XCTAssertTrue(springboardText("Armando el video").exists, "the video's Live Activity does not say what it is doing")
        shot("48-video-bloqueo", settle: 0.5)
        springboard.swipeUp()
    }

    /// Turns on «Pedir Face ID al abrir» and opens the app again: it stays covered until a face is
    /// read. The workflow enrolls a face in the simulator and matches it when this test asks; earlier,
    /// an enrolled face lets iOS ask for it to fill the password. It runs last, since the lock stays on.
    func test9LockWithFaceID() throws {
        save("", as: "faceid-enroll")
        Thread.sleep(forTimeInterval: 3)
        try launchSignedIn()
        open("Configuración")
        let lock = app.switches.matching(NSPredicate(format: "label CONTAINS %@", "al abrir")).firstMatch
        reveal(lock, in: "Cuenta")
        XCTAssertTrue(lock.waitForExistence(timeout: 15), "Configuración does not offer the lock")
        for _ in 0..<6 where !lock.isHittable {
            app.swipeUp()
        }
        guard lock.label.contains("Face ID"), lock.isEnabled else {
            throw XCTSkip("the simulator offers no Face ID: «\(lock.label)»")
        }
        shot("50-bloqueo-apagado")
        lock.tap()
        let refused = app.staticTexts["No cambió: no pude confirmar que eras vos."]
        for _ in 0..<2 where refused.waitForExistence(timeout: 10) {
            lock.tap()
        }
        allowFaceID()
        matchFace { (lock.value as? String) == "1" }
        XCTAssertEqual(lock.value as? String, "1", "the lock did not turn on")
        shot("52-bloqueo-encendido")
        app.terminate()
        app.launch()
        let cover = app.descendants(matching: .any)["jarvis-lock"]
        XCTAssertTrue(cover.waitForExistence(timeout: 15), "the app opened without asking for Face ID")
        shot("53-bloqueada", settle: 0.4)
        matchFace { !cover.exists }
        XCTAssertTrue(cover.waitForNonExistence(timeout: 10), "Face ID did not unlock the app")
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 30), "the chat did not show after unlocking")
        shot("54-desbloqueada")
    }

    /// Opens the app on the chat, signing in again only when the session from the first test was lost.
    private func launchSignedIn() throws {
        app.launchEnvironment["JARVIS_SCAN_IMAGE"] = try environment("JARVIS_SCAN_IMAGE")
        app.launch()
        let chat = app.textViews.firstMatch
        if !chat.waitForExistence(timeout: 30) { try logIn() }
        XCTAssertTrue(chat.waitForExistence(timeout: 10), "the chat never opened")
    }

    private func logIn() throws {
        let password = app.secureTextFields.firstMatch
        XCTAssertTrue(password.waitForExistence(timeout: 90), "the login never appeared")
        shot("02-login")
        let secret = try environment("JARVIS_PASSWORD")
        let enter = app.buttons["Entrar"]
        for _ in 0..<3 where !enter.isEnabled {
            password.tap()
            password.typeText(secret)
            _ = enter.wait(for: \.isEnabled, toEqual: true, timeout: 5)
        }
        shot("03-login-keyboard")
        enter.tap()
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

    /// Scans the synthetic receipt (`apps/ios/fixtures/scan-page.jpg`, handed to the app in place of the camera) and sends it in the chat.
    private func scanPaper() {
        app.descendants(matching: .any)["Adjuntar o usar Archivos"].firstMatch.tap()
        let scan = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Escanear papel")).firstMatch
        XCTAssertTrue(scan.waitForExistence(timeout: 10), "the attach menu offers no scanner")
        shot("07a-adjuntar", settle: 0.3)
        scan.tap()
        let scanned = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Escaneo ")).firstMatch
        XCTAssertTrue(scanned.waitForExistence(timeout: 90), "the scanned PDF was not attached")
        let composer = app.textViews.firstMatch
        composer.tap()
        composer.typeText("Anotá este gasto")
        let send = app.buttons["Enviar"]
        let uploaded = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: send)
        XCTAssertEqual(XCTWaiter.wait(for: [uploaded], timeout: 30), .completed, "the scanned PDF never finished uploading")
        shot("07b-escaneo-adjunto")
        send.tap()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Recibido: Anotá este gasto")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 30), "JARVIS never answered the scanned paper")
        shot("07c-escaneo-respuesta")
    }

    private func settings() {
        open("Configuración")
        shot("13-configuracion")
        let enable = app.buttons["Activar notificaciones"]
        reveal(enable, in: "Notificaciones")
        XCTAssertTrue(enable.waitForExistence(timeout: 10), "notifications are not offered")
        let online = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: enable)
        XCTAssertEqual(XCTWaiter.wait(for: [online], timeout: 60), .completed, "JARVIS stayed offline in Configuración")
        enable.tap()
        let allow = springboard.alerts.buttons["Allow"]
        XCTAssertTrue(allow.waitForExistence(timeout: 20), "iOS never asked for notifications")
        shot("14-permiso", settle: 0.4)
        allow.tap()
        let test = app.buttons["Mandarme un aviso de prueba"]
        XCTAssertTrue(test.waitForExistence(timeout: 30), "notifications did not turn on")
        shot("15-avisos-activados")
        test.tap()
        let queued = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "te llega en unos segundos")).firstMatch
        XCTAssertTrue(queued.waitForExistence(timeout: 30), "the server did not take the test notification")
        reveal(app.buttons["Revocar App del iPhone"], in: "Dispositivos")
        let logout = app.buttons["Cerrar sesión"]
        reveal(logout, in: "Cuenta")
        for _ in 0..<6 where !logout.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(logout.isHittable, "the end of Configuración cannot be reached")
        XCTAssertTrue(app.staticTexts["App para iPhone"].exists, "Configuración does not show the app's version")
        XCTAssertTrue(app.buttons["Revocar App del iPhone"].exists, "Configuración does not list the share access")
        shot("16-configuracion-abajo")
        close("Configuración")
    }

    private func allowFaceID() {
        for source in [springboard, app] {
            let allow = source.alerts.buttons["OK"]
            if allow.waitForExistence(timeout: 2) {
                shot("51-permiso-face-id", settle: 0.3)
                allow.tap()
                return
            }
        }
    }

    /// Asks the workflow to show the simulator a matching face, again while `done` is still false.
    private func matchFace(until done: () -> Bool) {
        for _ in 0..<8 {
            Thread.sleep(forTimeInterval: 2)
            if done() { return }
            save("", as: "faceid-match")
            Thread.sleep(forTimeInterval: 2)
            if done() { return }
        }
    }

    private func openFromNotification() {
        XCUIDevice.shared.press(.home)
        markReadyForPush()
        let notice = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "agenda de hoy")).firstMatch
        if !notice.waitForExistence(timeout: 20) { openNotificationCenter() }
        XCTAssertTrue(notice.waitForExistence(timeout: 15), "the notification never showed")
        shot("31-aviso", settle: 0.6)
        notice.tap()
        if !app.wait(for: .runningForeground, timeout: 5), notice.exists { notice.tap() }
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "the notification did not open the app")
        XCTAssertTrue(app.buttons["Listo"].firstMatch.waitForExistence(timeout: 30), "the notification did not open the agenda")
        shot("32-agenda-desde-aviso")
    }

    /// A call asked for from outside the app runs in the app itself: it hears a synthetic voice on screen,
    /// again from the Lock Screen's Live Activity with the app in the background, and hangs up from there.
    private func callInTheBackground() throws {
        let input = try callInput()
        app.terminate()
        app.launchArguments = ["-JarvisLaunchAction", "call"]
        app.launchEnvironment["JARVIS_CALL_INPUT"] = input.path
        app.launch()
        let microphone = springboard.alerts.buttons["Allow"]
        if microphone.waitForExistence(timeout: 20) {
            shot("22-permiso-microfono", settle: 0.3)
            microphone.tap()
        }
        let hangUp = app.buttons["Colgar"]
        XCTAssertTrue(hangUp.waitForExistence(timeout: 30), "the call did not open")
        shot("23-llamada", settle: 3)
        XCTAssertTrue(hangUp.exists, "the call closed by itself")

        try speak(into: input, as: "1")
        let finish = app.buttons["Listo"].firstMatch
        XCTAssertTrue(finish.waitForExistence(timeout: 15), "the call did not hear the owner")
        shot("24-llamada-te-escucho", settle: 0.2)
        XCTAssertTrue(finish.waitForNonExistence(timeout: 20), "the owner's turn never ended")

        XCUIDevice.shared.press(.home)
        shot("25-isla-llamada", settle: 1.5)
        let callActivity = liveActivity("JARVIS ·")
        allowLiveActivities()
        XCTAssertTrue(callActivity.waitForExistence(timeout: 40), "the call's Live Activity did not start")
        shot("26-actividad-llamada", settle: 0.6)
        try speak(into: input, as: "2")
        XCTAssertTrue(springboardText("Te escucho").waitForExistence(timeout: 15), "the call did not hear the owner in the background")
        shot("27-actividad-te-escucho", settle: 0.2)
        XCTAssertTrue(springboardText("En llamada").waitForExistence(timeout: 30), "the call did not answer in the background")
        shot("28-actividad-de-vuelta", settle: 0.2)
        allowLiveActivities()
        let activityHangUp = springboard.buttons["Colgar"].firstMatch
        XCTAssertTrue(activityHangUp.waitForExistence(timeout: 5), "the Live Activity has no hang-up button")
        activityHangUp.tap()
        XCTAssertTrue(springboardText("JARVIS ·").waitForNonExistence(timeout: 20), "hanging up did not end the Live Activity")
        shot("29-colgada", settle: 0.4)

        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(hangUp.waitForNonExistence(timeout: 10), "the app still shows the call")
        let replies = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Recibido: Hola, ¿me escuchás?"))
        XCTAssertTrue(replies.element(boundBy: 1).waitForExistence(timeout: 15), "the chat does not have both turns of the call")
        shot("30-chat-tras-llamada")
    }

    /// The folder the app hears as its microphone in the simulator (`CallAudio`'s scripted microphone).
    private func callInput() throws -> URL {
        let folder = URL(fileURLWithPath: try environment("JARVIS_SHOTS")).appendingPathComponent("call-input")
        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    /// Says the synthetic sentence into the app's microphone, moved in whole so it is never read half written.
    private func speak(into folder: URL, as name: String) throws {
        let voice = URL(fileURLWithPath: try environment("JARVIS_VOICE"))
        let partial = folder.appendingPathComponent("\(name).part")
        try FileManager.default.copyItem(at: voice, to: partial)
        try FileManager.default.moveItem(at: partial, to: folder.appendingPathComponent("\(name).aiff"))
    }

    private func springboardText(_ text: String) -> XCUIElement {
        springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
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
        shot("33-construir-pedido")
        XCUIDevice.shared.press(.home)
        shot("34-isla-sin-trabajo", settle: 1.5)
        XCTAssertFalse(liveActivity("Quiero la agenda").exists, "a request that is not work yet started a Live Activity")

        app.terminate()
        app.launchEnvironment["JARVIS_BUILD_ACTIVITY_START"] = "Quiero la agenda en modo compacto"
        app.launch()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 30), "the app did not open again")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(liveActivity("Quiero la agenda").waitForExistence(timeout: 10), "Construir's Live Activity did not start with real work")
        shot("35-actividad-en-cola", settle: 0.6)
        XCUIDevice.shared.press(.home)

        app.terminate()
        app.launchEnvironment["JARVIS_BUILD_ACTIVITY_START"] = nil
        app.launchEnvironment["JARVIS_BUILD_ACTIVITY_UPDATE"] = try environment("JARVIS_BUILD_ACTIVITY")
        app.launch()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 30), "the app did not open again")
        XCUIDevice.shared.press(.home)
        shot("36-isla-trabajando", settle: 1.5)
        let working = liveActivity("Probando el cambio")
        XCTAssertTrue(working.waitForExistence(timeout: 10), "the server's update did not reach the Live Activity")
        shot("37-actividad-trabajando", settle: 0.6)
        working.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "the Live Activity did not open the app")
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "the Live Activity did not open Construir")
        shot("38-construir-desde-actividad")
    }

    /// Shares the synthetic photo (`apps/ios/fixtures/share-photo.jpg`) from Photos to JARVIS and finds it in Archivos.
    private func shareFromPhotos() throws {
        photos.launch()
        let thumbnails = photos.images.matching(NSPredicate(format: "label BEGINSWITH %@", "Photo"))
        XCTAssertTrue(thumbnails.firstMatch.waitForExistence(timeout: 15), "Photos shows no photo")
        let share = photos.buttons["Share"].firstMatch
        for _ in 0..<5 where !share.exists {
            for label in ["Continue", "Not Now"] where photos.buttons[label].isHittable {
                photos.buttons[label].tap()
            }
            let newest = try XCTUnwrap(thumbnails.allElementsBoundByIndex.last, "Photos shows no photo")
            newest.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = share.waitForExistence(timeout: 3)
        }
        XCTAssertTrue(share.exists, "the shared photo did not open")
        shot("17-foto")
        share.tap()
        let jarvis = shareTarget()
        shot("18-hoja-compartir", settle: 0.6)
        jarvis.tap()
        let send = photos.buttons["Mandar"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 20), "Compartir con JARVIS did not open")
        shot("19-compartir-con-jarvis", settle: 0.6)
        send.tap()
        XCTAssertTrue(send.waitForNonExistence(timeout: 30), "Compartir con JARVIS did not close after taking the photo")
        shot("20-compartido", settle: 0.2)

        app.activate()
        open("Archivos")
        let photo = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "Ver ", "desde el celu")).firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 60), "the shared photo never reached Archivos")
        shot("21-archivos-con-la-foto")
        close("Archivos")
    }

    /// JARVIS in the share sheet's row of apps, scrolled into view, or from «More» when it is not in the row.
    private func shareTarget() -> XCUIElement {
        let named = NSPredicate(format: "label == %@", "JARVIS")
        let inRow = photos.descendants(matching: .any).matching(named).firstMatch
        if !inRow.waitForExistence(timeout: 10) {
            photos.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "More")).firstMatch.tap()
            let listed = photos.descendants(matching: .any).matching(named).firstMatch
            XCTAssertTrue(listed.waitForExistence(timeout: 10), "JARVIS is not in the share sheet")
            return listed
        }
        for _ in 0..<5 where !inRow.isHittable {
            let row = photos.coordinate(withNormalizedOffset: .zero)
            let width = photos.frame.width
            row.withOffset(CGVector(dx: width * 0.85, dy: inRow.frame.midY))
                .press(forDuration: 0.05, thenDragTo: row.withOffset(CGVector(dx: width * 0.15, dy: inRow.frame.midY)))
        }
        XCTAssertTrue(inRow.isHittable, "JARVIS cannot be reached in the share sheet")
        return inRow
    }

    /// Pulls down the Notification Center, where the Live Activity shows as on the Lock Screen.
    /// iOS asks once, under the first activity on the Lock Screen, whether to keep JARVIS's Live
    /// Activities; until it is answered an ended activity stays frozen there.
    private func allowLiveActivities() {
        let prompt = springboardText("Allow Live Activities")
        guard prompt.waitForExistence(timeout: 3) else { return }
        shot("28b-permiso-actividades", settle: 0.2)
        springboard.buttons.matching(NSPredicate(format: "label == %@", "Allow")).firstMatch.tap()
    }

    /// Opens the Configuración section that holds `element`. A closed section keeps its controls out of reach;
    /// one left open by an earlier test may still be loading them, so a tap that closed it opens it again.
    private func reveal(_ element: XCUIElement, in section: String) {
        if element.waitForExistence(timeout: 3) { return }
        let header = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", section)).firstMatch
        XCTAssertTrue(header.waitForExistence(timeout: 15), "Configuración has no \(section) section")
        for _ in 0..<6 where !header.isHittable {
            app.swipeUp()
        }
        header.tap()
        if element.waitForExistence(timeout: 10) { return }
        header.tap()
    }

    private func spreadActivityStack() {
        let top = springboard.otherElements["activity-content-view"].firstMatch
        guard top.exists else { return }
        top.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1.15)).tap()
        shot("47b-actividades-abiertas", settle: 0.8)
    }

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

    /// Waits for the workflow's report of the phone actions to say `text`.
    private func reported(_ text: String, timeout: TimeInterval = 60) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if phoneReport().contains(text) { return true }
            Thread.sleep(forTimeInterval: 1)
        }
        return false
    }

    private func phoneReport() -> String {
        guard let dir = ProcessInfo.processInfo.environment["JARVIS_SHOTS"] else { return "" }
        return (try? String(contentsOf: URL(fileURLWithPath: dir).appendingPathComponent("phone-actions.txt"), encoding: .utf8)) ?? ""
    }

    private func openNotificationCenter() {
        let top = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.005))
        top.press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.7)))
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
