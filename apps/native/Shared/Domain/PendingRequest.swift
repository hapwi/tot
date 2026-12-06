import Foundation

/// A coordinator permission/question or a project worker's question that needs the user.
struct PendingRequest: Decodable, Identifiable, Sendable {
    let key: String
    let kind: String?
    let title: String?
    let summary: String?
    let status: String
    let responding: Bool?
    let live: Bool?
    /// Tot Chat marks questions that do not pause its current run as non-blocking.
    let blocking: Bool?
    let schemaHash: String?
    let projectTitle: String?
    let projectId: String?
    let environmentId: String?
    let threadId: String?
    var requestId: String? = nil
    var workerReference: WorkerReference? {
        guard let environmentId, !environmentId.isEmpty, let threadId, !threadId.isEmpty else { return nil }
        return WorkerReference(threadId: threadId, environmentId: environmentId, title: projectTitle ?? "Project work", status: status)
    }
    func belongs(to worker: WorkerReference) -> Bool {
        threadId == worker.threadId && environmentId != nil && environmentId == worker.environmentId
    }
    let error: String?
    let questions: [Question]?
    var id: String { key }

    var heading: String { title ?? summary ?? (kind == "permission" ? "Permission requested" : "A question for you") }

    struct Question: Decodable, Identifiable, Sendable {
        let id: String
        let header: String?
        let question: String
        let options: [Option]?
        let multiSelect: Bool?
        let allowCustomAnswer: Bool?
        let initialAnswer: String?
        let required: Bool?
        struct Option: Decodable, Hashable, Sendable {
            let label: String
            let description: String?
            let value: String?
            var answer: String { value ?? label }
        }
    }
}

/// A request in the composer dock. The list it came from, not the page showing it, decides the
/// owner that answers it: Tot's coordinator, or the project worker's host request.
struct DockedRequest: Identifiable, Sendable {
    let request: PendingRequest
    let worker: Bool
    var id: String { (worker ? "worker:" : "coordinator:") + request.key }
}

/// What the user chose for one request. It outlives collapsing, paging and reopening the dock,
/// and it is discarded when the host changes the request's questions.
struct RequestDraft: Equatable, Sendable {
    var schemaHash: String?
    var selected: [String: [String]] = [:]
    var custom: [String: String] = [:]

    func isSelected(_ question: PendingRequest.Question, _ option: PendingRequest.Question.Option) -> Bool {
        selected[question.id]?.contains(option.answer) == true
    }

    /// Choosing an option replaces a typed answer, as typing replaces a choice.
    mutating func toggle(_ question: PendingRequest.Question, _ option: PendingRequest.Question.Option) {
        var values = selected[question.id] ?? []
        if question.multiSelect == true {
            if let index = values.firstIndex(of: option.answer) { values.remove(at: index) } else { values.append(option.answer) }
        } else { values = [option.answer] }
        selected[question.id] = values
        custom[question.id] = ""
    }

    func text(_ question: PendingRequest.Question) -> String { custom[question.id] ?? question.initialAnswer ?? "" }

    mutating func setText(_ question: PendingRequest.Question, _ value: String) {
        custom[question.id] = String(value.prefix(24000))
        selected[question.id] = []
    }
}

extension PendingRequest.Question {
    /// Web `resolveAnswer`: a typed answer wins, then the chosen options in order. Provider
    /// values, including whitespace, are identities; only an unprompted typed answer is trimmed.
    func resolved(_ draft: RequestDraft) -> (values: [String], typed: Bool)? {
        if allowCustomAnswer != false {
            let typed = draft.text(self)
            let value = initialAnswer != nil ? typed : typed.trimmingCharacters(in: .whitespacesAndNewlines)
            if !value.isEmpty { return value.utf16.count <= 24000 ? ([value], true) : nil }
        }
        let valid = Set((options ?? []).map(\.answer))
        let chosen = (draft.selected[id] ?? []).filter(valid.contains)
        if chosen.isEmpty { return nil }
        return (multiSelect == true ? chosen : [chosen[0]], false)
    }
}

extension PendingRequest {
    /// The answer body for this request's owner, or nil while a required question is unanswered.
    /// Coordinator requests use the legacy provider shape every Tot host accepts; the host converts
    /// it for Tot Chat. Worker questions use the per-question strings and lists their host validates.
    func answers(_ draft: RequestDraft, worker: Bool) -> [String: Any]? {
        var answers: [String: Any] = [:]
        for question in questions ?? [] {
            let answer = question.resolved(draft)
            if answer == nil && question.required != false { return nil }
            if worker {
                guard let answer else { continue }
                answers[question.id] = question.multiSelect == true && !answer.typed ? answer.values : answer.values.joined(separator: "\n")
            } else {
                answers[question.id] = ["answers": answer?.values ?? []]
            }
        }
        return answers
    }
}
