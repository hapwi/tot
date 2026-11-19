import SwiftUI

struct ConversationTheme {
    private static let themes: [String: [String: [String: UInt32]]] = {
        guard let file = Bundle.main.url(forResource: "themes", withExtension: "json", subdirectory: "HostPanels"),
              let data = try? Data(contentsOf: file) else { return [:] }
        return (try? JSONDecoder().decode([String: [String: [String: UInt32]]].self, from: data)) ?? [:]
    }()
    private let roles: [String: UInt32]
    init(_ preferences: BackendState.Preferences? = nil, dark: Bool = false) {
        let choice = dark ? preferences?.darkPalette : preferences?.lightPalette
        roles = Self.themes[choice ?? preferences?.palette ?? "tot-bot"]?[dark ? "dark" : "light"] ?? [:]
    }
    private func color(_ role: String, _ fallback: Color) -> Color { roles[role].map(Color.init(hex:)) ?? fallback }
    var background: Color { color("canvas", TotPalette.background) }
    var foreground: Color { color("text", TotPalette.foreground) }
    var mutedForeground: Color { color("mutedForeground", TotPalette.mutedForeground) }
    var muted: Color { color("messageSurface", TotPalette.muted) }
    var card: Color { color("surface", TotPalette.card) }
    var border: Color { color("border", TotPalette.border) }
    var waiting: Color { TotPalette.waiting }
    var destructive: Color { color("error", TotPalette.destructive) }
    var settled: Color { TotPalette.settled }
}

extension EnvironmentValues {
    @Entry var conversationTheme = ConversationTheme()
}

struct ConversationThemeModifier: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    let preferences: BackendState.Preferences?
    func body(content: Content) -> some View {
        let theme = ConversationTheme(preferences, dark: scheme == .dark)
        content.foregroundStyle(theme.foreground).environment(\.conversationTheme, theme)
    }
}
