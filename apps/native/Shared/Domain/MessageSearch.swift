import Foundation

struct MessageMatch: Identifiable, Sendable {
    let id: String
    let excerpt: String

    nonisolated static func match(_ id: String, text: String, query: String) -> Self? {
        guard !query.isEmpty, let range = text.localizedStandardRange(of: query) else { return nil }
        let start = text.index(range.lowerBound, offsetBy: -32, limitedBy: text.startIndex) ?? text.startIndex
        let snippet = text[start...].prefix(180).replacingOccurrences(of: "\n", with: " ")
        return Self(id: id, excerpt: (start == text.startIndex ? "" : "…") + snippet)
    }
}

enum MessageSearchCursor: Hashable, Sendable {
    case main(String?, String?)
    case thread(Int)
}

/// A single tap reads at most eight pages. The user can continue from there.
/// The oldest existing hit is a boundary, so new replies cannot end a search early.
struct EarlierMessageSearch {
    private let oldest: String?
    private var requested: Set<MessageSearchCursor> = []

    init(matches: [MessageMatch]) { oldest = matches.last?.id }

    enum Step: Equatable { case read, found(String), end, limit, stalled }

    mutating func step(matches: [MessageMatch], cursor: MessageSearchCursor?) -> Step {
        if let oldest {
            if let index = matches.firstIndex(where: { $0.id == oldest }), index + 1 < matches.count {
                return .found(matches[index + 1].id)
            }
        } else if let nearest = matches.first {
            return .found(nearest.id)
        }
        guard let cursor else { return .end }
        guard requested.count < 8 else { return .limit }
        return requested.insert(cursor).inserted ? .read : .stalled
    }
}
