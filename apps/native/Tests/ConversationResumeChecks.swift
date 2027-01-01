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
        textAppendChecks(api: api, target: target)
        print("PASS: cold snapshot, atomic delayed catch-up, interrupted replay retry, unique live replies and unread boundary")
    }

    /// Every chunk is encoded and decoded as wire JSON, and each published batch must equal the
    /// whole-text batch an older host would have sent.
    @MainActor static func textAppendChecks(api: BackendClient, target: ConversationTarget) {
        var published: [Data] = []
        var ready = false
        let socket = ConversationSocket(api: api, target: target, onThreadBatch: { published.append($0) }, onAvailability: { ready = $0 })
        defer { socket.close() }
        func event(_ sequence: Int, _ text: String, type: String = "message.updated", id: String = "a",
                   role: String = "assistant", base: Int? = nil, after: Int? = nil) -> [String: Any] {
            var value: [String: Any] = ["kind": "event", "sequence": sequence, "event": [
                "type": type, "threadId": "chat", "payload": ["id": id, "role": role, "text": text, "streaming": true] as [String: Any]
            ] as [String: Any]]
            if let base { value["textBase"] = base; value["textBaseSequence"] = after }
            return value
        }
        func deliver(_ values: [[String: Any]]) -> Bool {
            let wire = try! JSONSerialization.data(withJSONObject: values)
            return socket.receiveThreadChunk(try! JSONSerialization.jsonObject(with: wire) as! [Any])
        }
        func texts() -> [[UInt8]] {
            let rows = try! JSONSerialization.jsonObject(with: published.last!) as! [[String: Any]]
            precondition(rows.allSatisfy { $0["textBase"] == nil && $0["textBaseSequence"] == nil }, "The projection must never see an append marker")
            return rows.compactMap { (($0["event"] as? [String: Any])?["payload"] as? [String: Any])?["text"] as? String }.map { Array($0.utf8) }
        }
        let marker: [String: Any] = ["kind": "synchronized"]
        let snapshot: [String: Any] = ["kind": "snapshot", "snapshotSequence": 1, "projection": [:] as [String: Any]]
        precondition(deliver([snapshot, marker]) && ready)

        // Appends may split a combining mark, an emoji sequence, a flag or a CRLF.
        var text = "", sequence = 1
        for suffix in ["e", "\u{301} \"q\\u0041\" ", "\u{1F469}", "\u{200D}\u{1F4BB}\r", "\n\u{1F1FA}", "\u{1F1F8}完整", "", " שלום"] {
            let base = text.isEmpty ? nil : text.utf8.count
            text += suffix
            precondition(deliver([event(sequence + 1, base == nil ? text : suffix, base: base, after: sequence - 1),
                                      event(sequence + 2, base == nil ? text : suffix, type: "turn-item.updated", id: "item", base: base, after: sequence)]))
            sequence += 2
            precondition(texts() == [Array(text.utf8), Array(text.utf8)] && socket.sequence == sequence, "Appended text must match byte for byte")
        }
        // Other events and a changed reply travel whole, in order, beside appends.
        precondition(deliver([event(18, "!", base: text.utf8.count, after: 16), event(19, "hello", id: "me", role: "user"),
                                  event(20, "edited"), event(21, " again", base: 6, after: 20)]))
        precondition(texts() == [text + "!", "hello", "edited", "edited again"].map { Array($0.utf8) })

        // A gap publishes nothing from its chunk and leaves the cursor for the next subscription.
        let count = published.count
        for wrong in [event(23, "x", base: 5, after: 22), event(23, "x", base: 16, after: 21), event(23, "x", base: 16),
                      event(22, "x", base: 16, after: 22), event(23, "x", id: "other", base: 16, after: 22),
                      event(23, "x", type: "run.updated", base: 16, after: 22)] {
            precondition(!deliver([event(22, "edited again and"), wrong]))
            precondition(published.count == count && socket.sequence == 21, "A gap must not advance the cursor")
            socket.endThreadDelivery()
            precondition(!ready)
            precondition(deliver([marker, event(21, "edited again")]) && ready && published.count == count)
        }
        // A dropped connection forgets its text, so an append without a new base is refused.
        socket.endThreadDelivery()
        precondition(!deliver([event(22, "x", base: 12, after: 21)]) && published.count == count)
        socket.endThreadDelivery()
        precondition(deliver([event(22, "edited again, resumed"), marker, event(23, ".", base: 21, after: 22)]))
        precondition(texts() == [Array("edited again, resumed.".utf8)] && socket.sequence == 23)
        // The same length does not make it the same text: a missed replacement or a repeated append is refused.
        let latest = published.count
        precondition(!deliver([event(25, "x", base: 22, after: 24)]) && published.count == latest)
        socket.endThreadDelivery()
        precondition(deliver([marker, event(24, "Edited again, resumed."), event(25, "x", base: 22, after: 24)]))
        precondition(texts() == ["Edited again, resumed.", "Edited again, resumed.x"].map { Array($0.utf8) })
        precondition(!deliver([event(25, "x", base: 22, after: 24)]) && socket.sequence == 25)
        socket.endThreadDelivery()
        precondition(deliver([marker, event(26, "whole")]) && socket.sequence == 26)
        // A snapshot also starts over.
        precondition(!deliver([["kind": "snapshot", "snapshotSequence": 27, "projection": [:] as [String: Any]], event(28, "x", base: 5, after: 26)]))
        precondition(socket.sequence == 26)
    }
}
