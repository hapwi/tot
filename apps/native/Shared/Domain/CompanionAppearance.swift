import Foundation

/// Mirrors `appearances` in Tot's `src/shared/companion.ts`. The backend validates saved ids and
/// maps unknown or retired ones to Pebble, so the client does the same.
enum CompanionAppearance: String, CaseIterable, Identifiable, Sendable {
    case pebble, bloom, drop

    var id: String { rawValue }

    init(saved: String?) {
        self = saved.flatMap { Self(rawValue: $0) } ?? .pebble
    }
}
