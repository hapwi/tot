import SwiftUI

@main
struct TotApp: App {
    @State private var store = TotStore()

    var body: some Scene {
        WindowGroup {
            RootView()

                .environment(store)
                .preferredColorScheme(preferredScheme)
                .tint(store.tintColor)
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
