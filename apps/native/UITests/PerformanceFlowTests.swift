import XCTest
import UIKit

@MainActor
final class PerformanceFlowTests: XCTestCase {
    func testLiveHistoryEditingAndScrolling() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"]
        app.launch()
        let pairing = app.secureTextFields["tot.pairing-link"]
        if pairing.waitForExistence(timeout: 8) {
            let link = try XCTUnwrap(ProcessInfo.processInfo.environment["TOT_TEST_PAIRING_LINK"])
            UIPasteboard.general.setItems([["public.utf8-plain-text": Data(link.utf8)]], options: [.localOnly: true])
            app.buttons["tot.paste"].tap()
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: app.buttons["tot.connect"])
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 8), .completed)
            app.buttons["tot.connect"].tap()
        }
        let composer = app.descendants(matching: .any)["tot.composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 30))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'tot.message.'")).firstMatch.waitForExistence(timeout: 30))
        print("TOT_PROFILE_READY")
        Thread.sleep(forTimeInterval: 12)
        composer.tap()
        for _ in 0..<10 { composer.typeText(" Native editing performance probe.") }
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = "long-composer-baseline"; image.lifetime = .keepAlways; add(image)
        for _ in 0..<4 { app.swipeDown(velocity: .fast); app.swipeUp(velocity: .fast) }
        print("TOT_PROFILE_INTERACTIONS_COMPLETE")
    }
}
