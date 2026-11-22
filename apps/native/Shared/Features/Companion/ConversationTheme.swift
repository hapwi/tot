import SwiftUI

struct ConversationTheme {
    private static let themes: [String: [String: [String: UInt32]]] = {
        guard let file = Bundle.main.url(forResource: "themes", withExtension: "json", subdirectory: "HostPanels"),
              let data = try? Data(contentsOf: file) else { return [:] }
        return (try? JSONDecoder().decode([String: [String: [String: UInt32]]].self, from: data)) ?? [:]
    }()
    private let roles: [String: UInt32]
    init(palette: String = "tot-bot", dark: Bool = false) {
        roles = Self.themes[palette]?[dark ? "dark" : "light"] ?? [:]
    }
    private func color(_ role: String, _ fallback: Color) -> Color { roles[role].map(Color.init(hex:)) ?? fallback }
    var visualColors: [String: String] {
        roles.filter { $0.key.hasPrefix("--") }.mapValues { String(format: "#%06X", $0) }
    }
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
    @AppStorage(PhoneAppearance.light) private var light = "tot-bot"
    @AppStorage(PhoneAppearance.dark) private var dark = "tot-bot"
    func body(content: Content) -> some View {
        let theme = ConversationTheme(palette: scheme == .dark ? dark : light, dark: scheme == .dark)
        content.foregroundStyle(theme.foreground).environment(\.conversationTheme, theme)
    }
}
