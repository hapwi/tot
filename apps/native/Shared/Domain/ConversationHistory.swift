import Foundation

struct ConversationHistory {
    let older: [ChatMessage]
    let cursor: String?

    static func reconcile(previous: [ChatMessage], recent: [ChatMessage], older: [ChatMessage],
                          cursor: String?, recentCursor: String?) -> Self {
        let recentIDs = Set(recent.map(\.id))
        var saved: [String: ChatMessage] = [:]
        for message in older + previous where !recentIDs.contains(message.id) && message.streaming != true {
            saved[message.id] = message
        }
        // A missed entire window leaves a gap. Start paging at the new boundary to bridge it.
        let disjoint = !previous.isEmpty && !recent.isEmpty && previous.allSatisfy { !recentIDs.contains($0.id) }
        let advanced = (recent.map(\.created_at).min() ?? "") > (previous.map(\.created_at).max() ?? "")
        return Self(older: Array(saved.values), cursor: disjoint && advanced ? recentCursor : cursor)
    }
}
