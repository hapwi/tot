import XCTest
import UIKit

@MainActor
final class PrimaryFlowTests: XCTestCase {
    func testPrimaryFlow() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let category = ProcessInfo.processInfo.environment["TOT_TEST_TEXT_CATEGORY"] ?? "UICTContentSizeCategoryL"
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", category]
        app.launchEnvironment["TOT_UI_APPEARANCE"] = ProcessInfo.processInfo.environment["TOT_TEST_APPEARANCE"] ?? "light"
        app.launchEnvironment["TOT_UI_REDUCE_MOTION"] = "1"
        app.launch()
        let pairing = app.secureTextFields["tot.pairing-link"]
        if ProcessInfo.processInfo.environment["TOT_TEST_RESET_CONNECTION"] == "1", !pairing.waitForExistence(timeout: 3) {
            app.openTotSettings()
            app.buttons["Connection & access"].tap()
            let disconnect = app.buttons["Disconnect this iPhone"]
            for _ in 0..<6 where !disconnect.isHittable { app.swipeUp() }
            XCTAssertTrue(disconnect.isHittable)
            disconnect.tap()
            app.buttons["Disconnect"].tap()
        }
        if pairing.waitForExistence(timeout: 5) {
            capture("onboarding")
            guard let invitation = ProcessInfo.processInfo.environment["TOT_TEST_PAIRING_LINK"] else { return }
            UIPasteboard.general.setItems([["public.utf8-plain-text": Data(invitation.utf8)]], options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
            app.buttons["tot.paste"].tap()
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: app.buttons["tot.connect"])
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed)
            app.buttons["tot.connect"].tap()
        }
        UIPasteboard.general.string = ""
        let menu = app.totChannels
        XCTAssertTrue(menu.waitForExistence(timeout: 30), "The paired conversation must open")
        app.openTotChat()
        let composer = app.descendants(matching: .any)["tot.composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 30))
        XCTAssertTrue(app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", "tot.composer-activity")).firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'")).firstMatch.waitForExistence(timeout: 15), "Existing transcript content must be accessible")
        capture("conversation")
        try app.performAccessibilityAudit(for: [.sufficientElementDescription])
        let visualOnly = ProcessInfo.processInfo.environment["TOT_TEST_VISUAL_ONLY"] == "1"
        if !visualOnly {
        composer.tap()
        let existing = composer.value as? String ?? ""
        if existing.contains("Draft kept") { clear(composer, in: app) }
        composer.typeText("Draft kept on this iPhone")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        let typed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Draft kept on this iPhone"), object: composer)
        XCTAssertEqual(XCTWaiter.wait(for: [typed], timeout: 10), .completed)
        capture("keyboard-draft")
        XCUIDevice.shared.press(.home)
        app.terminate()
        app.launch()
        app.openTotChat(timeout: 15)
        XCTAssertTrue(composer.waitForExistence(timeout: 15))
        XCTAssertEqual(composer.value as? String, "Draft kept on this iPhone")
        composer.tap()
        clear(composer, in: app)
        if ProcessInfo.processInfo.environment["TOT_TEST_SEND_PROBE"] == "1" {
            let marker = "TOT_IOS_OK_" + UUID().uuidString.prefix(8)
            composer.typeText("iOS connectivity check. Reply with exactly \(marker). Do not use tools, create tasks, or change project state.")
            app.buttons["Send message"].tap()
            let reply = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: app.staticTexts[String(marker)])
            XCTAssertEqual(XCTWaiter.wait(for: [reply], timeout: 90), .completed, "The new genuine reply must be visible")
            capture("live-reply")
        }
        } else {
            composer.tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
            capture("keyboard-large-text")
        }
        app.openTotSettings()
        app.buttons["Connection & access"].tap()
        if !visualOnly { XCTAssertTrue(app.staticTexts["Connected backend"].waitForExistence(timeout: 5)) }
        if !visualOnly { XCTAssertTrue(app.staticTexts["Status, Connected"].waitForExistence(timeout: 15)) }
        capture("connection")
        app.navigationBars["Connection & access"].buttons["BackButton"].tap()
        app.navigationBars["Settings"].swipeDown(velocity: .fast)
        app.openTotLimits()
        XCTAssertTrue(app.navigationBars["Provider limits"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Recorded usage"].exists)
        capture("provider-limits")
        app.navigationBars["Provider limits"].buttons["Done"].tap()
        app.openTotInFlight()
        XCTAssertTrue(app.navigationBars["In flight"].waitForExistence(timeout: 5))
        capture("workers")
        app.terminate()
        app.launch()
        XCTAssertTrue(menu.waitForExistence(timeout: 15), "Keychain pairing must survive relaunch")
        XCTAssertTrue(app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", "tot.composer-activity")).firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'")).firstMatch.waitForExistence(timeout: 15))
        capture("reconnected")
    }

    private func clear(_ field: XCUIElement, in app: XCUIApplication) {
        field.press(forDuration: 1.2)
        let selectAll = app.menuItems["Select All"]
        if selectAll.waitForExistence(timeout: 3) {
            selectAll.tap()
        } else {
            let button = app.buttons["Select All"]
            XCTAssertTrue(button.waitForExistence(timeout: 3))
            button.tap()
        }
        field.typeText(XCUIKeyboardKey.delete.rawValue)
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
