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
        Color(hex: accent.hex)
    }
}

/// The web app's surface tokens (`web/src/index.css` `:root` and `.dark`), so the native chat
/// paints the same ground, bubbles and composer as the PWA from the first frame.
enum TotPalette {
    static let background = dynamic(light: 0xFAFAFA, dark: 0x1C1C1C)
    static let foreground = dynamic(light: 0x262626, dark: 0xE5E5E5)
    static let card = dynamic(light: 0xFFFFFF, dark: 0x262626)
    static let muted = dynamic(light: 0xF5F5F5, dark: 0x262626)
    static let mutedForeground = dynamic(light: 0x737373, dark: 0xA1A1A1)
    static let border = dynamic(light: 0xE5E5E5, dark: 0x404040)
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
