import SwiftUI

#if os(iOS)
@_silgen_name("tot_rune_activity_palette")
private func runeActivityPalette(_ name: UnsafePointer<UInt8>, _ length: Int,
                                 _ dark: UInt8, _ colors: UnsafeMutablePointer<UInt32>)
#endif

struct ConversationTheme {
    private struct Palette: Decodable {
        let label: String
        let light, dark: [String: UInt32]
    }
    private static let themes: [String: Palette] = {
        guard let file = Bundle.main.url(forResource: "themes", withExtension: "json", subdirectory: "HostPanels"),
              let data = try? Data(contentsOf: file) else { return [:] }
        return (try? JSONDecoder().decode([String: Palette].self, from: data)) ?? [:]
    }()
    static let choices = themes.map { (id: $0.key, label: $0.value.label) }.sorted {
        if $0.id == "tot-bot" || $1.id == "tot-bot" { return $0.id == "tot-bot" && $1.id != "tot-bot" }
        return $0.label.localizedStandardCompare($1.label) == .orderedAscending
    }
    static func supportedPalette(_ id: String?) -> String {
        guard let id, themes[id] != nil else { return "tot-bot" }
        return id
    }
    private let roles: [String: UInt32]
    private let activity: [UInt32]
    private var drawsOnDrawer = false
    init(palette: String = "tot-bot", dark: Bool = false) {
        let bundled = Self.themes[palette] ?? Self.themes["tot-bot"]
        roles = (dark ? bundled?.dark : bundled?.light) ?? [:]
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

extension EnvironmentValues {
    @Entry var conversationTheme = ConversationTheme()
}

struct ConversationThemeModifier: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    @AppStorage(PhoneAppearance.light, store: PhoneAppearance.storage) private var light = "host"
    @AppStorage(PhoneAppearance.dark, store: PhoneAppearance.storage) private var dark = "host"
    var preferences: BackendState.Preferences? = nil
    func body(content: Content) -> some View {
        let appearance = PhoneAppearance.host(preferences)
        let local = scheme == .dark ? dark : light
        let palette = local == "host" ? (scheme == .dark ? appearance.dark : appearance.light) : local
        let theme = ConversationTheme(palette: palette, dark: scheme == .dark)
        content.foregroundStyle(theme.foreground)
            .environment(\.conversationTheme, theme)
    }
}
