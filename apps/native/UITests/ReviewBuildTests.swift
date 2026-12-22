import XCTest
import UIKit

@MainActor
final class ReviewBuildTests: XCTestCase {
    func testOfflineLiveVoiceCaptionsAndCallSummaryState() {
        continueAfterFailure = false
        let app = XCUIApplication()
        for width in [320, 390] {
            app.launchEnvironment["TOT_UI_VOICE_CAPTIONS_FIXTURE"] = "1"
            app.launchEnvironment["TOT_UI_VOICE_WIDTH"] = "\(width)"
            app.launch()
            let you = app.descendants(matching: .any)["tot.voice.caption.you"].firstMatch
            let tot = app.descendants(matching: .any)["tot.voice.caption.tot"].firstMatch
            XCTAssertTrue(you.waitForExistence(timeout: 5))
            XCTAssertTrue(tot.exists)
            XCTAssertEqual(you.label, "You")
            XCTAssertEqual(tot.label, "Tot")
            XCTAssertTrue((you.value as? String ?? "").contains("Phoenix forecast"))
            XCTAssertTrue((tot.value as? String ?? "").contains("waiting for an update from Main"))
            XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "tot.voice.caption.you").count, 1)
            XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "tot.voice.caption.tot").count, 1)
            let captions = app.scrollViews["tot.voice.caption"]
            XCTAssertGreaterThanOrEqual(tot.frame.minY + 2, captions.frame.minY)
            XCTAssertLessThanOrEqual(you.frame.maxY - 2, captions.frame.maxY)
            XCTAssertGreaterThan(you.frame.minX - tot.frame.minX, 12, "The speakers have distinct text lanes at \(width) points")
            XCTAssertLessThan(tot.frame.midY, you.frame.midY, "The earlier speaker belongs above the reply at \(width) points")
            XCTAssertLessThan(you.frame.minY - tot.frame.maxY, 20)
            XCTAssertLessThanOrEqual(you.frame.width, CGFloat(width))
            XCTAssertLessThanOrEqual(tot.frame.width, CGFloat(width))
            capture("voice-two-speakers-\(width)")

            app.buttons["tot.voice.end"].tap()
            let working = app.staticTexts["tot.voice.overview.status"]
            XCTAssertTrue(working.waitForExistence(timeout: 2))
            XCTAssertTrue(working.label.contains("Preparing the call overview"))
            XCTAssertFalse(app.buttons["tot.voice.end"].exists)
            XCTAssertFalse(you.exists)
            XCTAssertFalse(tot.exists)
            capture("voice-summarizing-\(width)")
            if width == 320 {
                app.buttons["Fail fixture overview"].tap()
                XCTAssertTrue(working.label.contains("couldn’t generate an overview"))
                XCTAssertFalse(app.buttons["tot.voice.end"].exists)
            } else {
                app.buttons["Deliver fixture overview"].tap()
                let heading = app.descendants(matching: .any)["tot.voice.overview"].firstMatch
                XCTAssertTrue(heading.waitForExistence(timeout: 2))
                XCTAssertTrue(heading.label.contains("Voice call overview"))
                XCTAssertTrue(heading.label.contains("1m 7s"))
                XCTAssertFalse(heading.label.contains("Call ended"))
                let summary = app.textViews.containing(NSPredicate(format: "value == %@", "The build finished.")).firstMatch
                XCTAssertTrue(summary.waitForExistence(timeout: 2))
                let card = app.descendants(matching: .any)["tot.voice.overview.card"].firstMatch
                XCTAssertTrue(card.exists)
                XCTAssertTrue(card.frame.contains(summary.frame))
                XCTAssertEqual(heading.frame.midX, card.frame.midX, accuracy: 2)
                XCTAssertFalse(working.exists)
                capture("voice-overview-\(width)")
            }
            app.terminate()
        }
    }

    func testOfflineLongVoiceTranscriptScrollsWithoutMovingTheControls() {
        continueAfterFailure = false
        let app = XCUIApplication()
        for width in [320, 390] {
            app.launchEnvironment["TOT_UI_VOICE_CAPTIONS_FIXTURE"] = "1"
            app.launchEnvironment["TOT_UI_VOICE_LONG"] = "1"
            app.launchEnvironment["TOT_UI_VOICE_WIDTH"] = "\(width)"
            app.launch()
            let you = app.descendants(matching: .any)["tot.voice.caption.you"].firstMatch
            XCTAssertTrue(you.waitForExistence(timeout: 5))
            XCTAssertTrue(you.isHittable)
            let end = app.buttons["tot.voice.end"]
            let controls = end.frame
            let captions = app.scrollViews["tot.voice.caption"]
            XCTAssertLessThanOrEqual(captions.frame.maxY, controls.minY)
            capture("voice-long-latest-\(width)")
            let earlier = app.descendants(matching: .any).matching(identifier: "tot.voice.caption.tot")
                .matching(NSPredicate(format: "value BEGINSWITH %@", "Early call note.")).firstMatch
            captions.swipeDown()
            XCTAssertTrue(earlier.isHittable)
            XCTAssertEqual(end.frame, controls)
            capture("voice-long-earlier-\(width)")
            app.terminate()
        }
    }

    func testMinimizedCallEndsBackInChat() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        if app.secureTextFields["tot.pairing-link"].exists {
            throw XCTSkip("This check needs the iPhone already paired with its Tot host.")
        }
        let start = app.buttons["tot.voice.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 25))
        start.tap()
        let minimize = app.buttons["tot.voice.minimize"]
        XCTAssertTrue(minimize.waitForExistence(timeout: 10))
        let identity = app.descendants(matching: .any)["tot.voice.identity"].firstMatch
        let status = app.descendants(matching: .any)["tot.voice.status"].firstMatch
        let firstIdentity = identity.frame
        let firstStatus = status.frame
        let mute = app.buttons["tot.voice.mute"]
        XCTAssertTrue(mute.waitForExistence(timeout: 22))
        let connected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: mute)
        XCTAssertEqual(XCTWaiter.wait(for: [connected], timeout: 22), .completed)
        XCTAssertEqual(identity.frame.midY, firstIdentity.midY, accuracy: 2, "Connection must not move the orb")
        XCTAssertEqual(status.frame.midY, firstStatus.midY, accuracy: 2, "Connection must not move the waveform")
        mute.tap()
        capture("connected-call")
        minimize.tap()
        let compact = app.buttons["tot.voice.expand"]
        XCTAssertTrue(compact.waitForExistence(timeout: 8))
        let pill = app.descendants(matching: .any)["tot.voice.compact"].firstMatch
        let end = app.buttons["tot.voice.end"]
        XCTAssertTrue(pill.isHittable || !pill.frame.isEmpty)
        XCTAssertGreaterThan(compact.frame.width, pill.frame.width / 2, "The call opens from more than just the orb")
        XCTAssertEqual(compact.frame.midY, end.frame.midY, accuracy: 2)
        capture("minimized-call")
        compact.coordinate(withNormalizedOffset: CGVector(dx: 0.70, dy: 0.50)).tap()
        XCTAssertTrue(minimize.waitForExistence(timeout: 4))
        minimize.tap()
        XCTAssertTrue(end.waitForExistence(timeout: 4))
        end.tap()
        XCTAssertTrue(compact.waitForNonExistence(timeout: 4))
        XCTAssertTrue(app.textViews["tot.composer"].waitForExistence(timeout: 4))
        capture("dismissed-minimized-call")
    }

    func testSettingsAndUtilityDrawersOpenAndDismiss() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        if app.secureTextFields["tot.pairing-link"].exists {
            throw XCTSkip("This check needs the iPhone already paired with its Tot host.")
        }
        let channels = app.buttons["tot.channels"]
        XCTAssertTrue(channels.waitForExistence(timeout: 25))
        for (route, title) in [("settings", "Settings"), ("personas", "Personas"),
                               ("terminals", "Terminals"), ("usage", "Provider limits")] {
            channels.tap()
            let entry = app.buttons["tot.channels." + route]
            XCTAssertTrue(entry.waitForExistence(timeout: 6))
            entry.tap()
            let drawer = app.navigationBars[title]
            XCTAssertTrue(drawer.waitForExistence(timeout: 8))
            capture("drawer-" + route)
            if route == "settings" {
                let appearance = app.buttons.containing(.staticText, identifier: "Appearance").firstMatch
                XCTAssertTrue(appearance.waitForExistence(timeout: 6))
                appearance.tap()
                let detail = app.navigationBars["Appearance"]
                XCTAssertTrue(detail.waitForExistence(timeout: 6))
                capture("drawer-settings-appearance")
                detail.buttons["Settings"].tap()
                XCTAssertTrue(drawer.waitForExistence(timeout: 6))
            }
            drawer.buttons["Done"].tap()
            XCTAssertTrue(drawer.waitForNonExistence(timeout: 6))
            XCTAssertTrue(channels.isHittable)
        }
    }

    func testChannelsClosesWithButtonOutsideTapAndSwipe() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        if app.secureTextFields["tot.pairing-link"].exists {
            throw XCTSkip("This check needs the iPhone already paired with its Tot host.")
        }
        let channels = app.buttons["tot.channels"]
        XCTAssertTrue(channels.waitForExistence(timeout: 25))
        let close = app.buttons["tot.channels.close"]
        let outside = app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.45))
        let swipeStart = app.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.28))
        let swipeEnd = app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.28))
        let dismissals = [{ close.tap() }, { outside.tap() },
                          { swipeStart.press(forDuration: 0.05, thenDragTo: swipeEnd) }]
        for (index, dismiss) in dismissals.enumerated() {
            channels.tap()
            XCTAssertTrue(close.waitForExistence(timeout: 6))
            XCTAssertFalse(channels.isHittable)
            if index == 0 {
                let projects = app.descendants(matching: .any)["tot.channels.projects"].firstMatch
                XCTAssertTrue(projects.waitForExistence(timeout: 6))
                app.buttons["tot.channels.toggle-projects"].tap()
                let project = projects.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'tot.channels.project.'")).firstMatch
                if project.isHittable {
                    XCTAssertTrue(app.staticTexts["tot.channels.project-count"].isHittable,
                                  "The project count is part of the same sidebar as its rows")
                }
                capture("channels-projects-at-top")
                projects.swipeUp()
                XCTAssertTrue(close.isHittable, "Scrolling projects does not move the Channels header")
                capture("channels-projects-scrolled")
            }
            dismiss()
            XCTAssertTrue(close.waitForNonExistence(timeout: 6))
            XCTAssertTrue(channels.waitForExistence(timeout: 6))
            XCTAssertTrue(channels.isHittable)
        }
    }

    func testActivityDrawersOpenAndCloseWithNativeMotion() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        if app.secureTextFields["tot.pairing-link"].exists {
            throw XCTSkip("This check needs the iPhone already paired with its Tot host.")
        }
        let channels = app.buttons["tot.channels"]
        XCTAssertTrue(channels.waitForExistence(timeout: 25))
        let flight = app.navigationBars["In flight"]
        let activity = app.buttons["tot.composer-activity"]
        for cycle in 1...2 {
            channels.tap()
            XCTAssertFalse(app.buttons["tot.channels.in-flight"].exists)
            app.buttons["tot.channels.close"].tap()
            guard app.buttons["tot.channels.close"].waitForNonExistence(timeout: 6) else {
                XCTFail("Channels did not close")
                return
            }
            if !activity.isHittable { break }
            activity.tap()
            XCTAssertTrue(flight.waitForExistence(timeout: 8))
            XCTAssertFalse(activity.isHittable)
            XCTAssertFalse(flight.buttons["Refresh"].exists)
            if app.staticTexts["No work in flight"].isHittable {
                XCTAssertGreaterThan(flight.frame.minY, app.frame.height * 0.3,
                                     "An empty In flight drawer should start at its medium detent")
            }
            capture("in-flight-open-\(cycle)")
            if cycle == 1 { flight.buttons["Done"].tap() }
            else {
                let from = flight.coordinate(withNormalizedOffset: CGVector(dx: 0.51, dy: 0.04))
                let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.51, dy: 0.96))
                from.press(forDuration: 0.05, thenDragTo: to)
            }
            XCTAssertTrue(flight.waitForNonExistence(timeout: 6))
            XCTAssertTrue(channels.isHittable)
            capture("in-flight-closed-\(cycle)")
        }

        channels.tap()
        app.buttons["tot.channels.toggle-projects"].tap()
        let project = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'tot.channels.project.'"))
            .firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 12))
        project.tap()
        let team = app.buttons["tot.channel.team"]
        XCTAssertTrue(team.waitForExistence(timeout: 8))
        let transcript = app.scrollViews["tot.channel.transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 8))
        let visibleContent = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let text = transcript.staticTexts.allElementsBoundByIndex.filter {
                $0.label != "Load earlier activity" && $0.label != "No messages in this thread yet."
            }
            return text.last.map { $0.isHittable } == true
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [visibleContent], timeout: 12), .completed,
                       "The opened project chat must paint the latest text without a scroll gesture")
        XCTAssertTrue(app.textViews["tot.channel.composer"].isEnabled)
        XCTAssertTrue(app.descendants(matching: .any)["tot.channel.title"].firstMatch.exists)
        capture("project-transcript-open")
        let teamDrawer = app.navigationBars["Project team"]
        for cycle in 1...2 {
            team.tap()
            XCTAssertTrue(teamDrawer.waitForExistence(timeout: 6))
            capture("project-team-open-\(cycle)")
            teamDrawer.buttons["Done"].tap()
            XCTAssertTrue(teamDrawer.waitForNonExistence(timeout: 6))
            XCTAssertTrue(team.isHittable)
            capture("project-team-closed-\(cycle)")
        }
    }

    func testWorkingStatusPlacement() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", ProcessInfo.processInfo.environment["TOT_TEST_TEXT_CATEGORY"] ?? "UICTContentSizeCategoryL"]
        app.launchEnvironment["TOT_UI_APPEARANCE"] = ProcessInfo.processInfo.environment["TOT_TEST_APPEARANCE"] ?? "light"
        app.launchEnvironment["TOT_UI_REDUCE_MOTION"] = "1"
        app.launch()
        let pairing = app.secureTextFields["tot.pairing-link"]
        if pairing.waitForExistence(timeout: 10) {
            let link = try XCTUnwrap(ProcessInfo.processInfo.environment["TOT_TEST_PAIRING_LINK"])
            UIPasteboard.general.setItems([["public.utf8-plain-text": Data(link.utf8)]], options: [.localOnly: true])
            app.buttons["tot.paste"].tap()
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: app.buttons["tot.connect"])
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 8), .completed)
            app.buttons["tot.connect"].tap()
        }
        app.openTotChat()
        XCTAssertTrue(app.descendants(matching: .any)["tot.composer"].firstMatch.waitForExistence(timeout: 40))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'")).firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(app.staticTexts["Working…"].exists)
        XCTAssertFalse(app.staticTexts["Thinking"].exists)
        XCTAssertFalse(app.staticTexts["worker t3 thread send"].exists)
        XCTAssertFalse(app.staticTexts["t3 worker send"].exists)
        capture("working-status-only-in-task-cards")
        let composer = app.descendants(matching: .any)["tot.composer"].firstMatch
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        capture("accessible-focused-composer")
        dismissKeyboard(in: app, composer: composer)
        capture("accessible-idle-composer")
    }

    func testDeliveryLatency() throws {
        guard ProcessInfo.processInfo.environment["TOT_TEST_SEND_PROBE"] == "1" else { throw XCTSkip("Explicit live connectivity probe only") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_TEST_SEND_PROBE"] = "1"
        app.launch()
        if app.secureTextFields["tot.pairing-link"].waitForExistence(timeout: 10) {
            let link = try XCTUnwrap(ProcessInfo.processInfo.environment["TOT_TEST_PAIRING_LINK"])
            UIPasteboard.general.setItems([["public.utf8-plain-text": Data(link.utf8)]], options: [.localOnly: true])
            app.buttons["tot.paste"].tap(); app.buttons["tot.connect"].tap()
        }
        app.openTotChat()
        let composer = app.textViews["tot.composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        composer.tap()
        let existing = composer.value as? String ?? ""
        if !existing.isEmpty {
            XCTAssertTrue((existing.contains("Review draft") || existing == "Draft kept on this iPhone") || existing.contains("performance probe"), "Preserve unknown drafts")
            clear(composer, in: app)
        }
        let marker = "TOT_IOS_CONNECTIVITY_" + UUID().uuidString.prefix(8)
        let text = "\(marker): harmless iPhone send check. Reply only Connected \(marker). Do not use tools or change files, tasks or permissions."
        composer.typeText(text)
        let send = app.buttons["tot.send"]
        let start = Date()
        send.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch.waitForExistence(timeout: 5), "Publish the exact user message immediately")
        let observed = Int(Date().timeIntervalSince(start) * 1000)
        for _ in 0..<8 {
            XCTAssertTrue(app.keyboards.firstMatch.exists, "Send must retain focus without keyboard flicker")
            Thread.sleep(forTimeInterval: 0.1)
        }
        composer.typeText("Review draft after connectivity check")
        let receipt = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS 'ack='"), object: send)
        XCTAssertEqual(XCTWaiter.wait(for: [receipt], timeout: 50), .completed)
        print("TOT_SEND_MEASUREMENTS uiObserved=\(observed)ms \(send.value as? String ?? "") marker=\(marker)")
        XCTAssertEqual(composer.value as? String, "Review draft after connectivity check")
        capture("live-send-acknowledged-keyboard-retained")
        let reply = app.staticTexts["Connected \(marker)"]
        if reply.waitForExistence(timeout: 60) {
            print("TOT_SEND_MEASUREMENTS matchingReplyObserved=\(Int(Date().timeIntervalSince(start) * 1000))ms marker=\(marker)")
        } else { print("TOT_SEND_MEASUREMENTS matchingReplyNotObservedWithin60s marker=\(marker)") }
        dismissKeyboard(in: app, composer: composer)
        app.terminate(); app.launch()
        app.openTotChat()
        XCTAssertTrue(composer.waitForExistence(timeout: 30))
        XCTAssertEqual(composer.value as? String, "Review draft after connectivity check")
        XCTAssertFalse(app.staticTexts["worker t3 thread send"].exists)
        XCTAssertFalse(app.staticTexts["t3 worker send"].exists)
    }

    func testBrowserSearch() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let pairing = app.secureTextFields["tot.pairing-link"]
        if pairing.waitForExistence(timeout: 10) {
            let link = try XCTUnwrap(ProcessInfo.processInfo.environment["TOT_TEST_PAIRING_LINK"])
            UIPasteboard.general.setItems([["public.utf8-plain-text": Data(link.utf8)]], options: [.localOnly: true])
            app.buttons["tot.paste"].tap()
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: app.buttons["tot.connect"])
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 8), .completed)
            app.buttons["tot.connect"].tap()
        }
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 40))
        app.openTotSettings()
        for _ in 0..<6 where !app.buttons["tot.browser"].isHittable { app.swipeUp() }
        app.buttons["tot.browser"].tap()
        let address = app.textFields["tot.browser-address"]
        address.tap(); address.typeText("native SwiftUI\n")
        let query = app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "value == %@", "native SwiftUI")).firstMatch
        XCTAssertTrue(query.waitForExistence(timeout: 40), "Brave must render the submitted search, not merely update the address")
        capture("brave-rendered-search-results")
        app.buttons["Hide address bar"].tap()
        XCTAssertFalse(address.exists)
        XCTAssertTrue(app.buttons["tot.browser-close"].isHittable)
        capture("browser-expanded-page-exit-strip")
        app.buttons["Show address bar"].tap()
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap(); app.buttons["tot.browser-clear"].tap()
        address.typeText("google.com\n")
        let back = app.buttons["tot.browser-back"]
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: back)], timeout: 30), .completed)
        capture("browser-google-top-glass-controls")
        back.tap()
        let brave = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS 'search.brave.com'"), object: address)
        XCTAssertEqual(XCTWaiter.wait(for: [brave], timeout: 20), .completed)
        let forward = app.buttons["tot.browser-forward"]
        XCTAssertTrue(forward.isEnabled); forward.tap()
        let google = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS 'google.com'"), object: address)
        XCTAssertEqual(XCTWaiter.wait(for: [google], timeout: 20), .completed)
        let reload = app.buttons["tot.browser-reload"]
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == 'Reload'"), object: reload)], timeout: 30), .completed)
        reload.tap()
        app.buttons["tot.browser-close"].tap()
        app.navigationBars["Settings"].swipeDown(velocity: .fast)
    }

    func testKeyboardLayout() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", ProcessInfo.processInfo.environment["TOT_TEST_TEXT_CATEGORY"] ?? "UICTContentSizeCategoryL"]
        app.launchEnvironment["TOT_UI_GEOMETRY"] = "1"
        app.launch()
        let pairing = app.secureTextFields["tot.pairing-link"]
        if pairing.waitForExistence(timeout: 10) {
            let link = try XCTUnwrap(ProcessInfo.processInfo.environment["TOT_TEST_PAIRING_LINK"])
            UIPasteboard.general.setItems([["public.utf8-plain-text": Data(link.utf8)]], options: [.localOnly: true])
            app.buttons["tot.paste"].tap(); app.buttons["tot.connect"].tap()
        }
        app.openTotChat()
        let composer = app.descendants(matching: .any)["tot.composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        capture("layout-before-keyboard")
        composer.tap(); composer.typeText("\nReview draft diagnostic edit"); capture("layout-with-keyboard")
        print("TOT_KEYBOARD_DRAG_READY")
        Thread.sleep(forTimeInterval: 1)
        dismissKeyboard(in: app, composer: composer)
        Thread.sleep(forTimeInterval: 1)
        capture("layout-after-keyboard")
        let messages = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'")).allElementsBoundByIndex
        XCTAssertTrue(messages.contains { $0.isHittable })
    }

    func testAttachmentImport() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_APPEARANCE"] = ProcessInfo.processInfo.environment["TOT_TEST_APPEARANCE"] ?? "light"
        app.launch()
        let pairing = app.secureTextFields["tot.pairing-link"]
        if pairing.waitForExistence(timeout: 10) {
            let link = try XCTUnwrap(ProcessInfo.processInfo.environment["TOT_TEST_PAIRING_LINK"])
            UIPasteboard.general.setItems([["public.utf8-plain-text": Data(link.utf8)]], options: [.localOnly: true])
            app.buttons["tot.paste"].tap()
            app.buttons["tot.connect"].tap()
        }
        app.openTotChat()
        let composer = app.descendants(matching: .any)["tot.composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        let original = composer.value as? String
        let image = UIGraphicsImageRenderer(size: CGSize(width: 48, height: 48)).image { context in
            UIColor.systemGray.setFill(); context.fill(CGRect(x: 0, y: 0, width: 48, height: 48))
        }
        UIPasteboard.general.setItems([["public.png": try XCTUnwrap(image.pngData())]], options: [.localOnly: true])
        composer.tap()
        composer.press(forDuration: 1)
        let paste = app.buttons["Paste"].firstMatch
        XCTAssertTrue(paste.waitForExistence(timeout: 5)); XCTAssertTrue(paste.isEnabled)
        paste.tap()
        let remove = app.buttons["Remove Pasted image.jpg"]
        XCTAssertTrue(remove.waitForExistence(timeout: 30), "A real PNG clipboard transfer must upload through the paired host")
        capture("real-image-attachment")
        let preview = app.buttons["Preview Pasted image.jpg"]
        XCTAssertTrue(preview.exists)
        preview.coordinate(withNormalizedOffset: CGVector(dx: 0.74, dy: 0.66)).tap()
        let done = app.navigationBars["Pasted image.jpg"].buttons["Done"]
        XCTAssertTrue(done.waitForExistence(timeout: 10), "Tapping the photo outside its X opens the preview")
        capture("draft-photo-preview")
        done.tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 5), "Closing the preview keeps the photo in the draft")
        XCTAssertTrue(remove.isHittable)
        remove.tap()
        let removed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: remove)
        XCTAssertEqual(XCTWaiter.wait(for: [removed], timeout: 15), .completed)
        XCTAssertEqual(composer.value as? String, original)
        app.buttons["tot.attach"].tap(); app.buttons["Choose file"].tap()
        XCTAssertTrue(app.buttons["Cancel"].waitForExistence(timeout: 10))
        capture("native-file-picker")
        app.buttons["Cancel"].tap()
    }

    func testReviewBuild() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let visualOnly = ProcessInfo.processInfo.environment["TOT_TEST_VISUAL_ONLY"] == "1"
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", ProcessInfo.processInfo.environment["TOT_TEST_TEXT_CATEGORY"] ?? "UICTContentSizeCategoryL"]
        app.launchEnvironment["TOT_UI_APPEARANCE"] = ProcessInfo.processInfo.environment["TOT_TEST_APPEARANCE"] ?? "light"
        app.launch()
        let pairing = app.secureTextFields["tot.pairing-link"]
        if pairing.waitForExistence(timeout: 10) {
            let link = try XCTUnwrap(ProcessInfo.processInfo.environment["TOT_TEST_PAIRING_LINK"])
            UIPasteboard.general.setItems([["public.utf8-plain-text": Data(link.utf8)]], options: [.localOnly: true])
            app.buttons["tot.paste"].tap()
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: app.buttons["tot.connect"])
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 8), .completed)
            app.buttons["tot.connect"].tap()
        }
        app.openTotChat()
        let composer = app.descendants(matching: .any)["tot.composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 40))
        capture("initial-chat-layout")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'")).firstMatch.waitForExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["Working…"].exists, "Internal worker status must not become a standalone chat row")
        capture("live-conversation-cards")

        if !visualOnly {
            composer.tap()
            let existing = composer.value as? String ?? ""
            if !existing.isEmpty && !existing.hasPrefix("Ask ") {
                XCTAssertTrue(existing.contains("performance probe") || (existing.contains("Review draft") || existing == "Draft kept on this iPhone"), "Only clear this dedicated simulator's own known probe text")
                clear(composer, in: app)
            }
            XCTAssertTrue((composer.value as? String ?? "").isEmpty)
            dismissKeyboard(in: app, composer: composer)
            let idleHeight = composer.frame.height
            capture("compact-idle-left-placeholder")
            composer.tap()
            XCTAssertTrue(composer.frame.height >= idleHeight)
            let text = "Review draft " + String(repeating: "longword", count: 24) + "\n" + Array(repeating: "A long pasted composer line that remains editable and wraps within the iPhone screen.", count: 12).joined(separator: "\n")
            composer.typeText(text)
            XCTAssertEqual(composer.value as? String, text)
            XCTAssertTrue(app.keyboards.firstMatch.exists)
            capture("long-composer-overflow")
            dismissKeyboard(in: app, composer: composer)
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            Thread.sleep(forTimeInterval: 0.5)
            let visibleMessages = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'")).allElementsBoundByIndex
            XCTAssertTrue(visibleMessages.contains { $0.isHittable }, "Keyboard dismissal must retain a visible transcript, without blank overscroll")
            capture("keyboard-dismissed")

            app.buttons["tot.attach"].tap()
            XCTAssertTrue(app.buttons["Photo library"].firstMatch.waitForExistence(timeout: 5))
            capture("attachment-popover")
            app.tapCoordinate(x: 0.5, y: 0.2)

            XCUIDevice.shared.press(.home)
            app.terminate(); app.launch()
            app.openTotChat()
            XCTAssertTrue(composer.waitForExistence(timeout: 30))
            XCTAssertEqual(composer.value as? String, text, "The long draft must survive background and process relaunch")
            if ProcessInfo.processInfo.environment["TOT_TEST_SEND_PROBE"] == "1" {
                composer.tap()
                clear(composer, in: app)
                let marker = "TOT_IOS_FOCUS_" + UUID().uuidString.prefix(8)
                composer.typeText("iOS keyboard and native Markdown check. Reply with exactly three short Markdown paragraphs: **\(marker)**, a bullet item, and a fenced Swift code block containing let ok = true. Do not use tools, create tasks, or change project state.")
                app.buttons["Send message"].tap()
                for _ in 0..<10 {
                    XCTAssertTrue(app.keyboards.firstMatch.exists, "Sending must not dismiss the keyboard")
                    Thread.sleep(forTimeInterval: 0.1)
                }
                composer.typeText("Review draft after send")
                let reply = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.reply.'"))
                    .containing(NSPredicate(format: "label CONTAINS %@", String(marker))).firstMatch
                XCTAssertTrue(reply.waitForExistence(timeout: 90), "A genuine assistant reply must render through the native SDK")
                XCTAssertEqual(composer.value as? String, "Review draft after send")
                capture("send-focus-native-markdown")
                dismissKeyboard(in: app, composer: composer)
            }
        }

        let activity = app.buttons["tot.composer-activity"]
        if activity.exists {
            activity.tap(); capture("project-activity-threads")
            let pause = app.buttons["Pause work"].firstMatch
            if pause.exists && pause.isEnabled {
                pause.tap()
                XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 3))
                if app.buttons["Cancel"].waitForExistence(timeout: 2) { app.buttons["Cancel"].tap() }
                else { app.tapCoordinate(x: 0.5, y: 0.3) }
            }
            app.buttons["Done"].tap()
        }
        // Start the settings check after restoring the saved draft, independently of a
        // just-dismissed worker confirmation sheet's UIKit transition.
        app.terminate(); app.launch()
        XCTAssertTrue(app.totChannels.waitForExistence(timeout: 30))
        app.openTotSettings()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 8))
        capture("settings-sections")
        for (label, title) in [("Appearance", "Appearance"), ("Replies & instructions", "Conversation")] {
            reveal(app.buttons[label], in: app)
            app.buttons[label].tap()
            XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 5))
            if title == "Appearance" { reveal(app.switches["Animate the orb"], in: app); XCTAssertTrue(app.switches["Animate the orb"].exists) }
            if title == "Conversation" { XCTAssertTrue(app.switches["Detailed replies"].exists); XCTAssertTrue(app.switches["Progress updates"].exists) }
            capture("settings-" + title.lowercased())
            app.navigationBars[title].buttons["BackButton"].tap()
        }
        reveal(app.buttons["Connection & access"], in: app)
        app.buttons["Connection & access"].tap()
        XCTAssertTrue(app.navigationBars["Connection"].waitForExistence(timeout: 5))
        reveal(app.staticTexts["Status, Connected"], in: app)
        XCTAssertTrue(app.staticTexts["Status, Connected"].waitForExistence(timeout: 10))
        capture("connection-access")
        app.navigationBars["Connection"].buttons["BackButton"].tap()
        app.navigationBars["Settings"].swipeDown(velocity: .fast)

        app.openTotSettings()
        for _ in 0..<6 where !app.buttons["tot.browser"].isHittable { app.swipeUp() }
        app.buttons["tot.browser"].tap()
        let address = app.textFields["tot.browser-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap(); address.typeText("https://dashboard.builtbypete.dev\n")
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20))
        let signIn = app.webViews.firstMatch.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'Sign in'")).firstMatch
        XCTAssertTrue(signIn.waitForExistence(timeout: 30), "The real website sign-in must load")
        capture("browser-real-dashboard")
        app.buttons["Browser details"].tap()
        capture("browser-reachability-guidance")
        app.buttons["Done"].tap()
        address.tap(); app.buttons["tot.browser-clear"].tap()
        address.typeText("native SwiftUI\n")
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue((address.value as? String ?? "").contains("search.brave.com"))
        capture("browser-brave-search")
        address.tap(); app.buttons["tot.browser-clear"].tap()
        address.typeText("google.com\n")
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue((address.value as? String ?? "").contains("google.com"))
        capture("browser-public-google")
        if let tailURL = ProcessInfo.processInfo.environment["TOT_TEST_TAILSCALE_URL"] {
            address.tap(); app.buttons["tot.browser-clear"].tap()
            address.typeText(tailURL + "\n")
            Thread.sleep(forTimeInterval: 3)
            XCTAssertFalse(app.staticTexts["tot.browser-error"].exists)
            capture("browser-reachable-tailscale")
        }
        app.buttons["tot.browser-close"].tap()
        app.navigationBars["Settings"].swipeDown(velocity: .fast)
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        if !visualOnly { XCTAssertTrue((composer.value as? String ?? "").hasPrefix("Review draft")) }

        app.openTotInFlight()
        XCTAssertTrue(app.navigationBars["In flight"].waitForExistence(timeout: 5))
        capture("workers-area")
        app.navigationBars["In flight"].buttons["Done"].tap()
        try app.performAccessibilityAudit(for: [.sufficientElementDescription]) { issue in
            // The diagnostic response contains an intentional machine-readable sentinel.
            issue.element?.label.hasPrefix("TOT_IOS_FOCUS_") == true
        }
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp() }
        XCTAssertTrue(element.isHittable)
    }

    private func clear(_ field: XCUIElement, in app: XCUIApplication) {
        field.press(forDuration: 1.2)
        let selectAll = app.menuItems["Select All"]
        if selectAll.waitForExistence(timeout: 3) { selectAll.tap() }
        else {
            field.doubleTap()
            if selectAll.waitForExistence(timeout: 2) { selectAll.tap() }
            else {
                let button = app.buttons["Select All"]
                XCTAssertTrue(button.waitForExistence(timeout: 3), "Native text selection must expose Select All")
                button.tap()
            }
        }
        field.typeText(XCUIKeyboardKey.delete.rawValue)
    }

    private func dismissKeyboard(in app: XCUIApplication, composer: XCUIElement) {
        let originalDraft = composer.value as? String
        app.scrollViews["tot.transcript"].swipeUp(velocity: .slow)
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.keyboards.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 5), .completed)
        XCTAssertEqual(composer.value as? String, originalDraft, "Scrolling the transcript preserves the draft")
    }

    private func capture(_ name: String) {
        Thread.sleep(forTimeInterval: 0.4)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}

private extension XCUIApplication {
    func tapCoordinate(x: CGFloat, y: CGFloat) { coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).tap() }
}
