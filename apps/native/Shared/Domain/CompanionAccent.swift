import Foundation

/// Mirrors `companionPalette` in Tot's `src/shared/companion.ts`. Every colour recolours the same
/// blue artwork with a hue rotation, saturation and brightness, exactly as the web app does with
/// a CSS filter.
struct CompanionAccent: Identifiable, Sendable {
    let id: String
    let label: String
    let hex: UInt32
    let hue: Double
    let saturation: Double
    let brightness: Double

    static let all: [CompanionAccent] = [
        CompanionAccent(id: "blue", label: "Cobalt", hex: 0x315FDC, hue: 0, saturation: 1, brightness: 1),
        CompanionAccent(id: "sky", label: "Sky", hex: 0x1F7AD9, hue: -18, saturation: 0.85, brightness: 1.15),
        CompanionAccent(id: "teal", label: "Teal", hex: 0x127F80, hue: -52, saturation: 0.78, brightness: 1.04),
        CompanionAccent(id: "green", label: "Green", hex: 0x27836E, hue: 270, saturation: 0.6, brightness: 1),
        CompanionAccent(id: "violet", label: "Violet", hex: 0x8057C9, hue: 33, saturation: 0.78, brightness: 1),
        CompanionAccent(id: "plum", label: "Plum", hex: 0xA145A6, hue: 68, saturation: 0.7, brightness: 1),
        CompanionAccent(id: "rose", label: "Rose", hex: 0xC24E7B, hue: 100, saturation: 0.68, brightness: 1),
        CompanionAccent(id: "coral", label: "Coral", hex: 0xC94636, hue: 132, saturation: 0.78, brightness: 1.08),
        CompanionAccent(id: "orange", label: "Orange", hex: 0xC4501A, hue: 152, saturation: 0.86, brightness: 1.12),
        CompanionAccent(id: "amber", label: "Amber", hex: 0xA76B0A, hue: 172, saturation: 0.92, brightness: 1.22),
        CompanionAccent(id: "silver", label: "Silver", hex: 0x6B7280, hue: 0, saturation: 0.05, brightness: 1.4),
        CompanionAccent(id: "graphite", label: "Graphite", hex: 0x4B5260, hue: 0, saturation: 0.08, brightness: 0.82)
    ]

    static func named(_ saved: String?) -> CompanionAccent {
        all.first { $0.id == saved } ?? all[0]
    }

    var red: Double { Double((hex >> 16) & 0xFF) / 255 }
    var green: Double { Double((hex >> 8) & 0xFF) / 255 }
    var blue: Double { Double(hex & 0xFF) / 255 }
}
