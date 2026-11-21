import SwiftUI

@main
struct TotApp: App {
    @UIApplicationDelegateAdaptor(NotificationsDelegate.self) private var notificationsDelegate
    @AppStorage(PhoneAppearance.mode) private var mode = "system"
    @State private var store = TotStore()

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
                } else if ProcessInfo.processInfo.environment["TOT_UI_VOICE_MODE_FIXTURE"] == "1" {
                    RootView().onAppear { store.installViewportFixture([], activity: false) }
                } else { RootView() }
                #else
                RootView()
                #endif
            }
            .font(.tot(.body))
            .modifier(ConversationThemeModifier())
            .modifier(ProjectLiveActivitySync())
            .environment(store)
            .background { WindowAppearanceBridge(scheme: preferredScheme).allowsHitTesting(false) }
            .tint(Color(uiColor: .label))
        }
    }
    private var preferredScheme: ColorScheme? {
        #if DEBUG
        if ProcessInfo.processInfo.environment["TOT_UI_APPEARANCE"] == "light" { return .light }
        if ProcessInfo.processInfo.environment["TOT_UI_APPEARANCE"] == "dark" { return .dark }
        #endif
        switch mode { case "light": return .light; case "dark": return .dark; default: return nil }
    }

}

/// A window trait change reaches the presenting chat and every already-open system sheet.
private struct WindowAppearanceBridge: UIViewRepresentable {
    let scheme: ColorScheme?
    final class Probe: UIView {
        var style: UIUserInterfaceStyle = .unspecified
        override func didMoveToWindow() { super.didMoveToWindow(); apply() }
        func apply() {
            guard let window, window.overrideUserInterfaceStyle != style else { return }
            window.overrideUserInterfaceStyle = style
        }
    }
    func makeUIView(context: Context) -> Probe { Probe() }
    func updateUIView(_ view: Probe, context: Context) {
        switch scheme {
        case .light: view.style = .light
        case .dark: view.style = .dark
        default: view.style = .unspecified
        }
        view.apply()
    }
}
