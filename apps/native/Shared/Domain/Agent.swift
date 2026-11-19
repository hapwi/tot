import Foundation

struct Agent: Decodable, Identifiable, Sendable {
    let runId: String?
    let ownedByTot: Bool?
    let driverKind: String?
    let startedAt: String?
    let threadId: String
    let parentThreadId: String?
    let title: String
    let status: String
    let projectTitle: String?
    let projectId: String?
    let resumable: Bool?
    let stopMode: String?
    let model: String?
    let environmentId: String?
    let updatedAt: String?
    let attention: String?
    var id: String { (environmentId ?? "") + "\u{0}" + threadId }

    var isExecuting: Bool {
        runId != nil && ["preparing", "starting", "running"].contains(status)
    }

    var reference: WorkerReference {
        WorkerReference(threadId: threadId, environmentId: environmentId, title: title, status: status)
    }
}
