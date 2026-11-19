import SwiftUI

@main
struct TotApp: App {
    @UIApplicationDelegateAdaptor(NotificationsDelegate.self) private var notificationsDelegate
    @State private var store = TotStore()

    init() { TotTypography.configureNavigation() }

    var body: some Scene {
        WindowGroup {
            Group {
                #if DEBUG
                if ProcessInfo.processInfo.environment["TOT_UI_BROWSER_FIXTURE"] == "1" {
                    BrowserFixtureView()
                } else if ProcessInfo.processInfo.environment["TOT_UI_RECONNECT_FIXTURE"] == "1" {
                    ReconnectionFixtureView()
                } else if ProcessInfo.processInfo.environment["TOT_UI_VIEWPORT_FIXTURE"] == "1" {
                    ViewportFixtureView()
                } else { RootView() }
                #else
                RootView()
                #endif
            }

                .font(.tot(.body))
                .tracking(-0.15)
                .modifier(ConversationThemeModifier(preferences: store.state?.preferences))
                .environment(store)
                .preferredColorScheme(preferredScheme)
                .tint(store.tintColor)
                .background { SnapshotPrivacyShield() }
        }
    }
    private var preferredScheme: ColorScheme? {
        #if DEBUG
        if ProcessInfo.processInfo.environment["TOT_UI_APPEARANCE"] == "light" { return .light }
        if ProcessInfo.processInfo.environment["TOT_UI_APPEARANCE"] == "dark" { return .dark }
        #endif
        return store.colorScheme
    }

}
