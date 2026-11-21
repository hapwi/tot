import Foundation

extension ProtocolChecks {
    static func savedConversation() throws {
        let instance = UUID().uuidString
        defer { try? ConversationSnapshot.remove(instance) }
        let source: [String: Any] = [
            "instanceId": instance, "rev": 42,
            "preferences": ["nickname": "Tot"],
            "messages": [["id": "reply", "role": "assistant", "text": "Your result is ready.", "created_at": "2026-11-01T10:00:00Z"]],
            "workSummary": ["items": [["id": "task", "title": "Review", "state": "done", "label": "Done"]]],
            "pendingInputs": [["key": "approval", "status": "pending"]],
            "coordinator": ["pending": [["key": "permission", "status": "pending"]]],
            "devices": [["accessToken": "never-cache-this"]]
        ]
        try ConversationSnapshot.save(JSONSerialization.data(withJSONObject: source), instance: instance)
        let saved = try ConversationSnapshot.load(instance)!
        let restored = try JSONDecoder().decode(BackendState.self, from: saved.payload)
        check(restored.messages.first?.text == "Your result is ready.")
        check(!String(decoding: saved.payload, as: UTF8.self).contains("workSummary"), "The saved copy keeps no task list.")
        check(restored.pendingInputs.isEmpty && restored.coordinator == nil)
        check(!String(decoding: saved.payload, as: UTF8.self).contains("never-cache-this"))
        check(restored.rev == 42)
        check(ConnectionIssue.describe(URLError(.notConnectedToInternet), endpoint: nil).title == "Network unavailable")
        check(ConnectionIssue.describe(TotError.http(503, "unavailable"), endpoint: nil).title == "Host needs attention")
        check(ConnectionIssue.describe(TotError.http(401, "expired"), endpoint: nil).title == "Pairing required")
        print("Saved conversation: result restoration without a task list, secret and approval exclusion, and actionable connection errors passed")
    }
}
