import XCTest

@MainActor
final class NativeSettingsTests: XCTestCase {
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
        let resting = editor.frame.midY
        editor.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        XCTAssertLessThan(editor.frame.maxY, keyboard.frame.minY)
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = "Composer with docked keyboard"
        image.lifetime = .keepAlways
        add(image)
        let start = editor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95))
        start.press(forDuration: 0, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
        let anchored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            MainActor.assumeIsolated { abs(editor.frame.midY - resting) < 4 }
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [anchored], timeout: 5), .completed)
        let jump = app.buttons["tot.jump-to-latest"]
        if !jump.isHittable { transcript.swipeDown(velocity: .slow) }
        XCTAssertTrue(jump.isHittable)
        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 5))
        XCTAssertEqual(editor.value as? String ?? "", "")
    }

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
}
