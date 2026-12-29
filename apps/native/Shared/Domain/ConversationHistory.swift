import Foundation

/// Stream invalidations and user actions can request the same state concurrently.
/// Prefer a host revision when available. Otherwise keep the newest successful read.
struct ConversationReadOrder {
    private var started = 0
    private var applied = 0

    mutating func begin() -> Int {
        started += 1
        return started
    }

    mutating func accept(_ request: Int, revision: Int64?, current: Int64?) -> Bool {
        if let revision, let current, revision != current {
            guard revision > current else { return false }
        } else if request < applied {
            return false
        }
        applied = max(applied, request)
        return true
    }
}

struct ConversationHistory {
    let older: [ChatMessage]
    let cursor: String?

    // A reconnect or an overlapping refresh can return rows from either window.
    // The newer copy already on screen owns edits, delivery state and attachments.
    static func prepend(_ page: [ChatMessage], to older: [ChatMessage], recent: [ChatMessage]) -> [ChatMessage] {
        var shown = Set(older.lazy.map(\.id))
        shown.formUnion(recent.lazy.map(\.id))
        let fresh = page.filter { shown.insert($0.id).inserted }
        return fresh.isEmpty ? older : fresh + older
    }

    static func reconcile(previous: [ChatMessage], recent: [ChatMessage], older: [ChatMessage],
                          cursor: String?, recentCursor: String?) -> Self {
        if previous.isEmpty && older.isEmpty { return Self(older: [], cursor: recentCursor) }
        // Streaming usually changes only the last message. Retain the existing
        // history array without walking every loaded page on each refresh.
        if previous.count == recent.count && previous.elementsEqual(recent, by: { $0.id == $1.id }) {
            return Self(older: older, cursor: cursor)
        }
        let recentIDs = Set(recent.lazy.map(\.id))
        var shown = recentIDs
        var saved: [ChatMessage] = []
        for rows in [previous, older] {
            for message in rows where message.streaming != true && shown.insert(message.id).inserted {
                saved.append(message)
            }
        }
        // A missed entire window leaves a gap. Start paging at the new boundary to bridge it.
        let disjoint = !previous.isEmpty && !recent.isEmpty && previous.allSatisfy { !recentIDs.contains($0.id) }
        let advanced = if disjoint, let head = recent.first, let tail = previous.last {
            (head.created_at, head.position ?? .min) > (tail.created_at, tail.position ?? .max)
        } else { false }
        return Self(older: saved, cursor: advanced ? recentCursor : cursor)
    }
}
