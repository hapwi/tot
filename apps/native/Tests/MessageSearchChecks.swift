import Foundation

@main struct MessageSearchChecks {
    static func main() {
        let entry = MessageMatch.match("m1", text: String(repeating: "🍎", count: 40) + "café\nhere", query: "CAFE")!
        precondition(entry.excerpt.hasPrefix("…") && entry.excerpt.hasSuffix("café here"))
        precondition(MessageMatch.match("m1", text: "private", query: "other") == nil)
        precondition(MessageMatch.match("m1", text: "private", query: "") == nil)
        let newer = MessageMatch(id: "new", excerpt: "hit")
        let older = MessageMatch(id: "old", excerpt: "hit")
        var scan = EarlierMessageSearch(matches: [entry])
        precondition(scan.step(matches: [entry], cursor: .main("3", "n")) == .read)
        precondition(scan.step(matches: [newer, entry], cursor: .main(nil, "n")) == .read)
        precondition(scan.step(matches: [newer, entry, older], cursor: nil) == .found("old"))
        var empty = EarlierMessageSearch(matches: [])
        precondition(empty.step(matches: [], cursor: .thread(9)) == .read)
        precondition(empty.step(matches: [], cursor: .thread(9)) == .stalled)
        precondition(empty.step(matches: [], cursor: nil) == .end)
        precondition(empty.step(matches: [entry, older], cursor: nil) == .found("m1"))
        var long = EarlierMessageSearch(matches: [])
        for i in (2...9).reversed() { precondition(long.step(matches: [], cursor: .thread(i)) == .read) }
        precondition(long.step(matches: [], cursor: .thread(1)) == .limit)
        print("Message search checks passed")
    }
}
