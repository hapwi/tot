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
        for url in ["https://www.google.com", "https://example.com"] {
            address.tap()
            if app.buttons["tot.browser-clear"].exists { app.buttons["tot.browser-clear"].tap() }
            address.typeText(url + "\n")
            let diagnostics = app.staticTexts["tot.browser-diagnostics"]
            let loaded = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", URL(string: url)!.host!), object: diagnostics)
            XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 40), .completed)
            var expandedSafeBottom: Double?
            for fullScreen in [false, true] {
                if fullScreen { scrollToCompactBar(app) }
                let mode = fullScreen ? "full-screen" : "normal"
                let resized = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", "nativeFullScreen=\(fullScreen)"), object: diagnostics)
                XCTAssertEqual(XCTWaiter.wait(for: [resized], timeout: 10), .completed)
                let page = app.webViews.firstMatch
                page.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.6))
                    .press(forDuration: 0.1, thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.6)))
                let previous = (diagnostics.value as? String ?? "").components(separatedBy: " nativeMeasurement=").last?.components(separatedBy: " ").first ?? ""
                app.buttons["tot.browser-refresh-diagnostics"].tap()
                let refreshed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                    let current = (diagnostics.value as? String ?? "").components(separatedBy: " nativeMeasurement=").last?.components(separatedBy: " ").first ?? ""
                    return current != previous
                }, object: diagnostics)
                XCTAssertEqual(XCTWaiter.wait(for: [refreshed], timeout: 5), .completed)
                let value = diagnostics.value as? String ?? ""
                let json = value.components(separatedBy: " nativeMeasurement=")[0]
                let metrics = try! JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
                XCTAssertTrue((metrics["userAgent"] as? String ?? "").contains("iPhone"))
                XCTAssertTrue((metrics["userAgent"] as? String ?? "").contains("Mobile/"))
                XCTAssertEqual(metrics["innerWidth"] as? Double, metrics["screenWidth"] as? Double)
                XCTAssertEqual(metrics["scale"] as? Double, 1)
                print("TOT_BROWSER_FRESH_METRICS \(value)")
                let safeTop = Double(value.components(separatedBy: " nativeSafeTop=").last?.components(separatedBy: " ").first ?? "") ?? 0
                let safeBottom = Double(value.components(separatedBy: " nativeSafeBottom=").last?.components(separatedBy: " ").first ?? "") ?? 0
                XCTAssertGreaterThan(safeTop, 0, "WebKit must respect the system status area.")
                XCTAssertGreaterThan(safeBottom, 44, "WebKit must be able to scroll clear of the floating controls.")
                if let expandedSafeBottom {
                    XCTAssertEqual(safeBottom, expandedSafeBottom, accuracy: 1, "Compacting must preserve the page inset.")
                } else {
                    expandedSafeBottom = safeBottom
                }
                let layoutTop = Double(value.components(separatedBy: " nativeLayoutTop=").last?.components(separatedBy: " ").first ?? "") ?? -1
                let layoutHeight = Double(value.components(separatedBy: " nativeLayoutHeight=").last ?? "") ?? -1
                XCTAssertGreaterThan(layoutTop, 0)
                XCTAssertLessThan(layoutHeight, metrics["screenHeight"] as? Double ?? -1)
                XCTAssertLessThanOrEqual(metrics["visualHeight"] as? Double ?? 0, layoutHeight + 1)
                XCTAssertEqual(metrics["scrollWidth"] as? Double, metrics["innerWidth"] as? Double)
                print("TOT_NATIVE_BROWSER_METRICS mode=\(mode) \(value)")
                let maximum = Double(value.components(separatedBy: " maxHorizontalOffset=").last?.components(separatedBy: " ").first ?? "") ?? -1
                XCTAssertEqual(maximum, 0, accuracy: 1, "Fitting pages must not rubber-band sideways")
                capture("mobile-viewport-" + URL(string: url)!.host! + "-" + mode)
            }
            app.buttons["Show address bar"].tap()
        }
        app.buttons["tot.browser-test-overflow"].tap()
        let page = app.webViews.firstMatch
        page.swipeLeft()
        let overflow = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let value = app.staticTexts["tot.browser-diagnostics"].value as? String ?? ""
            return (Double(value.components(separatedBy: " maxHorizontalOffset=").last?.components(separatedBy: " ").first ?? "") ?? 0) > 20
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [overflow], timeout: 5), .completed, "Wide content must remain horizontally scrollable")
        print("TOT_NATIVE_OVERFLOW_METRICS \(app.staticTexts["tot.browser-diagnostics"].value ?? "")")
    }

    func testFloatingControlsOverLightWebsite() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TOT_UI_BROWSER_FIXTURE"] = "1"
        app.launchEnvironment["TOT_UI_BROWSER_DIAGNOSTICS"] = "1"
        app.launchEnvironment["TOT_UI_APPEARANCE"] = "light"
        app.launch()
        let address = app.textFields["tot.browser-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Browser details"].exists)
        address.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertLessThanOrEqual(address.frame.maxY, app.keyboards.firstMatch.frame.minY)
        XCTAssertFalse(app.buttons["tot.browser-back"].exists)
        capture("bottom-browser-controls-above-keyboard")
        address.typeText("https://example.com\n")
        let page = app.webViews.firstMatch
        XCTAssertTrue(page.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Example Domain")).firstMatch.waitForExistence(timeout: 30))
        capture("normal-safe-area-before-assertion")
        print("TOT_BROWSER_FRAME normal=\(page.frame) app=\(app.frame)")

        XCTAssertGreaterThan(address.frame.minY, app.frame.midY)
        XCTAssertGreaterThan(page.frame.maxY, address.frame.midY, "The address bar must float over the page.")
        let close = app.buttons["tot.browser-close"]
        XCTAssertLessThan(close.frame.maxX, address.frame.minX)
        XCTAssertEqual(close.frame.midY, address.frame.midY, accuracy: 1)
        capture("light-website-floating-controls")
        let frame = page.frame
        scrollToCompactBar(app)
        XCTAssertFalse(address.exists)
        XCTAssertEqual(page.frame.minY, frame.minY, accuracy: 1, "Compacting must preserve the page's top edge.")
        XCTAssertEqual(page.frame.height, frame.height, accuracy: 1, "Compacting the toolbar must preserve the page viewport.")

        XCTAssertEqual(page.frame.width, frame.width)
        XCTAssertTrue(app.buttons["Show address bar"].isHittable)
        capture("light-website-compact-host-pill")
        app.buttons["Show address bar"].tap()
        XCTAssertEqual(page.frame, frame)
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

    private func scrollToCompactBar(_ app: XCUIApplication) {
        app.buttons["tot.browser-test-scroll-room"].tap()
        app.webViews.firstMatch.swipeUp()
        XCTAssertTrue(app.buttons["Show address bar"].waitForExistence(timeout: 5))
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
