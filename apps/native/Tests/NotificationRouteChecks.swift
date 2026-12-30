import Foundation

@main struct NotificationRouteChecks {
    static func main() {
        var payload = ["instanceId": "home", "threadId": "main", "environmentId": "env",
                       "kind": "reply", "runId": "r2"]
        let reply = NotificationRoute(["tot": payload])!
        precondition(reply.canOpenReply(instance: "home", environment: "env", thread: "main"))
        precondition(!reply.canOpenReply(instance: "other", environment: "env", thread: "main"))
        precondition(!reply.canOpenReply(instance: "home", environment: "old", thread: "main"))
        precondition(!reply.canOpenReply(instance: "home", environment: "env", thread: "old"))
        precondition(reply.matchesReply(role: "assistant", run: "r2", work: nil))
        precondition(!reply.matchesReply(role: "user", run: "r2", work: nil))
        payload["workId"] = "shared"
        let both = NotificationRoute(["tot": payload])!
        precondition(!both.matchesReply(role: "assistant", run: "other", work: "shared"))
        payload["runId"] = nil
        let legacy = NotificationRoute(["tot": payload])!
        precondition(legacy.matchesReply(role: "assistant", run: nil, work: "shared"))
        precondition(!legacy.matchesReply(role: "assistant", run: nil, work: nil))
        payload["kind"] = "question"
        payload["requestKey"] = "key"
        let question = NotificationRoute(["tot": payload])!
        precondition(question.requestKey == "key" && !question.matchesReply(role: "assistant", run: nil, work: "shared"))
        precondition(NotificationRoute([:]) == nil)
        print("Notification route checks passed")
    }
}
