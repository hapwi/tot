import XCTest

@MainActor
final class ViewportTests: XCTestCase {
    func testAgentAttachmentOpensDirectly() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = ["TOT_UI_VIEWPORT_FIXTURE": "1", "TOT_UI_ATTACHMENT_FIXTURE": "1"]
        app.launch()

        func open(_ name: String) {
            let attachment = app.buttons["Open " + name]
            XCTAssertTrue(attachment.waitForExistence(timeout: 8), name)
            attachment.tap()
        }
        func text(_ content: String) -> XCUIElement {
            app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", content)).firstMatch
        }
        let share = app.buttons["Save or share file"]
        func checkFile() {
            XCTAssertTrue(share.waitForExistence(timeout: 8))
            XCTAssertFalse(app.buttons["Preview file"].exists, "Opening a published file must show its contents without a second tap")
        }
        func done() { app.buttons["Done"].firstMatch.tap() }

        open("Agent draft.md")
        checkFile()
        XCTAssertTrue(text("A fixture sentence from the agent.").exists)
        capture("agent-markdown-first-tap")
        done()

        open("Notes.txt")
        checkFile()
        XCTAssertTrue(text("Plain text from the agent.").exists)
        done()

        open("Restricted.md")
        XCTAssertTrue(text("Attachment access denied.").waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["Try again"].exists)
        XCTAssertFalse(share.exists)
        done()

        open("Screenshot.png")
        XCTAssertTrue(app.images["Screenshot.png"].waitForExistence(timeout: 8))
        done()

        app.buttons["Project files"].tap()
        open("Field Notes.rtf")
        checkFile()
        let rtfVisible = app.textViews["Document from the agent."].waitForExistence(timeout: 8)
        capture("project-rtf-first-tap")
        XCTAssertTrue(rtfVisible)
        done()

        open("Field Notes.pdf")
        checkFile()
        let pdfContent = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Page one: preparation and scope.")).firstMatch
        let pdfVisible = pdfContent.waitForExistence(timeout: 8)
        capture("project-pdf-first-tap")
        XCTAssertTrue(pdfVisible)
        done()
        app.buttons["Close project files"].tap()

        open("Export.bin")
        checkFile()
        XCTAssertTrue(text("No preview available").exists)
        XCTAssertTrue(text("Save or share the file to use it in another app.").exists)
        share.tap()
        let save = app.cells.matching(NSPredicate(format: "label == %@", "Save to Files")).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 8))
        capture("agent-unsupported-file-share")
    }

    private func launch(result: Bool = false, completion: Bool = false, voicePreview: Bool = false,
                        voicePreviewText: String? = nil, teamQuestion: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        if voicePreview { app.launchEnvironment["TOT_UI_VOICE_PREVIEW"] = "1" }
        if let voicePreviewText { app.launchEnvironment["TOT_UI_VOICE_PREVIEW_TEXT"] = voicePreviewText }
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        if teamQuestion { app.launchEnvironment["TOT_UI_TEAM_QUESTION_FIXTURE"] = "1" }
        app.launchEnvironment["TOT_UI_RESULT_FIXTURE"] = result ? "1" : "0"
        app.launchEnvironment["TOT_UI_COMPLETION_FIXTURE"] = completion ? "1" : "0"
        app.launch()
        XCTAssertTrue(app.buttons[teamQuestion ? "Team" : "Short"].waitForExistence(timeout: 10))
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
        XCTAssertEqual(bubble.frame.maxX, short.maxX, accuracy: 1)
        let composer = app.textViews["tot.composer"]
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(bubble.frame.width, short.width, accuracy: 1)
        dismissKeyboard(app)
        XCTAssertEqual(bubble.frame.width, short.width, accuracy: 1)
        app.buttons["Long"].tap()
        Thread.sleep(forTimeInterval: 0.5)
        let long = bubble.frame
        XCTAssertGreaterThan(long.height, short.height * 2)
        XCTAssertLessThanOrEqual(long.width, app.frame.width - 64)
        XCTAssertEqual(long.maxX, short.maxX, accuracy: 1, "Short and long sends share the same trailing edge")
        app.buttons["Ack"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(bubble.frame.width, long.width, accuracy: 1)
        XCTAssertEqual(bubble.frame.height, long.height, accuracy: 1)
        XCTAssertEqual(bubble.frame.maxX, long.maxX, accuracy: 1)
        capture("short-and-long-acknowledged")
    }

    func testColdComposerClearsKeyboardAndReturnsToRest() {
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        app.launch()
        let composer = app.textViews["tot.composer"]
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        let restingBottom = composer.frame.maxY

        composer.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        let aboveKeyboard = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            keyboard.exists && composer.isHittable && composer.frame.maxY <= keyboard.frame.minY + 1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [aboveKeyboard], timeout: 5), .completed)

        dismissKeyboard(app)
        XCTAssertTrue(composer.isHittable)
        XCTAssertEqual(composer.frame.maxY, restingBottom, accuracy: 2)
    }

    func testHistorySpeakerOpensComposerWithoutMovingTranscript() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_SPEAKER_FIXTURE"] = "1"
        app.launch()
        let transcript = app.scrollViews["tot.transcript"]
        let composer = app.textViews["tot.composer"]
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))

        transcript.swipeDown(velocity: .slow)
        let jump = app.buttons["tot.jump-to-latest"]
        XCTAssertTrue(jump.waitForExistence(timeout: 5))
        let speaker = try XCTUnwrap(stride(from: 18, through: 33, by: 3).map { index in
            transcript.descendants(matching: .any)["tot.message.fixture-\(index)"].buttons["tot.persona.scout"]
        }
            .filter { $0.isHittable && $0.frame.minY > transcript.frame.minY + 30 && $0.frame.midY < app.frame.midY }
            .min { $0.frame.minY < $1.frame.minY })
        let speakerPosition = speaker.frame.minY
        speaker.tap()

        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        let recipient = app.descendants(matching: .any).matching(identifier: "tot.persona.selected").firstMatch
        XCTAssertEqual(recipient.label, "Attached persona Scout")
        XCTAssertEqual(composer.label, "Message Scout")
        XCTAssertEqual(speaker.frame.minY, speakerPosition, accuracy: 2)
        XCTAssertTrue(jump.isHittable)
        composer.typeText("Draft stays editable")
        XCTAssertEqual(composer.value as? String, "Draft stays editable")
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
        editor.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        var previousID = ""
        for message in ["Viewport send\nfrom history", "Viewport follow-up"] {
            editor.typeText(message)
            let send = app.buttons["tot.send"]
            restoreSoftwareKeyboard(app, field: editor, settling: send)
            send.tap()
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
            XCTAssertTrue(keyboard.exists, "Send keeps the keyboard open for the next message")
            XCTAssertTrue(app.buttons["tot.stop"].exists, "Stop replaces send in the primary slot")
            previousID = bubble.identifier
        }
        XCTAssertFalse(app.buttons["tot.jump-to-latest"].exists)
    }

    func testNewReplyStaysAboveComposerWithoutAnotherScroll() {
        let app = launch()
        let composer = app.textViews["tot.composer"]
        app.buttons["Short"].tap()
        assertLatest(app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch, above: composer)
        app.buttons["Cards"].tap()
        let reply = app.staticTexts["The native result is ready for review."].firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        assertLatest(reply, above: composer)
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
        let pinnedY = latest.frame.minY
        let composerY = composer.frame.minY
        app.buttons["Activity"].tap()
        assertLatest(latest, above: app.descendants(matching: .any)["tot.composer-activity"].firstMatch)
        XCTAssertEqual(latest.frame.minY, pinnedY, accuracy: 2, "Activity must not move a pinned reader")
        XCTAssertEqual(composer.frame.minY, composerY, accuracy: 1, "Activity must not move the composer")
        app.buttons["Activity"].tap()
        assertLatest(latest, above: composer)
        XCTAssertEqual(latest.frame.minY, pinnedY, accuracy: 2)
        XCTAssertEqual(composer.frame.minY, composerY, accuracy: 1)
        dismissKeyboard(app)
        assertLatest(latest, above: composer)
        XCTAssertEqual(latest.frame.maxY, restingY, accuracy: 2)

        let reading = readingRow(app, composer, clearance: 120)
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
        dismissKeyboard(app, towardHistory: true)
        let afterDismissal = visibleRow(app, above: composer)
        let afterDismissalY = afterDismissal.frame.minY
        app.buttons["Cards"].tap()
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(afterDismissal.frame.minY, afterDismissalY, accuracy: 2, "A result card must not pull a reader to the latest message")
        app.buttons["Cards"].tap()
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(afterDismissal.frame.minY, afterDismissalY, accuracy: 2)
        XCTAssertEqual(composer.value as? String, original)
        capture("reading-position-preserved")
        let jump = app.buttons["tot.jump-to-latest"]
        XCTAssertTrue(jump.isHittable)
        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 3))
        assertLatest(latest, above: composer)
    }

    func testKeyboardFollowsLatestAfterManualScroll() {
        continueAfterFailure = false
        let app = launch()
        app.buttons["Short"].tap()
        let latest = app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch
        let composer = app.textViews["tot.composer"]
        let transcript = app.scrollViews["tot.transcript"]
        let jump = app.buttons["tot.jump-to-latest"]
        assertLatest(latest, above: composer)
        let restingY = latest.frame.maxY

        transcript.swipeDown(velocity: .slow)
        XCTAssertTrue(jump.waitForExistence(timeout: 3))
        for _ in 0..<4 {
            transcript.swipeUp(velocity: .slow)
            if !jump.exists && abs(latest.frame.maxY - restingY) < 2 { break }
        }
        XCTAssertEqual(latest.frame.maxY, restingY, accuracy: 2, "Return to the end without tapping Jump to Latest")
        XCTAssertFalse(jump.exists)

        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        assertLatest(latest, above: composer)
        XCTAssertLessThan(latest.frame.maxY, restingY - 100, "The last message should rise with the keyboard")
        XCTAssertFalse(jump.exists)
    }

    func testFirstDragAwayFromLatestKeepsItsMovement() {
        continueAfterFailure = false
        let app = launch()
        app.buttons["Short"].tap()
        let transcript = app.scrollViews["tot.transcript"]
        let latest = app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch
        let composer = app.textViews["tot.composer"]
        assertLatest(latest, above: composer)
        let history = visibleRow(app, above: composer, clearance: 155)
        let restingY = history.frame.minY
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let start = origin.withOffset(CGVector(dx: app.frame.width * 0.28, dy: 200))
        let end = start.withOffset(CGVector(dx: 0, dy: 134))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0)
        XCTAssertGreaterThan(history.frame.minY - restingY, 95,
                             "One short drag from the latest message should move the history without snapping back")
        let jump = app.buttons["tot.jump-to-latest"]
        XCTAssertTrue(jump.waitForExistence(timeout: 3), transcript.value as? String ?? "")
        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 3))
        assertLatest(latest, above: composer)
    }

    func testJumpToLatestIgnoresTrailingPaddingAboveKeyboard() {
        continueAfterFailure = false
        let app = launch()
        app.buttons["Short"].tap()
        app.buttons["Working"].tap()
        let composer = app.textViews["tot.composer"]
        let transcript = app.scrollViews["tot.transcript"]
        let latest = app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch
        let jump = app.buttons["tot.jump-to-latest"]
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        assertLatest(latest, above: composer)
        let bottomY = latest.frame.maxY
        let start = transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.18, dy: 0.24))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 19)),
                    withVelocity: .slow, thenHoldForDuration: 0.35)
        let movement = latest.frame.maxY - bottomY
        XCTAssertTrue((3...22).contains(movement), "The drag should only consume the tail padding")
        XCTAssertFalse(jump.exists, "No jump is needed while the last message is visible")

        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 130)),
                    withVelocity: .slow, thenHoldForDuration: 0)
        XCTAssertTrue(jump.waitForExistence(timeout: 3), "Reading older messages still offers a jump back")
    }

    func testJumpToLatestStaysHiddenWhenLastReplyFitsAboveComposer() {
        continueAfterFailure = false
        let app = launch()
        app.buttons["Cards"].tap()
        let latest = app.descendants(matching: .any)["tot.reply.fixture-outcome"].firstMatch
        let transcript = app.scrollViews["tot.transcript"]
        let composer = app.textViews["tot.composer"]
        let jump = app.buttons["tot.jump-to-latest"]
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        assertLatest(latest, above: composer)

        let start = transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.18, dy: 0.24))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -85)),
                    withVelocity: .slow, thenHoldForDuration: 0.35)
        assertLatest(latest, above: composer)
        XCTAssertFalse(jump.exists, "Scrolling farther down at the end should never offer a jump")

        let bottomY = latest.frame.maxY
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 44)),
                    withVelocity: .slow, thenHoldForDuration: 0.35)
        XCTAssertGreaterThan(latest.frame.maxY - bottomY, 22, "Reproduce a gap larger than the old scroll tolerance")
        XCTAssertLessThanOrEqual(latest.frame.maxY, composer.frame.minY)
        XCTAssertFalse(jump.exists, "The latest reply is still fully visible")

        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 130)),
                    withVelocity: .slow, thenHoldForDuration: 0)
        XCTAssertTrue(jump.waitForExistence(timeout: 3))
    }

    func testThreadCardsAndWorkingPills() {
        continueAfterFailure = false
        let app = launch(completion: true)
        app.buttons["Short"].tap()
        app.buttons["Result"].tap()
        let card = app.descendants(matching: .any)["tot.message.tot-fact:" + String(repeating: "a", count: 40)].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertTrue(card.staticTexts["Finished"].exists)
        XCTAssertTrue(card.buttons["Open thread for Viewport: Native cards"].exists)
        XCTAssertFalse(card.staticTexts["Viewport check"].exists)

        app.buttons["Working"].tap()
        let reply = app.descendants(matching: .any)["tot.composer-activity.reply"].firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        XCTAssertEqual(reply.label, "Tot is working")
        app.buttons["Activity"].tap()
        let worker = app.buttons["tot.composer-activity"]
        XCTAssertTrue(worker.waitForExistence(timeout: 5))
        XCTAssertEqual(worker.label, "1 worker running")
        XCTAssertLessThan(worker.frame.maxX, reply.frame.minX, "Work and reply remain separate, left to right")
        XCTAssertEqual(worker.frame.midY, reply.frame.midY, accuracy: 2)
        XCTAssertTrue(worker.isHittable)
        XCTAssertGreaterThanOrEqual(worker.frame.height, 44)
        capture("composer-cards-separated")
        XCTAssertFalse(app.staticTexts["worker t3 thread send"].exists)

        card.buttons["Open thread for Native cards"].tap()
        XCTAssertTrue(app.navigationBars["Viewport check"].waitForExistence(timeout: 5))
        capture("native-thread-card-details")
        app.buttons["Done"].tap()
        app.buttons["Working"].tap()
        XCTAssertEqual(app.buttons["tot.composer-activity"].label, "1 worker running")
        XCTAssertTrue(reply.waitForNonExistence(timeout: 3))
        XCTAssertTrue(card.exists, "Finishing the conversation turn must not remove the worker result")
        capture("native-thread-and-project-cards")
    }

    func testDrawerFollowsChatSwipes() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = ["TOT_UI_VIEWPORT_FIXTURE": "1", "TOT_UI_ACTIVITY_COUNT": "1",
                                 "TOT_UI_APPEARANCE": "dark"]
        app.launch()
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 10))
        let close = app.buttons["tot.channels.close"]
        func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
            app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
        }
        let middle = point(0.5, 0.5)
        middle.press(forDuration: 0.05, thenDragTo: point(0.53, 0.24))
        XCTAssertFalse(close.exists)
        middle.press(forDuration: 0.05, thenDragTo: point(0.60, 0.5), withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 5))
        XCTAssertFalse(close.exists)
        middle.press(forDuration: 0.05, thenDragTo: point(0.94, 0.5), withVelocity: .slow, thenHoldForDuration: 0.2)
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["tot.channels.main"].isHittable)
        let projects = app.buttons["tot.channels.toggle-projects"]
        XCTAssertEqual(projects.frame.midX, app.frame.midX, accuracy: 1)
        XCTAssertEqual(app.buttons["tot.channels.usage"].frame.midX, app.frame.midX, accuracy: 1)
        projects.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["tot.channels.project.fixture"].waitForExistence(timeout: 5))
        point(0.7, 0.45).press(forDuration: 0.05, thenDragTo: point(0.15, 0.45))
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        point(0.73, 0.35).press(forDuration: 0.05, thenDragTo: point(0.95, 0.35),
                                withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        close.tap()
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 5))
        app.totChannels.tap()
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        close.tap()
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 5))
    }

    func testComposerActivityOpensInFlight() {
        continueAfterFailure = false
        for count in [2, 1, 0] {
            let app = XCUIApplication()
            app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
            app.launchEnvironment["TOT_UI_ACTIVITY_COUNT"] = String(count)
            app.launch()
            let status = app.buttons["tot.composer-activity"]
            if count > 0 {
                XCTAssertTrue(status.waitForExistence(timeout: 10))
                XCTAssertEqual(status.label, count == 1 ? "1 worker running" : "2 workers running")
                XCTAssertGreaterThanOrEqual(status.frame.height, 44)
                XCTAssertLessThan(status.frame.width, app.frame.width * 0.75)
                capture("composer-activity-\(count)")
                status.tap()
            } else {
                XCTAssertTrue(app.totChannels.waitForExistence(timeout: 10))
                app.totChannels.tap()
                XCTAssertTrue(app.buttons["tot.channels.main"].exists)
                XCTAssertFalse(app.buttons["tot.channels.in-flight"].exists)
                let close = app.buttons["tot.channels.close"]
                close.tap()
                XCTAssertTrue(close.waitForNonExistence(timeout: 5))
                XCTAssertFalse(status.exists, "Idle Main must not offer an empty In flight drawer")
                app.totChannels.tap()
                let project = app.buttons["tot.channels.project.fixture"]
                XCTAssertFalse(project.exists)
                app.buttons["tot.channels.toggle-projects"].tap()
                XCTAssertTrue(project.waitForExistence(timeout: 5))
                project.tap()
                let toolbarTeam = app.buttons["tot.channel.team"]
                XCTAssertTrue(toolbarTeam.waitForExistence(timeout: 5))
                let title = app.descendants(matching: .any)["tot.channel.title"].firstMatch
                XCTAssertTrue(title.waitForExistence(timeout: 5))
                XCTAssertEqual(title.frame.midX, app.frame.midX, accuracy: 1)
                XCTAssertLessThanOrEqual(title.frame.maxX, toolbarTeam.frame.minX + 1)
                XCTAssertFalse(status.exists, "Idle projects use the toolbar shortcut only")
                toolbarTeam.tap()
                let team = app.navigationBars["Project team"]
                XCTAssertTrue(team.waitForExistence(timeout: 5))
                team.buttons["Done"].tap()
                XCTAssertTrue(team.waitForNonExistence(timeout: 5))
                app.terminate()
                continue
            }
            let flight = app.navigationBars["In flight"]
            XCTAssertTrue(flight.waitForExistence(timeout: 5))
            if count > 0 {
                XCTAssertTrue(app.staticTexts["Calendar"].exists)
                let worker = app.buttons.containing(.staticText, identifier: "Check the iPhone layout").firstMatch
                XCTAssertTrue(worker.exists)
                XCTAssertEqual(app.staticTexts["Review the export"].exists, count == 2)
                capture("in-flight-\(count)")
                worker.tap()
                XCTAssertTrue(app.navigationBars["Check the iPhone layout"].waitForExistence(timeout: 5))
                XCTAssertFalse(app.textViews["tot.composer"].isHittable)
                app.navigationBars["Check the iPhone layout"].buttons.firstMatch.tap()
                XCTAssertTrue(flight.waitForExistence(timeout: 5))
                if count == 2 {
                    app.buttons.containing(.staticText, identifier: "Calendar").firstMatch.tap()
                    let projectStatus = app.buttons["tot.composer-activity"]
                    XCTAssertTrue(projectStatus.waitForExistence(timeout: 5))
                    XCTAssertEqual(projectStatus.label, "1 worker running")
                    let projectAttach = app.buttons["tot.channel.attach"]
                    XCTAssertTrue(projectAttach.waitForExistence(timeout: 5))
                    XCTAssertEqual(projectStatus.frame.minX, projectAttach.frame.midX, accuracy: 2)
                    capture("project-activity-over-plus")
                    projectStatus.tap()
                    let team = app.navigationBars["Project team"]
                    XCTAssertTrue(team.waitForExistence(timeout: 5))
                    XCTAssertTrue(app.staticTexts["Check the iPhone layout"].exists)
                    XCTAssertFalse(app.staticTexts["Review the export"].exists)
                    capture("composer-project-team")
                    team.buttons["Done"].tap()
                    XCTAssertTrue(app.totChannels.waitForExistence(timeout: 5))
                    app.terminate()
                    continue
                }
            }
            flight.buttons["Done"].tap()
            XCTAssertTrue(app.totChannels.waitForExistence(timeout: 5))
            app.terminate()
        }
    }

    func testComposerActivitySettlesInMainAndProject() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = ["TOT_UI_VIEWPORT_FIXTURE": "1", "TOT_UI_ACTIVITY_COUNT": "1",
                                 "TOT_UI_ACTIVITY_TRANSITION_FIXTURE": "1"]
        app.launch()
        let card = app.buttons["tot.composer-activity"]
        let projectRoute = app.buttons["tot.channels.project.fixture"]
        let mainComposer = app.textViews["tot.composer"]
        let projectComposer = app.textViews["tot.channel.composer"]
        let teamButton = app.buttons["tot.channel.team"]
        func refresh(_ count: Int) {
            app.buttons["Refresh fixture activity \(count)"].tap()
            XCTAssertTrue(app.buttons["Refresh fixture activity \(count + 1)"].waitForExistence(timeout: 5))
        }
        func openChannel(_ button: XCUIElement, project: Bool = false) {
            app.totChannels.tap()
            if project { app.buttons["tot.channels.toggle-projects"].tap() }
            XCTAssertTrue(button.waitForExistence(timeout: 5))
            button.tap()
        }
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        XCTAssertEqual(card.label, "1 worker running")
        let mainY = mainComposer.frame.minY
        refresh(0)
        XCTAssertEqual(card.label, "1 worker running", "An incomplete worker snapshot does not settle active work")
        openChannel(projectRoute, project: true)
        XCTAssertTrue(teamButton.waitForExistence(timeout: 5))
        XCTAssertEqual(card.label, "1 worker running")
        let projectY = projectComposer.frame.minY
        refresh(1)
        XCTAssertTrue(card.waitForNonExistence(timeout: 5))
        let reply = app.descendants(matching: .any)["tot.composer-activity.reply"].firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        XCTAssertEqual(reply.label, "Starting response")
        XCTAssertEqual(projectComposer.frame.minY, projectY, accuracy: 2)
        capture("project-response-starting")
        refresh(2)
        XCTAssertEqual(reply.label, "Queued")
        XCTAssertEqual(projectComposer.frame.minY, projectY, accuracy: 2)
        capture("project-response-queued")
        XCTAssertTrue(teamButton.isHittable)
        teamButton.tap()
        let team = app.navigationBars["Project team"]
        XCTAssertTrue(team.waitForExistence(timeout: 5))
        team.buttons["Done"].tap()
        XCTAssertTrue(team.waitForNonExistence(timeout: 5))

        openChannel(app.buttons["tot.channels.main"])
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertEqual(card.label, "Work in flight", "Real held work remains reachable without a running worker")
        refresh(3)
        XCTAssertTrue(card.waitForNonExistence(timeout: 5))
        XCTAssertEqual(mainComposer.frame.minY, mainY, accuracy: 2)
        XCTAssertTrue(mainComposer.isHittable)
        capture("main-idle-after-work")
        openChannel(projectRoute, project: true)
        XCTAssertTrue(teamButton.waitForExistence(timeout: 5))
        XCTAssertTrue(reply.waitForNonExistence(timeout: 5))
        XCTAssertFalse(card.exists)
        XCTAssertEqual(projectComposer.frame.minY, projectY, accuracy: 2)
        capture("project-idle-after-work")
    }

    func testProjectSendKeepsOneBubbleWhilePendingAndRestoresDraftOffline() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = ["TOT_UI_SENDER_FIXTURE": "1", "TOT_UI_CHANNEL_SEND_OFFLINE": UUID().uuidString.lowercased()]
        app.launch()
        let project = app.buttons["tot.fixture.surface.project"]
        XCTAssertTrue(project.waitForExistence(timeout: 10))
        project.tap()
        let editor = app.textViews["tot.channel.composer"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.tap()
        let text = "Keep this message offline"
        editor.typeText(text)
        let send = app.buttons["tot.channel.composer-action"]
        send.tap()

        let bubbles = app.textViews.matching(NSPredicate(
            format: "identifier BEGINSWITH 'tot.channel.bubble.' AND value == %@", text))
        capture("project-message-awaiting-receipt")
        XCTAssertTrue(bubbles.firstMatch.waitForExistence(timeout: 3))
        XCTAssertEqual(bubbles.count, 1)
        XCTAssertEqual(send.label, "Sending message")
        XCTAssertFalse(app.staticTexts["Sending…"].exists)
        XCTAssertFalse(app.staticTexts["Queued"].exists)
        XCTAssertTrue(bubbles.firstMatch.waitForNonExistence(timeout: 12))
        XCTAssertEqual(editor.value as? String, text)
        XCTAssertTrue(send.isEnabled)
        XCTAssertTrue(app.staticTexts["Delivery unconfirmed. Your draft is ready to retry."].exists)
        capture("project-message-restored-offline")
    }

    func testDismissingInFlightCancelsOnlyItsRead() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = ["TOT_UI_VIEWPORT_FIXTURE": "1", "TOT_UI_ACTIVITY_COUNT": "1",
                                 "TOT_UI_FLIGHT_CANCEL_FIXTURE": "1"]
        app.launch()
        let card = app.buttons["tot.composer-activity"]
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        let flight = app.navigationBars["In flight"]
        card.tap()
        XCTAssertTrue(flight.waitForExistence(timeout: 5))
        flight.buttons["Done"].tap()
        XCTAssertTrue(flight.waitForNonExistence(timeout: 5))
        let banner = app.buttons["Dismiss error"]
        XCTAssertFalse(banner.waitForExistence(timeout: 2), "Closing a drawer with a pending read must not show an error")
        XCTAssertEqual(card.label, "1 worker running")

        card.tap()
        XCTAssertTrue(flight.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Activity poll 1"].waitForExistence(timeout: 5))
        flight.buttons["Done"].tap()
        XCTAssertTrue(flight.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Fixture host could not load activity."].waitForExistence(timeout: 5))
        XCTAssertTrue(banner.isHittable, "A real refresh error must still be visible and dismissible")
    }

    func testProjectTeamSettledHistory() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = ["TOT_UI_VIEWPORT_FIXTURE": "1", "TOT_UI_ACTIVITY_COUNT": "1", "TOT_UI_TEAM_HISTORY_DELAY": "7",
                                 "TOT_UI_TEAM_SNOOZED_FIXTURE": "1", "TOT_UI_APPEARANCE": "dark"]
        app.launch()
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 10))
        app.totChannels.tap()
        app.buttons["tot.channels.toggle-projects"].tap()
        let project = app.buttons["tot.channels.project.fixture"]
        XCTAssertTrue(project.waitForExistence(timeout: 5))
        project.tap()
        let card = app.buttons["tot.composer-activity"]
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        let toolbarTeam = app.buttons["tot.channel.team"]
        XCTAssertTrue(toolbarTeam.isHittable)
        toolbarTeam.tap()
        let team = app.navigationBars["Project team"]
        XCTAssertTrue(team.waitForExistence(timeout: 5))
        capture("project-team-first-open")
        let snoozed = app.buttons["tot.team.snoozed"]
        let snoozedTitle = "Finish the fixture checkout"
        let snoozedWorker = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", snoozedTitle)).firstMatch
        XCTAssertEqual(snoozed.label, "Snoozed 1")
        XCTAssertEqual(snoozed.value as? String, "Collapsed")
        XCTAssertFalse(snoozedWorker.exists)
        let snoozedPosition = snoozed.frame.minY
        snoozed.tap()
        XCTAssertEqual(snoozed.value as? String, "Expanded")
        XCTAssertTrue(snoozedWorker.isHittable)
        capture("project-team-snoozed-expanded")
        snoozedWorker.tap()
        let snoozedWorkerBar = app.navigationBars[snoozedTitle]
        XCTAssertTrue(snoozedWorkerBar.waitForExistence(timeout: 5))
        snoozedWorkerBar.buttons.firstMatch.tap()
        XCTAssertTrue(team.waitForExistence(timeout: 5))
        XCTAssertTrue(snoozedWorker.isHittable)
        snoozed.tap()
        XCTAssertEqual(snoozed.value as? String, "Collapsed")
        XCTAssertFalse(snoozedWorker.exists)
        XCTAssertEqual(snoozed.frame.minY, snoozedPosition, accuracy: 2)
        let settled = app.buttons["tot.team.settled"]
        XCTAssertTrue(settled.exists, "Settled must have a stable place on the first frame, before the host replies")
        let closedFrame = settled.frame
        XCTAssertEqual(settled.value as? String, "Collapsed")
        settled.tap()
        let list = app.descendants(matching: .any)["tot.activity-drawer.list"].firstMatch
        let first = app.buttons["tot.team.worker.fixture-settled-1"]
        XCTAssertTrue(first.waitForExistence(timeout: 12))
        XCTAssertEqual(settled.label, "Settled 55")
        XCTAssertEqual(settled.frame.minY, closedFrame.minY, accuracy: 2)
        capture("project-team-expanded")

        list.swipeUp(velocity: .slow)
        XCTAssertFalse(first.isHittable, "Settled uses the drawer’s ordinary vertical scroll")
        let visibleWorker = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'tot.team.worker.'"))
            .allElementsBoundByIndex.first { $0.isHittable && $0.frame.minY > list.frame.minY + 60 }
        let worker = try XCTUnwrap(visibleWorker)
        let position = worker.frame.minY
        let index = try XCTUnwrap(worker.identifier.split(separator: "-").last)
        let title = "Finished worker \(index)"
        worker.tap()
        let workerBar = app.navigationBars[title]
        XCTAssertTrue(workerBar.waitForExistence(timeout: 5))
        capture("project-team-settled-worker")
        workerBar.buttons.firstMatch.tap()
        XCTAssertTrue(team.waitForExistence(timeout: 5))
        XCTAssertTrue(worker.isHittable)
        XCTAssertEqual(worker.frame.minY, position, accuracy: 8, "Returning from a worker must keep the roster scroll position")
        capture("project-team-scrolled-back")

        list.swipeDown(velocity: .fast)
        XCTAssertTrue(settled.isHittable)
        settled.tap()
        XCTAssertEqual(settled.value as? String, "Collapsed")
        XCTAssertFalse(first.exists)
        XCTAssertEqual(settled.frame.minY, closedFrame.minY, accuracy: 2)
        capture("project-team-collapsed")
        team.buttons["Done"].tap()
        XCTAssertTrue(card.isHittable)
        card.tap()
        XCTAssertTrue(team.waitForExistence(timeout: 5))
        XCTAssertEqual(settled.label, "Settled 55", "Reopening must paint the already-loaded count immediately")
        XCTAssertEqual(settled.value as? String, "Collapsed")
        XCTAssertEqual(snoozed.label, "Snoozed 1")
        XCTAssertEqual(snoozed.value as? String, "Collapsed")
        capture("project-team-reopened")
    }

    func testInFlightScrollsAndPollsWithoutPullToRefresh() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = ["TOT_UI_VIEWPORT_FIXTURE": "1", "TOT_UI_ACTIVITY_COUNT": "1", "TOT_UI_FLIGHT_LIVE_FIXTURE": "1"]
        app.launch()
        let card = app.buttons["tot.composer-activity"]
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        card.tap()
        let first = app.staticTexts["Activity poll 1"]
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        let list = app.descendants(matching: .any)["tot.activity-drawer.list"].firstMatch
        let start = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
        start.press(forDuration: 0.05, thenDragTo: list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)))
        XCTAssertTrue(app.navigationBars["In flight"].exists, "This pull should exercise the list without dismissing the sheet")
        capture("main-in-flight-after-pull")
        let updated = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Activity poll 2'")).firstMatch
        XCTAssertTrue(updated.waitForExistence(timeout: 9), "The open drawer still polls automatically")
        let early = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Unexpected early refresh'")).firstMatch
        XCTAssertFalse(early.exists, "Pulling down must not make a request before the scheduled poll")
        capture("main-in-flight-automatic-update")
        list.swipeUp(velocity: .fast)
        XCTAssertFalse(app.staticTexts["In-flight job 2"].isHittable)
        XCTAssertTrue(app.navigationBars["In flight"].buttons["Done"].isHittable)
        capture("main-in-flight-scrolled")
    }

    func testActivityOverBusyTranscript() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_ACTIVITY_COUNT"] = "8"
        app.launchEnvironment["TOT_UI_BUSY_TRANSCRIPT"] = "1"
        app.launch()
        let pill = app.buttons["tot.composer-activity"]
        let composer = app.textViews["tot.composer"]
        let transcript = app.scrollViews["tot.transcript"]
        XCTAssertTrue(pill.waitForExistence(timeout: 10))
        XCTAssertEqual(pill.label, "8 workers running")
        XCTAssertGreaterThanOrEqual(pill.frame.height, 44)
        XCTAssertLessThan(pill.frame.width, app.frame.width * 0.75)
        let attach = app.buttons["tot.attach"]
        XCTAssertTrue(attach.exists)
        XCTAssertEqual(pill.frame.minX, attach.frame.midX, accuracy: 2)
        let restingY = pill.frame.minY
        capture("activity-at-latest")

        transcript.swipeDown()
        XCTAssertTrue(app.buttons["tot.jump-to-latest"].waitForExistence(timeout: 5))
        XCTAssertEqual(pill.frame.minY, restingY, accuracy: 2)
        capture("activity-over-history")

        composer.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        composer.typeText("Draft while workers run")
        restoreSoftwareKeyboard(app, field: composer, settling: pill)
        XCTAssertLessThan(keyboard.frame.minY, app.frame.maxY)
        XCTAssertLessThanOrEqual(pill.frame.maxY, composer.frame.minY + 2)
        XCTAssertLessThanOrEqual(composer.frame.maxY, keyboard.frame.minY + 2)
        XCTAssertEqual(pill.frame.minX, attach.frame.midX, accuracy: 2)
        XCTAssertTrue(pill.isHittable)
        capture("activity-over-history-with-keyboard")

        let origin = app.coordinate(withNormalizedOffset: .zero)
        let start = origin.withOffset(CGVector(dx: app.frame.midX, dy: pill.frame.minY - 20))
        let end = origin.withOffset(CGVector(dx: app.frame.midX, dy: app.frame.maxY - 45))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0)
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
        pill.tap()
        let flight = app.navigationBars["In flight"]
        XCTAssertTrue(flight.waitForExistence(timeout: 5))
        flight.buttons["Done"].tap()
        XCTAssertEqual(composer.value as? String, "Draft while workers run")
    }

    func testInFlightShowsUnavailableDuringReconnect() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_RECONNECT_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_RECONNECT_ACTIVITY_FIXTURE"] = "1"
        app.launch()
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 10))
        let activity = app.buttons["tot.composer-activity"]
        XCTAssertTrue(activity.waitForExistence(timeout: 5))
        XCTAssertEqual(activity.label, "Worker status unavailable")
        activity.tap()
        XCTAssertTrue(app.staticTexts["Activity unavailable"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["No work in flight"].exists)
    }

    func testWorkerResultCard() {
        let app = launch(result: true)
        let result = app.descendants(matching: .any)["tot.message.tot-fact:" + String(repeating: "a", count: 40)].firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        XCTAssertTrue(result.staticTexts["Finished"].exists)
        XCTAssertFalse(result.buttons["Details"].exists)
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
        dismissKeyboard(app)
        XCTAssertFalse(card.buttons["Details"].exists)
        XCTAssertFalse(app.staticTexts["Private fixture handoff"].exists)
        capture("live-completion-after-recent-chat")

        let reading = readingRow(app, composer, clearance: 100)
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

    func testResultSummaryThemes() {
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
            XCTAssertTrue(card.staticTexts["The update is installed."].exists)
            XCTAssertFalse(card.buttons["Details"].exists)
            let link = card.links["Proof link"]
            XCTAssertTrue(link.waitForExistence(timeout: 10))
            XCTAssertEqual(card.staticTexts.matching(NSPredicate(format: "label == 'The update is installed.'")).count, 1)
            for (label, path) in [("Proof link", "/proof"), ("Full details", "/details")] {
                card.links[label].tap()
                let address = app.textFields["tot.browser-address"]
                XCTAssertTrue(address.waitForExistence(timeout: 10))
                XCTAssertTrue((address.value as? String ?? "").contains("https://example.com" + path))
                app.buttons["tot.browser-close"].tap()
                XCTAssertTrue(card.waitForExistence(timeout: 5))
            }
            let quote = card.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Quoted result stays readable'")).firstMatch
            XCTAssertTrue(quote.exists)
            let quoteFrame = quote.frame.union(link.frame)
            let metrics: [String: Any] = ["appearance": appearance, "quote": [quoteFrame.minX, quoteFrame.minY, quoteFrame.width, quoteFrame.height], "link": [link.frame.minX, link.frame.minY, link.frame.width, link.frame.height], "appWidth": app.frame.width]
            let attachment = XCTAttachment(data: try! JSONSerialization.data(withJSONObject: metrics), uniformTypeIdentifier: "public.json")
            attachment.name = "result-theme-" + appearance + "-metrics"; attachment.lifetime = .keepAlways; add(attachment)
            capture("result-summary-" + appearance)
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

    /// Tap-to-visible for a send and follow-up in the same focused editor.
    func testTapToVisibleSendAndFollowUp() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        app.launchEnvironment["TOT_TEST_SEND_PROBE"] = "1"
        app.launch()
        XCTAssertTrue(app.buttons["Short"].waitForExistence(timeout: 10))
        let editor = app.textViews["tot.composer"]
        let keyboard = app.keyboards.firstMatch
        editor.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        let control = app.buttons.matching(NSPredicate(format: "identifier IN %@", ["tot.send", "tot.dictate", "tot.stop"])).firstMatch
        var report: [String] = []
        for message in ["Tap to visible", "Tap to visible follow-up"] {
            editor.typeText(message)
            let send = app.buttons["tot.send"]
            restoreSoftwareKeyboard(app, field: editor, settling: send)
            let composerOrigin = editor.frame.minY
            send.tap()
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
            XCTAssertTrue(keyboard.exists, "Send keeps the keyboard open")
            let newest = app.descendants(matching: .any).matching(NSPredicate(
                format: "identifier BEGINSWITH 'tot.bubble.' AND NOT (identifier BEGINSWITH 'tot.bubble.fixture-')"
            )).allElementsBoundByIndex.last
            XCTAssertLessThan(newest?.frame.minY ?? .infinity, composerOrigin,
                              "The sent text lands above the composer it left")
        }
        let attachment = XCTAttachment(string: report.joined(separator: "\n"))
        attachment.name = "tap-to-visible"; attachment.lifetime = .keepAlways; add(attachment)
    }

    /// Activity pills float in the slot reserved above the composer: sampled during the transition,
    /// neither the latest message nor the composer moves, the pill never covers the latest message,
    /// and a history reader never moves.
    func testActivityInsetDuringTransitions() {
        continueAfterFailure = false
        let app = launch()
        app.buttons["Short"].tap()
        let latest = app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch
        let composer = app.textViews["tot.composer"]
        let cards = app.descendants(matching: .any)["tot.composer-activity"].firstMatch
        assertLatest(latest, above: composer)
        let pinnedY = latest.frame.minY
        let composerY = composer.frame.minY
        for _ in 0..<2 {
            app.buttons["Activity"].tap()
            sampleSteady(latest, at: pinnedY)
            sampleSteady(composer, at: composerY, "The composer moved")
            if cards.exists { assertLatest(latest, above: cards) }
        }
        XCTAssertFalse(cards.exists)

        let reading = readingRow(app, composer)
        let position = reading.frame.minY
        for _ in 0..<2 {
            app.buttons["Activity"].tap()
            sampleSteady(reading, at: position)
        }
        capture("activity-inset-transitions")
    }

    /// The working pill appears on send and leaves when the reply completes. Its room is reserved
    /// from the start, so a pinned reader, a history reader and the composer all stay put, and the
    /// pill never covers the latest message.
    func testWorkingPillNeverMovesThread() {
        continueAfterFailure = false
        let app = launch()
        app.buttons["Short"].tap()
        let latest = app.descendants(matching: .any)["tot.message.fixture-sent"].firstMatch
        let composer = app.textViews["tot.composer"]
        let pill = app.descendants(matching: .any)["tot.composer-activity.reply"].firstMatch
        assertLatest(latest, above: composer)
        let pinnedY = latest.frame.minY
        let composerY = composer.frame.minY
        app.buttons["Working"].tap()
        sampleSteady(latest, at: pinnedY)
        sampleSteady(composer, at: composerY, "The composer moved")
        XCTAssertTrue(pill.waitForExistence(timeout: 3))
        assertLatest(latest, above: pill)
        XCTAssertEqual(latest.frame.minY, pinnedY, accuracy: 2)
        app.buttons["Working"].tap()
        sampleSteady(latest, at: pinnedY)
        sampleSteady(composer, at: composerY, "The composer moved")
        XCTAssertTrue(pill.waitForNonExistence(timeout: 3))
        XCTAssertEqual(latest.frame.minY, pinnedY, accuracy: 2, "Completion must not drop the thread")

        let reading = readingRow(app, composer)
        let position = reading.frame.minY
        for _ in 0..<2 {
            app.buttons["Working"].tap()
            sampleSteady(reading, at: position)
            sampleSteady(composer, at: composerY, "The composer moved")
        }
        capture("working-pill-steady")
        XCTAssertFalse(pill.exists)
        composer.tap()
        composer.typeText("Start a new request")
        app.buttons["tot.send"].tap()
        XCTAssertTrue(pill.waitForExistence(timeout: 2), "Main shows Working before any host reply")
        XCTAssertEqual(pill.label, "Tot is working")
    }

    func testAppearanceSyncAndPhoneOverride() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_APPEARANCE_SYNC_FIXTURE"] = "1"
        app.launch()
        let current = app.staticTexts["tot.fixture.appearance"]
        func shows(_ value: String) {
            let update = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", value), object: current)
            XCTAssertEqual(XCTWaiter.wait(for: [update], timeout: 5), .completed)
        }
        func choose(_ field: String, _ choice: String) {
            app.descendants(matching: .any)["tot.appearance.\(field)"].firstMatch.tap()
            app.buttons[choice].firstMatch.tap()
        }
        XCTAssertTrue(current.waitForExistence(timeout: 10))
        shows("dark #0A0A0A") // The paired host's mode and T3 Code palette, with no phone override.
        choose("dark", "Tot")
        shows("dark #141414") // A real scoped PATCH and state fetch through the isolated HTTP fixture.
        capture("appearance-host-synced")
        choose("target", "This iPhone only")
        choose("mode", "Light")
        shows("light #F6F6F6")
        choose("light", "T3 Code")
        shows("light #FCFCFC")
        capture("appearance-iphone-override")
        choose("target", "Host & synced")
        shows("dark #141414") // The shared mode and palette were not changed by phone-only edits.
    }

    func testProjectTeamOpensOnlyTheAskingWorkersQuestion() {
        continueAfterFailure = false
        let app = launch(teamQuestion: true)
        app.buttons["Team"].tap()
        XCTAssertTrue(app.navigationBars["Project team"].waitForExistence(timeout: 5))
        let other = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Read-only worker")).firstMatch
        other.tap()
        XCTAssertTrue(app.navigationBars["Read-only worker"].waitForExistence(timeout: 5))
        let header = app.descendants(matching: .any)["tot.worker-thread.header"].firstMatch
        XCTAssertTrue(header.waitForExistence(timeout: 5))
        XCTAssertEqual(header.value as? String, "Working")
        XCTAssertFalse(app.descendants(matching: .any)["tot.composer-activity"].isHittable)
        XCTAssertFalse(app.buttons["tot.request-dock.send"].isHittable)
        XCTAssertFalse(app.textViews["tot.composer"].isHittable)
        app.navigationBars["Read-only worker"].buttons.firstMatch.tap()

        let asking = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@",
                                                     "Question worker", "Needs your answer")).firstMatch
        XCTAssertTrue(asking.waitForExistence(timeout: 5))
        asking.tap()
        let card = app.descendants(matching: .any)["tot.request.fixture-team-question"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertNotEqual(header.value as? String, "Working")
        let send = card.buttons["tot.request-dock.send"]
        XCTAssertFalse(send.isEnabled)
        let narrow = card.buttons.matching(NSPredicate(format: "label CONTAINS 'Narrow'")).firstMatch
        narrow.tap()
        XCTAssertTrue(narrow.isSelected)
        XCTAssertTrue(send.isEnabled)
        let notes = card.descendants(matching: .any)["tot.request-answer.notes"].firstMatch
        for _ in 0..<3 where !notes.isHittable { card.swipeUp(velocity: .slow) }
        notes.tap()
        notes.typeText("Keep the worker read-only.")
        XCTAssertEqual(notes.value as? String, "Keep the worker read-only.")
        XCTAssertTrue(send.isHittable)
        XCTAssertFalse(app.textViews["tot.composer"].isHittable)
        capture("project-team-worker-question")
    }

    func testMainAndProjectShareOnlyTheMatchingWorkerQuestion() {
        continueAfterFailure = false
        let app = launch(teamQuestion: true)
        app.buttons["Worker questions"].tap()
        let card = app.descendants(matching: .any)["tot.request.fixture-team-question"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        let narrow = card.buttons.matching(NSPredicate(format: "label CONTAINS 'Narrow'")).firstMatch
        narrow.tap()
        XCTAssertTrue(narrow.isSelected)
        app.buttons["Project chat"].tap()
        let title = app.descendants(matching: .any)["tot.channel.title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        XCTAssertTrue(title.label.contains("Viewport project"))
        let send = card.buttons["tot.request-dock.send"]
        XCTAssertTrue(send.isHittable)
        XCTAssertTrue(narrow.isSelected, "The draft prepared in main chat carries over to the project")
        XCTAssertFalse(card.buttons["Next request"].exists, "Other projects or environments must not appear")
        let notes = card.descendants(matching: .any)["tot.request-answer.notes"].firstMatch
        for _ in 0..<3 where !notes.isHittable { card.swipeUp(velocity: .slow) }
        notes.tap()
        notes.typeText("Check the preview.")
        XCTAssertEqual(notes.value as? String, "Check the preview.")
        XCTAssertTrue(send.isEnabled)
        capture("shared-project-worker-question")
        let receipt = app.buttons["tot.fixture.confirm-question"]
        XCTAssertTrue(receipt.isHittable)
        receipt.tap()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5))
        app.buttons["Done"].tap()
        XCTAssertFalse(card.exists, "Both chats remove the question after the same host update")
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
        XCTAssertTrue(latest.waitForExistence(timeout: 5), "The transcript must land before a question is opened")
        assertLatest(latest, above: composer)
        let pinnedY = latest.frame.minY
        let composerY = composer.frame.minY
        // The expanded card overlays the thread above the reserved slot; nothing behind it moves.
        app.buttons["Question"].tap()
        sampleSteady(latest, at: pinnedY)
        sampleSteady(composer, at: composerY, "The composer moved")
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(latest.frame.minY, pinnedY, accuracy: 2, "A docked request must not move a pinned reader")
        XCTAssertEqual(composer.frame.minY, composerY, accuracy: 1)
        // UIKit reports the editor inside the padded glass, not its outer edge.
        let gap = composerY - card.frame.maxY
        XCTAssertGreaterThanOrEqual(gap, 3, "The card must clear the editor")
        XCTAssertLessThanOrEqual(gap, 16, "The card stays close to the composer")
        XCTAssertLessThanOrEqual(card.frame.height, app.frame.height * 0.62, "The card stays bounded")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'tot.request.fixture-question'")).count > 1)

        let send = card.buttons["tot.request-dock.send"]
        XCTAssertTrue(send.exists)
        XCTAssertFalse(send.isEnabled, "Required choice is missing")
        let narrow = card.buttons.matching(NSPredicate(format: "label CONTAINS 'Narrow'")).firstMatch
        narrow.tap()
        XCTAssertTrue(narrow.isSelected)
        XCTAssertTrue(send.isEnabled, "Selecting a choice prepares the answer without submitting it")
        let notes = card.descendants(matching: .any)["tot.request-answer.notes"].firstMatch
        for _ in 0..<3 where !notes.isHittable { card.swipeUp(velocity: .slow) }
        notes.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        notes.typeText("Keep it small")
        let collapse = app.buttons["tot.request-dock.collapse"].firstMatch
        restoreSoftwareKeyboard(app, field: notes, settling: collapse)
        XCTAssertLessThanOrEqual(card.frame.maxY, keyboard.frame.minY + 1, "The card stays above the keyboard")
        XCTAssertGreaterThanOrEqual(card.frame.minY, 0)
        XCTAssertTrue(app.buttons["tot.request-dock.send"].isHittable)
        capture("docked-question-keyboard")

        collapse.tap()
        XCTAssertTrue(bar.waitForExistence(timeout: 3))
        XCTAssertFalse(card.exists)
        XCTAssertEqual(composer.value as? String, draft, "Collapsing keeps the chat draft")
        // The collapsed bar fits the reserved slot, so the latest message stays clear of it.
        assertLatest(latest, above: bar)
        capture("docked-question-collapsed")
        bar.tap()
        XCTAssertTrue(card.waitForExistence(timeout: 3))
        XCTAssertTrue(narrow.isSelected, "Expanding restores the chosen option")
        XCTAssertEqual(notes.value as? String, "Keep it small", "Expanding restores the typed answer")
        if keyboard.exists { dismissKeyboard(app) }
        // The header chevron collapses the same way as the title.
        let chevron = card.buttons["Collapse request"]
        settle(chevron)
        chevron.tap()
        XCTAssertTrue(bar.waitForExistence(timeout: 3))
        XCTAssertFalse(card.exists)
        bar.tap()
        XCTAssertTrue(card.waitForExistence(timeout: 3))
        XCTAssertTrue(narrow.isSelected)

        let reading = readingRow(app, composer)
        let position = reading.frame.minY
        let restingComposerY = composer.frame.minY
        app.buttons["tot.request-dock.collapse"].firstMatch.tap()
        sampleSteady(reading, at: position)
        sampleSteady(composer, at: restingComposerY, "The composer moved")
        bar.tap()
        sampleSteady(reading, at: position)
        sampleSteady(composer, at: restingComposerY, "The composer moved")
        app.buttons["Question"].tap()
        sampleSteady(reading, at: position)
        sampleSteady(composer, at: restingComposerY, "The composer moved")
        XCTAssertFalse(card.exists)
        app.buttons["Question"].tap()
        sampleSteady(reading, at: position)
        sampleSteady(composer, at: restingComposerY, "The composer moved")
        XCTAssertTrue(card.exists && narrow.isSelected, "A returning request keeps its draft")
        XCTAssertEqual(composer.value as? String, draft)
        capture("docked-question-reader-unmoved")
    }

    func testSubmittedQuestionShowsSeparatePromptsAndAnswers() {
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VIEWPORT_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_ANSWER_FIXTURE"] = "1"
        app.launch()
        let question = app.buttons["Question"]
        XCTAssertTrue(question.waitForExistence(timeout: 8))
        question.tap()
        let send = app.buttons["tot.request-dock.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertFalse(send.isEnabled)
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Narrow")).firstMatch.tap()
        let notes = app.descendants(matching: .any)["tot.request-answer.notes"].firstMatch
        notes.tap()
        notes.typeText("Keep the preview intact.")
        capture("question-before-submission")
        restoreSoftwareKeyboard(app, field: notes, settling: send)
        XCTAssertTrue(send.isHittable)
        XCTAssertLessThanOrEqual(send.frame.maxY, app.keyboards.firstMatch.frame.minY + 1)
        capture("question-with-keyboard")
        send.tap()
        let message = app.descendants(matching: .any)["tot.message.async-answer:fixture"].firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 8))
        XCTAssertFalse(send.exists)
        capture("question-after-submission")
        XCTAssertTrue(message.staticTexts["Which scope should the change cover?"].exists)
        XCTAssertTrue(message.staticTexts["Narrow"].exists)
        XCTAssertTrue(message.staticTexts["Anything else to keep in mind?"].exists)
        XCTAssertTrue(message.staticTexts["Keep the preview intact."].exists)
    }

    /// Scrolls into history and pins one visible row by its own identifier. An element taken from
    /// `allElementsBoundByIndex` re-resolves by index, so it would follow whichever row the lazy
    /// stack puts at that index after the next layout.
    private func readingRow(_ app: XCUIApplication, _ composer: XCUIElement, clearance: CGFloat = 160,
                            file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let list = app.scrollViews["tot.transcript"]
        list.swipeDown(velocity: .slow)
        list.swipeDown(velocity: .slow)
        Thread.sleep(forTimeInterval: 0.5)
        let limit = composer.frame.minY - clearance
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.fixture-'"))
        guard let id = rows.allElementsBoundByIndex.first(where: { $0.frame.minY > 150 && $0.frame.maxY < limit })?.identifier else {
            XCTFail("No history row is fully visible above the composer", file: file, line: line)
            return rows.firstMatch
        }
        return app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", id)).firstMatch
    }

    /// On a device, `typeText` drives the hardware-keyboard path and hides the software keyboard; the
    /// next touch brings it back and moves everything above it mid-tap. Restore it the way a typing
    /// user sees it, then wait for the element about to be tapped to stop moving.
    private func restoreSoftwareKeyboard(_ app: XCUIApplication, field: XCUIElement, settling element: XCUIElement) {
        field.tap()
        let keyboard = app.keyboards.firstMatch
        let shown = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in keyboard.exists && keyboard.frame.height > 150 }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [shown], timeout: 5), .completed, "The software keyboard must return")
        Thread.sleep(forTimeInterval: 0.4)
        settle(element)
    }

    private func settle(_ element: XCUIElement) {
        var last = element.frame
        for _ in 0..<20 {
            Thread.sleep(forTimeInterval: 0.15)
            let next = element.frame
            if abs(next.minY - last.minY) < 0.5 && abs(next.height - last.height) < 0.5 { return }
            last = next
        }
    }

    /// Samples while the cards animate; nothing behind them may move.
    private func sampleSteady(_ element: XCUIElement, at y: CGFloat, _ message: String = "The reader moved",
                              file: StaticString = #filePath, line: UInt = #line) {
        for _ in 0..<6 {
            XCTAssertEqual(element.frame.minY, y, accuracy: 2, message, file: file, line: line)
            Thread.sleep(forTimeInterval: 0.04)
        }
    }

    private func assertLatest(_ latest: XCUIElement, above dock: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        Thread.sleep(forTimeInterval: 0.7)
        XCTAssertTrue(latest.exists, file: file, line: line)
        XCTAssertLessThanOrEqual(latest.frame.maxY, dock.frame.minY + 2, file: file, line: line)
        XCTAssertGreaterThan(latest.frame.maxY, 140, file: file, line: line)
    }

    func testVoicePreviewSharesCenterlineAndKeepsComposer() {
        continueAfterFailure = false
        let app = launch(voicePreview: true)
        let editor = app.textViews["tot.composer"]
        let keyboard = app.keyboards.firstMatch
        // Store rows, not rendered ones: the lazy stack renders a different set once the keyboard opens.
        let storeRows = storedRows(app)
        for open in [false, true] {
            if open {
                editor.tap()
                XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
                Thread.sleep(forTimeInterval: 0.6)
            }
            let attach = app.buttons["tot.attach"], dictate = app.buttons["tot.dictate"]
            XCTAssertTrue(dictate.waitForExistence(timeout: 5))
            let editorFrame = editor.frame, attachFrame = attach.frame, dictateFrame = dictate.frame
            let reading = visibleRow(app, above: editor)
            let readingY = reading.frame.minY
            for finish in [false, true] {
                dictate.tap()
                capture("voice-start-\(open ? "expanded" : "compact")")
                let cancel = app.buttons["tot.dictation.cancel"], done = app.buttons["tot.dictation.finish"]
                let wave = app.descendants(matching: .any)["tot.dictation.waveform"]
                XCTAssertTrue(done.waitForExistence(timeout: 2) && cancel.exists && wave.waitForExistence(timeout: 2))
                Thread.sleep(forTimeInterval: 0.5)
                XCTAssertEqual(cancel.frame.midY, done.frame.midY, accuracy: 0.5)
                XCTAssertEqual(wave.frame.midY, done.frame.midY, accuracy: 0.5, "Waveform must share the controls' centerline")
                assertSameSlot(cancel.frame, attachFrame, "Cancel occupies the plus slot")
                assertSameSlot(done.frame, dictateFrame, "Finish occupies the voice slot")
                XCTAssertGreaterThan(wave.frame.minX, cancel.frame.maxX - 1)
                XCTAssertLessThan(wave.frame.maxX, done.frame.minX + 1)
                XCTAssertEqual(keyboard.exists, open, "Dictation must not change keyboard focus")
                XCTAssertEqual(reading.frame.minY, readingY, accuracy: 1, "Dictation must not move the transcript")
                capture("voice-recording-\(open ? "expanded" : "compact")")
                (finish ? done : cancel).tap()
                XCTAssertTrue(dictate.waitForExistence(timeout: 2))
                Thread.sleep(forTimeInterval: 0.5)
                XCTAssertFalse(wave.exists, "The waveform leaves the accessibility tree once idle")
                XCTAssertEqual(editor.frame, editorFrame, "Dictation must keep the composer's frame")
                XCTAssertEqual(attach.frame, attachFrame)
                XCTAssertEqual(keyboard.exists, open)
                XCTAssertEqual(reading.frame.minY, readingY, accuracy: 1, "Ending dictation must not move the transcript")
                XCTAssertEqual(storedRows(app), storeRows, "Finishing never sends")
            }
        }
    }

    func testDictationUsesTheStopButtonSpaceWhileTotIsWorking() {
        continueAfterFailure = false
        let app = launch(voicePreview: true)
        app.buttons["Working"].tap()
        app.textViews["tot.composer"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))

        let stop = app.buttons["tot.stop"]
        XCTAssertTrue(stop.waitForExistence(timeout: 5))
        let stopFrame = stop.frame
        let dictate = app.buttons["tot.dictate"]
        XCTAssertTrue(dictate.isHittable)
        XCTAssertEqual(dictate.frame.midY, stopFrame.midY, accuracy: 0.5)
        XCTAssertEqual(dictate.frame.maxX, stopFrame.minX, accuracy: 1)
        dictate.tap()

        let finish = app.buttons["tot.dictation.finish"]
        let waveform = app.descendants(matching: .any)["tot.dictation.waveform"]
        XCTAssertTrue(finish.waitForExistence(timeout: 2) && waveform.waitForExistence(timeout: 2))
        XCTAssertFalse(stop.exists)
        XCTAssertGreaterThan(waveform.frame.maxX, stopFrame.midX, "The waveform should extend into the vacated stop button space")
        XCTAssertEqual(finish.frame.minX - waveform.frame.maxX, 8, accuracy: 1)

        app.buttons["tot.dictation.cancel"].tap()
        XCTAssertTrue(stop.waitForExistence(timeout: 2))
        assertSameSlot(stop.frame, stopFrame, "Cancel restores Stop without ending the response")
    }

    func testFinishingDictationRestoresToolbarInPlace() {
        continueAfterFailure = false
        let app = launch(voicePreview: true, voicePreviewText: "dictated")
        let editor = app.textViews["tot.composer"]
        editor.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        editor.typeText("Draft")
        dismissKeyboard(app)

        let model = app.buttons["tot.composer.model"]
        let dictate = app.buttons["tot.dictate"]
        let send = app.buttons["tot.send"]
        XCTAssertTrue(model.isHittable && dictate.isHittable && send.isHittable)
        let modelFrame = model.frame, dictateFrame = dictate.frame, sendFrame = send.frame
        dictate.tap()

        let finish = app.buttons["tot.dictation.finish"]
        XCTAssertTrue(finish.waitForExistence(timeout: 2))
        assertSameSlot(finish.frame, sendFrame, "Finish stays in the primary slot")
        finish.tap()

        XCTAssertTrue(send.waitForExistence(timeout: 2))
        XCTAssertEqual(editor.value as? String, "Draft dictated")
        assertSameSlot(model.frame, modelFrame, "The model selector returns in its original slot")
        assertSameSlot(dictate.frame, dictateFrame, "Dictate returns in its original slot")
        assertSameSlot(send.frame, sendFrame, "Send returns in its original slot")
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }

    /// Controls swapped into the same slot can report accessibility bounds that differ by a fraction
    /// of a point; the slot is the same when centers match and sizes agree within a pixel.
    private func assertSameSlot(_ actual: CGRect, _ slot: CGRect, _ message: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(actual.midX, slot.midX, accuracy: 0.5, message, file: file, line: line)
        XCTAssertEqual(actual.midY, slot.midY, accuracy: 0.5, message, file: file, line: line)
        XCTAssertEqual(actual.width, slot.width, accuracy: 1, message, file: file, line: line)
        XCTAssertEqual(actual.height, slot.height, accuracy: 1, message, file: file, line: line)
    }

    /// The fixture transcript probe's store row count and last row id, unaffected by what is rendered.
    private func storedRows(_ app: XCUIApplication) -> String {
        let value = app.scrollViews["tot.transcript"].value as? String ?? ""
        return value.components(separatedBy: " following=").first ?? value
    }

    /// The lowest history row fully visible above `element`, pinned by its own identifier.
    private func visibleRow(_ app: XCUIApplication, above element: XCUIElement, clearance: CGFloat = 8,
                            file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let limit = element.frame.minY - clearance
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.fixture-'"))
        guard let id = rows.allElementsBoundByIndex.last(where: { $0.frame.minY > 100 && $0.frame.maxY < limit })?.identifier else {
            XCTFail("No history row is fully visible above the composer", file: file, line: line)
            return rows.firstMatch
        }
        return app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", id)).firstMatch
    }

    func testEditorHoldsOffsetUntilTextOverflows() {
        continueAfterFailure = false
        let app = launch()
        let editor = app.textViews["tot.composer"]
        let state = app.descendants(matching: .any)["tot.composer.state"]
        let keyboard = app.keyboards.firstMatch
        let resting = "offset=0 overflows=false focused=true"
        let compactWidth = editor.frame.width
        editor.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.6)
        let restingFrame = editor.frame
        XCTAssertGreaterThan(restingFrame.width, compactWidth, "The focused editor uses the expanded layout")
        XCTAssertEqual(state.value as? String, resting)
        // A short drag over an empty editor must neither move the composer, scroll it, nor drop focus.
        let start = editor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -40)), withVelocity: .slow, thenHoldForDuration: 0.2)
        Thread.sleep(forTimeInterval: 0.4)
        XCTAssertTrue(keyboard.exists)
        XCTAssertEqual(editor.frame, restingFrame)
        XCTAssertEqual(state.value as? String, resting, "A drag over fitting text holds the resting offset")
        // typeText hides the software keyboard on a device, so heights are compared while typing and
        // positions only after the software keyboard is back.
        editor.typeText("One\n")
        let twoLines = editor.frame
        XCTAssertGreaterThan(twoLines.height, restingFrame.height, "Return makes room for the empty line")
        editor.typeText("Two")
        XCTAssertEqual(editor.frame.height, twoLines.height, "Filling the already-measured line does not resize the editor")
        editor.typeText(String(repeating: " wrapping", count: 12))
        XCTAssertGreaterThan(editor.frame.height, twoLines.height, "Soft wrapping makes room without an explicit Return")
        XCTAssertEqual(state.value as? String, resting, "Text that fits holds the resting offset")
        editor.typeText((3...14).map { "\nLine \($0)" }.joined())
        Thread.sleep(forTimeInterval: 0.3)
        let capped = editor.frame
        XCTAssertGreaterThan(capped.height, twoLines.height)
        let overflow = editorState(state)
        XCTAssertTrue(overflow.overflows, "Text past the cap switches to scrolling")
        XCTAssertGreaterThan(overflow.offset, 0, "Overflowing text follows the caret")
        XCTAssertTrue(overflow.focused)
        capture("editor-overflow")
        let typed = (editor.value as? String)?.count ?? 0
        editor.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: typed))
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(state.value as? String, resting, "Deleting to empty restores the resting offset and keeps focus")
        restoreSoftwareKeyboard(app, field: editor, settling: editor)
        XCTAssertEqual(editor.frame, restingFrame, "Deleting to empty returns to the resting editor")
        XCTAssertEqual(state.value as? String, resting)
        editor.typeText("Send\nthis")
        let send = app.buttons["tot.send"]
        restoreSoftwareKeyboard(app, field: editor, settling: send)
        send.tap()
        Thread.sleep(forTimeInterval: 0.8)
        XCTAssertEqual(editor.value as? String ?? "", "", "Send clears the draft")
        XCTAssertTrue(keyboard.exists && keyboard.frame.height > 150, "Send keeps the software keyboard")
        XCTAssertEqual(editor.frame, restingFrame, "Send keeps the focused composer expanded")
        XCTAssertEqual(state.value as? String, resting)
        capture("editor-after-send")
    }

    /// Parses the composer fixture probe: `offset=<points> overflows=<Bool> focused=<Bool>`.
    private func editorState(_ probe: XCUIElement) -> (offset: Int, overflows: Bool, focused: Bool) {
        var fields: [String: String] = [:]
        for pair in (probe.value as? String ?? "").split(separator: " ") {
            let parts = pair.split(separator: "=", maxSplits: 1)
            if parts.count == 2 { fields[String(parts[0])] = String(parts[1]) }
        }
        return (Int(fields["offset"] ?? "") ?? -1, fields["overflows"] == "true", fields["focused"] == "true")
    }

    func testAttachmentMenuKeepsComposerInPlace() {
        continueAfterFailure = false
        let app = launch()
        let editor = app.textViews["tot.composer"]
        let attach = app.buttons["tot.attach"]
        let keyboard = app.keyboards.firstMatch
        for open in [false, true] {
            if open {
                editor.tap()
                XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
                editor.typeText("Kept draft")
                // typeText hides the software keyboard on a device; the menu tap would bring it back.
                restoreSoftwareKeyboard(app, field: editor, settling: editor)
            }
            let editorFrame = editor.frame, attachFrame = attach.frame
            attach.tap()
            let library = app.buttons["Photo library"]
            XCTAssertTrue(library.waitForExistence(timeout: 3))
            Thread.sleep(forTimeInterval: 0.5)
            capture("attachment-menu-\(open ? "expanded" : "compact")")
            XCTAssertTrue(app.buttons["Choose file"].exists)
            XCTAssertFalse(app.buttons["Personas"].exists, "The plus menu is for attachments only")
            XCTAssertLessThanOrEqual(library.frame.maxY, attachFrame.minY + 1, "The menu must not cover the plus row")
            XCTAssertEqual(editor.frame, editorFrame, "The composer stays in place under the menu")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
            let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: library)
            XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 3), .completed)
            XCTAssertEqual(editor.frame, editorFrame)
            XCTAssertEqual(keyboard.exists, open, "The menu keeps keyboard focus")
            if open { XCTAssertEqual(editor.value as? String, "Kept draft") }
        }
    }

    func testDraftScrollKeepsKeyboardUntilTranscriptScroll() {
        continueAfterFailure = false
        let app = launch()
        let editor = app.textViews["tot.composer"]
        let state = app.descendants(matching: .any)["tot.composer.state"]
        let keyboard = app.keyboards.firstMatch
        let draft = (1...24).map { "Draft line \($0)" }.joined(separator: "\n")
        editor.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        editor.typeText(draft)
        restoreSoftwareKeyboard(app, field: editor, settling: editor)
        let offset = editorState(state).offset
        XCTAssertGreaterThan(offset, 0)
        editor.swipeDown(velocity: .slow)
        XCTAssertTrue(keyboard.exists, "Scrolling the draft must keep the keyboard open")
        XCTAssertTrue(editorState(state).focused)
        XCTAssertLessThan(editorState(state).offset, offset, "The editor scrolls to earlier draft lines")
        XCTAssertEqual(editor.value as? String, draft)
        dismissKeyboard(app, towardHistory: true)
        XCTAssertEqual(editor.value as? String, draft, "Scrolling the transcript preserves the draft")
    }

    func testSenderAttributionAndAlignment() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_SENDER_FIXTURE"] = "1"
        app.launch()
        let midX = app.frame.midX

        let mainUserBubble = app.descendants(matching: .any)["tot.bubble.main-user-1"].firstMatch
        XCTAssertTrue(mainUserBubble.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(mainUserBubble.frame.midX, midX, "Human message in Main must align on the right")

        let mainBotHeader = app.descendants(matching: .any)["tot.sender.main-bot-handoff"].firstMatch
        XCTAssertTrue(mainBotHeader.waitForExistence(timeout: 5))
        XCTAssertEqual(mainBotHeader.label, "Message from Field Notes · Project bot")
        XCTAssertLessThan(mainBotHeader.frame.minX, midX - 40, "Verified project bot handoff in Main must align on the left")
        XCTAssertLessThan(mainBotHeader.frame.midX, midX)
        let mainInset = app.descendants(matching: .any)["tot.agent-bubble.main-bot-handoff"].firstMatch
        XCTAssertTrue(mainInset.exists, "Main handoffs keep their inset")
        XCTAssertEqual(mainInset.frame.minX, mainBotHeader.frame.minX, accuracy: 2)

        let mainUnknownHeader = app.descendants(matching: .any)["tot.sender.main-unverified"].firstMatch
        XCTAssertTrue(mainUnknownHeader.waitForExistence(timeout: 5))
        XCTAssertEqual(mainUnknownHeader.label, "Message from Unknown agent")
        XCTAssertLessThan(mainUnknownHeader.frame.minX, midX - 40, "Unverified agent message in Main must align on the left")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "foreign-private-thread")).firstMatch.exists,
                       "Private foreign thread ID must never appear in UI")
        capture("sender-main-chat")

        app.buttons["tot.fixture.surface.project"].tap()
        let projectHumanBubble = app.descendants(matching: .any)["tot.channel.bubble.proj-human"].firstMatch
        XCTAssertTrue(projectHumanBubble.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(projectHumanBubble.frame.midX, midX, "Human message in project chat must align on the right")

        let projectReplyHeader = app.descendants(matching: .any)["tot.reply.sender.proj-reply"].firstMatch
        XCTAssertTrue(projectReplyHeader.waitForExistence(timeout: 5))
        XCTAssertLessThan(projectReplyHeader.frame.minX, midX - 40, "Project bot reply must align on the left")
        XCTAssertFalse(app.descendants(matching: .any)["tot.agent-bubble.proj-reply"].firstMatch.exists,
                       "A provider reply is not an incoming agent handoff")

        let projectExpected: [(String, String)] = [
            ("proj-unknown", "Message from Unknown agent"),
            ("proj-worker", "Message from Layout worker"),
            ("proj-persona", "Message from Scout · Persona"),
            ("proj-other-bot", "Message from Calendar · Project bot"),
            ("proj-main-handoff", "Message from Tot · Main"),
        ]
        capture("sender-project-chat-bottom")
        let projectScroll = app.scrollViews["tot.channel.transcript"]
        for (identifier, expectedLabel) in projectExpected {
            let header = app.descendants(matching: .any)["tot.sender.\(identifier)"].firstMatch
            for _ in 0..<6 where !header.exists || !header.isHittable || header.frame.minY < 90 {
                projectScroll.swipeDown(velocity: .slow)
            }
            XCTAssertTrue(header.waitForExistence(timeout: 5), "Missing project sender header \(identifier)")
            XCTAssertEqual(header.label, expectedLabel)
            XCTAssertLessThan(header.frame.minX, midX - 40, "\(identifier) must align on the left in user-writable project chat")
            XCTAssertLessThan(header.frame.midX, midX)
            let inset = app.descendants(matching: .any)["tot.agent-bubble.\(identifier)"].firstMatch
            XCTAssertTrue(inset.exists, "\(identifier) keeps its inset")
            XCTAssertEqual(inset.frame.minX, header.frame.minX, accuracy: 2)
        }
        capture("sender-project-chat-top")

        app.buttons["tot.fixture.surface.worker"].tap()
        let workerPromptHeader = app.descendants(matching: .any)["tot.sender.worker-bot-prompt"].firstMatch
        let workerPromptBubble = app.descendants(matching: .any)["tot.worker.agent-bubble.worker-bot-prompt"].firstMatch
        XCTAssertTrue(workerPromptHeader.waitForExistence(timeout: 10))
        XCTAssertTrue(workerPromptBubble.waitForExistence(timeout: 5))
        XCTAssertEqual(workerPromptHeader.label, "Message from Field Notes · Project bot")
        XCTAssertGreaterThan(workerPromptHeader.frame.maxX, midX + 40, "Verified agent header in worker thread must align on the right")
        XCTAssertGreaterThan(workerPromptBubble.frame.midX, midX, "Agent prompt bubble in worker thread must align on the right")

        let workerReplyHeader = app.descendants(matching: .any)["tot.reply.sender.worker-reply"].firstMatch
        XCTAssertTrue(workerReplyHeader.waitForExistence(timeout: 5))
        XCTAssertLessThan(workerReplyHeader.frame.minX, midX - 40, "Worker reply must align on the left")

        let workerUnknownHeader = app.descendants(matching: .any)["tot.sender.worker-unverified-steer"].firstMatch
        let workerUnknownBubble = app.descendants(matching: .any)["tot.worker.agent-bubble.worker-unverified-steer"].firstMatch
        XCTAssertTrue(workerUnknownHeader.waitForExistence(timeout: 5))
        XCTAssertTrue(workerUnknownBubble.waitForExistence(timeout: 5))
        XCTAssertEqual(workerUnknownHeader.label, "Message from Unknown agent")
        XCTAssertGreaterThan(workerUnknownHeader.frame.maxX, midX + 40, "Unverified agent header in worker thread must align on the right")
        XCTAssertGreaterThan(workerUnknownBubble.frame.midX, midX, "Unverified agent bubble in worker thread must align on the right")
        capture("sender-worker-thread")
    }

    private func dismissKeyboard(_ app: XCUIApplication, towardHistory: Bool = false) {
        let editor = app.textViews["tot.composer"]
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let start = origin.withOffset(CGVector(dx: app.frame.midX, dy: editor.frame.minY - 35))
        let end = origin.withOffset(CGVector(dx: app.frame.midX, dy: app.frame.maxY - 45))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0)
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.keyboards.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 5), .completed)
        if !towardHistory, app.buttons["tot.jump-to-latest"].exists {
            app.buttons["tot.jump-to-latest"].tap()
        }
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
