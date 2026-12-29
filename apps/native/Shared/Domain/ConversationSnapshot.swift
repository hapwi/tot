import Foundation

/// A bounded, device-protected reading copy. Credentials and pending decisions are never cached.
struct ConversationSnapshot: Codable, Sendable {
    let savedAt: Date
    let payload: Data
    let speakerDevice: String?
    let speakers: [SpeakerIdentity]?

    /// Reading-only identity. Never restore an actionable persona catalog from disk.
    struct SpeakerIdentity: Codable, Sendable {
        let id, name: String
        let icon: String?
        let color, version: String
        let projectId: String?
    }

    /// Message IDs in the turn order the live window last showed. Snapshots written before this field
    /// existed have none, so their messages fall back to timestamp order until the window returns.
    var order: [String] {
        struct Saved: Decodable { let order: [String]? }
        return (try? JSONDecoder().decode(Saved.self, from: payload))?.order ?? []
    }

    private static func file(_ instance: String) throws -> URL {
        guard UUID(uuidString: instance) != nil else { throw TotError.message("Invalid host identity.") }
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                    appropriateFor: nil, create: true).appending(path: "Conversation")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory.appending(path: instance + ".json")
    }

    static func load(_ instance: String) throws -> Self? {
        let url = try file(instance)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let data = try Data(contentsOf: url)
        guard data.count <= 8 * 1024 * 1024 else { return nil }
        let saved = try JSONDecoder().decode(Self.self, from: data)
        let state = try JSONDecoder().decode(BackendState.self, from: saved.payload)
        return state.instanceId == instance ? saved : nil
    }

    // Submit saves directly from the UI actor. A foreground save or a removal
    // must follow every queued save, including ones still encoding their rows.
    private static let writes = DispatchQueue(label: "dev.tot.conversation-snapshots", qos: .utility)

    static func remove(_ instance: String) throws {
        try writes.sync {
            let url = try file(instance)
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        }
        // Worker thread reading copies (WorkerThreadCache) leave with this host's conversation.
        let workers = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "WorkerThreads").appending(path: instance)
        try WorkerThreadCache.removeSnapshots(at: workers)
    }

    static func save(_ data: Data, instance: String, messages: [ChatMessage]? = nil, order: [String] = [],
                     speakerDevice: String? = nil, speakers: [SpeakerIdentity] = [], immediately: Bool = true) throws {
        let write: @Sendable () throws -> Void = {
            try persist(data, instance: instance, messages: messages, order: order, speakerDevice: speakerDevice, speakers: speakers)
        }
        if immediately { try writes.sync(execute: write) }
        else { writes.async { try? write() } }
    }

    private static func persist(_ data: Data, instance: String, messages: [ChatMessage]?, order: [String],
                                speakerDevice: String?, speakers: [SpeakerIdentity]) throws {
        guard let source = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              source["instanceId"] as? String == instance else { return }
        let allowed = ["instanceId", "rev", "messages", "history", "hasOlder", "cursor", "preferences", "service", "routineRuns"]
        var safe = source.filter { allowed.contains($0.key) }
        safe["messages"] = Array((source["messages"] as? [[String: Any]] ?? []).suffix(150))
        if let messages {
            let kept = Array(messages.lazy.filter { $0.visual?.canRestore != false }.suffix(150))
            safe["messages"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(kept))
            let ids = Set(kept.map(\.id))
            safe["order"] = order.filter(ids.contains)
        }
        if let coordinator = source["coordinator"] as? [String: Any],
           let backend = coordinator["backend"] as? String, let native = coordinator["nativeClient"] as? Bool,
           let session = coordinator["session"] as? [String: Any],
           let id = session["id"] as? String, let thread = session["threadId"] as? String,
           let environment = session["environmentId"] as? String {
            safe["coordinator"] = ["backend": backend, "nativeClient": native,
                                   "session": ["id": id, "threadId": thread, "environmentId": environment, "state": "unknown"]]
        }
        // An oversized copy keeps the conversation: the oldest messages go first.
        var payload = try JSONSerialization.data(withJSONObject: safe)
        while payload.count > 4 * 1024 * 1024, let rows = safe["messages"] as? [Any], rows.count > 10 {
            let kept = Array(rows.suffix(rows.count / 2))
            safe["messages"] = kept
            safe["history"] = nil  // The saved page boundary no longer meets the kept messages.
            let ids = Set(kept.compactMap { ($0 as? [String: Any])?["id"] as? String })
            if let order = safe["order"] as? [String] { safe["order"] = order.filter(ids.contains) }
            payload = try JSONSerialization.data(withJSONObject: safe)
        }
        guard payload.count <= 4 * 1024 * 1024 else { return }
        var url = try file(instance)
        #if os(iOS)
        let options: Data.WritingOptions = [.atomic, .completeFileProtection]
        #else
        let options: Data.WritingOptions = [.atomic]
        #endif
        let copy = Self(savedAt: .now, payload: payload, speakerDevice: speakerDevice, speakers: Array(speakers.prefix(160)))
        try JSONEncoder().encode(copy).write(to: url, options: options)
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }
}
