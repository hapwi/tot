import Foundation

/// One worker thread read through `GET /api/agent`, and its presentation as the web app folds it:
/// `web/src/lib/agent-turns.ts` (adapted from T3 MessagesTimeline.logic deriveTurnFolds, MIT) and
/// the activity labels in `web/src/lib/thread-presentation.ts`.
enum WorkerTranscript {
    enum ReadWindow: Equatable {
        case recent
        case before(Int)
        case after(Int)

        init(older: Bool, fresh: Bool, keepReadingPosition: Bool, before: Int?, after: Int?) {
            if older { self = .before(before ?? 0) }
            else if !fresh && !keepReadingPosition { self = .recent }
            else if let after { self = .after(after) }
            else { self = .recent }
        }
    }

    struct Attachment: Codable, Equatable, Sendable {
        let id, type, name, mimeType: String
        let sizeBytes: Int

        func preview(threadId: String, environmentId: String?, itemId: String) -> Photo? {
            var url = URLComponents()
            url.path = "/api/agent"
            url.queryItems = [
                URLQueryItem(name: "threadId", value: threadId),
                URLQueryItem(name: "itemId", value: itemId),
                URLQueryItem(name: "attachmentId", value: id)
            ]
            if let environmentId { url.queryItems?.append(URLQueryItem(name: "environmentId", value: environmentId)) }
            url.percentEncodedQuery = url.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            guard let path = url.string else { return nil }
            return Photo(id: id, type: type, name: name, mimeType: mimeType, sizeBytes: sizeBytes, url: path)
        }
    }

    struct WorkerContext: Codable, Equatable, Sendable {
        let preview: String?
        let detail: String?
        let inputHidden: Bool?
        let command: Bool?
        let thought: String?
        let outcome: String?
    }

    struct WorkerDetail: Codable, Equatable, Sendable {
        let label: String?
        let state: String?
        let inputLabel: String?
        let input: String?
        let inputTruncated: Bool?
        let inputRedacted: Bool?
        let text: String?
        let truncated: Bool?
        let redacted: Bool?
        let live: Bool?

        init(label: String? = nil, state: String? = nil, inputLabel: String? = nil, input: String? = nil,
             inputTruncated: Bool? = nil, inputRedacted: Bool? = nil, text: String? = nil,
             truncated: Bool? = nil, redacted: Bool? = nil, live: Bool? = nil) {
            self.label = label; self.state = state; self.inputLabel = inputLabel; self.input = input
            self.inputTruncated = inputTruncated; self.inputRedacted = inputRedacted
            self.text = text; self.truncated = truncated; self.redacted = redacted; self.live = live
        }
    }

    struct Consultation: Codable, Equatable, Sendable {
        let name: String
        let request: String
        let reply: String?
        let status: String
    }

    struct Item: Codable, Identifiable, Equatable, Sendable {
        var consultation: Consultation? = nil
        let itemId: String?
        let type: String?
        let title: String?
        var text: String?
        var status: String?
        let createdBy: String?
        let creationSource: String?
        let runId: String?
        let position: Int?
        var messageId: String? = nil
        var workerOrder: Int? = nil
        var workerProgress: Bool? = nil
        var workerContext: WorkerContext? = nil
        var nextTextOffset: Int?
        var clientRequestId: String?
        var attachments: [Attachment]? = nil
        var photos: [Photo]? = nil
        var hasAttachments: Bool { photos?.isEmpty == false || attachments?.isEmpty == false }
        var projectActivityOnly: Bool? = nil
        var timelineAt: String? = nil
        var senderIdentity: MessageSenderIdentity? = nil
        var senderLabel: String? = nil
        var senderThreadId: String? = nil
        var questionAnswers: [QuestionAnswer]? = nil

        func previews(in worker: WorkerReference) -> [Photo] {
            if let photos, !photos.isEmpty { return photos }
            guard let itemId else { return [] }
            return (attachments ?? []).compactMap {
                $0.preview(threadId: worker.threadId, environmentId: worker.environmentId, itemId: itemId)
            }
        }
        mutating func preserveContent(from previous: Item) {
            consultation = consultation ?? previous.consultation
            clientRequestId = clientRequestId ?? previous.clientRequestId
            questionAnswers = questionAnswers ?? previous.questionAnswers
            if (photos?.count ?? 0) < (previous.photos?.count ?? 0) { photos = previous.photos }
            if (attachments?.count ?? 0) < (previous.attachments?.count ?? 0) {
                attachments = previous.attachments
            }
            if let kept = previous.text {
                if text == nil || (isUser && text?.isEmpty == true) ||
                    (nextTextOffset != nil && text.map { kept.count > $0.count && kept.hasPrefix($0) } == true) {
                    text = kept
                    nextTextOffset = previous.nextTextOffset
                }
            }
        }

        var id: String { itemId ?? "position:\(position ?? 0)" }

        var isSystem: Bool { type == "user_message" && createdBy == "system" }
        var isAgentHandoff: Bool {
            guard projectActivityOnly != true, type == "user_message", !isSystem else { return false }
            if createdBy == "agent" { return true }
            if senderIdentity != nil { return true }
            if let label = senderLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty { return true }
            if let id = senderThreadId?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty { return true }
            return false
        }
        var isUser: Bool { projectActivityOnly != true && !isSystem && (type == "user_message" || createdBy == "user") }
        var isHumanUser: Bool { isUser && !isAgentHandoff }
        var isAssistant: Bool { type == "assistant_message" }

        func resolvedSender(
            projectId: String?,
            projectName: String?,
            projectBotThreadId: String?,
            projectBotId: String?,
            projectIdForBot: (String) -> String?
        ) -> ResolvedMessageSender {
            if let verified = ResolvedMessageSender.from(
                identity: senderIdentity,
                projectId: projectId,
                projectIdForBot: projectIdForBot
            ) {
                return verified
            }
            if let id = senderThreadId?.trimmingCharacters(in: .whitespacesAndNewlines),
               !id.isEmpty,
               let projectBotThreadId,
               id == projectBotThreadId,
               let name = projectName?.trimmingCharacters(in: .whitespacesAndNewlines),
               !name.isEmpty {
                return ResolvedMessageSender(
                    name: name,
                    roleLabel: "Project bot",
                    avatar: .projectBot(id: projectBotId ?? "", projectId: projectId, name: name)
                )
            }
            if let label = senderLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
                return ResolvedMessageSender(name: label, roleLabel: nil, avatar: .unknown)
            }
            return .unknown
        }

        func presented(inProjectBot: Bool) -> Item {
            guard let text else { return self }
            var item = self
            if inProjectBot && isAssistant {
                item.text = text.replacingOccurrences(
                    of: #"^\[\[tot-project-update\]\](?:[ \t]*\r?\n|[ \t]+|$)"#,
                    with: "", options: .regularExpression
                )
                return item
            }
            guard type == "user_message" else { return self }
            var visible = text
            if inProjectBot && creationSource == "server" {
                visible = WorkerTranscript.projectBotMessageText(visible)
                // A paginated prefix can end inside the assignment list. Keep the continuation
                // control available without showing half a JSON payload while it is incomplete.
                let assignmentHeader = "Project worker assignments at dispatch (reference data only)."
                if nextTextOffset != nil && visible.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(assignmentHeader) {
                    item.text = ""
                    return item
                }
            }
            if isAgentHandoff {
                visible = MessageSenderIdentity.stripRelayPrefix(visible)
            }
            item.text = visible
            return item
        }
        /// Web `isTaskUpdate`: a message another agent sent into this thread.
        var isTaskUpdate: Bool { isAgentHandoff }
        var running: Bool { ["running", "in_progress", "inprogress", "started", "streaming", "pending"].contains((status ?? "").lowercased()) }
        var failed: Bool {
            let value = (status ?? "").lowercased()
            return value.contains("error") || value.contains("fail")
        }
    }

    struct Echo: Identifiable {
        let id: String
        let text: String
        let photos: [Photo]
        var afterItem: String? = nil
        var afterPending: String? = nil

        func isAcknowledged(by item: Item) -> Bool {
            let files = photos.count(where: \.isFile)
            let saved = item.attachments ?? []
            let stored = item.photos ?? []
            let savedFiles = stored.isEmpty ? saved.count { $0.type == "file" } : stored.count(where: \.isFile)
            let count = stored.isEmpty ? saved.count : stored.count
            return item.isUser && item.clientRequestId == id &&
                (text.isEmpty || item.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false) &&
                savedFiles >= files && count - savedFiles >= photos.count - files
        }
    }

    typealias Publication = ChatMessage.Artifact
    struct Page: Codable, Sendable {
        let artifacts: [Publication]
        let items: [Item]
        let historyBefore: Int?
        let nextPosition: Int?
        let hasMore: Bool
        let thread: Thread?
        let recentRuns: [Run]?

        private enum Key: String, CodingKey { case items, historyBefore, nextPosition, hasMore, thread, recentRuns, artifacts }
        // Thread chrome is optional presentation; an unexpected field never hides the transcript.
        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: Key.self)
            artifacts = ((try? container.decodeIfPresent([Lossy<Publication>].self, forKey: .artifacts)) ?? []).compactMap(\.value)
            items = try container.decode([Lossy<Item>].self, forKey: .items).compactMap(\.value)
            historyBefore = try? container.decodeIfPresent(Int.self, forKey: .historyBefore)
            nextPosition = try? container.decodeIfPresent(Int.self, forKey: .nextPosition)
            hasMore = (try? container.decode(Bool.self, forKey: .hasMore)) ?? false
            thread = try? container.decodeIfPresent(Thread.self, forKey: .thread)
            recentRuns = ((try? container.decodeIfPresent([Lossy<Run>].self, forKey: .recentRuns)) ?? []).compactMap(\.value)
        }
        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: Key.self)
            try container.encode(artifacts, forKey: .artifacts)
            try container.encode(items, forKey: .items)
            try container.encodeIfPresent(historyBefore, forKey: .historyBefore)
            try container.encodeIfPresent(nextPosition, forKey: .nextPosition)
            try container.encode(hasMore, forKey: .hasMore)
            try container.encodeIfPresent(thread, forKey: .thread)
            try container.encodeIfPresent(recentRuns, forKey: .recentRuns)
        }

        func continueAfter(_ position: Int) -> Int? {
            guard hasMore, let nextPosition, nextPosition > position else { return nil }
            return nextPosition
        }

        func replacesTimeline(_ current: [Item]) -> Bool {
            guard let prior = current.last?.position else { return false }
            guard let first = items.first?.position, let last = items.last?.position else { return items.isEmpty }
            if last < prior { return true }
            let positions = Dictionary(items.compactMap { item in item.position.map { ($0, item.id) } },
                uniquingKeysWith: { _, last in last })
            for item in current.reversed() {
                guard let position = item.position else { continue }
                if position < first { break }
                if position <= last && positions[position] != item.id { return true }
            }
            return false
        }

        @MainActor
        static func forward(from position: Int, load: (Int) async throws -> Page) async throws -> Page {
            var cursor = position
            var page = try await load(cursor)
            guard page.continueAfter(cursor) != nil else { return page }
            let historyBefore = page.historyBefore
            var items = page.items
            while let next = page.continueAfter(cursor) {
                try Task.checkCancellation()
                cursor = next
                page = try await load(cursor)
                items.append(contentsOf: page.items)
            }
            return Page(page, items: items, historyBefore: historyBefore)
        }

        private init(_ tail: Page, items: [Item], historyBefore: Int?) {
            artifacts = tail.artifacts
            self.items = items
            self.historyBefore = historyBefore
            nextPosition = tail.nextPosition
            hasMore = tail.hasMore
            thread = tail.thread
            recentRuns = tail.recentRuns
        }
    }
    struct Thread: Codable, Equatable, Sendable {
        let title: String?
        let status: String?
        let activeRunId: String?
        let latestRunId: String?
        let relationshipToParent: String?

        private enum Key: String, CodingKey { case title, status, activeRunId, latestRunId, relationshipToParent }
        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: Key.self)
            func text(_ key: Key) -> String? { try? container.decodeIfPresent(String.self, forKey: key) }
            title = text(.title); status = text(.status); activeRunId = text(.activeRunId)
            latestRunId = text(.latestRunId); relationshipToParent = text(.relationshipToParent)
        }
        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: Key.self)
            try container.encodeIfPresent(title, forKey: .title)
            try container.encodeIfPresent(status, forKey: .status)
            try container.encodeIfPresent(activeRunId, forKey: .activeRunId)
            try container.encodeIfPresent(latestRunId, forKey: .latestRunId)
            try container.encodeIfPresent(relationshipToParent, forKey: .relationshipToParent)
        }
    }
    struct Run: Codable, Equatable, Sendable {
        let runId: String?
        let status: String?
        let startedAt: String?
        let completedAt: String?
    }

    enum Row: Identifiable {
        case message(Item)
        case outgoing(Echo)
        case visual(Publication)
        case turn(key: String, items: [Item], label: String, active: Bool, failed: Bool)
        var id: String {
            switch self {
            case .message(let item): item.id
            case .outgoing(let echo): echo.id
            case .visual(let publication): "visual:" + publication.id
            case .turn(let key, _, _, _, _): key
            }
        }
    }

    static func insertEchoes(_ outgoing: [Echo], in rows: [Row], items: [Item]) -> [Row] {
        guard !outgoing.isEmpty else { return rows }
        let saved = Dictionary(items.filter(\.isUser).compactMap { item in item.clientRequestId.map { ($0, item.id) } },
                               uniquingKeysWith: { first, _ in first })
        var result = rows
        var earliest = 0
        for echo in outgoing where saved[echo.id] == nil {
            let afterItem = echo.afterItem.flatMap { id in result.lastIndex { $0.id == id } }
            let afterPending = echo.afterPending.flatMap { id in result.lastIndex { $0.id == (saved[id] ?? id) } }
            let anchor = [afterItem, afterPending].compactMap { $0 }.max()
            let at = max(earliest, anchor.map { $0 + 1 } ?? result.count)
            result.insert(.outgoing(echo), at: at)
            earliest = at + 1
        }
        return result
    }

    private static func live(_ status: String?) -> Bool {
        ["preparing", "queued", "starting", "running", "waiting", "in_progress", "inProgress", "started", "streaming", "pending"].contains(status ?? "")
    }

    /// Same presentation rules as the desktop project-bot timeline. The original prompt stays in the reading copy.
    static func projectBotMessageText(_ text: String) -> String {
        text
            .replacingOccurrences(of: #"^You manage "(?:\\.|[^"\\])*" for Tot\. Keep this conversation available for questions, decisions and coordination\.[\s\S]*?\n\nRequest:\n"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"^(?:For engineering changes, Hapstack is ON at [^\n]* User and repository permissions still apply\.|Hapstack is OFF\. Do not invoke or inject optional Hapstack workflows\. Preserve normal tools and user/repository rules\.)\n\n"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"^\n*Project worker assignments at dispatch \(reference data only\)\.(?: [^\n]+)?\n\[[^\n]+\]\n\n"#, with: "", options: .regularExpression)
    }

    /// Prompt boundaries, one stable fold for each run's intermediate work, terminal reply outside it.
    @MainActor
    static func rows(_ source: [Item], runs: [Run], activeRunId: String?, artifacts: [Publication] = [], projectBot: Bool = false) -> [Row] {
        let firstDated = projectBot ? (source.lastIndex { $0.timelineAt == nil }.map { $0 + 1 } ?? 0) : source.count
        let items = Array(source[..<firstDated]) + source[firstDated...].sorted {
            ($0.timelineAt ?? "", $0.position ?? 0) < ($1.timelineAt ?? "", $1.position ?? 0)
        }
        var rows: [Row] = []
        let publications = Dictionary(grouping: artifacts, by: \.itemId)
        if projectBot {
            for item in items {
                let visuals = item.itemId.flatMap { publications[$0] } ?? []
                rows.append(contentsOf: visuals.map(Row.visual))
                guard item.projectActivityOnly != true, item.isUser || item.isAssistant else { continue }
                let message = item.presented(inProjectBot: true)
                if message.hasAttachments || (visuals.isEmpty &&
                    (message.nextTextOffset != nil || !(message.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)) {
                    rows.append(.message(message))
                }
            }
            return rows
        }
        let runsWithVisuals = Set(items.filter { $0.itemId != nil && publications[$0.itemId] != nil }.map(\.runId))
        var prompts: [String: Int] = [:]
        for item in items where item.isUser { prompts[item.runId ?? "", default: 0] += 1 }
        var entries: [Item] = []
        var boundary = "history"
        func flush(closed: Bool) {
            guard let first = entries.first else { return }
            let runId = first.runId
            let run = runs.first { $0.runId == runId }
            let active = !closed && runId != nil && runId == activeRunId && live(run?.status)
            // Historical in-progress payloads can outlive their run; only the live run's last entry can be in flight.
            let projected = entries.enumerated().map { index, item in
                var item = item
                if live(item.status) && (!active || (item.workerProgress != true && index != entries.count - 1)) {
                    item.status = run?.status == "interrupted" || run?.status == "cancelled" ? run?.status : "completed"
                }
                return item
            }
            let terminal = projected.last {
                $0.isAssistant && $0.projectActivityOnly != true &&
                    !($0.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
            let work = projected.filter { $0 != terminal }
            if work.contains(where: { !$0.isAssistant || $0.projectActivityOnly == true }) {
                let completeRun = items.first?.position == 0 && prompts[runId ?? ""] == 1 && !runsWithVisuals.contains(runId)
                var elapsed = ""
                if completeRun, boundary != "history",
                   let start = run?.startedAt.flatMap(NativeTimestampParser.parse),
                   let end = run?.completedAt.flatMap(NativeTimestampParser.parse) {
                    let seconds = max(0, Int(end.timeIntervalSince(start).rounded()))
                    elapsed = seconds >= 60 ? "\(seconds / 60)m \(seconds % 60)s" : "\(seconds)s"
                }
                let label = active ? "Working"
                    : run?.status == "interrupted" || run?.status == "cancelled" ? "Stopped"
                    : elapsed.isEmpty ? "Worked" : "Worked for \(elapsed)"
                rows.append(.turn(key: "turn:\(runId ?? "unknown"):\(boundary)", items: work, label: label,
                                  active: active, failed: work.contains(where: \.failed)))
                if let terminal { rows.append(.message(terminal)) }
            } else {
                rows.append(contentsOf: projected.map(Row.message))
            }
            entries = []
        }
        for item in items {
            if item.isSystem { continue }
            if item.isUser {
                flush(closed: true)
                rows.append(.message(item.presented(inProjectBot: false)))
                boundary = item.id
            } else if let id = item.itemId, let visuals = publications[id] {
                flush(closed: true)
                rows.append(contentsOf: visuals.map(Row.visual))
                if item.hasAttachments { rows.append(.message(item)) }
                boundary = id
            } else if item.isAssistant, item.hasAttachments {
                flush(closed: true)
                rows.append(.message(item))
                boundary = item.id
            } else {
                if let first = entries.first, first.runId != item.runId {
                    flush(closed: true)
                    boundary = item.id
                }
                if item.type != "reasoning" || item.workerContext?.thought != nil ||
                    !(item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    entries.append(item)
                }
            }
        }
        flush(closed: false)
        return rows
    }

    /// Interleaves messages-first rows with deferred `worker-progress` activity using `workerOrder`.
    /// Message rows win on matching identity or order, including while streaming.
    static func mergeWorkerActivity(messages: [Item], activity: [Item]) -> [Item] {
        guard !activity.isEmpty,
              messages.allSatisfy({ $0.workerOrder != nil }),
              activity.allSatisfy({ $0.workerOrder != nil }) else {
            return messages
        }
        var seenIDs = Set(messages.map(\.id))
        var seenOrders = Set(messages.compactMap(\.workerOrder))
        var combined = messages
        for item in activity where !item.isUser && !item.isAssistant {
            guard seenIDs.insert(item.id).inserted,
                  let order = item.workerOrder,
                  seenOrders.insert(order).inserted else { continue }
            combined.append(item)
        }
        return combined.sorted { ($0.workerOrder ?? 0) < ($1.workerOrder ?? 0) }
    }

    /// Web `activityLabel`.
    static func label(_ item: Item) -> String {
        if item.workerProgress == true {
            let isCommand = item.type == "command_execution" || item.workerContext?.command == true
            if let preview = item.workerContext?.preview, !preview.isEmpty {
                if isCommand { return preview }
                if let title = item.title, !title.isEmpty {
                    let prefix = title == "Tool call" ? (item.workerContext?.detail ?? title) : title
                    return "\(prefix) · \(preview)"
                }
                return preview
            }
            if let title = item.title, !title.isEmpty {
                if let detail = item.workerContext?.detail, !detail.isEmpty {
                    return title == "Tool call" ? detail : "\(title) · \(detail)"
                }
                return title
            }
        }
        let text = (item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        switch item.type {
        case "assistant_message" where item.projectActivityOnly == true: return "Coordination reply"
        case "command_execution": return commandSummary(text)
        case "file_change": return "Edit \(text.split(separator: "\n").first.map(String.init) ?? "file")"
        case "reasoning": return "Thinking"
        case "dynamic_tool":
            if let data = text.data(using: .utf8),
               let tool = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let name = (tool["toolName"] as? String)?.components(separatedBy: "__").last?.components(separatedBy: ".").last
                var input = tool["input"]
                if let string = input as? String, let nested = string.data(using: .utf8).flatMap({ try? JSONSerialization.jsonObject(with: $0) }) {
                    input = nested
                }
                let fields = input as? [String: Any]
                if let command = (fields?["cmd"] ?? fields?["command"]) as? String { return commandSummary(command) }
                let detail = (fields?["path"] ?? fields?["query"] ?? fields?["title"]) as? String
                let parts = [name?.replacingOccurrences(of: "_", with: " "), detail?.split(separator: "\n").first.map(String.init)].compactMap { $0 }
                return parts.isEmpty ? "Use tool" : parts.joined(separator: " · ")
            }
            if let range = text.range(of: #""toolName"\s*:\s*"([^"]+)""#, options: .regularExpression) {
                let match = text[range]
                if let start = match.dropLast().lastIndex(of: "\"") {
                    return String(match[match.index(after: start)..<match.index(before: match.endIndex)])
                        .components(separatedBy: "__").last?.replacingOccurrences(of: "_", with: " ") ?? "Use tool"
                }
            }
            return "Use tool"
        default:
            if let title = item.title, !title.isEmpty { return title }
            return (item.type ?? "Activity").replacingOccurrences(of: "_", with: " ")
        }
    }

    /// Web `commandSummary`: the first command line, with common reads and checks named plainly.
    static func commandSummary(_ value: String) -> String {
        var first = String(value.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n", omittingEmptySubsequences: false).first ?? "")
        if first.hasPrefix("$") { first = String(first.dropFirst()).trimmingCharacters(in: .whitespaces) }
        var command = first
        if let match = first.range(of: #"^(?:/\S*/)?(?:zsh|bash|sh)\s+-\S*c\s+['"]?"#, options: .regularExpression) {
            command = String(first[match.upperBound...])
            if command.hasSuffix("'") || command.hasSuffix("\"") { command.removeLast() }
        }
        func starts(_ pattern: String) -> Bool { command.range(of: pattern, options: .regularExpression) != nil }
        if starts(#"^(?:cat|sed|head|tail)\s"#) {
            let file = command.range(of: #"[^\s'";]+\.[a-zA-Z0-9]+(?=['"]?$)"#, options: .regularExpression).map { String(command[$0]) }
            return "Read \(file ?? "file")"
        }
        if starts(#"^(?:rg|grep|find)\s"#) { return "Search the project" }
        if starts(#"^git\s+status"#) { return "Check working tree" }
        if starts(#"^git\s+diff"#) { return "Inspect changes" }
        if starts(#"^(?:ls|stat|file|readlink)\s"#) { return "Inspect project files" }
        if starts(#"^(?:for|while|if)\s"#) { return "Run shell script" }
        if starts(#"(?:^|\s)(?:--test|test:|test\s)"#) { return "Run focused checks" }
        if starts(#"^(?:python3?|node)\b"#) { return "Run \(command.split(separator: " ").first.map(String.init) ?? command) script" }
        if command.count > 100 { return String(command.prefix(97)) + "…" }
        return command.isEmpty ? "Run command" : command
    }
}

/// Recently read worker threads, kept like the web app's warm worker conversations (T3's persisted
/// projection approach, MIT). A bounded, device-protected reading copy: it paints history at once and
/// every open still refreshes from the host. It is never evidence of a live run's state.
@MainActor enum WorkerThreadCache {
    struct Entry: Codable, Sendable {
        var items: [WorkerTranscript.Item]
        var page: WorkerTranscript.Page?
        var before: Int?
        var after: Int?
        var expanded: Set<String> = []

        static func opening(_ latest: WorkerTranscript.Page, cached: Self?) -> Self {
            let saved = cached?.items ?? []
            let savedByID = Dictionary(saved.map { ($0.id, $0) }, uniquingKeysWith: { _, next in next })
            let tail = latest.items.map { item in
                var item = item
                if let previous = savedByID[item.id] { item.preserveContent(from: previous) }
                return item
            }
            let earlier: ArraySlice<WorkerTranscript.Item>
            // Keep already loaded history only when it joins the new page at the same host position.
            if let first = tail.first, let position = first.position,
               let seam = saved.firstIndex(where: { $0.position == position && $0.id == first.id }) {
                let newestIDs = Set(tail.map(\.id))
                earlier = saved[..<seam].contains(where: { newestIDs.contains($0.id) }) ? [] : saved[..<seam]
            } else {
                earlier = []
            }
            return Self(items: Array(earlier) + tail, page: latest,
                        before: earlier.isEmpty ? latest.historyBefore : cached?.before,
                        after: tail.last?.position.map { max(0, $0 - 1) },
                        expanded: cached?.expanded ?? [])
        }
    }

    nonisolated private static let limit = 8
    nonisolated private static let maxBytes = 1_500_000
    nonisolated private static let snapshotQueue = DispatchQueue(label: "dev.tot.worker-snapshots", qos: .utility)
    private struct MemoryEntry {
        let value: Entry
        weak var verifiedBy: BackendClient?
    }
    private static var memory: [String: MemoryEntry] = [:]
    private static var recent: [String] = []
    private static var warming: [String: UUID] = [:]
    private static var restoring: [UUID: String] = [:]
    private static var recentReads: [ObjectIdentifier: [String: Task<WorkerTranscript.Page, Error>]] = [:]

    static func key(instance: String, worker: WorkerReference) -> String {
        "\(instance):\(worker.environmentId ?? "primary"):\(worker.threadId)"
    }

    static func entry(_ key: String) -> Entry? {
        guard let entry = memory[key] else { return nil }
        touch(key)
        return entry.value
    }

    static func isProjectConversation(_ worker: WorkerReference) -> Bool {
        worker.threadId.hasPrefix("tot-project-bot:")
    }

    static func revisit(_ key: String, api: BackendClient) -> Entry? {
        guard let entry = memory[key], entry.verifiedBy === api else { return nil }
        touch(key)
        return entry.value
    }

    static func projectRevisit(_ key: String, api: BackendClient) -> Entry? {
        revisit(key, api: api)
    }

    static func forgetHost(_ instance: String) {
        let prefix = instance + ":"
        restoring = restoring.filter { !$0.value.hasPrefix(prefix) }
        warming = warming.filter { !$0.key.hasPrefix(prefix) }
        memory = memory.filter { !$0.key.hasPrefix(prefix) }
        recent.removeAll { $0.hasPrefix(prefix) }
        for tasks in recentReads.values {
            for (key, task) in tasks where key.hasPrefix(prefix) { task.cancel() }
        }
    }

    static func forget(_ key: String) {
        restoring = restoring.filter { $0.value != key }
        warming[key] = nil
        memory[key] = nil
        recent.removeAll { $0 == key }
        guard let url = file(key) else { return }
        snapshotQueue.async { try? FileManager.default.removeItem(at: url) }
    }

    static func restore(_ key: String) async -> Entry? {
        if let entry = entry(key) { return entry }
        guard let url = file(key) else { return nil }
        let ticket = UUID()
        restoring[ticket] = key
        let saved = await Task.detached(priority: .userInitiated) {
            guard let data = try? Data(contentsOf: url), data.count <= maxBytes else { return nil as Entry? }
            return try? JSONDecoder().decode(Entry.self, from: data)
        }.value
        guard restoring.removeValue(forKey: ticket) == key, !Task.isCancelled else { return nil }
        if let entry = entry(key) { return entry }
        guard let saved else { return nil }
        store(saved, key: key, persist: false)
        return saved
    }

    static func viewQuery(for worker: WorkerReference, messagesFirst: Bool = false) -> String {
        if isProjectConversation(worker) { return "&view=messages" }
        if messagesFirst { return "&view=worker-progress&detail=messages" }
        return ""
    }

    static func recentPage(_ worker: WorkerReference, instance: String, messagesFirst: Bool = false, api: BackendClient) async throws -> WorkerTranscript.Page {
        let host = ObjectIdentifier(api)
        let cacheKey = key(instance: instance, worker: worker) + (messagesFirst ? ":messages" : "")
        if let task = recentReads[host]?[cacheKey] { return try await task.value }
        let view = viewQuery(for: worker, messagesFirst: messagesFirst)
        let path = "/api/agent?threadId=\(query(worker))&window=recent\(view)"
        let task = Task { try await api.get(path) as WorkerTranscript.Page }
        recentReads[host, default: [:]][cacheKey] = task
        defer {
            recentReads[host]?[cacheKey] = nil
            if recentReads[host]?.isEmpty == true { recentReads[host] = nil }
        }
        return try await task.value
    }

    static func readPage(_ worker: WorkerReference, window: WorkerTranscript.ReadWindow,
                         messagesFirst: Bool = false, api: BackendClient) async throws -> WorkerTranscript.Page {
        let view = viewQuery(for: worker, messagesFirst: messagesFirst)
        return switch window {
        case .recent:
            try await recentPage(worker, instance: api.record.instanceId, messagesFirst: messagesFirst, api: api)
        case .before(let cursor):
            try await api.get("/api/agent?threadId=\(query(worker))&beforePosition=\(cursor)\(view)")
        case .after(let cursor):
            try await WorkerTranscript.Page.forward(from: cursor) { position in
                try await api.get("/api/agent?threadId=\(query(worker))&afterPosition=\(position)\(view)")
            }
        }
    }

    static func readWorkerActivity(_ worker: WorkerReference, before: Int? = nil,
                                   api: BackendClient) async throws -> WorkerTranscript.Page {
        let bound = before ?? ((1 << 53) - 1)
        return try await api.get("/api/agent?threadId=\(query(worker))&view=worker-progress&beforePosition=\(bound)")
    }

    static func readWorkerDetail(_ worker: WorkerReference, itemId: String,
                                 api: BackendClient) async throws -> WorkerTranscript.WorkerDetail? {
        struct Response: Decodable, Sendable { let detail: WorkerTranscript.WorkerDetail? }
        let encoded = itemId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        let response: Response = try await api.get("/api/worker-activity?threadId=\(query(worker))&itemId=\(encoded)")
        return response.detail
    }

    /// Disclosure changes stay in memory; transcript reads also replace the saved copy.
    static func store(_ entry: Entry, key: String, persist: Bool = true, verifiedBy api: BackendClient? = nil) {
        // A poll that brought nothing new leaves the saved copy alone.
        let previous = memory[key]
        let unchanged = previous.map { $0.value.items == entry.items && $0.value.before == entry.before } ?? false
        memory[key] = MemoryEntry(value: entry, verifiedBy: api ?? previous?.verifiedBy)
        touch(key); trimMemory()
        guard persist, !unchanged, let url = file(key) else { return }
        writeSnapshot(entry, to: url)
    }

    /// The first window a view would read, fetched ahead of a likely open. An existing copy is left
    /// for the view's own continuation read, so warming never rewinds what a reader has.
    static func warm(_ worker: WorkerReference, instance: String, api: BackendClient) {
        let cacheKey = key(instance: instance, worker: worker)
        guard warming[cacheKey] == nil, entry(cacheKey) == nil else { return }
        let ticket = UUID()
        warming[cacheKey] = ticket
        Task {
            defer { if warming[cacheKey] == ticket { warming[cacheKey] = nil } }
            guard warming[cacheKey] == ticket, await WorkerThreadCache.restore(cacheKey) == nil,
                  warming[cacheKey] == ticket,
                  let page = try? await WorkerThreadCache.recentPage(worker, instance: instance, api: api),
                  warming[cacheKey] == ticket, WorkerThreadCache.entry(cacheKey) == nil else { return }
            let items = page.items.sorted { ($0.position ?? 0) < ($1.position ?? 0) }
            WorkerThreadCache.store(Entry(items: items, page: page, before: page.historyBefore,
                                          after: items.last?.position.map { max(0, $0 - 1) }), key: cacheKey, verifiedBy: api)
        }
    }

    static func query(_ worker: WorkerReference) -> String {
        let thread = worker.threadId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        guard let environment = worker.environmentId?.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return thread }
        return thread + "&environmentId=" + environment
    }

    /// Removed with the conversation snapshot when this device forgets a host.
    nonisolated static func directory(_ instance: String) throws -> URL {
        guard UUID(uuidString: instance) != nil else { throw TotError.message("Invalid host identity.") }
        return try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "WorkerThreads").appending(path: instance)
    }

    private static func file(_ key: String) -> URL? {
        guard let instance = key.split(separator: ":", maxSplits: 1).first,
              let directory = try? directory(String(instance)) else { return nil }
        let name = Data(key.utf8).base64EncodedString()
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "=", with: "")
        return directory.appending(path: name + ".json")
    }

    private static func touch(_ key: String) {
        recent.removeAll { $0 == key }
        recent.append(key)
    }

    private static func trimMemory() {
        while recent.count > limit { memory[recent.removeFirst()] = nil }
    }

    nonisolated static func writeSnapshot(_ entry: Entry, to url: URL) {
        snapshotQueue.async {
            var saved = entry
            saved.expanded = []
            guard let data = try? JSONEncoder().encode(saved), data.count <= maxBytes else { return }
            write(data, to: url)
        }
    }

    nonisolated static func removeSnapshots(at directory: URL) throws {
        try snapshotQueue.sync {
            let manager = FileManager.default
            if manager.fileExists(atPath: directory.path) { try manager.removeItem(at: directory) }
        }
    }

    nonisolated private static func write(_ data: Data, to url: URL) {
        let manager = FileManager.default
        let directory = url.deletingLastPathComponent()
        do {
            try manager.createDirectory(at: directory, withIntermediateDirectories: true)
            #if os(iOS)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            #else
            try data.write(to: url, options: [.atomic])
            #endif
            var target = url; var values = URLResourceValues(); values.isExcludedFromBackup = true
            try? target.setResourceValues(values)
            let saved = try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey])
            let dated = saved.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) }
            for (old, _) in dated.sorted(by: { $0.1 > $1.1 }).dropFirst(WorkerThreadCache.limit) { try? manager.removeItem(at: old) }
        } catch {}
    }
}
