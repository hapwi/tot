import Foundation

enum TotSection: String, Identifiable {
    case tasks, limits, settings
    var id: String { rawValue }
}
