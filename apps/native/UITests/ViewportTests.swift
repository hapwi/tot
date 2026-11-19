import XCTest

@MainActor
final class ViewportTests: XCTestCase {
    private func launch(result: Bool = false, completion: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_RESULT_FIXTURE"] = result ? "1" : "0"
        app.launchEnvironment["TOT_UI_COMPLETION_FIXTURE"] = completion ? "1" : "0"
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

    func testSendReturnsToBottomAndStaysThereForFollowUp() {
        continueAfterFailure = false
        let app = launch()
        let editor = app.textViews["tot.composer"]
        let history = app.scrollViews["tot.transcript"]
        let keyboard = app.keyboards.firstMatch
        app.buttons["Working"].tap()
        history.swipeDown(velocity: .fast)
        XCTAssertTrue(app.buttons["tot.jump-to-latest"].waitForExistence(timeout: 5))
        // Focus once. The follow-up types into the same focused editor; `typeText` fails without focus.
        editor.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))

        var previousID = ""
        for message in ["Viewport send\nfrom history", "Viewport follow-up"] {
            editor.typeText(message)
            app.buttons["tot.send"].tap()
            let bubble = app.descendants(matching: .any).matching(NSPredicate(
                format: "identifier BEGINSWITH 'tot.message.' AND NOT (identifier BEGINSWITH 'tot.message.fixture-') AND identifier != %@", previousID
            )).firstMatch
            let aboveComposer = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                guard bubble.exists else { return false }
                let gap = editor.frame.minY - bubble.frame.maxY
                return (0...140).contains(gap)
            }, object: nil)
            // The transcript value reports the store rows and follow state (fixture probe).
            XCTAssertEqual(XCTWaiter.wait(for: [aboveComposer], timeout: 5), .completed,
                           "\(history.value as? String ?? "") \(app.debugDescription)")
            for _ in 0..<5 {
                XCTAssertTrue(keyboard.exists, "Send must keep the keyboard open")
                Thread.sleep(forTimeInterval: 0.1)
            }
            previousID = bubble.identifier
        }
        XCTAssertFalse(app.buttons["tot.jump-to-latest"].exists)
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

        let list = app.scrollViews["tot.transcript"]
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
        let jump = app.buttons["tot.jump-to-latest"]
        XCTAssertTrue(jump.isHittable)
        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 3))
        assertLatest(latest, above: composer)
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
        let result = app.descendants(matching: .any)["tot.message.tot-fact:" + String(repeating: "a", count: 40)].firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        XCTAssertTrue(result.staticTexts["Finished"].exists)
        result.buttons["Details"].tap()
        XCTAssertTrue(app.staticTexts["Native thread cards are ready."].exists)
        XCTAssertFalse(app.staticTexts["Private fixture handoff"].exists)
        capture("native-worker-result-card")
    }

    func testCompletionChronologyLiveAndRestored() {
        continueAfterFailure = false
        var app = launch(completion: true)
        app.buttons["Short"].tap()
        app.buttons["Result"].tap()
        let cardID = "tot.message.tot-fact:" + String(repeating: "a", count: 40)
        var card = app.descendants(matching: .any)[cardID].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertTrue(card.isHittable, "A live completion must appear after recent conversation, not inside the earlier task response")
        XCTAssertTrue(card.staticTexts["Finished"].exists)
        XCTAssertTrue(card.staticTexts["Native thread cards are ready."].exists)
        XCTAssertFalse(app.descendants(matching: .any)["tot.task-card.completion-task"].exists)
        let composer = app.textViews["tot.composer"]
        let draft = composer.value as? String
        card.buttons["Reply"].tap()
        XCTAssertTrue(app.buttons["Remove task reference"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Cancel reply"].exists)
        XCTAssertEqual(composer.value as? String, draft)
        app.buttons["Cancel reply"].tap(); app.buttons["Remove task reference"].tap()
        dismissKeyboard(app, composer)
        card.buttons["Details"].tap()
        XCTAssertFalse(app.staticTexts["Private fixture handoff"].exists)
        card.buttons["Work details"].tap()
        XCTAssertTrue(app.navigationBars["Task"].waitForExistence(timeout: 5))
        app.buttons["Done"].tap()
        card.buttons["Less"].tap()
        capture("live-completion-after-recent-chat")

        let list = app.scrollViews["tot.transcript"]
        list.swipeDown(velocity: .slow); list.swipeDown(velocity: .slow)
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.fixture-'"))
        let reading = rows.allElementsBoundByIndex.first { $0.frame.minY > 150 && $0.frame.maxY < composer.frame.minY - 100 }!
        let position = reading.frame.minY
        app.buttons["Result"].tap()
        XCTAssertEqual(reading.frame.minY, position, accuracy: 2)
        app.buttons["Result"].tap()
        XCTAssertEqual(reading.frame.minY, position, accuracy: 2, "New completion must preserve a reader's position")
        app.terminate()
        app = launch(result: true, completion: true)
        card = app.descendants(matching: .any)[cardID].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertTrue(card.isHittable, "Restored history must show the same completion at the latest chronological position")
        XCTAssertTrue(card.staticTexts["Native thread cards are ready."].exists)
        XCTAssertFalse(app.staticTexts["worker t3 thread send"].exists)
        capture("restored-completion-at-canonical-position")
    }

    func testExpandedResultThemes() {
        continueAfterFailure = false
        let app = XCUIApplication()
        let verifyHostDraft = ProcessInfo.processInfo.environment["TOT_TEST_PHYSICAL_RESULT_THEMES"] == "1"
        var originalDraft: String?
        if verifyHostDraft {
            app.launch()
            XCTAssertTrue(app.textViews["tot.composer"].waitForExistence(timeout: 40))
            originalDraft = app.textViews["tot.composer"].value as? String
            app.terminate()
        }
        for appearance in ["dark", "light"] {
            app.launchEnvironment = ["TOT_UI_VIEWPORT_FIXTURE": "1", "TOT_UI_RESULT_FIXTURE": "1", "TOT_UI_COMPLETION_FIXTURE": "1", "TOT_UI_RICH_RESULT_FIXTURE": "1", "TOT_UI_APPEARANCE": appearance]
            app.launch()
            let card = app.descendants(matching: .any)["tot.message.tot-fact:" + String(repeating: "a", count: 40)].firstMatch
            XCTAssertTrue(card.waitForExistence(timeout: 10))
            let collapsedHeight = card.frame.height
            XCTAssertTrue(card.staticTexts["The update is installed."].exists)
            card.buttons["Details"].tap()
            let link = card.links["Proof link"]
            XCTAssertTrue(link.waitForExistence(timeout: 10))
            XCTAssertEqual(card.staticTexts.matching(NSPredicate(format: "label == 'The update is installed.'")).count, 1, "Expanded result must replace its preview, not repeat it")
            XCTAssertLessThan(card.frame.height, collapsedHeight + 350, "Keep spacing compact without hiding the result")
            for (label, path) in [("Proof link", "/proof"), ("Full details", "/details")] {
                card.links[label].tap()
                let address = app.textFields["tot.browser-address"]
                XCTAssertTrue(address.waitForExistence(timeout: 10))
                XCTAssertTrue((address.value as? String ?? "").contains("https://example.com" + path))
                app.buttons["tot.browser-close"].tap()
                XCTAssertTrue(card.buttons["Less"].waitForExistence(timeout: 5))
            }
            let quote = card.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Quoted result stays readable'")).firstMatch
            XCTAssertTrue(quote.exists)
            let quoteFrame = quote.frame.union(link.frame)
            let metrics: [String: Any] = ["appearance": appearance, "quote": [quoteFrame.minX, quoteFrame.minY, quoteFrame.width, quoteFrame.height], "link": [link.frame.minX, link.frame.minY, link.frame.width, link.frame.height], "appWidth": app.frame.width]
            let attachment = XCTAttachment(data: try! JSONSerialization.data(withJSONObject: metrics), uniformTypeIdentifier: "public.json")
            attachment.name = "result-theme-" + appearance + "-metrics"; attachment.lifetime = .keepAlways; add(attachment)
            capture("expanded-result-" + appearance)
            card.buttons["Less"].tap()
            XCTAssertTrue(card.staticTexts["The update is installed."].exists)
            app.terminate()
        }
        if verifyHostDraft {
            app.launchEnvironment = [:]
            app.launch()
            XCTAssertTrue(app.textViews["tot.composer"].waitForExistence(timeout: 40))
            XCTAssertEqual(app.textViews["tot.composer"].value as? String, originalDraft, "Appearance fixtures must not replace the real host or draft")
        }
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
        capture("app-switcher-conversation-preview")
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

    /// Tap-to-visible for a send and a follow-up with the keyboard open: the probe reports the
    /// bubble's first appearance and the first display refresh after that frame was committed.
    func testTapToVisibleSendAndFollowUp() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        app.launchEnvironment["TOT_TEST_SEND_PROBE"] = "1"
        app.launch()
        XCTAssertTrue(app.buttons["Short"].waitForExistence(timeout: 10))
        let editor = app.textViews["tot.composer"]
        editor.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        let control = app.buttons.matching(NSPredicate(format: "identifier IN %@", ["tot.send", "tot.dictate"])).firstMatch
        var report: [String] = []
        for message in ["Tap to visible", "Tap to visible follow-up"] {
            editor.typeText(message)
            app.buttons["tot.send"].tap()
            let measured = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS 'visible='"), object: control)
            XCTAssertEqual(XCTWaiter.wait(for: [measured], timeout: 5), .completed, "The bubble must reach the screen")
            let value = control.value as? String ?? ""
            report.append(value)
            guard let start = value.range(of: "visible=")?.upperBound, let visible = Int(value[start...].prefix(while: \.isNumber)) else {
                return XCTFail("No visible measurement in \(value)")
            }
            print("TOT_TAP_TO_VISIBLE \(message): \(value)")
            // Six 60 Hz frames: the send must not wait on the network, disk, a script load or an entrance fade.
            XCTAssertLessThanOrEqual(visible, 100, value)
            XCTAssertTrue(app.keyboards.firstMatch.exists, "Send must keep the keyboard open")
        }
        let attachment = XCTAttachment(string: report.joined(separator: "\n"))
        attachment.name = "tap-to-visible"; attachment.lifetime = .keepAlways; add(attachment)
    }

    /// Activity pills arrive and leave with the transcript inset: sampled during the transition, the
    /// latest message never slips under them, and a history reader never moves.
    func testActivityInsetDuringTransitions() {
        continueAfterFailure = false
        let app = launch()
        app.buttons["Short"].tap()
        let latest = app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch
        let composer = app.textViews["tot.composer"]
        let cards = app.scrollViews["tot.task-cards"]
        assertLatest(latest, above: composer)
        app.buttons["Activity"].tap()
        sampleLatest(latest, above: { cards.exists ? cards : composer })
        assertLatest(latest, above: cards)
        app.buttons["Activity"].tap()
        sampleLatest(latest, above: { cards.exists ? cards : composer })
        assertLatest(latest, above: composer)

        let reading = readingRow(app, composer)
        let position = reading.frame.minY
        for _ in 0..<2 {
            app.buttons["Activity"].tap()
            sampleSteady(reading, at: position)
        }
        capture("activity-inset-transitions")
    }

    /// T3 mobile-style docked question: bounded above the keyboard, collapsible without losing the
    /// answers or the chat draft, and arriving or leaving without moving either kind of reader.
    func testDockedQuestionKeepsPlaceAndDrafts() {
        continueAfterFailure = false
        let app = launch()
        app.buttons["Short"].tap()
        let latest = app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch
        let composer = app.textViews["tot.composer"]
        let draft = composer.value as? String
        let card = app.descendants(matching: .any)["tot.request.fixture-question"].firstMatch
        let bar = app.buttons["tot.request-dock.bar"]
        app.buttons["Question"].tap()
        sampleLatest(latest, above: { card.exists ? card : composer })
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        assertLatest(latest, above: card)
        XCTAssertLessThanOrEqual(card.frame.height, app.frame.height * 0.62, "The card stays bounded")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'tot.request.fixture-question'")).count > 1)

        let narrow = card.buttons.matching(NSPredicate(format: "label CONTAINS 'Narrow'")).firstMatch
        narrow.tap()
        XCTAssertTrue(narrow.isSelected)
        let notes = card.descendants(matching: .any)["tot.request-answer.notes"].firstMatch
        for _ in 0..<3 where !notes.isHittable { card.swipeUp(velocity: .slow) }
        notes.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        notes.typeText("Keep it small")
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertLessThanOrEqual(card.frame.maxY, keyboard.frame.minY + 1, "The card stays above the keyboard")
        XCTAssertGreaterThanOrEqual(card.frame.minY, 0)
        XCTAssertTrue(app.buttons["tot.request-dock.send"].isHittable)
        capture("docked-question-keyboard")

        app.buttons["tot.request-dock.collapse"].firstMatch.tap()
        XCTAssertTrue(bar.waitForExistence(timeout: 3))
        XCTAssertFalse(card.exists)
        XCTAssertEqual(composer.value as? String, draft, "Collapsing keeps the chat draft")
        assertLatest(latest, above: bar)
        capture("docked-question-collapsed")
        bar.tap()
        XCTAssertTrue(card.waitForExistence(timeout: 3))
        XCTAssertTrue(narrow.isSelected, "Expanding restores the chosen option")
        XCTAssertEqual(notes.value as? String, "Keep it small", "Expanding restores the typed answer")
        if keyboard.exists { dismissKeyboard(app, composer) }

        let reading = readingRow(app, composer)
        let position = reading.frame.minY
        app.buttons["tot.request-dock.collapse"].firstMatch.tap()
        sampleSteady(reading, at: position)
        bar.tap()
        sampleSteady(reading, at: position)
        app.buttons["Question"].tap()
        sampleSteady(reading, at: position)
        XCTAssertFalse(card.exists)
        app.buttons["Question"].tap()
        sampleSteady(reading, at: position)
        XCTAssertTrue(card.exists && narrow.isSelected, "A returning request keeps its draft")
        XCTAssertEqual(composer.value as? String, draft)
        capture("docked-question-reader-unmoved")
    }

    private func readingRow(_ app: XCUIApplication, _ composer: XCUIElement) -> XCUIElement {
        let list = app.scrollViews["tot.transcript"]
        list.swipeDown(velocity: .slow)
        list.swipeDown(velocity: .slow)
        Thread.sleep(forTimeInterval: 0.5)
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.fixture-'"))
        return rows.allElementsBoundByIndex.first { $0.frame.minY > 150 && $0.frame.maxY < composer.frame.minY - 160 }!
    }

    /// Samples while the dock animates; each sample allows only the drift between two queries.
    private func sampleLatest(_ latest: XCUIElement, above dock: () -> XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        for _ in 0..<6 {
            XCTAssertLessThanOrEqual(latest.frame.maxY, dock().frame.minY + 6, "Latest message slipped under the dock", file: file, line: line)
            Thread.sleep(forTimeInterval: 0.04)
        }
    }

    private func sampleSteady(_ element: XCUIElement, at y: CGFloat, file: StaticString = #filePath, line: UInt = #line) {
        for _ in 0..<6 {
            XCTAssertEqual(element.frame.minY, y, accuracy: 2, "The history reader moved", file: file, line: line)
            Thread.sleep(forTimeInterval: 0.04)
        }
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
