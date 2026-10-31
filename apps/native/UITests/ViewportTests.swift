import XCTest

@MainActor
final class ViewportTests: XCTestCase {
    private func launch(result: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_RESULT_FIXTURE"] = result ? "1" : "0"
        app.launch()
        XCTAssertTrue(app.buttons["Short"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1)
        return app
    }

    func testSentBubbleSizing() {
        let app = launch()
        app.buttons["Short"].tap()
        let bubble = app.descendants(matching: .any)["tot.bubble.fixture-sent"].firstMatch
        XCTAssertTrue(bubble.waitForExistence(timeout: 5))
        let short = bubble.frame
        XCTAssertLessThan(short.width, 120, "See must fit its content immediately")
        app.buttons["Ack"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(bubble.frame.width, short.width, accuracy: 1, "Acknowledgement must retain the compact bubble")
        XCTAssertEqual(bubble.frame.height, short.height, accuracy: 1)
        let composer = app.textViews["tot.composer"]
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(bubble.frame.width, short.width, accuracy: 1)
        dismissKeyboard(app, composer)
        XCTAssertEqual(bubble.frame.width, short.width, accuracy: 1)
        app.buttons["Long"].tap()
        Thread.sleep(forTimeInterval: 0.5)
        let long = bubble.frame
        XCTAssertGreaterThan(long.height, short.height * 2)
        XCTAssertLessThanOrEqual(long.width, app.frame.width - 64)
        app.buttons["Ack"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(bubble.frame.width, long.width, accuracy: 1)
        XCTAssertEqual(bubble.frame.height, long.height, accuracy: 1)
        capture("short-and-long-acknowledged")
    }

    func testKeyboardAndActivityAnchoring() {
        let app = launch()
        app.buttons["Short"].tap()
        let latest = app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch
        let composer = app.textViews["tot.composer"]
        let original = composer.value as? String
        assertLatest(latest, above: composer)
        let restingY = latest.frame.maxY
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        assertLatest(latest, above: composer)
        app.buttons["Activity"].tap()
        assertLatest(latest, above: app.scrollViews["tot.task-cards"])
        app.buttons["Activity"].tap()
        assertLatest(latest, above: composer)
        dismissKeyboard(app, composer)
        assertLatest(latest, above: composer)
        XCTAssertEqual(latest.frame.maxY, restingY, accuracy: 2)

        let list = app.collectionViews.firstMatch
        list.swipeDown(velocity: .slow)
        list.swipeDown(velocity: .slow)
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.fixture-'"))
        let reading = rows.allElementsBoundByIndex.first { $0.frame.minY > 150 && $0.frame.maxY < composer.frame.minY - 120 }!
        let position = reading.frame.minY
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(reading.frame.minY, position, accuracy: 2, "Keyboard must preserve the reader's position")
        app.buttons["Activity"].tap()
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(reading.frame.minY, position, accuracy: 2)
        app.buttons["Activity"].tap()
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(reading.frame.minY, position, accuracy: 2)
        dismissKeyboard(app, composer)
        XCTAssertEqual(reading.frame.minY, position, accuracy: 2)
        app.buttons["Cards"].tap()
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(reading.frame.minY, position, accuracy: 2, "A result card must not pull a reader to the latest message")
        app.buttons["Cards"].tap()
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(reading.frame.minY, position, accuracy: 2)
        XCTAssertEqual(composer.value as? String, original)
        capture("reading-position-preserved")
    }

    func testThreadCardsAndWorkingPills() {
        let app = launch()
        app.buttons["Short"].tap()
        app.buttons["Cards"].tap()
        let card = app.descendants(matching: .any)["tot.task-card.fixture-task"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertTrue(card.buttons["Open thread for Native thread cards"].exists)
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "Native thread cards")).count, 1)
        XCTAssertFalse(card.staticTexts["Viewport check"].exists)
        app.buttons["Working"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["tot.coordinator-working"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Activity"].tap()
        XCTAssertTrue(app.scrollViews["tot.task-cards"].exists)
        XCTAssertFalse(app.staticTexts["worker t3 thread send"].exists)
        card.buttons["Task details for Native thread cards"].tap()
        XCTAssertTrue(app.navigationBars["Task"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Native thread cards"].exists)
        capture("native-thread-card-details")
        app.buttons["Done"].tap()
        app.buttons["Working"].tap()
        XCTAssertFalse(app.descendants(matching: .any)["tot.coordinator-working"].firstMatch.exists)
        capture("native-thread-and-project-cards")
    }

    func testWorkerResultCard() {
        let app = launch(result: true)
        let result = app.descendants(matching: .any)["tot.reply.tot-fact:" + String(repeating: "a", count: 40)].firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        XCTAssertTrue(result.staticTexts["Finished"].exists)
        result.buttons["Details"].tap()
        XCTAssertTrue(app.staticTexts["Native thread cards are ready."].exists)
        XCTAssertFalse(app.staticTexts["Private fixture handoff"].exists)
        capture("native-worker-result-card")
    }

    func testPrivatePreviewAndDraftLifecycle() {
        let app = launch()
        let composer = app.textViews["tot.composer"]
        composer.tap()
        let probe = " Private preview draft fixture."
        composer.typeText(probe)
        Thread.sleep(forTimeInterval: 0.5)
        let saved = composer.value as? String
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let start = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.999))
        let middle = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
        start.press(forDuration: 0.05, thenDragTo: middle, withVelocity: .slow, thenHoldForDuration: 1)
        Thread.sleep(forTimeInterval: 1)
        capture("app-switcher-private-preview")
        XCTAssertNotEqual(app.state, .runningForeground)
        app.activate()
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertEqual(composer.value as? String, saved)
        XCTAssertFalse(app.otherElements["tot.private-preview"].exists)
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertEqual(composer.value as? String, saved)
        app.terminate(); app.launch()
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertEqual(composer.value as? String, saved)
        capture("draft-restored-after-process-termination")
    }

    private func assertLatest(_ latest: XCUIElement, above dock: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        Thread.sleep(forTimeInterval: 0.7)
        XCTAssertTrue(latest.exists, file: file, line: line)
        XCTAssertLessThanOrEqual(latest.frame.maxY, dock.frame.minY + 2, file: file, line: line)
        XCTAssertGreaterThan(latest.frame.maxY, 140, file: file, line: line)
    }

    private func dismissKeyboard(_ app: XCUIApplication, _ composer: XCUIElement) {
        let start = composer.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97))
        start.press(forDuration: 0, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.5)
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.keyboards.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 5), .completed)
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
