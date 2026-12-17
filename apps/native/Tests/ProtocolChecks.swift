import Foundation

private final class ThreadEventsResponse: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let query = request.url?.query ?? ""
        let compact = query == "threadId=compact&updates=1&content=recent&delta=1"
        let projectMessages = query == "threadId=project-bot&environmentId=native&updates=1&content=recent&delta=1&view=messages"
        let workerMessages = query == "threadId=worker-1&environmentId=native&updates=1&content=recent&delta=1&view=worker-progress&detail=messages"
        let supported = compact || projectMessages || workerMessages || query == "threadId=project&environmentId=native&updates=1&content=recent&delta=1"
        precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture")
        precondition(request.value(forHTTPHeaderField: "Accept") == "text/event-stream")
        let response = HTTPURLResponse(url: request.url!, statusCode: supported ? 200 : 501,
            httpVersion: nil, headerFields: ["X-Tot-Instance": "fixture",
                "Content-Type": supported ? "text/event-stream" : "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if compact {
            for frame in [
                #"{"v":1,"sequence":8,"page":{"items":[{"itemId":"first","position":4}]}}"#,
                #"{"v":1,"sequence":9,"base":8,"drop":0,"keep":1,"items":[{"itemId":"second","position":5}]}"#,
                #"{"v":1,"sequence":12,"base":9,"drop":0,"keep":2,"items":[{"itemId":"third","position":6}]}"#,
            ] {
                client?.urlProtocol(self, didLoad: Data("event: thread-history-v1\ndata: \(frame)\n\n".utf8))
            }
            return
        }
        if supported {
            client?.urlProtocol(self, didLoad: Data("event: thread-history\ndata: {\"items\":[{\"itemId\":\"reply\",\"position\":4}]}\n\n".utf8))
        }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

// Foundation-only checks of the wire handling. Build and run with the command in MAC-HANDOFF.md.
// No UI or live backend is required. The state sample is shaped from Tot's web `State` type
// (`web/src/lib/api.ts` at Tot 3e43433a); it is not a captured response.
@main
struct ProtocolChecks {
    static func check(_ condition: Bool, _ message: String = "", line: UInt = #line) {
        precondition(condition, "Check failed at line \(line). \(message)")
    }

    static func main() async throws {
        if CommandLine.arguments.contains("--chat-attachments") {
            try await droppedAttachments()
            try sentPhotoProjection()
            unreadBoundary()
            return
        }
        if CommandLine.arguments.contains("--composer-drop") { try await droppedAttachments(); return }
        if CommandLine.arguments.contains("--thread-text") { try threadText(); return }
        if CommandLine.arguments.contains("--reply-streaming") { replyStreaming(); return }
        if CommandLine.arguments.contains("--active-tasks") { try activeTasks(); return }
        if CommandLine.arguments.contains("--project-activity") { try projectActivity(); return }
        if CommandLine.arguments.contains("--project-bot-text") { try projectBotText(); return }
        if CommandLine.arguments.contains("--sender-attribution") { try senderAttribution(); return }
        if CommandLine.arguments.contains("--settings-and-echo") { try await settingsAndEcho(); return }
        if CommandLine.arguments.contains("--phone-host-updates") { try await phoneHostUpdates(); return }
        if CommandLine.arguments.contains("--direct-steering") { try directSteeringReceipts(); return }
        if CommandLine.arguments.contains("--request-answers") { try requestAnswers(); return }
        if CommandLine.arguments.contains("--interrupted-photo") { try interruptedPhoto(); return }
        if CommandLine.arguments.contains("--sent-photo-projection") { try sentPhotoProjection(); return }
        if CommandLine.arguments.contains("--unread-boundary") { unreadBoundary(); return }
        if CommandLine.arguments.contains("--public-message-sync") { try publicMessageSync(); try threadCards(); try completionRows(); return }
        if CommandLine.arguments.contains("--image-reply") { imageReply(); return }
        if CommandLine.arguments.contains("--saved-conversation") { try savedConversation(); return }
        if CommandLine.arguments.contains("--composer-attachments") { try await composerAttachments(); return }
        if CommandLine.arguments.contains("--completion-state") { try completionState(); return }
        if CommandLine.arguments.contains("--completion-cards") { try threadCards(); try completionRows(); return }
        if CommandLine.arguments.contains("--host-events") { try await hostEvents(); return }
        if CommandLine.arguments.contains("--thread-updates") { try await hostEvents(); try await threadUpdates(); return }
        if CommandLine.arguments.contains("--live-host") { try await liveHost(); return }
        try fidelity()
        try directSteeringReceipts()
        try sentPhotoProjection()
        unreadBoundary()
        try requestAnswers()
        try await composerRecovery()
        try await byteFraming()
        try await hostEvents()
        try streaming()
        try state()
        companion()
        pairing()
    }

    @MainActor
    static func threadUpdates() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ThreadEventsResponse.self]
        let record = ConnectionRecord(endpoint: "https://fixture.invalid", instanceId: "fixture",
            origin: "https://fixture.invalid", deviceId: "phone", accessToken: "fixture", expiresAt: nil, scopes: ["read"])
        let api = BackendClient(record: record, configuration: config)
        defer { api.close() }
        let start = ContinuousClock.now
        let live = api.threadRefreshes(query: "project&environmentId=native", working: { false })
        var signals = live.updates.makeAsyncIterator()
        if case .history(let page, nil)? = await signals.next() {
            check(page.items.first?.id == "reply" && page.items.first?.position == 4)
        } else { check(false, "The authorized event carries the history window") }
        check(start.duration(to: .now) < .seconds(3), "Live updates must not wait on the idle poll")
        // EOF wakes a read and a reconnect opens a replacement subscription.
        check(await signals.next() != nil)
        live.stop()
        check(await signals.next() == nil)

        let projectLive = api.threadRefreshes(query: "project-bot&environmentId=native", projectConversation: true, working: { false })
        var projectSignals = projectLive.updates.makeAsyncIterator()
        if case .history(let page, nil)? = await projectSignals.next() {
            check(page.items.first?.id == "reply")
        } else { check(false, "Project conversation live updates must request view=messages") }
        projectLive.stop()
        check(await projectSignals.next() == nil)

        let workerLive = api.threadRefreshes(query: "worker-1&environmentId=native", workerMessages: true, working: { false })
        var workerSignals = workerLive.updates.makeAsyncIterator()
        if case .history(let page, nil)? = await workerSignals.next() {
            check(page.items.first?.id == "reply")
        } else { check(false, "Worker live updates must request view=worker-progress&detail=messages") }
        workerLive.stop()
        check(await workerSignals.next() == nil)

        let ordered = api.threadRefreshes(query: "compact", working: { false })
        defer { ordered.stop() }
        var final = false
        for await update in ordered.updates {
            guard case .history(let page, nil) = update else { break }
            if page.items.count == 3 {
                check(page.items.map(\.id) == ["first", "second", "third"])
                final = true
                break
            }
        }
        check(final, "Dependent patches must be applied before the latest window reaches the view")

        let fallback = api.threadRefreshes(query: "external", working: { true })
        var polling = fallback.updates.makeAsyncIterator()
        check(await polling.next() != nil, "An unsupported stream wakes a history read")
        check(await polling.next() != nil, "Older or external hosts keep polling")
        fallback.stop()
        check(await polling.next() == nil)
        var cursors: [Int] = []
        let caughtUp = try await WorkerTranscript.Page.forward(from: 0) { cursor in
            cursors.append(cursor)
            let next = cursor == 0 ? 50 : 55
            let rows = (cursor + 1...next).map { ["position": $0, "itemId": "reply-\($0)"] }
            return try JSONDecoder().decode(WorkerTranscript.Page.self, from: JSONSerialization.data(
                withJSONObject: ["items": rows, "nextPosition": next, "hasMore": cursor == 0]))
        }
        check(cursors == [0, 50] && caughtUp.items.compactMap(\.position) == Array(1...55))
        let stuck = try JSONDecoder().decode(WorkerTranscript.Page.self,
            from: Data(#"{"items":[],"nextPosition":49,"hasMore":true}"#.utf8))
        check(stuck.continueAfter(49) == nil, "A repeated cursor must not loop")
        var compact = BackendClient.ScopedHistory()
        func frame(_ payload: String) throws -> (WorkerTranscript.Page, Bool)? {
            guard let (page, reset) = try compact.apply(Data(payload.utf8)) else { return nil }
            return (try JSONDecoder().decode(WorkerTranscript.Page.self, from: page), reset)
        }
        let initial = try frame(#"{"v":1,"sequence":8,"page":{"items":[{"itemId":"a","position":1},{"itemId":"b","position":2}],"historyBefore":1}}"#)!
        check(initial.0.items.map(\.id) == ["a", "b"])
        _ = try frame(#"{"v":1,"sequence":9,"base":8,"drop":1,"keep":1,"items":[{"itemId":"c","position":3}],"meta":{"nextPosition":3}}"#)
        let composed = try frame(#"{"v":1,"sequence":11,"base":9,"drop":0,"keep":2,"items":[{"itemId":"d","position":4}]}"#)!
        check(composed.0.items.map(\.id) == ["b", "c", "d"] && composed.0.historyBefore == nil)
        let duplicate = try frame(#"{"v":1,"sequence":11,"base":9,"drop":0,"keep":0,"items":[]}"#)
        check(duplicate == nil)
        do {
            _ = try frame(#"{"v":1,"sequence":12,"base":10,"drop":0,"keep":0,"items":[]}"#)
            check(false, "A missing base must request full history")
        } catch {}
        do {
            _ = try frame(#"{"v":2,"sequence":12,"page":{"items":[]}}"#)
            check(false, "An unsupported version must request full history")
        } catch {}
        let rolledBack = try frame(#"{"v":1,"sequence":13,"reset":true,"page":{"items":[{"itemId":"b","position":2}]}}"#)!
        check(rolledBack.1 && rolledBack.0.replacesTimeline(composed.0.items))
        print("Scoped thread events: immediate wake, EOF recovery, cancellation, fallback and forward cursor boundaries.")
    }

    @MainActor
    static func hostEvents() async throws {
        struct Revision: Decodable { let rev: Int }
        let wire = [
            #"data: {"rev":1,"topics":[]}"#, "",
            "event: thread", #"data: {"type":"snapshot","runs":[],"replies":[],"activity":[]}"#, "",
            "event: agent-terminals", #"data: {"terminals":[],"canStop":true}"#, "",
            "event: user-message", #"data: {"id":"message"}"#, "",
            "event: thread-changed", "data: threads", "",
            "event: change", #"data: {"rev":2,"topics":["work"]}"#, "", ""
        ].joined(separator: "\n")
        let bytes = AsyncStream<UInt8> { continuation in
            for byte in wire.utf8 { continuation.yield(byte) }
            continuation.finish()
        }
        var received: [BackendClient.Event] = []
        var revisions: [Int] = []
        do {
            try await BackendClient.consumeEvents(bytes) { event, data in
                received.append(event)
                if event == .initialRevision || event == .change {
                    revisions.append(try JSONDecoder().decode(Revision.self, from: data).rev)
                }
            }
            check(false, "A closed stream must still reconnect.")
        } catch let TotError.message(message) where message == "Connection closed. Reconnecting…" {}
        check(received == [.initialRevision, .thread, .userMessage, .threadChanged, .change])
        check(revisions == [1, 2], "Desktop terminal updates must not interrupt host revisions.")
        print("Host events: desktop notifications are skipped and chat updates continue.")
    }

    /// The exact string `pairingLink()` in Tot's `src/desktop-support/pairing-link.ts` returns for the fixture
    /// invitation. `Tests/check-pairing-link.mjs` verifies this literal against the real function.
    static let hostLink = #"https://tot.example/#tot-pair=%7B%22protocol%22%3A%22tot-pairing-v1%22%2C%22endpoint%22%3A%22https%3A%2F%2Ftot.example%22%2C%22instanceId%22%3A%220b3a8d6e-0000-4000-8000-000000000001%22%2C%22origin%22%3A%22https%3A%2F%2Ftot.example%22%2C%22label%22%3A%22Tot%20iPhone%22%2C%22code%22%3A%22AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA%22%2C%22expiresAt%22%3A4102444800000%7D"#

    /// Literal initial revision + thread snapshot shape observed on the live host on 2026-10-22.
    /// Byte iteration is essential: AsyncBytes.lines discards the blank event delimiter.
    static func byteFraming() async throws {
        for newline in ["\n", "\r\n", "\r"] {
            let wire = [
                "data: {\"revision\":1792668671199800,\"rev\":1792668671199800,\"topics\":[],\"scopes\":[]}", "",
                "event: thread", "data: {\"type\":\"snapshot\",\"threadId\":\"tot-chat:fixture\",\"runs\":[],\"replies\":[],\"activity\":[]}", "",
                ": heartbeat", "",
                "event: thread", "data: {\"type\":\"reply\",\"reply\":{\"id\":\"reply\",\"runId\":\"run\",\"text\":\"Hi 🦉\u{2028}there\",\"streaming\":true,\"createdAt\":\"2026-10-22T12:00:00Z\"}}", "", ""
            ].joined(separator: newline)
            if newline == "\n" {
                let bytes = AsyncStream<UInt8> { continuation in
                    for byte in wire.utf8 { continuation.yield(byte) }
                    continuation.finish()
                }
                var oldParser = EventStreamParser()
                var oldCount = 0
                for try await line in bytes.lines {
                    if try oldParser.consume(line) != nil { oldCount += 1 }
                }
                print("Original Foundation lines path dispatched \(oldCount) events; expected 3.")
                check(oldCount == 0, "Reproduce the delimiter-loss failure on this SDK.")
            }
            var parser = EventStreamParser()
            var events: [(name: String, data: Data)] = []
            // One byte at a time also splits the multibyte emoji and Unicode line separator.
            for byte in wire.utf8 {
                if let event = try parser.consume(byte) { events.append(event) }
            }
            check(events.map(\.name) == ["message", "thread", "thread"])
            var live = LiveThread()
            check(live.apply(try JSONDecoder().decode(LiveThread.Frame.self, from: events[1].data)))
            check(live.ready && live.runs.isEmpty)
            check(live.apply(try JSONDecoder().decode(LiveThread.Frame.self, from: events[2].data)))
            check(live.replies.first?.text == "Hi 🦉\u{2028}there")
        }
        var parser = EventStreamParser()
        do {
            for _ in 0...2_000_000 { _ = try parser.consume(UInt8(65)) }
            check(false, "An unterminated oversized line must fail.")
        } catch is TotError { }
        print("Raw SSE bytes: initial revision, snapshots, LF/CRLF/CR boundaries, heartbeat, split UTF-8, bounded lines: passed")
    }

    static func streaming() throws {
        var parser = EventStreamParser()
        check(try parser.consume(": keepalive") == nil)
        check(try parser.consume("event: thread") == nil)
        check(try parser.consume("data: {\"type\":\"user\",") == nil)
        check(try parser.consume("data: \"id\":\"m\"}") == nil)
        let event = try parser.consume("")!
        check(event.name == "thread")
        check(String(decoding: event.data, as: UTF8.self).contains("\n"))
        let decoder = JSONDecoder()
        _ = try decoder.decode(LiveThread.Frame.self, from: event.data)
        check(try parser.consume("") == nil)

        var live = LiveThread()
        let snapshot = #"{"type":"snapshot","threadId":"thread","runs":[{"id":"run","workId":"work","status":"running"}],"replies":[{"id":"reply","runId":"run","workId":"work","text":"Hi 🦉","streaming":true,"createdAt":"2026-10-19T00:00:00Z"}],"activity":[{"itemId":"tool","runId":"run","workId":"work","type":"command","title":"Run checks","status":"running","text":"bun test"}]}"#
        check(live.apply(try decoder.decode(LiveThread.Frame.self, from: Data(snapshot.utf8))))
        check(live.activity.first?.text == "bun test")
        let append = #"{"type":"append","id":"reply","base":5,"text":" there"}"#
        check(live.apply(try decoder.decode(LiveThread.Frame.self, from: Data(append.utf8))))
        check(live.replies[0].text == "Hi 🦉 there")
        // A duplicate or missing UTF-16 delta must cause a fresh snapshot, without corrupting text.
        check(!live.apply(try decoder.decode(LiveThread.Frame.self, from: Data(append.utf8))))
        let one = #"{"type":"activity","activity":{"itemId":"tool","runId":"run","workId":"work","title":"Run checks","status":"completed"}}"#
        check(live.apply(try decoder.decode(LiveThread.Frame.self, from: Data(one.utf8))))
        check(live.activity.count == 1 && live.activity[0].status == "completed")
        let finish = #"{"type":"run","run":{"id":"run","workId":"work","status":"completed"}}"#
        check(live.apply(try decoder.decode(LiveThread.Frame.self, from: Data(finish.utf8))))
        check(live.replies.count == 1)
        live.retire(durable: [live.replies[0].message])
        check(live.replies.isEmpty)
        print("SSE framing, UTF-16 streaming, activity, duplicate delta recovery, durable settlement: passed")
    }

    static func state() throws {
        let json = #"""
        {
          "instanceId": "0b3a8d6e-0000-4000-8000-000000000001",
          "messages": [
            {"id":"m1","role":"user","text":"Ship it","work_id":"w1","created_at":"2026-10-22T10:00:00.000Z","streaming":false,"photos":[]},
            {"id":"w1:result","role":"assistant","text":"On it","work_id":"w1","run_id":"r1","created_at":"2026-10-22T10:00:01.000Z","streaming":true,
             "photos":[{"id":"p1","type":"file","name":"notes.txt","mimeType":"text/plain","sizeBytes":12,"url":"/api/photo?id=p1"}]},
            {"id":"broken","role":"assistant"}
          ],
          "history": {"hasOlder": true, "cursor": "abc"},
          "preferences": {"nickname":"Tot","theme":"dark","color":"coral","appearance":"orbit","motion":true,"detailedReplies":false,"progressUpdates":true,"customInstructions":""},
          "work": [{"id":"w1","request":"Ship it","kind":"chat","source":{"backend":"tot-t3"},"run_id":"r1","status":"running","activity":[{"title":"Reading"}]}, {"nope":1}],
          "coordinator": {"backend":"tot-t3","session":{"id":"s","state":"ready","activeWorkId":"w1","activeRunId":"r1"},
                          "workerResults":[{"messageId":"w1:result","environmentId":"env","threadId":"t","runId":"r1"}],
                          "pending":[{"key":"k1","kind":"permission","status":"pending","live":true,"summary":"Run a command"}]},
          "pendingInputs": [{"key":"in1","environmentId":"env","threadId":"t","requestId":null,"title":"Pick a branch","schemaHash":"h","status":"pending","firstSeenAt":"2026-10-22T10:00:00.000Z",
                             "questions":[{"id":"q","header":"Branch","question":"Which one?","options":[{"label":"main","description":null,"value":null}],"multiSelect":false}]}],
          "service": {"version": "0.6.0-alpha.1"}
        }
        """#
        let state = try JSONDecoder().decode(BackendState.self, from: Data(json.utf8))
        check(state.messages.map(\.id) == ["m1", "w1:result"], "A malformed message is skipped without failing the state.")
        check(state.messages[1].photos?.first?.isFile == true)
        check(state.work.map(\.id) == ["w1"])
        check(state.coordinator?.pending?.first?.heading == "Run a command")
        check(state.pendingInputs.first?.questions?.first?.options?.first?.answer == "main")
        check(state.coordinator?.workerResults?.first?.threadId == "t", "A worker result names its exact thread run.")
        check(state.coordinator?.workerResults?.first?.runId == "r1")
        check(state.service?.version == "0.6.0-alpha.1")
        check(state.messages[0].hasContent)
        let empty = #"{"id":"wake","role":"assistant","text":"  \n","created_at":"2026-10-22T10:00:00Z"}"#
        check(!(try JSONDecoder().decode(ChatMessage.self, from: Data(empty.utf8))).hasContent)
        let attached = #"{"id":"photo","role":"user","text":"","created_at":"2026-10-22T10:00:00Z","photos":[{"id":"p","name":"image.jpg","type":"image","mimeType":"image/jpeg","sizeBytes":12,"url":"/api/photo?id=p"}]}"#
        check((try JSONDecoder().decode(ChatMessage.self, from: Data(attached.utf8))).hasContent)
        let agents = #"{"instanceId":"i","messages":[],"preferences":{},"agents":{"agents":[{"threadId":"t","title":"Worker","status":"running","runId":"r","ownedByTot":true},{"threadId":"old","title":"Old work","status":"waiting"},{"threadId":"stale","title":"No run","status":"running"}],"errors":[]}}"#
        let projected = try JSONDecoder().decode(BackendState.self, from: Data(agents.utf8))
        check(projected.agents?.all.filter(\.isExecuting).map(\.threadId) == ["t"])

        let minimal = #"{"instanceId":"i","messages":[],"preferences":{},"work":null,"pendingInputs":null}"#
        let bare = try JSONDecoder().decode(BackendState.self, from: Data(minimal.utf8))
        check(bare.pendingInputs.isEmpty && bare.work.isEmpty)
        print("State projection: messages, result threads, decisions, workers, lossy fallbacks: passed")
    }

    static func companion() {
        check(CompanionAppearance(saved: "orbit") == .pebble, "A retired appearance falls back to Pebble, as the backend does.")
        check(CompanionAppearance(saved: nil) == .pebble)
        check(CompanionAppearance(saved: "drop") == .drop)
        check(CompanionAppearance.allCases.map(\.rawValue) == ["pebble", "bloom", "drop"])
        check(CompanionAccent.all.count == 12 && CompanionAccent.named("coral").hex == 0xC94636)
        check(CompanionAccent.named("missing").id == "blue")
        print("Companion appearance and accent table: passed")
    }

    static func pairing() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let invitation = try? PairingLink.parse(hostLink, now: now)
        check(invitation?.host == "https://tot.example" && invitation?.instanceId == "0b3a8d6e-0000-4000-8000-000000000001")
        check(invitation?.code.count == 43 && invitation?.origin == "https://tot.example")
        check((try? PairingLink.parse("  \(hostLink)\n", now: now)) != nil, "Surrounding whitespace from copying is ignored.")
        check((try? PairingLink.parse(hostLink.replacing("https://tot.example/#", with: "https://TOT.example:443/#"), now: now)) != nil,
              "The same origin spelled differently is accepted.")

        func problem(_ link: String, at date: Date = now) -> String? {
            do { _ = try PairingLink.parse(link, now: date); return nil }
            catch { return error.localizedDescription }
        }
        let secret = String(repeating: "A", count: 43)
        let cases: [(String, String?, String)] = [
            ("", problem(""), "Paste"),
            ("raw JSON", problem(#"{"protocol":"tot-pairing-v1"}"#), "not a pairing link"),
            ("not a link", problem("hello there"), "not a link"),
            ("http", problem(hostLink.replacing("https://tot.example/#", with: "http://tot.example/#")), "HTTPS"),
            ("no fragment", problem("https://tot.example/"), "no pairing token"),
            ("other fragment", problem("https://tot.example/#other=1"), "no pairing token"),
            ("empty token", problem("https://tot.example/#tot-pair="), "no pairing token"),
            ("expired", problem(hostLink, at: Date(timeIntervalSince1970: 4_200_000_000)), "expired"),
            ("other origin", problem(hostLink.replacing("https://tot.example/#", with: "https://other.example/#")), "does not match"),
            ("other port", problem(hostLink.replacing("https://tot.example/#", with: "https://tot.example:8443/#")), "does not match"),
            ("path", problem(hostLink.replacing("https://tot.example/#", with: "https://tot.example/x#")), "not a Tot pairing link"),
            ("query", problem(hostLink.replacing("https://tot.example/#", with: "https://tot.example/?a=1#")), "not a Tot pairing link"),
            ("credentials", problem(hostLink.replacing("https://tot.example/#", with: "https://u:p@tot.example/#")), "not a Tot pairing link"),
            ("short code", problem(hostLink.replacing(secret, with: String(secret.dropLast()))), "malformed"),
            ("other protocol", problem(hostLink.replacing("tot-pairing-v1", with: "tot-pairing-v2")), "different version"),
            ("bad JSON", problem("https://tot.example/#tot-pair=%7Bnope"), "could not be read"),
            ("insecure endpoint", problem(hostLink.replacing("endpoint%22%3A%22https", with: "endpoint%22%3A%22http")), "insecure")
        ]
        for (name, message, expected) in cases {
            check(message?.contains(expected) == true, "\(name): \(message ?? "accepted")")
            check(message?.contains(secret) != true && message?.contains("tot-pair") != true, "\(name) leaked link content")
        }
        print("Pairing link: host link format, origin binding, expiry, HTTPS, token validation, no secret in errors: passed")
    }
}
