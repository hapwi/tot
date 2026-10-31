import XCTest

@MainActor
final class ReconnectionTests: XCTestCase {
    func testSavedHostReconnectAndRecovery() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_RECONNECT_FIXTURE"] = "1"
        app.launch()
        XCTAssertTrue(app.staticTexts["Reconnecting to Tot"].waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.buttons["Retry connection"].exists)
        XCTAssertFalse(app.secureTextFields["tot.pairing-link"].exists)
        app.buttons["Retry connection"].tap()
        XCTAssertTrue(app.staticTexts["Reconnecting to Tot"].exists)
        app.buttons["Choose another host"].tap()
        XCTAssertTrue(app.secureTextFields["tot.pairing-link"].waitForExistence(timeout: 5))
        app.buttons["Back to saved host"].tap()
        XCTAssertTrue(app.staticTexts["Reconnecting to Tot"].waitForExistence(timeout: 5))
        let before = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        before.name = "saved-host-reconnecting"; before.lifetime = .keepAlways; add(before)
        app.buttons["Restore fixture host"].tap()
        XCTAssertTrue(app.textViews["tot.composer"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Reconnecting to Tot"].exists)
        XCTAssertFalse(app.secureTextFields["tot.pairing-link"].exists)
    }
}
