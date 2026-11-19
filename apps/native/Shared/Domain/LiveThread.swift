import Foundation

struct LiveThread {
    private(set) var users: [ChatMessage] = []
    mutating func receiveUser(_ message: ChatMessage) {
        guard message.role == "user" else { return }
        users.removeAll { $0.id == message.id }
        users.append(message)
        if users.count > 150 { users.removeFirst() }
    }

    private(set) var ready = false
    private(set) var replies: [Reply] = []
    private(set) var activity: [Activity] = []
    private(set) var runs: [Run] = []
    static let terminal: Set<String> = ["completed", "failed", "interrupted", "cancelled", "rolled_back", "blocked"]

    var coordinatorWorking: Bool {
        guard let run = runs.last(where: { ProjectActivity.activeStates.contains($0.status) }) else { return false }
        let reply = replies.last(where: { $0.runId == run.id && !$0.text.isEmpty })
        let latest = activity.last(where: { $0.runId == run.id })
        return reply == nil || (latest?.createdAt ?? "") > reply!.createdAt
    }

    struct Frame: Decodable, Sendable {
        let type: String
        let threadId: String?
        let runs: [Run]?
        let replies: [Reply]?
        let activity: ActivityPayload?
        let run: Run?
        let reply: Reply?
        let id: String?
        let base: Int?
        let text: String?
    }
    enum ActivityPayload: Decodable, Sendable {
        case snapshot([Activity])
        case item(Activity)
        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let value = try? container.decode([Activity].self) { self = .snapshot(value) }
            else { self = .item(try container.decode(Activity.self)) }
        }
    }
    struct Run: Decodable, Sendable { let id: String; let status: String; let workId: String?; var userMessageId: String? = nil; let startedAt: String? }
    struct Reply: Decodable, Sendable {
        let id: String
        let runId: String
        let workId: String?
        var text: String
        let streaming: Bool
        let createdAt: String
        var message: ChatMessage {
            ChatMessage(id: id, role: "assistant", text: text, work_id: workId,
                        run_id: runId, created_at: createdAt, streaming: streaming, photos: nil)
        }
    }
    struct Activity: Decodable, Identifiable, Sendable {
        let createdAt: String?
        let runId: String?
        let workId: String?
        let itemId: String
        let title: String
        let status: String?
        let type: String?
        let text: String?
        var id: String { itemId }
    }

    // False means a delta was missed. Reopen the stream for its authoritative snapshot.
    mutating func apply(_ frame: Frame) -> Bool {
        switch frame.type {
        case "snapshot":
            ready = true
            replies = frame.replies ?? []; runs = (frame.runs ?? []).filter { !Self.terminal.contains($0.status) }
            if case .some(.snapshot(let items)) = frame.activity { activity = items } else { activity = [] }
        case "reply":
            if let reply = frame.reply {
                replies.removeAll { $0.id == reply.id }; replies.append(reply)
            }
        case "append":
            guard let index = replies.firstIndex(where: { $0.id == frame.id }),
                  replies[index].text.utf16.count == frame.base, let text = frame.text else { return false }
            replies[index].text += text
        case "run":
            if let run = frame.run {
                runs.removeAll { $0.id == run.id }
                if !Self.terminal.contains(run.status) { runs.append(run) }
            }
        case "activity":
            if case .some(.item(let item)) = frame.activity {
                activity.removeAll { $0.id == item.id }; activity.append(item)
            }
        default: break
        }
        return true
    }

    mutating func retire(durable: [ChatMessage], work: [BackendState.Work] = []) {
        let saved = Set(durable.map(\.id)), active = Set(runs.map(\.id))
        users.removeAll { saved.contains($0.id) }
        replies.removeAll { saved.contains($0.id) && !active.contains($0.runId) }
        let savedActivity = Set(work.flatMap { $0.threadActivity ?? [] }.map(\.itemId))
        activity.removeAll { item in
            !active.contains(item.runId ?? "") && savedActivity.contains(item.itemId)
        }
    }
}

extension LiveThread.Activity {
    /// Matches desktop `directTimelineRows` / `mainConversationNotice`: internal tools,
    /// reasoning and execution history belong to project activity, never main-chat rows.
    /// Select by event provenance, not text: genuine messages containing tool names survive.
    var isTranscriptActivity: Bool {
        ["approval_request", "user_input_request", "error"].contains(type ?? "")
    }

    // Matches web thread-presentation `activityRunning` / `activityFailed`.
    var running: Bool {
        ["running", "in_progress", "inProgress", "started", "streaming", "pending"].contains(status ?? "")
    }
    var failed: Bool {
        let value = status ?? ""
        return value.contains("error") || value.contains("fail")
    }

    /// Web `chatActivityLabel`: Tot's own tools read as actions, other titles pass through.
    var label: String {
        let labels = [
            "tot context": "Look up context",
            "tot route": "Start or continue project work",
            "tot route receipt": "Check project handoff",
            "tot open": "Open work area",
            "tot open receipt": "Check opened work area",
            "tot progress": "Update progress",
            "tot worker activity": "Check worker progress",
            "tot outcome": "Record project result",
            "tot remember": "Save project knowledge"
        ]
        return labels[title.replacingOccurrences(of: "_", with: " ").lowercased()] ?? title
    }
}
