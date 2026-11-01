import SwiftUI
extension TotStore {
    /// `nil` follows the system appearance.
    var colorScheme: ColorScheme? {
        switch theme {
        case "dark": .dark
        case "light": .light
        default: nil
        }
    }

    var tintColor: Color {
        Color(red: accent.red, green: accent.green, blue: accent.blue)
    }
}

/// The web app's surface tokens (`web/src/index.css` `:root` and `.dark`), so the native chat
/// paints the same ground, bubbles and composer as the PWA from the first frame.
enum TotPalette {
    static let background = dynamic(light: 0xF7F9FC, dark: 0x18191C)
    static let foreground = dynamic(light: 0x1D2840, dark: 0xECEDEF)
    static let card = dynamic(light: 0xFFFFFF, dark: 0x202126)
    static let muted = dynamic(light: 0xEEF2F7, dark: 0x25272C)
    static let mutedForeground = dynamic(light: 0x66738A, dark: 0x9A9CA5)
    static let border = dynamic(light: 0xE2E7F0, dark: 0x2F3137)
    static let waiting = Color(hex: 0xB7791F)
    static let settled = Color(hex: 0x3F7D5C)
    static let destructive = dynamic(light: 0xDC2626, dark: 0xF87171)

    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color("Palette-" + String(light, radix: 16).uppercased())
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}
