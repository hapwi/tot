import Foundation

enum TotError: LocalizedError {
    case message(String)
    case http(Int, String)

    var errorDescription: String? {
        switch self {
        case .message(let text), .http(_, let text): text
        }
    }

    var expiredAttachment: Bool {
        if case .http(_, let detail) = self { return detail == "This photo upload expired or was already sent. Attach it again." }
        return false
    }

    var requiresPairing: Bool {
        if case .http(401, _) = self { return true }
        return false
    }
}
