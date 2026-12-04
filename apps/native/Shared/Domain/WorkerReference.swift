import Foundation

/// A project worker thread to inspect read-only. `environmentId` is set for workers on another
/// connected computer, which the backend reads through that computer.
struct WorkerReference: Hashable, Identifiable {
    let threadId: String
    let environmentId: String?
    let title: String
    let status: String
    var driverKind: String?
    var model: String?
    var reasoningLabel: String?
    var projectTitle: String?
    var expectsQuestion = false
    var id: String { "\(environmentId ?? ""):\(threadId)" }
}
