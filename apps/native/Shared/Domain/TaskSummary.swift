import Foundation

/// One line of Tot's task list, from `workSummary` in `/api/state`. The backend derives it from
/// durable task records; this client only presents it.
struct TaskSummary: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let projectId: String?
    let project: String?
    let state: String
    let blocked: Bool?
    let dismissedAt: String?
    struct Review: Decodable, Sendable { let kind: String?; let needs: String? }
    let review: Review?
    struct StatusOverride: Decodable, Sendable { let reason: String? }
    /// A host-recorded status that replaces the derived one (web `statusOverride`).
    let statusOverride: StatusOverride?
    let finishedAt: String?
    let isWorking: Bool?
    let label: String
    let reason: String?
    let next: String?
    let progress: String?
    let activity: String?
    let result: String?
    let updatedAt: String?
    let workers: [Worker]
    let pullRequests: [PullRequest]
    let shipments: [Shipment]
    let remaining: [Remaining]
    let workIds: [String]
    let chatRuns: [String]
    let chatMessages: [String]
    let resultSummaries: [ResultSummary]

    struct ResultSummary: Decodable, Sendable { let messageId: String; let summary: String }

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
    func hash(into hasher: inout Hasher) { hasher.combine(id) }

    private enum Key: String, CodingKey {
        case projectId, review, statusOverride, blocked, dismissedAt, finishedAt, isWorking, id, title, project, state, label, reason, next, progress, activity, result, updatedAt
        case threads, pullRequests, shipments, remaining, workIds, chatRuns, chatMessages, resultSummaries
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        review = try? container.decodeIfPresent(Review.self, forKey: .review)
        statusOverride = try? container.decodeIfPresent(StatusOverride.self, forKey: .statusOverride)
        blocked = try? container.decodeIfPresent(Bool.self, forKey: .blocked)
        dismissedAt = try? container.decodeIfPresent(String.self, forKey: .dismissedAt)
        finishedAt = try? container.decodeIfPresent(String.self, forKey: .finishedAt)
        isWorking = try? container.decodeIfPresent(Bool.self, forKey: .isWorking)
        id = try container.decode(String.self, forKey: .id)
        title = try container.decode(String.self, forKey: .title)
        state = try container.decode(String.self, forKey: .state)
        label = (try? container.decodeIfPresent(String.self, forKey: .label)) ?? state
        projectId = try? container.decodeIfPresent(String.self, forKey: .projectId)
        project = try? container.decodeIfPresent(String.self, forKey: .project)
        reason = try? container.decodeIfPresent(String.self, forKey: .reason)
        next = try? container.decodeIfPresent(String.self, forKey: .next)
        progress = try? container.decodeIfPresent(String.self, forKey: .progress)
        activity = try? container.decodeIfPresent(String.self, forKey: .activity)
        result = try? container.decodeIfPresent(String.self, forKey: .result)
        updatedAt = try? container.decodeIfPresent(String.self, forKey: .updatedAt)
        workers = ((try? container.decodeIfPresent([Lossy<Worker>].self, forKey: .threads)) ?? []).compactMap(\.value)
        pullRequests = ((try? container.decodeIfPresent([Lossy<PullRequest>].self, forKey: .pullRequests)) ?? [])
            .compactMap(\.value)
        shipments = ((try? container.decodeIfPresent([Lossy<Shipment>].self, forKey: .shipments)) ?? [])
            .compactMap(\.value)
        remaining = ((try? container.decodeIfPresent([Lossy<Remaining>].self, forKey: .remaining)) ?? [])
            .compactMap(\.value)
        workIds = (try? container.decodeIfPresent([String].self, forKey: .workIds)) ?? []
        chatRuns = (try? container.decodeIfPresent([String].self, forKey: .chatRuns)) ?? []
        chatMessages = (try? container.decodeIfPresent([String].self, forKey: .chatMessages)) ?? []
        resultSummaries = (try? container.decodeIfPresent([ResultSummary].self, forKey: .resultSummaries)) ?? []
    }

    /// Web `taskReference` (`web/src/lib/task-presentation.ts`).
    var reference: TaskReference {
        TaskReference(taskId: id, title: title, projectId: projectId, project: project ?? "",
                      workIds: workIds, threadIds: workers.map(\.threadId))
    }

    struct Worker: Decodable, Identifiable, Sendable {
        let provider: Provider?
        struct Provider: Decodable, Sendable {
            let instanceId: String?
            let name: String?
            let driverKind: String?
        }
        let threadId: String
        let environmentId: String?
        let title: String
        let status: String
        let model: String?
        var id: String { threadId }
        var reference: WorkerReference {
            WorkerReference(threadId: threadId, environmentId: environmentId, title: title, status: status)
        }
    }

    func conversationHost(in messages: [ChatMessage]) -> String? {
        guard showsConversationOutcome else { return nil }
        let replies = messages.filter { $0.role == "assistant" }
        if let exact = replies.last(where: { chatMessages.contains($0.sourceID) }) { return exact.id }
        return replies.first(where: { chatRuns.contains($0.run_id ?? "") })?.id
    }

    /// Web `inlineOutcome(taskOutcome(item))`: inline in the conversation only once there is
    /// something to inspect. Pending questions are host-side and not part of this summary.
    var showsConversationOutcome: Bool {
        guard !working, !["working", "checking", "queued", "held", "budget-wait"].contains(state) else { return false }
        let changed = outcomeChanged != nil
        let links = !pullRequests.isEmpty || shipments.contains { $0.commitUrl?.isEmpty == false }
        let reviewNeed = state == "ready-to-test" ? (review?.needs ?? reason) : nil
        let waiting = reviewNeed?.isEmpty == false || remaining.contains { $0.gate == "check" }
        return (state != "needs-input" || changed || links) && (changed || links || waiting || outcomeShipment != nil)
    }

    /// Web `taskOutcome().status`.
    var outcomeStatus: String { statusOverride == nil && state == "ready-to-test" ? "Ready for review" : label }
    /// Web `taskOutcome().shipment`: reviewable or merged work is never described as shipped.
    var outcomeShipment: String? {
        guard statusOverride == nil, state != "shipped", shipments.isEmpty else { return nil }
        return state == "ready-to-test" || !pullRequests.isEmpty ? "Not shipped" : nil
    }
    /// Web `taskOutcome().changed`: one readable paragraph of what changed, without Markdown.
    var outcomeChanged: String? {
        let source = statusOverride != nil ? statusOverride?.reason
            : ["failed", "blocked"].contains(state) ? (reason ?? result) : (activity ?? result)
        return Self.plainSummary(source)
    }

    /// Web `plainSummary` (web/src/lib/outcomes.ts): the first non-heading paragraph with link
    /// text kept, list/quote markers and emphasis removed, whitespace collapsed.
    static func plainSummary(_ text: String?, limit: Int = 220) -> String? {
        for part in (text ?? "").replacing(/\n\s*\n/, with: "\u{0}").split(separator: "\u{0}", omittingEmptySubsequences: false) {
            if part.wholeMatch(of: /\s*#{1,6}\s[^\n]*/) != nil { continue }
            let block = String(part)
                .replacing(/!?\[([^\]\n]*)\]\([^)\n]*\)/) { String($0.output.1) }
                .replacing(/^\s*(?:[#>]+|[-*+]|\d+\.)\s*/.anchorsMatchLineEndings(), with: "")
                .replacing(/[*_`]/, with: "")
                .replacing(/\s+/, with: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !block.isEmpty else { continue }
            guard block.count > limit else { return block }
            return String(block.prefix(limit - 1)).trimmingCharacters(in: .whitespaces) + "…"
        }
        return nil
    }

    struct PullRequest: Decodable, Identifiable, Sendable {
        let id: String
        let url: String
        let repository: String
        let number: Int
        let title: String?
        let state: String?
        var headCommit: String? = nil
        let isDraft: Bool?
        let checks: Checks?
        struct Checks: Decodable, Sendable { let total: Int; let passed: Int; let failed: Int; let pending: Int }
    }

    struct Shipment: Decodable, Identifiable, Sendable {
        let version: String?
        let shippedAt: String?
        let commitUrl: String?
        var id: String { (version ?? "") + (shippedAt ?? "") + (commitUrl ?? "") }
    }

    struct Remaining: Decodable, Identifiable, Sendable {
        let title: String
        let gate: String
        var id: String { title + "\u{0}" + gate }
    }

    /// The backend lists what needs the user first. Unknown states keep the backend's own order
    /// after the known ones.
    private static let order = [
        "needs-input", "working", "checking", "budget-wait", "queued", "blocked", "failed", "partial",
        "ready-to-test", "held", "done", "shipped"
    ]

    static func ordered(_ items: [TaskSummary]) -> [TaskSummary] {
        func rank(_ item: TaskSummary) -> Int { Self.order.firstIndex(of: item.state) ?? Self.order.count }
        return items.enumerated().sorted { lhs, rhs in
            (rank(lhs.element), lhs.offset) < (rank(rhs.element), rhs.offset)
        }.map(\.element)
    }

    var needsUser: Bool { state == "needs-input" || state == "ready-to-test" }
    // Match web/src/lib/task-presentation.ts, including its explicit flag semantics.
    var working: Bool { isWorking ?? (state == "working") }
    /// Same membership as the desktop Active tab in src/shared/task-presentation.ts.
    var isActiveTask: Bool {
        guard dismissedAt == nil, !finished, state != "queued" else { return false }
        return working || blocked == true || review != nil ||
            ["needs-input", "ready-to-test", "blocked", "failed", "budget-wait"].contains(state) ||
            (state == "partial" && next?.isEmpty == false)
    }
    var isBlocked: Bool { blocked == true || ["blocked", "needs-input", "budget-wait"].contains(state) }
    /// Web `taskStatus`: the state a task's mark shows.
    var status: String { state == "failed" ? "failed" : isBlocked ? "blocked" : state }
    var finished: Bool { isWorking != true && blocked != true && ["done", "shipped"].contains(state) }
    @MainActor func visible(at now: Date) -> Bool {
        guard finished else { return true }
        guard let value = finishedAt ?? updatedAt, let date = NativeTimestampParser.parse(value) else { return false }
        return now.timeIntervalSince(date) < 120
    }

    static func headline(_ items: [TaskSummary]) -> String {
        let needs = items.count { $0.state == "needs-input" }
        let working = items.count { $0.working }
        let testing = items.count { $0.state == "ready-to-test" }
        let blocked = items.count { $0.isBlocked } + items.count { $0.state == "failed" }
        var parts: [String] = []
        if needs > 0 { parts.append("\(needs) \(needs == 1 ? "needs you" : "need you")") }
        if working > 0 { parts.append("\(working) working") }
        if testing > 0 { parts.append("\(testing) to test") }
        if blocked > 0 { parts.append("\(blocked) blocked") }
        if !parts.isEmpty { return parts.joined(separator: " · ") }
        let open = items.count { !$0.finished }
        return open > 0 ? "\(open) open" : "All finished"
    }
}
