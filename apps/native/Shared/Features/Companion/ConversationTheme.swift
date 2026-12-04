import SwiftUI

#if os(iOS)
@_silgen_name("tot_rune_activity_palette")
private func runeActivityPalette(_ name: UnsafePointer<UInt8>, _ length: Int,
                                 _ dark: UInt8, _ colors: UnsafeMutablePointer<UInt32>)
#endif

struct ConversationTheme {
    private static let themes: [String: [String: [String: UInt32]]] = {
        guard let file = Bundle.main.url(forResource: "themes", withExtension: "json", subdirectory: "HostPanels"),
              let data = try? Data(contentsOf: file) else { return [:] }
        return (try? JSONDecoder().decode([String: [String: [String: UInt32]]].self, from: data)) ?? [:]
    }()
    private let roles: [String: UInt32]
    private let activity: [UInt32]
    private var drawsOnDrawer = false
    init(palette: String = "tot-bot", dark: Bool = false) {
        roles = Self.themes[palette]?[dark ? "dark" : "light"] ?? [:]
        #if os(iOS)
        var colors = [UInt32](repeating: 0, count: 4)
        Array(palette.utf8).withUnsafeBufferPointer { name in
            guard let start = name.baseAddress, name.count <= 128 else { return }
            colors.withUnsafeMutableBufferPointer { output in
                if let output = output.baseAddress { runeActivityPalette(start, name.count, dark ? 1 : 0, output) }
            }
        }
        activity = colors[0] != 0 ? colors : []
        #else
        activity = []
        #endif
    }
    private func color(_ role: String, _ fallback: Color) -> Color { roles[role].map(Color.init(hex:)) ?? fallback }
    var visualColors: [String: String] {
        roles.filter { $0.key.hasPrefix("--") }.mapValues { String(format: "#%06X", $0) }
    }
    private var canvas: Color { color("canvas", TotPalette.background) }
    var background: Color { drawsOnDrawer ? activityPanel : canvas }
    var foreground: Color { color("text", TotPalette.foreground) }
    var mutedForeground: Color { color("mutedForeground", TotPalette.mutedForeground) }
    var muted: Color { color("messageSurface", TotPalette.muted) }
    var transcriptBubble: Color { drawsOnDrawer ? activityHeader : muted }
    var card: Color { color("surface", TotPalette.card) }
    var activityPanel: Color { activity.isEmpty ? canvas : Color(hex: activity[0]) }
    var activityWell: Color { activity.isEmpty ? card : Color(hex: activity[1]) }
    var activityHeader: Color { activity.isEmpty ? muted : Color(hex: activity[2]) }
    var activityBorder: Color { activity.isEmpty ? border : Color(hex: activity[3]) }
    var border: Color { color("border", TotPalette.border) }
    var waiting: Color { TotPalette.waiting }
    var destructive: Color { color("error", TotPalette.destructive) }
    var settled: Color { TotPalette.settled }

    func forDrawer() -> Self {
        var palette = self
        palette.drawsOnDrawer = true
        return palette
    }
}

private struct PhoneThemeSelection {
    let mode, light, dark: String
}

extension EnvironmentValues {
    @Entry var conversationTheme = ConversationTheme()
}

struct ConversationThemeModifier: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    @AppStorage(PhoneAppearance.mode) private var mode = "host"
    @AppStorage(PhoneAppearance.light) private var light = "host"
    @AppStorage(PhoneAppearance.dark) private var dark = "host"
    var preferences: BackendState.Preferences? = nil
    func body(content: Content) -> some View {
        let selection = PhoneThemeSelection(
            mode: mode == "host" ? preferences?.theme ?? "system" : mode,
            light: light == "host" ? preferences?.lightPalette ?? preferences?.palette ?? "tot-bot" : light,
            dark: dark == "host" ? preferences?.darkPalette ?? preferences?.palette ?? "tot-bot" : dark
        )
        let theme = ConversationTheme(palette: scheme == .dark ? selection.dark : selection.light, dark: scheme == .dark)
        content.foregroundStyle(theme.foreground)
            .environment(\.conversationTheme, theme)
    }
}
