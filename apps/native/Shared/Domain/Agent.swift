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
    /// The worker's reasoning effort; `effort` is nil when the model supports one but none was recorded.
    let reasoning: Reasoning?
    let environmentId: String?
    let updatedAt: String?
    let attention: String?
    var id: String { (environmentId ?? "") + "\u{0}" + threadId }

    struct Reasoning: Decodable, Sendable {
        let effort: String?
        let label: String
    }

    var isExecuting: Bool {
        runId != nil && ["preparing", "starting", "running"].contains(status)
    }

    var activityStatusLabel: String {
        if attention == "approval" { return "Needs approval" }
        if attention == "question" { return "Needs your answer" }
        if resumable == true, stopMode != "stop", !ProjectActivity.activeStates.contains(status) { return "Paused" }
        return status.capitalized
    }

    var reference: WorkerReference {
        WorkerReference(threadId: threadId, environmentId: environmentId, title: title, status: status,
                        driverKind: driverKind, model: model, reasoningLabel: reasoning?.label, projectTitle: projectTitle)
    }
}
