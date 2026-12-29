import Foundation

struct MessageMatch: Identifiable, Sendable {
    let id: String
    let excerpt: String
}

nonisolated struct MessageQuery: Sendable {
    private let query: String
    private let hasQuotes: Bool

    init(_ value: String) {
        query = Self.straighten(value)
        hasQuotes = query.contains("'") || query.contains("\"")
    }

    private static func straighten(_ value: String) -> String {
        guard value.utf8.contains(0xe2) else { return value }
        var result = ""
        result.reserveCapacity(value.utf8.count)
        for scalar in value.unicodeScalars {
            switch scalar {
            case "‘", "’": result.append("'")
            case "“", "”": result.append("\"")
            default: result.unicodeScalars.append(scalar)
            }
        }
        return result
    }

    private func range(in text: String) -> Range<String.Index>? {
        guard !query.isEmpty else { return nil }
        guard hasQuotes else { return text.localizedStandardRange(of: query) }
        let searchable = Self.straighten(text)
        guard let match = searchable.localizedStandardRange(of: query) else { return nil }
        // Each replacement is one UTF-16 unit. Preserve the original excerpt
        // even when an earlier quote changed its UTF-8 byte offset.
        return Range(NSRange(match, in: searchable), in: text)
    }

    func contains(_ text: String) -> Bool { range(in: text) != nil }

    func match(_ id: String, text: String) -> MessageMatch? {
        guard let range = range(in: text) else { return nil }
        let start = text.index(range.lowerBound, offsetBy: -32, limitedBy: text.startIndex) ?? text.startIndex
        let snippet = text[start...].prefix(180).replacingOccurrences(of: "\n", with: " ")
        return MessageMatch(id: id, excerpt: (start == text.startIndex ? "" : "…") + snippet)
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
