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
        for (order, message) in messages.enumerated() {
            let at = NativeTimestampParser.parse(message.created_at) ?? .distantPast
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

    func project() -> (messages: [ChatMessage], rows: [ConversationRow]) {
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
        let next = items.values.filter(\.hasContent).sorted { ($0.created_at, $0.id) < ($1.created_at, $1.id) }
        return (next, ConversationRow.build(messages: next, activityStarts: activity, tasks: tasks))
    }
}
