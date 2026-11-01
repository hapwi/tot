import Foundation

/// Mirrors `appearances` in Tot's `src/shared/companion.ts`. The backend validates saved ids and
/// maps unknown or retired ones to Pebble, so the client does the same.
enum CompanionAppearance: String, CaseIterable, Identifiable, Sendable {
    case pebble, bloom, drop

    var id: String { rawValue }

    init(saved: String?) {
        self = saved.flatMap { Self(rawValue: $0) } ?? .pebble
    }

    var label: String {
        switch self {
        case .pebble: "Pebble"
        case .bloom: "Loop"
        case .drop: "Drop"
        }
    }

    var asset: String {
        switch self {
        case .pebble: "CompanionPebble"
        case .bloom: "CompanionLoop"
        case .drop: "CompanionDrop"
        }
    }

    /// Face placement as percentages of the square body artwork, from `companionArt` in the web app.
    struct Face: Sendable {
        let x: Double
        let eye: Double
        let mouth: Double
        let gap: Double
        let eyeWidth: Double
        let eyeHeight: Double
        let mouthWidth: Double
    }

    var face: Face {
        switch self {
        case .pebble: Face(x: 56.6, eye: 45.9, mouth: 55, gap: 19.5, eyeWidth: 4.9, eyeHeight: 8.8, mouthWidth: 8)
        case .bloom: Face(x: 51, eye: 67.5, mouth: 76.5, gap: 17, eyeWidth: 4.4, eyeHeight: 7.4, mouthWidth: 7)
        case .drop: Face(x: 50.2, eye: 60, mouth: 68.5, gap: 15.5, eyeWidth: 4.2, eyeHeight: 7.6, mouthWidth: 7)
        }
    }
}
