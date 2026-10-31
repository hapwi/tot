import Foundation

enum TotError: LocalizedError {
    case message(String)
    case http(Int, String)

    var errorDescription: String? {
        switch self {
        case .message(let text), .http(_, let text): text
        }
    }

    var requiresPairing: Bool {
        if case .http(401, _) = self { return true }
        return false
    }
}
