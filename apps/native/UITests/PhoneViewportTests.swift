import XCTest

@MainActor
final class PhoneViewportTests: XCTestCase {
    func testPairedHostIdentity() throws {
        let env = ProcessInfo.processInfo.environment
        guard let endpoint = env["TOT_TEST_HOST_ENDPOINT"], let instance = env["TOT_TEST_HOST_INSTANCE"] else {
            throw XCTSkip("Supply only the expected nonsecret host endpoint and instance")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let composer = app.textViews["tot.composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        let draft = composer.value as? String
        app.openTotSettings()
        let connection = app.buttons["Connection & access"]
        for _ in 0..<3 where !connection.isHittable { app.swipeUp() }
        XCTAssertTrue(connection.isHittable)
        connection.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@ OR label == %@", "Connected", "Status, Connected")).firstMatch.waitForExistence(timeout: 40), "Require a fresh successful host connection, not only a saved pairing")
        let address = app.staticTexts["tot.connection.endpoint"]
        let host = app.staticTexts["tot.connection.instance"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        XCTAssertTrue(address.label == endpoint || address.label == "Address, \(endpoint)")
        XCTAssertTrue(host.label == instance || host.label == "Host instance, \(instance)")
        print("TOT_PHONE_HOST_VERIFIED endpoint=\(address.label) instance=\(host.label)")
        capture("phone53-existing-host-identity")
        app.buttons["Retry connection"].tap()
        app.navigationBars["Connection & access"].buttons["BackButton"].tap()
        app.navigationBars["Settings"].swipeDown(velocity: .fast)
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        XCTAssertEqual(composer.value as? String, draft)
    }

    func testPersonaHistoryReconnect() throws {
        guard let sourceID = ProcessInfo.processInfo.environment["TOT_TEST_PERSONA_MESSAGE_ID"], sourceID.hasPrefix("act-as-reply:") else {
            throw XCTSkip("Supply the exact existing persona reply; this test never sends a message")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let composer = app.textViews["tot.composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        let draft = composer.value as? String
        for restored in [false, true] {
            if restored {
                XCUIDevice.shared.press(.home)
                app.activate()
                app.terminate(); app.launch()
                XCTAssertTrue(composer.waitForExistence(timeout: 40))
            }
            scrollToLatest(app)
            let reply = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.' AND identifier ENDSWITH %@", sourceID)).firstMatch
            for _ in 0..<12 {
                if reply.exists && reply.isHittable { break }
                app.scrollViews["tot.transcript"].swipeDown(velocity: .slow)
            }
            XCTAssertTrue(reply.exists && reply.isHittable, "The exact desktop persona reply must reach the existing native conversation")
            // The persona's own picture and name head its group, as in a group conversation.
            XCTAssertTrue(reply.descendants(matching: .any).matching(NSPredicate(
                format: "identifier BEGINSWITH 'tot.persona.' AND (label == %@ OR label == %@)",
                "Message Fantasy Manager", "Fantasy Manager"
            )).firstMatch.exists)
            XCTAssertFalse(reply.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "[[act-as:")).firstMatch.exists)
            XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", reply.identifier)).count, 1)
            XCTAssertEqual(composer.value as? String, draft)
            capture(restored ? "phone53-persona-restored" : "phone53-persona-current")
        }
    }

    func testPairedViewportAndLifecycle() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let composer = app.textViews["tot.composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 40), "Restore the existing paired host without replacing its credentials")
        let draft = composer.value as? String
        scrollToLatest(app)
        let messages = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'"))
        let latestID = messages.allElementsBoundByIndex.last!.identifier
        let latest = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", latestID)).firstMatch
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
        let cards = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", "tot.composer-activity")).firstMatch
        XCTAssertLessThanOrEqual(latest.frame.maxY, (cards.exists ? cards.frame.minY : composer.frame.minY) + 2)
        XCTAssertEqual(composer.value as? String, draft)
        capture("phone-keyboard-latest-visible")

        XCUIDevice.shared.press(.home)
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 1)
        capture("phone-app-switcher-conversation-preview")
        app.activate()
        XCTAssertTrue(composer.waitForExistence(timeout: 15))
        XCTAssertEqual(composer.value as? String, draft)
        XCTAssertFalse(app.otherElements["tot.private-preview"].exists)
        capture("phone-foreground-restored")

        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(composer.waitForExistence(timeout: 15))
        XCTAssertEqual(composer.value as? String, draft)
        app.terminate()
        app.launch()
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        XCTAssertEqual(composer.value as? String, draft, "Force-close and reopen must retain the saved draft")
        XCTAssertFalse(app.secureTextFields["tot.pairing-link"].exists)
        capture("phone-reopened-host-and-draft")
        app.openTotSettings()
        for _ in 0..<6 where !app.buttons["tot.browser"].isHittable { app.swipeUp() }
        app.buttons["tot.browser"].tap()
        let address = app.textFields["tot.browser-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap(); address.typeText("https://httpbingo.org/user-agent\n")
        let agent = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Mozilla/5.0")).firstMatch
        XCTAssertTrue(agent.waitForExistence(timeout: 30))
        XCTAssertTrue(agent.label.contains("iPhone") && agent.label.contains("Mobile/"))
        print("TOT_PHONE_BROWSER_USER_AGENT \(agent.label)")
        capture("phone-native-mobile-user-agent")
        app.buttons["Hide address bar"].tap()
        XCTAssertTrue(app.buttons["tot.browser-close"].isHittable)
        app.buttons["tot.browser-close"].tap()
        app.navigationBars["Settings"].swipeDown(velocity: .fast)
        XCTAssertEqual(composer.value as? String, draft)
    }

    func testFinishedResultHistory() throws {
        guard let sourceID = ProcessInfo.processInfo.environment["TOT_TEST_COMPLETION_ID"], sourceID.hasPrefix("tot-fact:") else {
            throw XCTSkip("Provide the exact existing completion from the current host; this check never creates a message")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let composer = app.textViews["tot.composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        let draft = composer.value as? String
        for restore in [false, true] {
            if restore {
                app.terminate(); app.launch()
                XCTAssertTrue(composer.waitForExistence(timeout: 40))
            }
            scrollToLatest(app)
            let card = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.' AND identifier ENDSWITH %@", sourceID)).firstMatch
            for _ in 0..<12 {
                if card.exists && card.isHittable && card.frame.midY > 120 && card.frame.midY < composer.frame.minY { break }
                app.scrollViews["tot.transcript"].swipeDown(velocity: .slow)
            }
            XCTAssertTrue(card.exists && card.isHittable, "The existing desktop completion must be visible in native history")
            XCTAssertTrue(card.staticTexts["Finished"].exists)
            XCTAssertGreaterThan(card.staticTexts.count, 1, "Retain the customer-facing summary")
            XCTAssertTrue(card.buttons["Reply"].isHittable)
            let thread = card.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Open thread for '")).firstMatch
            XCTAssertTrue(thread.exists && thread.isHittable)
            capture(restore ? "phone-restored-completion-card" : "phone-existing-completion-card")
            card.buttons["Details"].tap()
            XCTAssertTrue(card.buttons["Copy result"].exists)
            capture(restore ? "phone-restored-completion-summary" : "phone-existing-completion-summary")
            card.buttons["Less"].tap()
            XCTAssertEqual(composer.value as? String, draft, "Reading a completion must preserve the existing draft")
        }
        scrollToLatest(app)
        XCTAssertEqual(composer.value as? String, draft)
    }

    func testPairedHistoryKeepsPlaceAcrossKeyboard() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let editor = app.textViews["tot.composer"]
        XCTAssertTrue(editor.waitForExistence(timeout: 40))
        let transcript = app.scrollViews["tot.transcript"]
        let jump = app.buttons["tot.jump-to-latest"]
        let messages = transcript.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'"))
        XCTAssertTrue(messages.firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Loading conversation…"].waitForNonExistence(timeout: 10))
        transcript.swipeDown(velocity: .fast)
        XCTAssertTrue(jump.waitForExistence(timeout: 5))
        let y = app.frame.height * 0.32
        let visible = messages.allElementsBoundByIndex.filter {
            $0.frame.maxY > 110 && $0.frame.minY < y + 100
        }
        let id = try XCTUnwrap(visible.min {
            abs($0.frame.midY - y) < abs($1.frame.midY - y)
        }?.identifier)
        let anchor = messages.matching(NSPredicate(format: "identifier == %@", id)).firstMatch
        let before = anchor.frame.minY
        capture("history-before-keyboard")
        editor.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        capture("history-keyboard-open")
        XCTAssertEqual(anchor.frame.minY, before, accuracy: 2)
        XCTAssertTrue(jump.isHittable)
        app.totChannels.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        capture("history-keyboard-closed")
        XCTAssertEqual(anchor.frame.minY, before, accuracy: 2)
        app.buttons["tot.channels.close"].tap()
        for _ in 0..<6 where jump.exists { transcript.swipeUp(velocity: .fast) }
        XCTAssertTrue(jump.waitForNonExistence(timeout: 4), "Manually returning to latest hides the arrow")
        transcript.swipeDown(velocity: .fast)
        XCTAssertTrue(jump.waitForExistence(timeout: 5))
        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 4))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(messages.firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(jump.exists)
    }

    func testPairedManualScrollToLatestPerformance() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let transcript = app.scrollViews["tot.transcript"]
        let jump = app.buttons["tot.jump-to-latest"]
        XCTAssertTrue(app.textViews["tot.composer"].waitForExistence(timeout: 40))
        let options = XCTMeasureOptions()
        options.iterationCount = 3
        options.invocationOptions = [.manuallyStart, .manuallyStop]
        measure(metrics: [XCTHitchMetric(application: app)], options: options) {
            if jump.exists { jump.tap() }
            transcript.swipeDown(velocity: .slow)
            XCTAssertTrue(jump.waitForExistence(timeout: 5))
            startMeasuring()
            transcript.swipeUp(velocity: .fast)
            XCTAssertTrue(jump.waitForNonExistence(timeout: 5))
            stopMeasuring()
        }
    }

    func testPairedKeyboardDragPerformance() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let editor = app.textViews["tot.composer"]
        XCTAssertTrue(editor.waitForExistence(timeout: 40))
        let keyboard = app.keyboards.firstMatch
        let options = XCTMeasureOptions()
        options.iterationCount = 3
        measure(metrics: [XCTHitchMetric(application: app)], options: options) {
            let jump = app.buttons["tot.jump-to-latest"]
            if jump.exists { jump.tap() }
            editor.tap()
            XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
            let model = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Choose conversation model")).firstMatch
            XCTAssertTrue(model.isHittable, "Opening the software keyboard expands the composer toolbar")
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let start = origin.withOffset(CGVector(dx: app.frame.midX, dy: editor.frame.minY - 35))
            let end = origin.withOffset(CGVector(dx: app.frame.midX, dy: app.frame.maxY - 45))
            start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0)
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
        }
    }

    private func scrollToLatest(_ app: XCUIApplication) {
        let jump = app.buttons["tot.jump-to-latest"]
        if jump.exists { jump.tap() }
        else { app.scrollViews["tot.transcript"].swipeUp(velocity: .fast) }
        if jump.exists { jump.tap() }
        Thread.sleep(forTimeInterval: 1)
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
