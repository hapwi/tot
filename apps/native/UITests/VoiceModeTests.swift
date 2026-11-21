import XCTest

@MainActor
final class VoiceModeTests: XCTestCase {
    func testVoiceModeGrowsFromOrbAndReturnsToDraft() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_VOICE_MODE_FIXTURE"] = "1"
        app.launchArguments += ["-Tot.voice.greetingName", "Pete"]
        app.launch()

        let orb = app.buttons["tot.voice.open"]
        XCTAssertTrue(orb.waitForExistence(timeout: 10))
        let composer = app.textViews["tot.composer"]
        XCTAssertTrue(composer.exists)
        composer.tap()
        composer.typeText("Keep this draft")
        orb.tap()

        let caption = app.staticTexts["tot.voice.caption"]
        XCTAssertTrue(caption.waitForExistence(timeout: 5))
        XCTAssertEqual(caption.label, "Hey Pete, what can I help with today?")
        let microphone = app.buttons["tot.voice.microphone"]
        XCTAssertEqual(microphone.label, "Mute microphone")
        microphone.tap()
        XCTAssertEqual(microphone.label, "Unmute microphone")

        app.buttons["tot.voice.minimize"].tap()
        let resume = app.buttons["tot.voice.resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        XCTAssertEqual(composer.value as? String, "Keep this draft")

        resume.tap()
        XCTAssertTrue(microphone.waitForExistence(timeout: 5))
        XCTAssertEqual(microphone.label, "Unmute microphone")
        app.buttons["tot.voice.end"].tap()
        XCTAssertTrue(orb.waitForExistence(timeout: 5))
        XCTAssertFalse(resume.exists)
        XCTAssertEqual(composer.value as? String, "Keep this draft")
    }
}
