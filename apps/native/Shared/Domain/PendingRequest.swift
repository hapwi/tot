import Foundation

/// A coordinator permission/question or a project worker's question that needs the user.
struct PendingRequest: Decodable, Identifiable, Sendable {
    let key: String
    let kind: String?
    let title: String?
    let summary: String?
    let status: String
    let live: Bool?
    let schemaHash: String?
    let projectTitle: String?
    let environmentId: String?
    let threadId: String?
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
