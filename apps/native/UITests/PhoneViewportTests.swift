import XCTest

@MainActor
final class PhoneViewportTests: XCTestCase {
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
        let cards = app.scrollViews["tot.task-cards"]
        XCTAssertLessThanOrEqual(latest.frame.maxY, (cards.exists ? cards.frame.minY : composer.frame.minY) + 2)
        XCTAssertEqual(composer.value as? String, draft)
        capture("phone-keyboard-latest-visible")

        XCUIDevice.shared.press(.home)
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 1)
        capture("phone-app-switcher-private-preview")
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
        app.buttons["tot.browser"].tap()
        let address = app.textFields["tot.browser-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap(); address.typeText("https://httpbingo.org/user-agent\n")
        let agent = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Mozilla/5.0")).firstMatch
        XCTAssertTrue(agent.waitForExistence(timeout: 30))
        XCTAssertTrue(agent.label.contains("iPhone") && agent.label.contains("Mobile/"))
        print("TOT_PHONE_BROWSER_USER_AGENT \(agent.label)")
        capture("phone-native-mobile-user-agent")
        app.buttons["Hide browser controls"].tap()
        XCTAssertTrue(app.buttons["tot.browser-close"].isHittable)
        app.buttons["tot.browser-close"].tap()
        XCTAssertEqual(composer.value as? String, draft)
    }

    private func scrollToLatest(_ app: XCUIApplication) {
        let jump = app.buttons["Scroll to latest message"]
        if jump.exists { jump.tap() }
        else { app.collectionViews.firstMatch.swipeUp(velocity: .fast) }
        if jump.exists { jump.tap() }
        Thread.sleep(forTimeInterval: 1)
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
