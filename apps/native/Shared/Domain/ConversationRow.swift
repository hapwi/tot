import Foundation

/// Request responses retain their grouped work log; server-created worker results are independent
/// chronological messages, matching desktop's canonical visible turn items.
enum ConversationRow: Identifiable, Equatable, Sendable {
    case day(Date)
    case user(ChatMessage)
    case agent(ChatMessage)
    case response(workId: String?, messages: [ChatMessage])
    case workLog(workId: String)
    case workerResult(ChatMessage)
    case visual(id: String, card: ConversationVisual)
    /// One routine execution's card, with exactly the replies it produced directly beneath it.
    case routine(ConversationRoutineRun, messages: [ChatMessage])

    var id: String {
        switch self {
        case .day(let date): "day:\(Calendar.current.startOfDay(for: date).timeIntervalSince1970)"
        case .user(let message), .agent(let message), .workerResult(let message): "message:\(message.id)"
        case .response(let workId, let messages): workId.map { "response:\($0)" } ?? "message:\(messages[0].id)"
        case .workLog(let workId): "response:\(workId)"
        case .visual(let id, _): id
        case .routine(let run, _): "routine:\(run.id)"
        }
    }

    /// Who speaks first and last in this row, for grouping consecutive replies under one header.
    /// A user message, agent handoff or day marker ends the group; task cards leave it unchanged.
    var speakers: SpeakerSpan {
        switch self {
        case .day, .user, .agent: .reset
        case .visual: .unchanged
        case .workLog, .workerResult: .span(.tot, .tot)
        case .routine(let run, _): .span(.routine(run.id), .routine(run.id))
        case .response(_, let messages): .span(messages.first?.speaker ?? .tot, messages.last?.speaker ?? .tot)
        }
    }

    /// For each row, the speaker of the reply just above it; a header shows where that changes.
    static func precedingSpeakers(_ rows: [ConversationRow]) -> [String: Speaker] {
        var result: [String: Speaker] = [:]
        var previous: Speaker?
        for row in rows {
            if let previous { result[row.id] = previous }
            switch row.speakers {
            case .reset: previous = nil
            case .unchanged: break
            case .span(_, let last): previous = last
            }
        }
        return result
    }

    func contains(message id: String) -> Bool {
        switch self {
        case .user(let message), .agent(let message), .workerResult(let message): message.id == id
        case .response(_, let messages), .routine(_, let messages): messages.contains { $0.id == id }
        case .day, .workLog, .visual: false
        }
    }

    var confirmedReplyIDs: [String] {
        switch self {
        case .response(_, let messages), .routine(_, let messages):
            messages.filter { $0.streaming != true }.map(\.id)
        case .workerResult(let message):
            message.streaming == true ? [] : [message.id]
        default: []
        }
    }

    var isStreaming: Bool {
        switch self {
        case .response(_, let messages), .routine(_, let messages): messages.contains { $0.streaming == true }
        case .workerResult(let message): message.streaming == true
        case .day, .user, .agent, .workLog, .visual: false
        }
    }

    /// - Parameter activityStarts: first activity time of each request that has activity or an error.
    static func build(messages: [ChatMessage], activityStarts: [String: Date],
                      routines: [ConversationRoutineRun] = [],
                      personaImages: [PersonaImageRow] = [], timestamps: [String: Date] = [:]) -> [ConversationRow] {
        struct Entry { var at: Date; let order: Int; var row: ConversationRow }
        var entries: [Entry] = []
        var representedWork: Set<String> = Set(routines.compactMap(\.workId))
        var claimed: [String: (at: Date, order: Int, messages: [ChatMessage])] = [:]
        // `messages` is already in event order; a timestamp that runs behind it (a reply item started
        // before a queued follow-up was promoted) must not lift the message back above it.
        var floor = Date.distantPast
        var earliest: Date?
        for (order, message) in messages.enumerated() {
            let parsed = timestamps[message.created_at] ?? NativeTimestampParser.parse(message.created_at)
            if earliest == nil { earliest = parsed }
            let at = max(parsed ?? .distantPast, floor)
            floor = at
            if let card = message.visual {
                entries.append(Entry(at: at, order: order, row: .visual(id: message.id, card: card)))
                continue
            }
            if message.role == "assistant", let run = routines.first(where: { $0.claims(message) }) {
                if let id = message.work_id { representedWork.insert(id) }
                if !run.active {
                    // Keep earlier notes in transcript order while the finished card follows the last finding.
                    if let previous = claimed[run.id] {
                        entries.append(Entry(at: previous.at, order: previous.order,
                                             row: .response(workId: nil, messages: previous.messages)))
                    }
                    claimed[run.id] = (at, order, [message])
                } else {
                    claimed[run.id, default: (at, order, [])].messages.append(message)
                }
                continue
            }
            if WorkerResult(message) != nil {
                entries.append(Entry(at: at, order: order, row: .workerResult(message)))
                continue
            }
            if message.isAgentMessage {
                entries.append(Entry(at: at, order: order, row: .agent(message)))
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
        // Executions without replies yet sit at their start; ones older than loaded history wait for paging.
        for run in routines {
            if let group = claimed[run.id] {
                entries.append(Entry(at: group.at, order: group.order, row: .routine(run, messages: group.messages)))
            } else if let start = NativeTimestampParser.parse(run.scheduledFor),
                      run.active || earliest.map({ start >= $0 }) ?? true {
                entries.append(Entry(at: start, order: messages.count + entries.count, row: .routine(run, messages: [])))
            }
        }
        if !activityStarts.isEmpty {
            let requests = Set(messages.lazy.filter {
                activityStarts[$0.work_id ?? $0.id] != nil && WorkerResult($0) == nil
            }.map { $0.work_id ?? $0.id })
            for (workId, at) in activityStarts.sorted(by: { $0.key < $1.key }) where requests.contains(workId) && !representedWork.contains(workId) {
                entries.append(Entry(at: at, order: messages.count + entries.count, row: .workLog(workId: workId)))
            }
        }
        entries.sort { ($0.at, $0.order) < ($1.at, $1.order) }

        var rows: [ConversationRow] = []
        let existingVisuals = Set(messages.lazy.filter { $0.visual != nil }.map(\.id))
        let images = personaImages.filter { !existingVisuals.contains($0.id) }
        let imagesBySource = Dictionary(grouping: images, by: \.sourceMessageId)
        var placedImages: Set<String> = []
        let calendar = Calendar.current
        var nextDay = Date.distantPast
        for entry in entries {
            // Entries are chronological. Look up local day boundaries once per
            // day, including 23- and 25-hour days, rather than once per message.
            if entry.at != .distantPast, entry.at >= nextDay {
                rows.append(.day(entry.at))
                nextDay = calendar.dateInterval(of: .day, for: entry.at)?.end ?? entry.at
            }
            rows.append(entry.row)
            if case .workerResult = entry.row { continue }
            if case .user(let message) = entry.row {
                for image in imagesBySource[message.sourceID] ?? [] where placedImages.insert(image.id).inserted {
                    rows.append(image.row)
                }
            }
        }
        for image in images where placedImages.insert(image.id).inserted { rows.append(image.row) }
        return rows
    }
}

struct PersonaImageRow: Equatable, Sendable {
    let image: ConversationVisual.PersonaImage
    let personaName: String
    var id: String { image.cardId }
    var sourceMessageId: String? { image.sourceMessageId }
    var row: ConversationRow {
        .visual(id: id, card: .init(kind: .image, image: .init(status: image.status, personaName: personaName)))
    }
}

struct ConversationInput: Sendable {
    let optimistic: [String: ChatMessage]
    let older, recent, replies, thread: [ChatMessage]
    let activity: [String: Date]
    var routines: [ConversationRoutineRun] = []
    var personaImages: [PersonaImageRow] = []
    /// Turn order this host's live window showed earlier, oldest first. It outlives the window
    /// (reconnects, restores, messages that slid out) until newer window evidence replaces it.
    var known: [String] = []

    static let knownLimit = 300

    typealias Projection = (messages: [ChatMessage], rows: [ConversationRow], order: [String], speakers: [String: Speaker], confirmed: [String])

    private func staleStream(_ incoming: ChatMessage, after shown: ChatMessage) -> Bool {
        guard incoming.role == "assistant", incoming.streaming == true else { return false }
        if shown.streaming == false { return true }
        // The public read may have overtaken a live frame for the same reply.
        return shown.streaming == true && shown.text.utf8.count > incoming.text.utf8.count
            && shown.text.hasPrefix(incoming.text)
    }

    func project() -> Projection {
        var items = optimistic
        for var message in [older, recent, replies].joined() {
            if let previous = items[message.id] {
                if message.role == "user" { message.preserveUserContent(from: previous) }
                if staleStream(message, after: previous) { continue }
                message.projectHandoffs = message.projectHandoffs ?? previous.projectHandoffs
                message.position = message.position ?? previous.position
            }
            items[message.id] = message
        }
        for var message in thread {
            let saved = items[message.id]
            message.artifacts = saved?.artifacts
            message.projectHandoffs = saved?.projectHandoffs ?? message.projectHandoffs
            message.position = saved?.position
            message.reply_to_message_id = saved?.reply_to_message_id
            message.senderIdentity = message.senderIdentity ?? saved?.senderIdentity
            message.senderLabel = message.senderLabel ?? saved?.senderLabel
            message.createdBy = message.createdBy ?? saved?.createdBy
            message.senderThreadId = message.senderThreadId ?? saved?.senderThreadId
            if let saved {
                if staleStream(message, after: saved) { continue }
                if message.role == "user" && !message.isAgentMessage {
                    message.preserveUserContent(from: saved)
                } else if let photos = saved.photos, !photos.isEmpty {
                    message.photos = photos
                }
            }
            items[message.id] = message
        }
        var timestamps: [String: Date] = [:]
        var next = items.values.filter(\.hasContent)
        for message in next where timestamps[message.created_at] == nil {
            timestamps[message.created_at] = NativeTimestampParser.parse(message.created_at)
        }
        next.sort {
            (timestamps[$0.created_at] ?? .distantPast, $0.position ?? .max, $0.id) <
            (timestamps[$1.created_at] ?? .distantPast, $1.position ?? .max, $1.id)
        }
        // The provider's turn-start position for a queued user message is not its send position.
        // Honor native reply order without moving replies across an already visible user message.
        Self.arrangeReplies(&next, by: known)
        Self.arrangeReplies(&next, by: thread.map(\.id))
        let evidence = Set(known).union(thread.map(\.id))
        let order = next.lazy.filter { $0.localEcho != true && evidence.contains($0.id) }.map(\.id).suffix(Self.knownLimit)
        let rows = ConversationRow.build(messages: next, activityStarts: activity,
                                         routines: routines, personaImages: personaImages, timestamps: timestamps)
        return (next, rows, Array(order), ConversationRow.precedingSpeakers(rows), rows.flatMap(\.confirmedReplyIDs))
    }

    private static func arrangeReplies(_ messages: inout [ChatMessage], by order: [String]) {
        guard order.count > 1 else { return }
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        var slots: [Int] = []
        func place() {
            let placed = slots.map { messages[$0] }.sorted { rank[$0.id, default: 0] < rank[$1.id, default: 0] }
            for (slot, message) in zip(slots, placed) { messages[slot] = message }
            slots.removeAll(keepingCapacity: true)
        }
        for index in messages.indices {
            if messages[index].role == "user" || messages[index].isAgentMessage { place() }
            else if rank[messages[index].id] != nil { slots.append(index) }
        }
        place()
    }
}

/// Tracks confirmed arrivals beyond the last observed history, not older pages inserted above it.
struct UnreadReplyBoundary {
    private var initialized = false
    private var seen: Set<String> = []
    private var reading = false
    private(set) var first: String?

    mutating func setActive(_ active: Bool) {
        reading = active
        if active { markRead() }
    }

    mutating func markRead() { first = nil }

    mutating func observe(_ ordered: [String]) {
        if initialized, !reading, first.map({ !ordered.contains($0) }) ?? true {
            let boundary = ordered.lastIndex(where: { seen.contains($0) }).map { $0 + 1 } ?? 0
            if let arrival = ordered.dropFirst(boundary).first { first = arrival }
        }
        initialized = true
        seen.formUnion(ordered)
    }
}

enum SpeakerSpan: Equatable, Sendable {
    case reset, unchanged
    case span(Speaker, Speaker)
}

/// Who a group of replies is from: Tot, a saved persona, or a routine execution's card.
enum Speaker: Hashable, Sendable {
    case tot
    case persona(String)
    case routine(String)
}

extension ChatMessage {
    var speaker: Speaker { personaReply.map { .persona($0.id) } ?? .tot }
}

/// A recent routine execution from the host (`routineRuns`), with exact links to its replies.
struct ConversationRoutineRun: Decodable, Equatable, Sendable, Identifiable {
    struct Owner: Decodable, Equatable, Sendable { let kind: String; let id: String? }
    let id: String
    let routineId: String
    let title: String
    let owner: Owner
    let trigger: String
    let status: String
    let error: String?
    let scheduledFor: String
    let workId: String?
    let runIds: [String]?
    let messageIds: [String]
    let messagePrefixes: [String]

    var active: Bool { ["starting", "running", "confirming"].contains(status) }
    var personaID: String? { owner.kind == "persona" ? owner.id : nil }

    func claims(_ message: ChatMessage) -> Bool {
        let source = message.sourceID
        if messageIds.contains(source) || messagePrefixes.contains(where: { source.hasPrefix($0) }) { return true }
        if let workId, message.work_id == workId { return true }
        if let run = message.run_id, runIds?.contains(run) == true { return true }
        return false
    }

    /// Failures keep their own wording and are never shown as done.
    var statusLabel: String {
        switch status {
        case "starting": "Starting"
        case "running": "Running"
        case "confirming": "Confirming result"
        case "succeeded": "Completed"
        case "no-findings": "No findings"
        case "failed": "Failed"
        case "stopped": "Stopped"
        default: status.capitalized
        }
    }
}
