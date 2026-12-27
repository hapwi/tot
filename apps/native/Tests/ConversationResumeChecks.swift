import Foundation

@main struct ConversationResumeChecks {
    @MainActor static func main() async throws {
        let target = ConversationTarget(environmentId: "env", threadId: "chat")
        let origin = "https://resume.invalid"
        let api = BackendClient(record: ConnectionRecord(endpoint: origin, instanceId: "fixture", origin: origin,
                                                          deviceId: "phone", accessToken: "fixture", expiresAt: nil, scopes: []))
        var batches: [[Int]] = []
        var ready = false
        var replyIDs: [String] = []
        var unread = UnreadReplyBoundary()
        let socket = ConversationSocket(api: api, target: target, onThreadBatch: { data in
            let rows = try! JSONSerialization.jsonObject(with: data) as! [[String: Any]]
            batches.append(rows.map { ($0["sequence"] ?? $0["snapshotSequence"]) as! Int })
            for row in rows {
                if let snapshot = row["projection"] as? [String: Any],
                   let messages = snapshot["messages"] as? [[String: String]] {
                    replyIDs = messages.compactMap { $0["id"] }
                } else if let event = row["event"] as? [String: Any],
                          let reply = event["payload"] as? [String: String], let id = reply["id"] {
                    replyIDs.append(id)
                }
            }
            unread.observe(replyIDs)
        }, onAvailability: { ready = $0 })
        defer { socket.close(); api.close() }

        let deferred: [String: Any] = [
            "kind": "snapshot", "loadNewestPage": true, "historyCursor": "inclusive:large",
            "projection": ["thread": ["id": "chat"], "visibleTurnItems": []] as [String: Any]
        ]
        let large = String(repeating: "a", count: 1_100_000)
        let page = try JSONSerialization.data(withJSONObject: [
            "items": [["sourceThreadId": "chat", "item": ["messageId": "large", "text": large]]],
            "hasMoreHistory": true, "nextCursor": "m:large"
        ] as [String: Any])
        let restored = try ConversationSocket.restoringNewestPage(page, in: deferred, thread: "chat")
        let projection = restored["projection"] as? [String: Any]
        let rows = projection?["visibleTurnItems"] as? [[String: Any]]
        precondition((rows?.first?["item"] as? [String: String])?["text"] == large)
        precondition(restored["historyCursor"] as? String == "m:large" && restored["loadNewestPage"] == nil)
        let wrongThread = try? ConversationSocket.restoringNewestPage(page, in: deferred, thread: "other")
        precondition(wrongThread == nil)

        let marker: [String: Any] = ["kind": "synchronized"]
        func event(_ sequence: Int) -> [String: Any] {
            ["kind": "event", "sequence": sequence, "event": [
                "type": "turn-item.updated", "threadId": "chat",
                "payload": ["type": "assistant_message", "id": "reply-\(sequence)", "text": "Reply \(sequence)"]
            ]]
        }
        let history = (1...500).map { ["id": "old-\($0)", "role": "assistant", "text": "History \($0)"] }
        socket.receiveThreadChunk([["kind": "snapshot", "snapshotSequence": 500,
                                    "projection": ["messages": Array(history.suffix(40))]]])
        precondition(batches == [[500]] && !ready && replyIDs.last == "old-500" && unread.first == nil,
                     "Cold history should land on the newest reply without marking the snapshot unread")
        socket.receiveThreadChunk([marker])
        socket.endThreadDelivery()
        batches.removeAll()

        let missed = Array(501...600)
        for slice in stride(from: 0, to: missed.count, by: 16) {
            socket.receiveThreadChunk(missed[slice..<min(slice + 16, missed.count)].map(event))
            try await Task.sleep(for: .milliseconds(50))
            if !batches.isEmpty {
                print("FAIL: replay published \(batches.flatMap { $0 }.count) historical updates before synchronization")
                Foundation.exit(1)
            }
        }
        socket.endThreadDelivery()
        precondition(batches.isEmpty && socket.sequence == 500 && !ready, "Interrupted catch-up must retain its last published cursor")

        socket.receiveThreadChunk([event(500)] + missed.map(event) + [event(600), marker, event(601)])
        precondition(batches == [missed, [601]] && socket.sequence == 601 && ready,
                     "Catch-up must publish once, deduplicate the overlap, then deliver the live tail")
        precondition(unread.first == "reply-501" && Set(replyIDs).count == replyIDs.count,
                     "Only the first missed reply marks the unread boundary")
        replyIDs.insert(contentsOf: history.prefix(460).compactMap { $0["id"] }, at: 0)
        unread.observe(replyIDs)
        precondition(unread.first == "reply-501", "Prepending earlier history must not move the unread boundary")
        unread.markRead()
        socket.receiveThreadChunk([event(602)])
        precondition(batches.last == [602] && socket.sequence == 602 && unread.first == "reply-602",
                     "A delayed live reply must not wait for any later chunk")
        print("PASS: cold snapshot, atomic delayed catch-up, interrupted replay retry, unique live replies and unread boundary")
    }
}
