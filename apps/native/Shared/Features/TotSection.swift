import Foundation

enum TotSection: String, Identifiable {
    case tasks, limits
    var id: String { rawValue }
}
