import XCTest

@MainActor
final class DeviceReviewTests: XCTestCase {
    func testInstalledPhoneReadOnly() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let composer = app.descendants(matching: .any)["tot.composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 40), "The phone must restore its existing authenticated Tot connection")
        let original = composer.value as? String
        let messages = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'"))
        XCTAssertTrue(messages.firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(app.staticTexts["Working…"].exists, "Internal worker status belongs in task cards, not a duplicate chat row")
        capture("phone-live-host")
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        capture("phone-focused-composer")
        if original?.isEmpty == true {
            let short = "Tot iPhone review"
            let extra = String(repeating: "\nReview line for composer overflow.", count: 8)
            composer.typeText(short)
            capture("phone-short-composer")
            composer.typeText(extra)
            capture("phone-long-composer")
            XCTAssertTrue((composer.value as? String) == short + extra)
            composer.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: (short + extra).count))
        }
        dismissKeyboard(in: app)
        XCTAssertTrue((composer.value as? String) == original, "Composer inspection must preserve the phone's draft")
        capture("phone-idle-composer")
        app.swipeDown(velocity: .fast); app.swipeUp(velocity: .fast)
        capture("phone-thread-scroll")

        app.openTotSettings()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
        capture("phone-settings")
        reveal(app.buttons["Replies & instructions"], in: app)
        app.buttons["Replies & instructions"].tap()
        XCTAssertTrue(app.switches["Detailed replies"].waitForExistence(timeout: 5))
        capture("phone-conversation-settings")
        app.navigationBars["Conversation"].buttons["BackButton"].tap()
        reveal(app.buttons["Connection & access"], in: app)
        app.buttons["Connection & access"].tap()
        XCTAssertTrue(app.staticTexts["Status, Connected"].waitForExistence(timeout: 10))
        capture("phone-host-connection")
        app.navigationBars["Connection"].buttons["BackButton"].tap()
        app.navigationBars["Settings"].swipeDown(velocity: .fast)

        app.buttons["tot.attach"].tap()
        XCTAssertTrue(app.buttons["Photo library"].firstMatch.waitForExistence(timeout: 5))
        capture("phone-attachments")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.3)).tap()
        app.openTotSettings()
        for _ in 0..<6 where !app.buttons["tot.browser"].isHittable { app.swipeUp() }
        app.buttons["tot.browser"].tap()
        let address = app.textFields["tot.browser-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap(); address.typeText("https://dashboard.builtbypete.dev\n")
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(app.webViews.firstMatch.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'Sign in'")).firstMatch.waitForExistence(timeout: 30))
        capture("phone-real-dashboard")
        address.tap(); app.buttons["tot.browser-clear"].tap()
        address.typeText("https://www.builtbypete.dev\n")
        let back = app.buttons["tot.browser-back"]
        let backReady = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: back)
        XCTAssertEqual(XCTWaiter.wait(for: [backReady], timeout: 20), .completed)
        back.tap()
        let forward = app.buttons["tot.browser-forward"]
        let forwardReady = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: forward)
        XCTAssertEqual(XCTWaiter.wait(for: [forwardReady], timeout: 15), .completed)
        forward.tap()
        app.buttons["tot.browser-reload"].tap()
        app.buttons["Hide address bar"].tap()
        capture("phone-fullscreen-web-preview")
        app.buttons["Show address bar"].tap()
        address.tap(); app.buttons["tot.browser-clear"].tap()
        address.typeText("native SwiftUI\n")
        let search = app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "value == %@", "native SwiftUI")).firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 40))
        XCTAssertTrue((address.value as? String ?? "").contains("search.brave.com"))
        capture("phone-brave-search")
        address.tap(); app.buttons["tot.browser-clear"].tap()
        address.typeText("https://www.google.com\n")
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue((address.value as? String ?? "").contains("google.com"))
        capture("phone-public-google")
        if let tailURL = ProcessInfo.processInfo.environment["TOT_TEST_TAILSCALE_URL"] {
            address.tap(); app.buttons["tot.browser-clear"].tap()
            address.typeText(tailURL + "\n")
            Thread.sleep(forTimeInterval: 3)
            XCTAssertFalse(app.staticTexts["tot.browser-error"].exists)
            capture("phone-reachable-tailscale")
        }
        app.buttons["tot.browser-close"].tap()
        app.navigationBars["Settings"].swipeDown(velocity: .fast)
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        XCTAssertTrue((composer.value as? String) == original, "The phone's existing draft must remain unchanged")
        capture("phone-draft-retained")
    }

    /// Runs on an already paired phone without sending a message, changing settings, or replacing its host.
    func testPairedPhoneProjectChatAndTeam() throws {
        continueAfterFailure = false
        let app = pairedPhone()
        let mainDraft = element("tot.composer", in: app).value as? String
        openChannels(in: app)
        app.buttons["tot.channels.toggle-projects"].tap()
        let project = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "tot.channels.project."))
        let preferred = project.matching(NSPredicate(format: "label CONTAINS[c] %@", "nfl-pickem")).firstMatch
        XCTAssertTrue(project.firstMatch.waitForExistence(timeout: 25), "The paired host should supply project channels")
        (preferred.isHittable ? preferred : project.firstMatch).tap()

        let composer = element("tot.channel.composer", in: app)
        XCTAssertTrue(composer.waitForExistence(timeout: 15))
        XCTAssertTrue(composer.isEnabled, "Project bot chat is writable with a Chat and control pairing")
        XCTAssertTrue(element("tot.channel.title", in: app).exists)
        XCTAssertTrue(app.buttons["tot.channel.attach"].isEnabled)
        XCTAssertTrue(app.buttons["tot.channel.composer-action"].isEnabled)
        XCTAssertFalse(app.staticTexts["Read-only"].exists)
        XCTAssertFalse(app.staticTexts["Subagent · read-only"].exists)
        XCTAssertFalse(app.navigationBars.buttons["BackButton"].exists, "Channels is the sole top-level navigation control")
        capture("phone-project-chat")

        let transcript = app.scrollViews["tot.channel.transcript"]
        if transcript.waitForExistence(timeout: 12) {
            transcript.swipeDown(velocity: .fast)
            transcript.swipeUp(velocity: .fast)
            XCTAssertFalse(app.staticTexts["Read-only"].exists)
        }
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8))
        capture("phone-project-composer-keyboard")
        openChannels(in: app)
        app.buttons["tot.channels.close"].tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 8), "Closing Channels should not switch chats")

        let toolbarTeam = app.buttons["tot.channel.team"]
        XCTAssertTrue(toolbarTeam.isHittable)
        toolbarTeam.tap()
        XCTAssertTrue(app.navigationBars["Project team"].waitForExistence(timeout: 8))
        capture("phone-project-team")
        let worker = app.cells.firstMatch
        if worker.waitForExistence(timeout: 4) {
            worker.tap()
            XCTAssertTrue(app.scrollViews["tot.worker.transcript"].waitForExistence(timeout: 12))
            XCTAssertFalse(composer.isHittable, "The worker detail must cover the project composer")
            XCTAssertFalse(app.staticTexts["Read-only"].exists)
            XCTAssertFalse(app.staticTexts["Subagent · read-only"].exists)
            capture("phone-worker-transcript")
            app.navigationBars.buttons["BackButton"].tap()
        }
        app.navigationBars["Project team"].buttons["Done"].tap()
        openChannels(in: app)
        app.buttons["tot.channels.main"].tap()
        XCTAssertTrue(element("tot.composer", in: app).waitForExistence(timeout: 8))
        XCTAssertEqual(element("tot.composer", in: app).value as? String, mainDraft)
    }

    func testPairedPhoneChannelsAndSettings() throws {
        continueAfterFailure = false
        let app = pairedPhone()
        capture("phone-tot-chat")
        openChannels(in: app)
        capture("phone-channels")
        app.buttons["tot.channels.search"].tap()
        let search = app.searchFields["Find projects, workers or messages"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertTrue(search.isHittable)
        search.tap(); search.typeText("zzzzreviewnomatchingproject")
        XCTAssertTrue(app.descendants(matching: .any)["tot.channels.no-results"].firstMatch.waitForExistence(timeout: 8))
        app.buttons["tot.channels.cancel-search"].tap()
        app.buttons["tot.channels.close"].tap()
        XCTAssertTrue(element("tot.composer", in: app).waitForExistence(timeout: 8))

        for (id, title) in [("personas", "Personas"),
                            ("terminals", "Terminals"), ("usage", "Usage"), ("settings", "Settings")] {
            openChannels(in: app)
            app.buttons["tot.channels." + id].tap()
            XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 12), title)
            capture("phone-" + id)
            if id == "settings" {
                XCTAssertFalse(app.buttons["iPhone settings"].exists)
                for (row, screen) in [("Appearance", "Appearance"),
                                      ("Replies & instructions", "Conversation"),
                                      ("Connection & access", "Connection")] {
                    let item = app.buttons[row].firstMatch
                    reveal(item, in: app)
                    item.tap()
                    XCTAssertTrue(app.navigationBars[screen].waitForExistence(timeout: 8))
                    capture("phone-settings-" + screen.lowercased())
                    app.navigationBars[screen].buttons["BackButton"].tap()
                }
            }
            app.navigationBars[title].buttons["Done"].tap()
        }
        XCTAssertTrue(element("tot.composer", in: app).exists)
    }

    func testPairedPhoneSettingsPages() {
        continueAfterFailure = false
        let app = pairedPhone()
        app.openTotSettings()
        for title in ["Provider limits", "Model & options", "Projects", "Personas", "Routines", "Hapstack",
                      "Providers", "Apps & connections", "Workflows", "Host & devices", "Host updates"] {
            let row = app.buttons[title].firstMatch
            reveal(row, in: app)
            row.tap()
            let toolbar = app.navigationBars[title]
            XCTAssertTrue(toolbar.waitForExistence(timeout: 10), title)
            capture("phone-settings-" + title)
            toolbar.buttons["BackButton"].tap()
        }
        app.navigationBars["Settings"].buttons["Done"].tap()
        XCTAssertTrue(element("tot.composer", in: app).waitForExistence(timeout: 8))
    }

    func testPairedPhoneBrowser() {
        continueAfterFailure = false
        let app = pairedPhone()
        app.openTotSettings()
        let browser = app.buttons["tot.browser"]
        reveal(browser, in: app)
        browser.tap()
        let address = app.textFields["tot.browser-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 8))
        address.tap()
        address.typeText("https://example.com\n")
        let page = app.webViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 12))
        capture("phone-in-app-browser")
        let heading = page.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Example Domain")).firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 20), "The example page should finish loading within the app")
        app.buttons["tot.browser-close"].tap()
        app.navigationBars["Settings"].buttons["Done"].tap()
        XCTAssertTrue(element("tot.composer", in: app).waitForExistence(timeout: 8))
    }

    func testPairedPhoneDirectPersona() throws {
        continueAfterFailure = false
        let app = pairedPhone()
        openChannels(in: app)
        app.buttons["tot.channels.personas"].tap()
        XCTAssertTrue(app.navigationBars["Personas"].waitForExistence(timeout: 8))
        let persona = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "tot.persona.open.")).firstMatch
        guard persona.waitForExistence(timeout: 8) else { throw XCTSkip("No saved Persona to open on this host") }
        capture("phone-persona-avatars")
        persona.tap()
        let composer = element("tot.channel.composer", in: app)
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertTrue(composer.isEnabled)
        XCTAssertFalse(app.navigationBars["Personas"].exists)
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8))
        let action = app.buttons["tot.channel.composer-action"]
        if action.label == "Dictate" {
            composer.typeText("Hello")
            XCTAssertEqual(action.label, "Send")
            composer.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5))
            XCTAssertEqual(action.label, "Dictate")
            XCTAssertTrue(app.keyboards.firstMatch.exists, "Clearing the draft shouldn't collapse the focused composer")
        }
        capture("phone-direct-persona")
        openChannels(in: app)
        app.buttons["tot.channels.settings"].tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        capture("phone-settings-hugeicons")
    }

    func testPairedPhoneProjectCallPresentation() {
        continueAfterFailure = false
        let app = pairedPhone()
        openChannels(in: app)
        app.buttons["tot.channels.toggle-projects"].tap()
        let project = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "tot.channels.project.")).firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 12))
        project.tap()
        XCTAssertTrue(element("tot.channel.composer", in: app).waitForExistence(timeout: 10))
        verifyCallPresentation(in: app, composerID: "tot.channel.composer")
    }

    func testPairedPhoneProjectReturnsToMainChat() {
        continueAfterFailure = false
        let app = pairedPhone()
        openChannels(in: app)
        app.buttons["tot.channels.toggle-projects"].tap()
        let project = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "tot.channels.project.")).firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 12))
        capture("phone-project-badges")
        project.tap()
        XCTAssertTrue(element("tot.channel.composer", in: app).waitForExistence(timeout: 10))
        openChannels(in: app)
        app.buttons["tot.channels.main"].tap()
        XCTAssertTrue(element("tot.composer", in: app).waitForExistence(timeout: 8))
        XCTAssertFalse(element("tot.channel.composer", in: app).isHittable)
        capture("phone-main-return")
    }

    func testPairedPhoneCallPresentation() throws {
        continueAfterFailure = false
        verifyCallPresentation(in: pairedPhone(), composerID: "tot.composer")
    }

    private func verifyCallPresentation(in app: XCUIApplication, composerID: String) {
        let start = app.buttons["tot.voice.start"]
        XCTAssertTrue(start.isHittable)
        start.tap()
        let minimize = app.buttons["tot.voice.minimize"]
        XCTAssertTrue(minimize.waitForExistence(timeout: 10), "Start should open the dedicated call screen")
        XCTAssertFalse(app.buttons["tot.voice.expand"].isHittable)
        XCTAssertGreaterThan(minimize.frame.midX, app.frame.midX)
        let connected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: app.buttons["tot.voice.mute"])
        XCTAssertEqual(XCTWaiter.wait(for: [connected], timeout: 22), .completed, "The call has an active microphone and audio engine")
        capture("phone-call-fullscreen")
        minimize.tap()
        let expand = app.buttons["tot.voice.expand"]
        XCTAssertTrue(expand.waitForExistence(timeout: 12), "The compact call appears only after Minimize")
        XCTAssertGreaterThan(expand.frame.minY, app.frame.midY)
        XCTAssertLessThanOrEqual(expand.frame.maxY, element(composerID, in: app).frame.minY + 2)
        if composerID == "tot.composer" {
            let transcript = app.scrollViews["tot.transcript"]
            XCTAssertTrue(transcript.exists)
            transcript.swipeDown(velocity: .fast)
            let jump = app.buttons["tot.jump-to-latest"]
            XCTAssertTrue(jump.waitForExistence(timeout: 8))
            XCTAssertGreaterThan(jump.frame.midX, app.frame.midX)
            XCTAssertLessThanOrEqual(jump.frame.maxY, expand.frame.minY, "Jump must clear the call controls")
            capture("phone-scroll-above-call")
            jump.tap()
            XCTAssertTrue(jump.waitForNonExistence(timeout: 8))
        }
        capture("phone-call-compact")
        expand.tap()
        XCTAssertTrue(minimize.waitForExistence(timeout: 8))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.24, dy: 0.22)).press(forDuration: 0.06,
            thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.51)))
        XCTAssertTrue(expand.waitForExistence(timeout: 8), "Swiping down minimizes without ending the call")
        expand.tap()
        XCTAssertTrue(minimize.waitForExistence(timeout: 8))
        let end = app.buttons["tot.voice.end"]
        XCTAssertTrue(end.isHittable)
        end.tap()
        XCTAssertTrue(minimize.waitForNonExistence(timeout: 2), "The sheet closes without waiting for the voice server")
        XCTAssertTrue(element(composerID, in: app).waitForExistence(timeout: 12))
        XCTAssertFalse(expand.isHittable)
    }

    private func pairedPhone() -> XCUIApplication {
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(element("tot.composer", in: app).waitForExistence(timeout: 40),
                      "The phone must restore its existing paired host")
        return app
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func openChannels(in app: XCUIApplication) {
        let channels = app.buttons["tot.channels"]
        XCTAssertTrue(channels.waitForExistence(timeout: 8))
        channels.tap()
        XCTAssertTrue(app.buttons["tot.channels.close"].waitForExistence(timeout: 8))
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp() }
        XCTAssertTrue(element.isHittable)
    }

    private func dismissKeyboard(in app: XCUIApplication) {
        app.scrollViews["tot.transcript"].swipeUp(velocity: .slow)
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.keyboards.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 5), .completed)
    }

    private func capture(_ name: String) {
        Thread.sleep(forTimeInterval: 0.5)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
