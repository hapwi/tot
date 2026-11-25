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
        let device = UUID().uuidString
        let speaker = ConversationSnapshot.SpeakerIdentity(id: "project-bot", name: "Pick’em", icon: nil,
                                                          color: "violet", version: "1", projectId: "project")
        try ConversationSnapshot.save(JSONSerialization.data(withJSONObject: source), instance: instance,
                                      speakerDevice: device, speakers: [speaker])
        let saved = try ConversationSnapshot.load(instance)!
        let restored = try JSONDecoder().decode(BackendState.self, from: saved.payload)
        check(restored.messages.first?.text == "Your result is ready.")
        check(saved.speakerDevice == device && saved.speakers?.first?.projectId == "project")
        check(saved.speakers?.first?.name == "Pick’em")
        struct Legacy: Encodable { let savedAt: Date; let payload: Data }
        let legacy = try JSONEncoder().encode(Legacy(savedAt: saved.savedAt, payload: saved.payload))
        let olderCopy = try JSONDecoder().decode(ConversationSnapshot.self, from: legacy)
        check(olderCopy.speakers == nil && olderCopy.speakerDevice == nil)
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
