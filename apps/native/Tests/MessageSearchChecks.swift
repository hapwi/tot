import Foundation

@main struct MessageSearchChecks {
    static func main() {
        let entry = MessageQuery("CAFE").match("m1", text: String(repeating: "🍎", count: 40) + "café\nhere")!
        precondition(entry.excerpt.hasPrefix("…") && entry.excerpt.hasSuffix("café here"))
        precondition(MessageQuery("other").match("m1", text: "private") == nil)
        precondition(MessageQuery("").match("m1", text: "private") == nil)
        let quoted = "‘hi’" + String(repeating: "👩🏽‍💻", count: 40) + "Café’s “Update”"
        let hit = MessageQuery("cafe's \"update\"").match("q", text: quoted)!
        precondition(hit.excerpt == "…" + String(repeating: "👩🏽‍💻", count: 32) + "Café’s “Update”")
        precondition(MessageQuery("‘Tot’s’").contains("'Tot's'"))
        precondition(!MessageQuery("‘Tot’s’").contains("Tots"))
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
