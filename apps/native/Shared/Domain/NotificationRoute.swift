import Foundation

/// The host identifies a main-chat reply by run. Older alerts carried a work id.
struct NotificationRoute: Identifiable, Equatable, Sendable {
    let instanceId: String
    let environmentId: String
    let threadId: String
    let workId: String?
    let runId: String?
    let requestKey: String?
    let kind: String
    let routineId: String?
    let routineRunId: String?
    var id: String {
        [instanceId, environmentId, threadId, kind, routineRunId ?? "", requestKey ?? "", runId ?? "", workId ?? ""]
            .joined(separator: "|")
    }

    init?(_ values: [AnyHashable: Any]) {
        guard let value = values["tot"] as? [String: Any], let instance = value["instanceId"] as? String,
              !instance.isEmpty, let environment = value["environmentId"] as? String,
              let thread = value["threadId"] as? String, let kind = value["kind"] as? String else { return nil }
        instanceId = instance
        environmentId = environment
        threadId = thread
        self.kind = kind
        workId = value["workId"] as? String
        runId = value["runId"] as? String
        requestKey = value["requestKey"] as? String
        routineId = value["routineId"] as? String
        routineRunId = value["routineRunId"] as? String
    }

    func canOpenReply(instance: String?, environment: String?, thread: String?) -> Bool {
        kind == "reply" && instanceId == instance && (environmentId.isEmpty || environmentId == environment)
            && (threadId.isEmpty || threadId == thread)
            && (runId?.isEmpty == false || workId?.isEmpty == false)
    }

    func matchesReply(role: String, run: String?, work: String?) -> Bool {
        guard kind == "reply", role == "assistant" else { return false }
        if let runId, !runId.isEmpty { return run == runId }
        return workId?.isEmpty == false && work == workId
    }
}
