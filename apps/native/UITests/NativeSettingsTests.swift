import XCTest

@MainActor
final class NativeSettingsTests: XCTestCase {
    func testPhysicalDictationButtons() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["TOT_TEST_MICROPHONE"] == "1",
                          "Run with explicit microphone access for this device check")
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let editor = app.textViews["tot.composer"]
        XCTAssertTrue(editor.waitForExistence(timeout: 30))
        guard (editor.value as? String ?? "").isEmpty else { throw XCTSkip("Preserve the existing draft") }
        for action in ["cancel", "finish"] {
            if action == "finish" { editor.tap() }
            app.buttons["tot.dictate"].tap()
            let finish = app.buttons["tot.dictation.finish"]
            let recording = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND enabled == true"), object: finish)
            XCTAssertEqual(XCTWaiter.wait(for: [recording], timeout: 30), .completed)
            let button = app.buttons["tot.dictation." + action]
            XCTAssertTrue(button.isHittable)
            button.coordinate(withNormalizedOffset: CGVector(dx: action == "cancel" ? 0.2 : 0.8, dy: 0.5)).tap()
            XCTAssertTrue(button.waitForNonExistence(timeout: 30))
            let notice = app.alerts["Dictation"]
            if action == "finish", notice.exists {
                // This control check doesn't speak into the mic. Silence should explain what happened.
                XCTAssertTrue(notice.staticTexts["No speech detected. Check the microphone and try again."].exists)
                notice.buttons["OK"].tap()
            }
            XCTAssertTrue(editor.isHittable)
            if action == "cancel" { XCTAssertEqual(editor.value as? String ?? "", "") }
        }
    }

    func testConversationControlsAndKeyboard() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let editor = app.textViews["tot.composer"]
        XCTAssertTrue(editor.waitForExistence(timeout: 30))
        guard (editor.value as? String ?? "").isEmpty else { throw XCTSkip("Preserve the existing draft") }
        XCTAssertTrue(app.buttons["tot.dictate"].isHittable)
        let transcript = app.scrollViews["tot.transcript"]
        XCTAssertGreaterThan(transcript.frame.maxY, editor.frame.maxY, "Messages extend behind the glass composer")
        let rows = transcript.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'"))
        XCTAssertFalse(app.buttons["tot.jump-to-latest"].exists)
        let coldLast = try XCTUnwrap(rows.allElementsBoundByIndex.last)
        let coldGap = editor.frame.minY - coldLast.frame.maxY
        XCTAssertTrue((-4...66).contains(coldGap), "Cold launch left a gap of \(coldGap) points")
        let compact = editor.frame
        app.buttons["tot.attach"].tap()
        XCTAssertTrue(app.buttons["Photo library"].firstMatch.waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["Paste"].exists)
        XCTAssertFalse(app.buttons["Workflows"].exists)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        XCTAssertEqual(editor.frame, compact)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.3)).tap()
        let resting = editor.frame.midY
        editor.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        XCTAssertLessThan(editor.frame.maxY, keyboard.frame.minY)
        let focusedFrame = editor.frame
        app.buttons["tot.attach"].tap()
        let photos = app.buttons["Photo library"].firstMatch
        XCTAssertTrue(photos.waitForExistence(timeout: 4))
        let menuShot = XCTAttachment(screenshot: app.screenshot())
        menuShot.name = "Attachment menu at focused plus"
        menuShot.lifetime = .keepAlways
        add(menuShot)
        let personas = app.buttons["Personas"].firstMatch
        if personas.exists {
            personas.tap()
            let back = app.buttons["Back"].firstMatch
            XCTAssertTrue(back.waitForExistence(timeout: 4))
            XCTAssertFalse(photos.exists)
            back.tap()
            XCTAssertTrue(photos.waitForExistence(timeout: 4))
        }
        XCTAssertEqual(editor.frame, focusedFrame)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.23)).tap()
        XCTAssertTrue(keyboard.exists)
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = "Composer with docked keyboard"
        image.lifetime = .keepAlways
        add(image)
        let last = try XCTUnwrap(rows.allElementsBoundByIndex.last)
        let latestID = last.identifier
        let gap = editor.frame.minY - last.frame.maxY
        XCTAssertTrue((-4...90).contains(gap), "Last message to focused editor gap was \(gap) points")
        let start = editor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95))
        start.press(forDuration: 0, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
        let anchored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            MainActor.assumeIsolated { abs(editor.frame.midY - resting) < 4 }
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [anchored], timeout: 5), .completed)
        let jump = app.buttons["tot.jump-to-latest"]
        transcript.swipeDown(velocity: .fast)
        XCTAssertTrue(jump.isHittable)
        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 5))
        let returned = transcript.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", latestID)).firstMatch
        XCTAssertTrue(returned.exists)
        let returnedGap = editor.frame.minY - returned.frame.maxY
        XCTAssertTrue((-4...90).contains(returnedGap), "Return to latest ended \(returnedGap) points from the composer")
        XCTAssertEqual(editor.value as? String ?? "", "")
    }

    func testChannelsDrawerKeepsRecoveryAndHostUpdatesReachable() throws {
        #if !DEBUG
        throw XCTSkip("The reconnect fixture is available in Debug builds.")
        #else
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_RECONNECT_FIXTURE"] = "1"
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["tot.connecting"].firstMatch.waitForExistence(timeout: 10))
        let button = app.buttons["tot.channels"]
        XCTAssertTrue(button.isHittable)
        button.tap()
        let drawer = app.descendants(matching: .any)["tot.channels.drawer"].firstMatch
        XCTAssertTrue(drawer.waitForExistence(timeout: 5))
        XCTAssertLessThan(drawer.frame.minX, 20)
        XCTAssertEqual(drawer.frame.width, app.frame.width, accuracy: 1)
        XCTAssertTrue(app.buttons["tot.channels.search"].isHittable)
        XCTAssertTrue(app.staticTexts["tot.channels.reconnecting"].isHittable)
        XCTAssertTrue(app.buttons["tot.channels.usage"].isHittable)
        app.buttons["tot.channels.close"].tap()
        XCTAssertTrue(drawer.waitForNonExistence(timeout: 5))

        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.45))
        let inside = app.coordinate(withNormalizedOffset: CGVector(dx: 0.46, dy: 0.45))
        edge.press(forDuration: 0.05, thenDragTo: inside)
        XCTAssertTrue(drawer.waitForExistence(timeout: 5), "Leading swipe opens the physical-left drawer")
        app.buttons["tot.channels.main"].tap()
        XCTAssertTrue(drawer.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["tot.connecting"].firstMatch.exists)

        button.tap()
        app.buttons["tot.channels.settings"].tap()
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 5))
        done.tap()
        XCTAssertTrue(drawer.waitForExistence(timeout: 5))
        app.buttons["tot.channels.settings"].tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Host updates")
        let updates = app.buttons["Host updates"].firstMatch
        XCTAssertTrue(updates.waitForExistence(timeout: 5))
        updates.tap()
        XCTAssertTrue(app.navigationBars["Host updates"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["tot.host-updates.status"].exists)
        XCTAssertFalse(app.buttons["tot.host-updates.install"].exists, "An offline fixture cannot install an update")
        #endif
    }

    func testNativeSettingsSections() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 30))
        app.openTotSettings()
        for title in ["Appearance", "Projects", "Personas", "Routines", "Hapstack",
                      "Providers", "Apps & connections", "Host & devices", "Host updates"] {
            let search = app.searchFields.firstMatch
            XCTAssertTrue(search.waitForExistence(timeout: 5))
            search.tap()
            let clear = search.buttons["Clear text"]
            if clear.exists {
                clear.tap()
                search.tap()
            }
            search.typeText(title)
            let row = app.buttons[title].firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 5), title)
            row.tap()
            let bar = app.navigationBars[title]
            XCTAssertTrue(bar.waitForExistence(timeout: 5), title)
            XCTAssertFalse(app.webViews.allElementsBoundByIndex.contains {
                $0.isHittable && $0.frame.width > app.frame.width * 0.8
            }, title)
            bar.buttons.firstMatch.tap()
        }
    }

    func testProviderLimitsPicksUpNewAntigravityQuota() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_USAGE_LIMITS_FIXTURE"] = "1"
        app.launch()
        let open = app.buttons["Open provider limits"]
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        open.tap()
        let missing = app.staticTexts["Antigravity · Limits not reported yet."]
        XCTAssertTrue(missing.waitForExistence(timeout: 5))
        let bar = app.navigationBars["Provider limits"]
        bar.buttons["Done"].tap()
        XCTAssertTrue(bar.waitForNonExistence(timeout: 5))
        open.tap()

        let account = app.staticTexts["Antigravity"]
        XCTAssertTrue(account.waitForExistence(timeout: 5), "Reopening reads the new quota instead of reusing the previous empty snapshot")
        func shows(_ fragment: String) -> Bool {
            app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", fragment)).firstMatch.exists
        }
        XCTAssertTrue(shows("63% remaining"))
        XCTAssertTrue(shows("0% remaining"))
        XCTAssertFalse(shows("100% remaining"))
        XCTAssertTrue(shows("Resets "))
        XCTAssertTrue(shows("Last known limits"))
        XCTAssertTrue(app.staticTexts["Codex"].exists)

        bar.buttons["Refresh limits"].tap()
        XCTAssertTrue(app.staticTexts["Antigravity · Gemini · 5-hour: Waiting for a post-reset reading."].waitForExistence(timeout: 5))
        XCTAssertFalse(shows("0% remaining"))
        XCTAssertTrue(app.staticTexts["Codex"].exists)
    }
}

extension XCUIApplication {
    var totChannels: XCUIElement { buttons["tot.channels"] }

    func openTotChat(timeout: TimeInterval = 40) {
        let composer = descendants(matching: .any)["tot.composer"].firstMatch
        if composer.exists { return }
        let main = buttons["tot.channels.main"]
        if !main.exists, totChannels.waitForExistence(timeout: timeout), !composer.exists { totChannels.tap() }
        if main.exists { main.tap() }
        XCTAssertTrue(composer.waitForExistence(timeout: timeout))
    }

    private func openChannelDestination(_ destination: String, file: StaticString, line: UInt) {
        let item = buttons["tot.channels." + destination]
        if !item.exists {
            XCTAssertTrue(totChannels.waitForExistence(timeout: 10), file: file, line: line)
            totChannels.tap()
        }
        XCTAssertTrue(item.waitForExistence(timeout: 8), file: file, line: line)
        item.tap()
    }

    func openTotSettings(file: StaticString = #filePath, line: UInt = #line) {
        openChannelDestination("settings", file: file, line: line)
    }

    func openTotInFlight(file: StaticString = #filePath, line: UInt = #line) {
        openChannelDestination("in-flight", file: file, line: line)
    }

    func openTotLimits(file: StaticString = #filePath, line: UInt = #line) {
        openChannelDestination("usage", file: file, line: line)
    }
}
