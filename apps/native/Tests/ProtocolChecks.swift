import Foundation

// Foundation-only checks of the wire handling. Build and run with the command in MAC-HANDOFF.md.
// No UI or live backend is required. The state sample is shaped from Tot's web `State` type
// (`web/src/lib/api.ts` at Tot 3e43433a); it is not a captured response.
@main
struct ProtocolChecks {
    static func check(_ condition: Bool, _ message: String = "", line: UInt = #line) {
        precondition(condition, "Check failed at line \(line). \(message)")
    }

    static func main() async throws {
        if CommandLine.arguments.contains("--everyday-work") { try everydayWork(); return }
        if CommandLine.arguments.contains("--public-message-sync") { try publicMessageSync(); try threadCards(); try completionRows(); return }
        if CommandLine.arguments.contains("--saved-conversation") { try savedConversation(); return }
        if CommandLine.arguments.contains("--completion-state") { try completionState(); return }
        if CommandLine.arguments.contains("--completion-cards") { try threadCards(); try completionRows(); return }
        if CommandLine.arguments.contains("--live-host") { try await liveHost(); return }
        try fidelity()
        try await composerRecovery()
        try await byteFraming()
        try streaming()
        try state()
        companion()
        pairing()
    }

    static func everydayWork() throws {
        let decoder = JSONDecoder()
        let stash = try decoder.decode(SavedPrompt.Stash.self, from: Data(#"{"revision":3,"entries":[{"id":"text","prompt":"Prepare my meeting","attachments":[],"droppedImageNames":[]},{"id":"file","prompt":"Read this","attachments":[{"id":"photo","dataUrl":"/api/photo?id=photo"}],"droppedImageNames":[]},{"id":"drop","prompt":"Review screenshot","attachments":[],"droppedImageNames":["Screenshot.png"]}]}"#.utf8))
        check(stash.entries?.map(\.canPrepare) == [true, false, false], "Attachment context must never be silently discarded")
        let catalog = try decoder.decode(RoutineCatalog.self, from: Data(#"{"routines":[{"id":"held","title":"Morning","prompt":"Read updates","timeZone":"America/Phoenix","schedule":{"type":"fixed_time","timeOfDay":"09:00","weekdays":[1,2,3,4,5]},"enabled":false,"nextRunAt":null,"lastRunStatus":"unconfirmed","lastError":"Waiting for receipt","actAs":"research"}],"histories":{"held":[{"id":"run","scheduledFor":"2026-11-02T16:00:00Z","status":"unconfirmed","error":null,"outcome":{"text":"Report","delivered":false}}]}}"#.utf8))
        check(catalog.routines.first?.enabled == false, "Paused schedules stay paused")
        check(catalog.routines.first?.schedule.weekdays == [1,2,3,4,5])
        check(catalog.histories?["held"]?.first?.outcome?.delivered == false, "Unconfirmed delivery must remain distinct")
        let empty = try decoder.decode(RoutineCatalog.self, from: Data(#"{"routines":[]}"#.utf8))
        check(empty.routines.isEmpty && empty.histories == nil)
        print("Everyday work: text-only restoration, attachment safeguards, paused schedules and unconfirmed history passed")
    }

    /// The exact string `pairingLink()` in Tot's `desktop/pairing-link.ts` returns for the fixture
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
                          "pending":[{"key":"k1","kind":"permission","status":"pending","live":true,"summary":"Run a command"}]},
          "pendingInputs": [{"key":"in1","environmentId":"env","threadId":"t","requestId":null,"title":"Pick a branch","schemaHash":"h","status":"pending","firstSeenAt":"2026-10-22T10:00:00.000Z",
                             "questions":[{"id":"q","header":"Branch","question":"Which one?","options":[{"label":"main","description":null,"value":null}],"multiSelect":false}]}],
          "workSummary": {"items": [
            {"id":"t2","title":"Tidy docs","project":"Tot","state":"done","label":"Done","asked":"x","updatedAt":"2026-10-22T09:00:00.000Z","followUps":0,"threads":[],"pullRequests":[],"shipments":[],"remaining":[]},
            {"id":"t1","title":"Ship it","project":"Tot","projectId":null,"state":"needs-input","label":"Needs you","reason":null,"next":"Answer the question","progress":null,"asked":"x","updatedAt":"2026-10-22T10:00:00.000Z","threadId":"t","workIds":["w1"],"followUps":1,
             "threads":[{"threadId":"t","link":"x","title":"Worker","status":"running","provider":null,"model":"gpt"}],
             "pullRequests":[{"id":"pr","url":"https://github.com/o/r/pull/1","repository":"o/r","number":1,"title":"Ship","state":"OPEN","isDraft":false,"checks":{"total":3,"passed":2,"failed":0,"pending":1},"live":true}],
             "shipments":[{"version":"1.0.0","shippedAt":null,"commitUrl":null}],"remaining":[{"title":"Release","gate":"Needs approval"}]},
            {"title": "missing identity"}
          ]},
          "service": {"version": "0.6.0-alpha.1"}
        }
        """#
        let state = try JSONDecoder().decode(BackendState.self, from: Data(json.utf8))
        check(state.messages.map(\.id) == ["m1", "w1:result"], "A malformed message is skipped without failing the state.")
        check(state.messages[1].photos?.first?.isFile == true)
        check(state.work.map(\.id) == ["w1"])
        check(state.coordinator?.pending?.first?.heading == "Run a command")
        check(state.pendingInputs.first?.questions?.first?.options?.first?.answer == "main")
        check(state.tasks.map(\.id) == ["t2", "t1"], "Preserve canonical backend task order; malformed items are skipped.")
        check(state.tasks[1].needsUser && state.tasks[0].finished)
        check(state.tasks[1].workers.first?.reference.threadId == "t")
        check(state.tasks[1].pullRequests.first?.checks?.passed == 2)
        check(state.tasks[1].remaining.first?.gate == "Needs approval")
        check(state.service?.version == "0.6.0-alpha.1")
        check(state.messages[0].hasContent)
        let empty = #"{"id":"wake","role":"assistant","text":"  \n","created_at":"2026-10-22T10:00:00Z"}"#
        check(!(try JSONDecoder().decode(ChatMessage.self, from: Data(empty.utf8))).hasContent)
        let attached = #"{"id":"photo","role":"user","text":"","created_at":"2026-10-22T10:00:00Z","photos":[{"id":"p","name":"image.jpg","type":"image","mimeType":"image/jpeg","sizeBytes":12,"url":"/api/photo?id=p"}]}"#
        check((try JSONDecoder().decode(ChatMessage.self, from: Data(attached.utf8))).hasContent)
        let agents = #"{"instanceId":"i","messages":[],"preferences":{},"agents":{"agents":[{"threadId":"t","title":"Worker","status":"running","runId":"r","ownedByTot":true},{"threadId":"old","title":"Old work","status":"waiting"},{"threadId":"stale","title":"No run","status":"running"}],"errors":[]}}"#
        let projected = try JSONDecoder().decode(BackendState.self, from: Data(agents.utf8))
        check(projected.agents?.all.filter(\.isExecuting).map(\.threadId) == ["t"])

        let minimal = #"{"instanceId":"i","messages":[],"preferences":{},"work":null,"pendingInputs":null,"workSummary":null}"#
        let bare = try JSONDecoder().decode(BackendState.self, from: Data(minimal.utf8))
        check(bare.tasks.isEmpty && bare.pendingInputs.isEmpty && bare.work.isEmpty)
        print("State projection: messages, tasks, decisions, workers, lossy fallbacks: passed")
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
