import Foundation

@main struct ConversationResumeChecks {
    @MainActor static func main() async throws {
        if CommandLine.arguments.contains("--benchmark") {
            let history = (0..<1000).map { i in
                ChatMessage(id: "reply-\(i)", role: "assistant", text: "Reply \(i)", work_id: "work-\(i / 3)",
                            run_id: nil, created_at: String(format: "2026-12-01T08:%02d:%02dZ", i / 120, i / 2 % 60), position: i, photos: nil)
            }
            let input = ConversationInput(optimistic: [:], older: history, recent: [], replies: [], thread: [], activity: [:])
            _ = input.project()
            let elapsed = ContinuousClock().measure {
                for _ in 0..<20 {
                    let result = input.project()
                    precondition(result.messages.count == 1000 && result.rows.count == 335)
                }
            }
            print("20 projections of 1,000 messages took \(elapsed)")
        }
        let flat = try JSONDecoder().decode(BackendState.self, from: Data(#"{"instanceId":"fixture","preferences":{},"messages":[],"hasOlder":true,"cursor":"old"}"#.utf8))
        precondition(flat.history?.cursor == "old")
        let nested = try JSONDecoder().decode(BackendState.self, from: Data(#"{"instanceId":"fixture","preferences":{},"messages":[],"hasOlder":true,"cursor":"old","history":{"hasOlder":false,"cursor":null}}"#.utf8))
        precondition(nested.history?.hasOlder == false && nested.history?.cursor == nil)
        func row(_ id: String, _ pos: Int) -> ChatMessage {
            ChatMessage(id: id, role: "assistant", text: "Reply", work_id: nil, run_id: nil,
                        created_at: "2026-12-01T00:00:00Z", position: pos, photos: nil)
        }
        let one = row("one", 1), two = row("two", 2), three = row("three", 3)
        // Queued saves must finish before a disconnect removes the reading copy.
        let instance = UUID().uuidString
        let workerKey = instance + ":env:worker"
        let otherKey = UUID().uuidString + ":env:worker"
        let entry = WorkerThreadCache.Entry(items: [], page: nil, before: nil, after: nil)
        WorkerThreadCache.store(entry, key: workerKey)
        WorkerThreadCache.store(entry, key: otherKey, persist: false)
        let data = try JSONSerialization.data(withJSONObject: ["instanceId": instance, "preferences": [:]] as [String: Any])
        try ConversationSnapshot.save(data, instance: instance, messages: [one], immediately: false)
        try ConversationSnapshot.save(data, instance: instance, messages: [two])
        let saved = try ConversationSnapshot.load(instance)!
        let savedState = try JSONDecoder().decode(BackendState.self, from: saved.payload)
        precondition(savedState.messages.first?.id == "two")
        try ConversationSnapshot.save(data, instance: instance, messages: [three], immediately: false)
        WorkerThreadCache.forgetHost(instance)
        try ConversationSnapshot.remove(instance)
        let removed = try ConversationSnapshot.load(instance)
        let worker = await WorkerThreadCache.restore(workerKey)
        precondition(removed == nil && worker == nil && WorkerThreadCache.entry(otherKey) != nil)
        WorkerThreadCache.forget(otherKey)
        var reads = ConversationReadOrder()
        let beforeSend = reads.begin(), afterSend = reads.begin()
        precondition(reads.accept(afterSend, revision: nil, current: nil))
        precondition(!reads.accept(beforeSend, revision: nil, current: nil))
        precondition(reads.accept(beforeSend, revision: 8, current: 7))
        precondition(!reads.accept(afterSend, revision: 7, current: 8))
        var delayed = three, current = three
        delayed.streaming = true
        current.streaming = true
        current.text = "Reply with more text"
        let streaming = ConversationInput(optimistic: [:], older: [], recent: [current], replies: [delayed], thread: [], activity: [:])
        precondition(streaming.project().messages.first?.text == current.text)
        current.streaming = false
        current.text = "Done"
        let final = ConversationInput(optimistic: [:], older: [], recent: [current], replies: [delayed], thread: [delayed], activity: [:])
        precondition(final.project().messages.first?.text == "Done")
        let gap = ConversationHistory.reconcile(previous: [one], recent: [three], older: [], cursor: nil, recentCursor: "c")
        precondition(gap.cursor == "c", "A gap within a timestamp needs the new cursor")
        let prepended = ConversationHistory.prepend([one, two, two, three], to: gap.older, recent: [three])
        let joined = ConversationInput(optimistic: [:], older: prepended, recent: [three], replies: [], thread: [], activity: [:]).project()
        precondition(prepended.count == 2 && joined.messages.map(\.id) == ["one", "two", "three"])
        var live = LiveThread()
        for json in [#"{"type":"snapshot","replies":[{"id":"a","runId":"r","text":"Hi 🌿","streaming":true,"createdAt":"now"}]}"#,
                     #"{"type":"append","id":"a","base":5,"text":" and café"}"#] {
            let frame = try JSONDecoder().decode(LiveThread.Frame.self, from: Data(json.utf8))
            precondition(live.apply(frame))
        }
        precondition(live.replies.first?.text == "Hi 🌿 and café")
        let stale = try JSONDecoder().decode(LiveThread.Frame.self, from: Data(#"{"type":"append","id":"a","base":5,"text":" twice"}"#.utf8))
        precondition(!live.apply(stale) && live.replies.first?.text == "Hi 🌿 and café")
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
