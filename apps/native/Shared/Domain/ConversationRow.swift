import Foundation

/// Request responses retain their grouped work log; server-created worker results are independent
/// chronological messages, matching desktop's canonical visible turn items.
enum ConversationRow: Identifiable, Equatable, Sendable {
    case day(Date)
    case user(ChatMessage)
    case response(workId: String?, messages: [ChatMessage])
    case workLog(workId: String)
    case task(String)
    case workerResult(ChatMessage)

    var id: String {
        switch self {
        case .day(let date): "day:\(Calendar.current.startOfDay(for: date).timeIntervalSince1970)"
        case .user(let message), .workerResult(let message): "message:\(message.id)"
        case .response(let workId, let messages): workId.map { "response:\($0)" } ?? "message:\(messages[0].id)"
        case .workLog(let workId): "response:\(workId)"
        case .task(let id): "task:\(id)"
        }
    }

    func contains(message id: String) -> Bool {
        switch self {
        case .user(let message), .workerResult(let message): message.id == id
        case .response(_, let messages): messages.contains { $0.id == id }
        case .day, .workLog, .task: false
        }
    }

    /// - Parameter activityStarts: first activity time of each request that has activity or an error.
    static func build(messages: [ChatMessage], activityStarts: [String: Date], tasks: [TaskSummary] = []) -> [ConversationRow] {
        struct Entry { var at: Date; let order: Int; var row: ConversationRow }
        var entries: [Entry] = []
        var representedWork: Set<String> = []
        // `messages` is already in event order; a timestamp that runs behind it (a reply item started
        // before a queued follow-up was promoted) must not lift the message back above it.
        var floor = Date.distantPast
        for (order, message) in messages.enumerated() {
            let at = max(NativeTimestampParser.parse(message.created_at) ?? .distantPast, floor)
            floor = at
            if WorkerResult(message) != nil {
                entries.append(Entry(at: at, order: order, row: .workerResult(message)))
                continue
            }
            guard message.role == "assistant", let workId = message.work_id else {
                entries.append(Entry(at: at, order: order, row: message.role == "user" ? .user(message) : .response(workId: nil, messages: [message])))
                continue
            }
            if let index = entries.indices.last,
               case .response(let displayedWork, let existing) = entries[index].row,
               existing.last?.work_id == workId {
                entries[index].row = .response(workId: displayedWork, messages: existing + [message])
            } else {
                let displayedWork = representedWork.insert(workId).inserted ? workId : nil
                entries.append(Entry(at: at, order: order, row: .response(workId: displayedWork, messages: [message])))
            }
        }
        let requests = Set(messages.filter { WorkerResult($0) == nil }.map { $0.work_id ?? $0.id })
        for (workId, at) in activityStarts.sorted(by: { $0.key < $1.key }) where requests.contains(workId) && !representedWork.contains(workId) {
            entries.append(Entry(at: at, order: messages.count + entries.count, row: .workLog(workId: workId)))
        }
        entries.sort { ($0.at, $0.order) < ($1.at, $1.order) }

        var rows: [ConversationRow] = []
        let hosts = tasks.compactMap { task in task.conversationHost(in: messages).map { (task.id, $0) } }
        var previousDay: Date?
        for entry in entries {
            let day = Calendar.current.startOfDay(for: entry.at)
            if day != previousDay, entry.at != .distantPast { rows.append(.day(entry.at)) }
            previousDay = day
            rows.append(entry.row)
            if case .workerResult = entry.row { continue }
            for (taskID, messageID) in hosts where entry.row.contains(message: messageID) {
                rows.append(.task(taskID))
            }
        }
        return rows
    }
}

struct ConversationInput: Sendable {
    let optimistic: [String: ChatMessage]
    let older, recent, replies, thread: [ChatMessage]
    let activity: [String: Date]
    let tasks: [TaskSummary]
    /// Turn order this host's live window showed earlier, oldest first. It outlives the window
    /// (reconnects, restores, messages that slid out) until newer window evidence replaces it.
    var known: [String] = []

    static let knownLimit = 300

    func project() -> (messages: [ChatMessage], rows: [ConversationRow], order: [String]) {
        var items = optimistic
        for message in older + recent + replies {
            if message.role == "user" && items[message.id] != nil && !message.hasContent { continue }
            items[message.id] = message
        }
        for var message in thread {
            let saved = items[message.id]
            message.artifacts = saved?.artifacts
            message.reply_to_message_id = saved?.reply_to_message_id
            message.photos = saved?.photos
            if message.role == "user" && saved != nil && !message.hasContent { continue }
            items[message.id] = message
        }
        var next = items.values.filter(\.hasContent).map { (at: NativeTimestampParser.parse($0.created_at) ?? .distantPast, message: $0) }
            .sorted { ($0.at, $0.message.id) < ($1.at, $1.message.id) }.map(\.message)
        // The live thread lists messages in its visible turn order, as desktop and T3 draw them. Timestamps
        // can disagree with it: a follow-up queued before the reply item started is stamped only when the
        // host records or promotes it. Known messages take that order within the slots they occupy, and the
        // current window then supersedes it for the messages it still shows. History the window never showed,
        // worker results and unconfirmed sends keep their chronological places.
        Self.arrange(&next, by: known)
        Self.arrange(&next, by: thread.map(\.id))
        let evidence = Set(known).union(thread.map(\.id))
        let order = next.lazy.filter { $0.localEcho != true && evidence.contains($0.id) }.map(\.id).suffix(Self.knownLimit)
        return (next, ConversationRow.build(messages: next, activityStarts: activity, tasks: tasks), Array(order))
    }

    private static func arrange(_ messages: inout [ChatMessage], by order: [String]) {
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let slots = messages.indices.filter { rank[messages[$0].id] != nil }
        let placed = slots.map { messages[$0] }.sorted { rank[$0.id, default: 0] < rank[$1.id, default: 0] }
        for (slot, message) in zip(slots, placed) { messages[slot] = message }
    }
}
