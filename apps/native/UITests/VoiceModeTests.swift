import XCTest

@MainActor
final class VoiceModeTests: XCTestCase {
    func testLiveVoiceKeepsTheDraftAndComposerAvailable() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VOICE_MODE_FIXTURE"] = "1"
        app.launch()

        let orb = app.buttons["tot.voice.open"]
        XCTAssertTrue(orb.waitForExistence(timeout: 10))
        let composer = app.textViews["tot.composer"]
        XCTAssertTrue(composer.exists)
        composer.tap()
        composer.typeText("Keep this draft")
        orb.tap()

        let status = app.staticTexts.matching(identifier: "tot.voice.status").firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        XCTAssertTrue(composer.exists)
        XCTAssertEqual(composer.value as? String, "Keep this draft")
        composer.tap()
        composer.typeText(" during the call")

        let microphone = app.buttons["tot.voice.microphone"]
        XCTAssertEqual(microphone.label, "Mute microphone")
        microphone.tap()
        XCTAssertEqual(microphone.label, "Unmute microphone")

        app.buttons["tot.voice.end"].tap()
        XCTAssertTrue(orb.waitForExistence(timeout: 5))
        XCTAssertEqual(composer.value as? String, "Keep this draft during the call")
    }
}
