import XCTest

@MainActor
final class BrowserOverlayTests: XCTestCase {
    func testSafariMobileReference() throws {
        guard ProcessInfo.processInfo.environment["TOT_TEST_SAFARI_REFERENCE"] == "1" else {
            throw XCTSkip("Explicit read-only public-site Safari comparison only")
        }
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.activate()
        let address = safari.textFields["TabBarItemTitle"]
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        guard (address.value as? String ?? "").contains("httpbingo.org") else { throw XCTSkip("Prepare the public user-agent reference tab first") }
        let result = safari.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Mozilla/5.0")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 20))
        XCTAssertTrue(result.label.contains("iPhone") && result.label.contains("Mobile/"))
        print("TOT_SAFARI_BROWSER_METRICS serverUA=\(result.label) webViewFrame=\(safari.webViews.firstMatch.frame)")
        print("TOT_SAFARI_MOBILE_MODE \(safari.otherElements.matching(NSPredicate(format: "identifier CONTAINS 'IsLoadedUsingDesktopUserAgent=false'")).count)")
        capture("safari-public-reference")
    }

    func testSafariViewportReference() throws {
        guard ProcessInfo.processInfo.environment["TOT_TEST_SAFARI_REFERENCE"] == "1" else {
            throw XCTSkip("Explicit public-site viewport comparison only")
        }
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.activate()
        guard (safari.textFields["TabBarItemTitle"].value as? String ?? "").contains("browserleaks.com") else { throw XCTSkip("Prepare the public viewport reference tab first") }
        let more = safari.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'more'")).firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        let width = safari.webViews.staticTexts["window.innerWidth"]
        XCTAssertTrue(width.waitForExistence(timeout: 25))
        let lines = safari.webViews.firstMatch.debugDescription.components(separatedBy: "\n")
        for key in ["window.devicePixelRatio", "window.innerWidth", "window.innerHeight", "div.clientWidth", "userAgent"] {
            if let index = lines.firstIndex(where: { $0.contains("label: '\(key)'") }) {
                print("TOT_SAFARI_VIEWPORT_ROW " + lines[index..<min(lines.count, index + 5)].joined(separator: "\n"))
            }
        }
        capture("safari-viewport-reference")
    }

    func testNativeMobileViewportMetrics() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_BROWSER_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_BROWSER_DIAGNOSTICS"] = "1"
        app.launch()
        let address = app.textFields["tot.browser-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        for url in ["https://search.brave.com/search?q=google", "https://www.google.com"] {
            address.tap()
            if app.buttons["tot.browser-clear"].exists { app.buttons["tot.browser-clear"].tap() }
            address.typeText(url + "\n")
            let diagnostics = app.staticTexts["tot.browser-diagnostics"]
            let loaded = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", URL(string: url)!.host!), object: diagnostics)
            XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 40), .completed)
            let value = diagnostics.value as? String ?? ""
            let json = value.components(separatedBy: " nativeContentMode=")[0]
            let metrics = try! JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
            XCTAssertTrue((metrics["userAgent"] as? String ?? "").contains("iPhone"))
            XCTAssertTrue((metrics["userAgent"] as? String ?? "").contains("Mobile/"))
            XCTAssertEqual(metrics["innerWidth"] as? Double, metrics["screenWidth"] as? Double)
            XCTAssertEqual(metrics["scale"] as? Double, 1)
            XCTAssertEqual(metrics["scrollWidth"] as? Double, metrics["innerWidth"] as? Double)
            print("TOT_NATIVE_BROWSER_METRICS \(value)")
            capture("mobile-viewport-" + URL(string: url)!.host!)
        }
    }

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
