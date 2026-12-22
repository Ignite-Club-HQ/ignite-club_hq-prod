import XCTest

final class TrackingPromptTests: XCTestCase {
    func testGoogleDemoLoadsAfterAppleTrackingAuthorization() {
        continueAfterFailure = false
        let app = XCUIApplication()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        app.launch()

        let allowInApp = app.alerts.buttons["Allow"].firstMatch
        let allowInSpringboard = springboard.alerts.buttons["Allow"].firstMatch
        let deadline = Date().addingTimeInterval(145)
        while Date() < deadline && !allowInApp.exists && !allowInSpringboard.exists {
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        }
        let allow = allowInApp.exists ? allowInApp : allowInSpringboard
        XCTAssertTrue(allow.exists, "The eligible demo account should trigger Apple's ATT prompt")
        allow.tap()

        let passed = app.staticTexts["ATT and Google demo checks passed"]
        XCTAssertTrue(passed.waitForExistence(timeout: 125), app.debugDescription)
    }
}
