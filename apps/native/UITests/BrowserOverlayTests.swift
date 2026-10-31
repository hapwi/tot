import XCTest

@MainActor
final class BrowserOverlayTests: XCTestCase {
    func testFloatingControlsOverLightWebsite() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_BROWSER_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_APPEARANCE"] = "light"
        app.launch()
        let address = app.textFields["tot.browser-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Browser details"].exists)
        address.tap(); address.typeText("https://example.com\n")
        let page = app.webViews.firstMatch
        XCTAssertTrue(page.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Example Domain")).firstMatch.waitForExistence(timeout: 30))
        XCTAssertEqual(page.frame.minY, app.frame.minY, accuracy: 1)
        XCTAssertEqual(page.frame.maxY, app.frame.maxY, accuracy: 1)
        XCTAssertGreaterThan(address.frame.minY, page.frame.minY)
        capture("light-website-floating-controls")
        let frame = page.frame
        app.buttons["Hide browser controls"].tap()
        XCTAssertFalse(address.exists)
        XCTAssertEqual(page.frame, frame, "Hiding controls must not resize the website")
        XCTAssertTrue(app.buttons["Show browser controls"].isHittable)
        XCTAssertTrue(app.buttons["tot.browser-close"].isHittable)
        capture("light-website-full-screen-floating-exit")
        app.buttons["Show browser controls"].tap()
        address.tap(); app.buttons["tot.browser-clear"].tap()
        address.typeText("native SwiftUI\n")
        let query = page.descendants(matching: .any).matching(NSPredicate(format: "value == %@", "native SwiftUI")).firstMatch
        XCTAssertTrue(query.waitForExistence(timeout: 40))
        app.buttons["tot.browser-back"].tap()
        XCTAssertTrue(page.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Example Domain")).firstMatch.waitForExistence(timeout: 20))
        app.buttons["tot.browser-forward"].tap()
        XCTAssertTrue(query.waitForExistence(timeout: 20))
        let reload = app.buttons["tot.browser-reload"]
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == 'Reload'"), object: reload)], timeout: 30), .completed)
        reload.tap()
        app.buttons["tot.browser-close"].tap()
        XCTAssertTrue(app.staticTexts["Browser closed"].waitForExistence(timeout: 5))
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
