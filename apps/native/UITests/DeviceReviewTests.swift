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
        dismissKeyboard(in: app, composer: composer)
        XCTAssertTrue((composer.value as? String) == original, "Composer inspection must preserve the phone's draft")
        capture("phone-idle-composer")
        app.swipeDown(velocity: .fast); app.swipeUp(velocity: .fast)
        capture("phone-thread-scroll")

        app.buttons["tot.settings"].tap()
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
        app.buttons["tot.settings"].tap()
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
        app.buttons["Enter full screen"].tap()
        capture("phone-fullscreen-web-preview")
        app.buttons["Leave full screen"].tap()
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

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp() }
        XCTAssertTrue(element.isHittable)
    }

    private func dismissKeyboard(in app: XCUIApplication, composer: XCUIElement) {
        let start = composer.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        let end = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.midX, dy: app.frame.maxY - 40))
        start.press(forDuration: 0, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.5)
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.keyboards.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 5), .completed)
    }

    private func capture(_ name: String) {
        Thread.sleep(forTimeInterval: 0.5)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
