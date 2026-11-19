import XCTest

@MainActor
final class NativeSettingsTests: XCTestCase {
    func testNativeSettingsSections() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let settings = app.buttons["tot.settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 30))
        settings.tap()
        for title in ["Themes & custom styles", "Projects", "Personas", "Routines", "Hapstack",
                      "Providers", "Apps & connections", "Host & devices", "Host updates"] {
            let search = app.searchFields.firstMatch
            XCTAssertTrue(search.waitForExistence(timeout: 5))
            search.tap()
            if search.buttons.firstMatch.exists { search.buttons.firstMatch.tap() }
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
}
