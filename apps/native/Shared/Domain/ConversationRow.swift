import Foundation

/// Transcript rows in the web conversation's order (`web/src/components/conversation.tsx`,
/// `buildRows`): day markers, user messages, one response group per durable request (`work_id`)
/// and a work log for a request whose activity arrived before any reply.
enum ConversationRow: Identifiable, Equatable {
    case day(Date)
    case user(ChatMessage)
    case response(workId: String?, messages: [ChatMessage])
    case workLog(workId: String)
    case task(String)

    var id: String {
        switch self {
        case .day(let date): "day:\(Calendar.current.startOfDay(for: date).timeIntervalSince1970)"
        case .user(let message): "message:\(message.id)"
        case .response(let workId, let messages): workId.map { "response:\($0)" } ?? "message:\(messages[0].id)"
        case .workLog(let workId): "response:\(workId)"
        case .task(let id): "task:\(id)"
        }
    }

    func contains(message id: String) -> Bool {
        switch self {
        case .user(let message): message.id == id
        case .response(_, let messages): messages.contains { $0.id == id }
        case .day, .workLog, .task: false
        }
    }

    /// - Parameter activityStarts: first activity time of each request that has activity or an error.
    @MainActor
    static func build(messages: [ChatMessage], activityStarts: [String: Date], tasks: [TaskSummary] = []) -> [ConversationRow] {
        struct Entry { var at: Date; let order: Int; var row: ConversationRow }
        var entries: [Entry] = []
        var groups: [String: Int] = [:]
        for (order, message) in messages.enumerated() {
            let at = NativeTimestampParser.parse(message.created_at) ?? .distantPast
            guard message.role == "assistant", let workId = message.work_id else {
                entries.append(Entry(at: at, order: order, row: message.role == "user" ? .user(message) : .response(workId: nil, messages: [message])))
                continue
            }
            if let index = groups[workId], case .response(_, let existing) = entries[index].row {
                entries[index].row = .response(workId: workId, messages: existing + [message])
            } else {
                groups[workId] = entries.count
                entries.append(Entry(at: at, order: order, row: .response(workId: workId, messages: [message])))
            }
        }
        let requests = Set(messages.map { $0.work_id ?? $0.id })
        for (workId, at) in activityStarts.sorted(by: { $0.key < $1.key }) where requests.contains(workId) && groups[workId] == nil {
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
            for (taskID, messageID) in hosts where entry.row.contains(message: messageID) {
                rows.append(.task(taskID))
            }
        }
        return rows
    }
}
