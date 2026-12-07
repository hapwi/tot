import Foundation

extension ProtocolChecks {
    @MainActor static func threadText() throws {
        let cache = UserMessageTextCache()
        let text = "Keep **bold**, `inline code` and [the link](https://example.com)."
        let reference = TaskReference(taskId: "example", title: "My project", projectId: nil, project: "Test", workIds: [], threadIds: [])
        let raw = TaskReference.attach(text, reference)
        let entry = cache.content(for: raw)
        check(entry.references == [reference] && entry.source == text && !entry.collapsible)
        check(entry.attributed == (try AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))))
        check(entry === cache.content(for: raw))
        let long = String(repeating: text + "\n", count: 42)
        check(cache.content(for: long).collapsible)
        cache.clear()
        check(entry !== cache.content(for: raw))
        let clock = ContinuousClock()
        let cold = clock.measure { for _ in 0..<100 { _ = UserMessageTextCache.Entry(long) } }
        let warm = clock.measure { for _ in 0..<100 { _ = cache.content(for: long) } }
        print("100 long user-text preparations: uncached \(cold), cached \(warm)")
    }

    static func activeTasks() throws {
        func verify(_ state: String, _ flags: [String: Any], active: Bool) throws {
            let record = flags.merging(["id": "task", "title": "Task", "state": state]) { $1 }
            let task = try JSONDecoder().decode(TaskSummary.self, from: JSONSerialization.data(withJSONObject: record))
            check(task.isActiveTask == active, state)
        }
        try verify("checking", ["isWorking": false], active: false)
        try verify("checking", [:], active: false)
        try verify("checking", ["isWorking": true], active: true)
        try verify("working", [:], active: true)
        try verify("held", ["review": ["kind": "check"]], active: true)
        try verify("partial", ["next": "Answer"], active: true)
        try verify("partial", [:], active: false)
        try verify("blocked", ["dismissedAt": "today"], active: false)
        try verify("failed", [:], active: true)
        try verify("done", [:], active: false)
        try verify("queued", ["blocked": true], active: false)
        print("Active task membership passed")
    }

    static func projectActivity() throws {
        let decoder = JSONDecoder()
        let threads = try decoder.decode([PersonaActivity.Thread].self, from: Data("""
        [
          {"threadId":"bot","title":"Main conversation","working":false,"waitingForWorkers":true},
          {"threadId":"idle-side","title":"An old conversation","working":false}
        ]
        """.utf8))
        let workers = try decoder.decode([PersonaActivity.Worker].self, from: Data("""
        [{"threadId":"worker","title":"Current work","status":"running","startedAt":"2026-11-22T20:00:00Z"}]
        """.utf8))
        let project = PersonaActivity(id: "project", name: "Project", mainProjectThreadId: "bot",
                                      threads: threads, workers: workers)
        check(project.isWorking)
        check(project.visibleThreads.map(\.id) == ["bot"])
        check(project.mainProjectThread?.statusLabel == "Waiting for workers")
        check(project.mainProjectThread?.reference(title: "Project", environment: "host").status == "waiting")

        let idleBot = PersonaActivity.Thread(threadId: "bot", title: nil, working: false, attention: nil)
        let idleProject = PersonaActivity(id: "project", name: "Project", mainProjectThreadId: "bot", threads: [idleBot])
        check(!idleProject.isWorking && idleProject.visibleThreads.map(\.id) == ["bot"])
        let activeWorker = try decoder.decode(Agent.self, from: Data("""
        {"threadId":"worker","parentThreadId":"bot","title":"Current work","status":"running","environmentId":"host"}
        """.utf8))
        check(idleProject.children(in: [activeWorker], environment: "host").map(\.threadId) == ["worker"])
        check(idleProject.children(in: [activeWorker], environment: "other-host").isEmpty)
        let checkoutWait = try decoder.decode(PersonaActivity.Worker.self, from: Data("""
        {"threadId":"checkout","title":"Continue desktop fix","status":"completed",
         "snooze":{"kind":"checkout","autoResume":true}}
        """.utf8))
        check(checkoutWait.isInFlight && !checkoutWait.isWorking)
        check(checkoutWait.statusLabel == "Snoozed")
        check(checkoutWait.snooze?.detail == "Waiting for checkout")

        func liveAgent(_ thread: String, host: String, projectId: String = "project") throws -> Agent {
            try decoder.decode(Agent.self, from: Data("""
            {"threadId":"\(thread)","parentThreadId":"bot","title":"Current work","status":"running",
             "environmentId":"\(host)","projectId":"\(projectId)","projectTitle":"Tot","runId":"run","ownedByTot":true}
            """.utf8))
        }
        let bot = PersonaActivity(id: "project", name: "Tot", mainProjectThreadId: "bot", threads: threads, workers: workers)
        let ownWorker = try liveAgent("worker", host: "host")
        let ownBotAgent = try liveAgent("bot", host: "host")
        let merged = ProjectActivity.groups([ownBotAgent, ownWorker], bots: ["project": bot], botEnvironment: "host")
        check(merged.count == 1 && merged[0].agents.map(\.threadId) == ["worker"] && merged[0].bot == bot)
        check(merged[0].label(connected: true, coordinatorName: "Tot") == "Tot Project")
        let botOnly = ProjectActivity.groups([], bots: ["project": bot], botEnvironment: "host")
        check(botOnly.count == 1 && botOnly[0].agents.isEmpty && botOnly[0].id == merged[0].id)
        check(ProjectActivity.groups([], bots: ["project": idleProject], botEnvironment: "host").isEmpty)

        let approvalThread = PersonaActivity.Thread(threadId: "bot", title: nil, working: false, attention: "approval")
        let needsApproval = PersonaActivity(id: "project", name: "Tot", mainProjectThreadId: "bot", threads: [approvalThread])
        let waiting = ProjectActivity.groups([], bots: ["project": needsApproval], botEnvironment: "host")
        check(waiting.count == 1 && waiting[0].label(connected: true, coordinatorName: "Tot") == "Tot Project · Needs approval")
        for (attention, expected) in [("approval", "Needs approval"), ("question", "Needs your answer")] {
            let worker = try decoder.decode(Agent.self, from: Data("""
            {"threadId":"worker","title":"Check changes","status":"waiting","attention":"\(attention)",
             "environmentId":"host","projectId":"project","runId":"run","ownedByTot":true}
            """.utf8))
            let groups = ProjectActivity.groups([worker], bots: ["project": idleProject], botEnvironment: "host")
            check(groups.count == 1 && groups[0].agents.first?.activityStatusLabel == expected)
        }

        let remoteWorker = try liveAgent("worker", host: "other-host")
        let separate = ProjectActivity.groups([ownWorker, remoteWorker], bots: ["project": bot], botEnvironment: "host")
        check(separate.count == 2 && separate[0].bot == bot && separate[1].bot == nil)
        let linkedWorker = try decoder.decode(Agent.self, from: Data("""
        {"threadId":"worker","parentThreadId":"bot","title":"Current work","status":"running",
         "environmentId":"host","runId":"run","ownedByTot":true}
        """.utf8))
        let linked = ProjectActivity.groups([linkedWorker], bots: ["project": bot], botEnvironment: "host")
        check(linked.count == 1 && linked[0].id == merged[0].id && linked[0].agents.map(\.threadId) == ["worker"])
        print("Project activity shows one pill for the project bot and workers, keeps bot attention, and scopes workers to their host.")
    }

    static func replyStreaming() {
        check(ReplyLayoutCache.proseParagraphs("First paragraph\n") == ["First paragraph"])
        check(ReplyLayoutCache.proseParagraphs("First paragraph\n\n") == ["First paragraph"])
        check(ReplyLayoutCache.proseParagraphs("First paragraph\n\nSecond") == ["First paragraph", "Second"])
        check(ReplyLayoutCache.proseParagraphs("First **bold**") == nil)
        check(ReplyLayoutCache.proseParagraphs("1. List item") == nil)
        for marker in ["```", "```tot-", "```tot-result\n{", "~~~tot-r"] {
            check(ResultSegment.split("So far\n\n" + marker, streaming: true) == [.markdown("So far")])
        }
        let code = "So far\n\n```swift\nlet value = 1"
        check(ResultSegment.split(code, streaming: true) == [.markdown(code)])
        let example = "````md\n```tot-"
        check(ResultSegment.split(example, streaming: true) == [.markdown(example)])
        print("Streaming prose and partial result fences passed")
    }

    @MainActor static func projectBotText() throws {
        let header = "Project worker assignments at dispatch (reference data only)."
        let request = "Please check the layout.\n\nKeep the tone and spacing."
        let raw = "Hapstack is OFF. Do not invoke or inject optional Hapstack workflows. Preserve normal tools and user/repository rules.\n\n\n\n\(header)\n[{\"threadId\":\"private-worker-ref\",\"title\":\"Layout\",\"status\":\"completed\"}]\n\n\(request)"
        func item(source: String, text: String, offset: Int? = nil) -> WorkerTranscript.Item {
            WorkerTranscript.Item(itemId: "prompt", type: "user_message", title: nil, text: text,
                status: "completed", createdBy: "user", creationSource: source, runId: "run", position: 0, nextTextOffset: offset)
        }
        let original = item(source: "server", text: raw)
        let rows = WorkerTranscript.rows([original], runs: [], activeRunId: nil, projectBot: true)
        if case .message(let shown) = rows.first { check(shown.text == request); check(shown.id == original.id) }
        else { check(false, "Keep the prompt row after removing the dispatch prefix.") }
        check(original.text == raw, "The local reading copy stays unchanged.")
        check(original.presented(inProjectBot: false).text == raw)
        check(item(source: "web", text: raw).presented(inProjectBot: true).text == raw)
        let prefix = item(source: "server", text: "\(header)\n[{\"threadId\":", offset: 80).presented(inProjectBot: true)
        check(prefix.text == "" && prefix.nextTextOffset == 80, "Do not show partial private metadata or lose pagination.")

        let marker = "[[tot-project-update]]"
        func entry(_ id: String, _ type: String = "assistant_message", _ text: String, status: String = "completed") -> WorkerTranscript.Item {
            WorkerTranscript.Item(itemId: id, type: type, title: nil, text: text, status: status,
                createdBy: "agent", creationSource: "provider", runId: "run", position: nil, nextTextOffset: nil)
        }
        let reply = entry("reply", "assistant_message", "\(marker)\nThe build passed.")
        let local = WorkerTranscript.Echo(id: "follow-up", text: "One more thing", photos: [], afterItem: original.id)
        check(WorkerTranscript.insertEchoes([local], in: [.message(original), .message(reply)], items: [original, reply])
            .map(\.id) == ["prompt", "follow-up", "reply"], "A later reply cannot jump above an unacknowledged project follow-up")
        var delivered = entry("saved-follow-up", "user_message", local.text)
        delivered.clientRequestId = local.id
        delivered.timelineAt = "2026-11-01T10:00:02.000Z"
        var firstPrompt = original
        firstPrompt.timelineAt = "2026-11-01T10:00:01.000Z"
        var laterReply = reply
        laterReply.timelineAt = "2026-11-01T10:00:03.000Z"
        let chronological = WorkerTranscript.rows([firstPrompt, laterReply, delivered], runs: [], activeRunId: nil, projectBot: true)
        check(WorkerTranscript.insertEchoes([local], in: chronological, items: [firstPrompt, laterReply, delivered])
            .map(\.id) == ["prompt", "saved-follow-up", "reply"], "Late project acknowledgment replaces the optimistic row at send time")
        let streaming = entry("streaming", "assistant_message", "\(marker) **Still checking.**", status: "streaming")
        let literal = entry("literal", "assistant_message", "The spelling is \(marker).")
        var coordination = entry("coordination", "assistant_message", "Internal logistics")
        coordination.projectActivityOnly = true
        var attached = entry("attachment", "assistant_message", "")
        attached.attachments = [.init(id: "photo", type: "image", name: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 10)]
        let command = entry("command", "command_execution", "git status", status: "running")
        let visual = WorkerTranscript.Publication(id: "chart", title: "Chart", itemId: "published")
        let latestCommand = entry("latest", "command_execution", "git diff", status: "running")
        let transcript = [original, command, coordination, reply, attached, entry("published", "dynamic_tool", ""),
                          literal, streaming, latestCommand]
        for active in [true, false] {
            let run = WorkerTranscript.Run(runId: "run", status: active ? "running" : "completed", startedAt: nil, completedAt: nil)
            let activeRunId = active ? "run" : nil
            let project = WorkerTranscript.rows(transcript, runs: [run], activeRunId: activeRunId, artifacts: [visual], projectBot: true)
            let worker = WorkerTranscript.rows(transcript, runs: [run], activeRunId: activeRunId, artifacts: [visual])
            check(project.map(\.id) == ["prompt", "reply", "attachment", "visual:chart", "literal", "streaming"],
                "Project chat should keep its messages, attachments and visuals without trace rows. Got \(project.map(\.id))")
            let messages = project.compactMap { row -> WorkerTranscript.Item? in
                if case .message(let item) = row { return item }
                return nil
            }
            check(messages.map(\.text) == [request, "The build passed.", "", literal.text, "**Still checking.**"])
            check(messages[2].attachments == attached.attachments && messages[4].status == "streaming")
            check(worker.contains { row in
                if case .turn(_, let items, let label, let running, _) = row {
                    return items.contains { $0.id == latestCommand.id } && running == active && label == (active ? "Working" : "Worked")
                }
                return false
            }, "Worker threads should still show their working and completed trace rows.")
        }
        check(reply.text == "\(marker)\nThe build passed.", "Presentation must not change stored reply text.")
        print("Project-bot prompt projection and continuation passed")
        print("Project chat keeps messages, attachments and streaming replies without showing worker traces or update markers.")
    }

    @MainActor static func senderAttribution() throws {
        let decoder = JSONDecoder()
        let encoder = JSONEncoder()
        let identities: [(String, MessageSenderIdentity)] = [
            (#"{"kind":"main","name":"Tot"}"#, .main(name: "Tot")),
            (#"{"kind":"worker","name":"Layout worker"}"#, .worker(name: "Layout worker")),
            (#"{"kind":"projectBot","id":"bot-1","name":"Field Notes"}"#, .projectBot(id: "bot-1", name: "Field Notes")),
            (#"{"kind":"persona","id":"scout","name":"Scout"}"#, .persona(id: "scout", name: "Scout")),
            (#"{"kind":"futureKind","name":"Ignored"}"#, .unknown),
            (#"{"kind":"projectBot","name":"Missing id"}"#, .unknown),
        ]
        for (raw, expected) in identities {
            let decoded = try decoder.decode(MessageSenderIdentity.self, from: Data(raw.utf8))
            check(decoded == expected, "Decoded \(decoded) != \(expected)")
            let roundTripped = try decoder.decode(MessageSenderIdentity.self, from: encoder.encode(decoded))
            check(roundTripped == expected, "Round-tripped \(roundTripped) != \(expected)")
        }

        // Alignment rules: in user-writable chats (Main, project, persona) all agent messages align
        // left and only human user messages align right; in worker threads agent prompts stay right.
        check(MessageAlignment.forUserMessage(isAgentMessage: true, isUserWritableThread: true) == .leading)
        check(MessageAlignment.forUserMessage(isAgentMessage: false, isUserWritableThread: true) == .trailing)
        check(MessageAlignment.forUserMessage(isAgentMessage: true, isUserWritableThread: false) == .trailing)
        check(MessageAlignment.forUserMessage(isAgentMessage: false, isUserWritableThread: false) == .trailing)

        let relay = "[T3 Code: the agent in T3 thread \"bot-thread\" sent this message, not the user.]\n\nReady for review"
        let pageJSON = """
        {
          "artifacts": [],
          "hasMore": false,
          "items": [
            {"itemId":"main-handoff","type":"user_message","createdBy":"user","creationSource":"server","status":"completed","position":0,"timelineAt":"2026-12-06T10:00:00Z","senderIdentity":{"kind":"main","name":"Tot"},"senderLabel":"Tot","text":"Forwarded from Main."},
            {"itemId":"bot-handoff","type":"user_message","createdBy":"agent","creationSource":"server","status":"completed","position":1,"timelineAt":"2026-12-06T10:00:01Z","senderIdentity":{"kind":"projectBot","id":"bot-cal","name":"Calendar"},"senderLabel":"Calendar","text":"Assigned from Calendar."},
            {"itemId":"persona-handoff","type":"user_message","createdBy":"agent","creationSource":"mcp","status":"completed","position":2,"timelineAt":"2026-12-06T10:00:02Z","senderIdentity":{"kind":"persona","id":"scout","name":"Scout"},"senderLabel":"Scout","text":"Scout note."},
            {"itemId":"worker-handoff","type":"user_message","createdBy":"agent","creationSource":"mcp","status":"completed","position":3,"timelineAt":"2026-12-06T10:00:03Z","senderIdentity":{"kind":"worker","name":"Layout worker"},"senderLabel":"Layout worker","text":\(String(data: try JSONSerialization.data(withJSONObject: [relay]), encoding: .utf8)!.dropFirst().dropLast())},
            {"itemId":"unknown-handoff","type":"user_message","createdBy":"agent","creationSource":"mcp","status":"completed","position":4,"timelineAt":"2026-12-06T10:00:04Z","text":"Redacted cross-project note."},
            {"itemId":"human-literal","type":"user_message","createdBy":"user","creationSource":"mobile","status":"completed","position":5,"timelineAt":"2026-12-06T10:00:05Z","text":\(String(data: try JSONSerialization.data(withJSONObject: [relay]), encoding: .utf8)!.dropFirst().dropLast())},
            {"itemId":"system-hidden","type":"user_message","createdBy":"system","creationSource":"server","status":"completed","position":6,"timelineAt":"2026-12-06T10:00:06Z","text":"System instruction"},
            {"itemId":"legacy-own-bot","type":"user_message","createdBy":"agent","creationSource":"mcp","status":"completed","position":7,"timelineAt":"2026-12-06T10:00:07Z","senderThreadId":"bot-field-thread","text":"Legacy own project bot."},
            {"itemId":"legacy-foreign","type":"user_message","createdBy":"agent","creationSource":"mcp","status":"completed","position":8,"timelineAt":"2026-12-06T10:00:08Z","senderThreadId":"foreign-secret-thread","text":"Legacy foreign project."}
          ]
        }
        """
        let page = try decoder.decode(WorkerTranscript.Page.self, from: Data(pageJSON.utf8))
        let rows = WorkerTranscript.rows(page.items, runs: [], activeRunId: nil, projectBot: true)
        let messages = rows.compactMap { row -> WorkerTranscript.Item? in
            if case .message(let item) = row { return item }
            return nil
        }
        check(messages.map(\.id) == [
            "main-handoff", "bot-handoff", "persona-handoff", "worker-handoff",
            "unknown-handoff", "human-literal", "legacy-own-bot", "legacy-foreign"
        ], "System user_message is omitted and chronology is preserved")
        check(messages[0].isAgentHandoff && !messages[0].isHumanUser, "Main handoff with server senderIdentity is an agent message")
        check(messages[3].text == "Ready for review", "Relay header stripped on agent handoffs")
        check(messages[5].isHumanUser && !messages[5].isAgentHandoff && messages[5].text == relay,
              "Human literal relay text stays untouched and right-aligned")

        func resolve(_ item: WorkerTranscript.Item) -> ResolvedMessageSender {
            item.resolvedSender(projectId: "proj-field", projectName: "Field Notes",
                                projectBotThreadId: "bot-field-thread", projectBotId: "bot-field",
                                projectIdForBot: { $0 == "bot-cal" ? "proj-cal" : $0 == "bot-field" ? "proj-field" : nil })
        }
        check(resolve(messages[0]) == ResolvedMessageSender(name: "Tot", roleLabel: "Main", avatar: .main))
        check(resolve(messages[1]) == ResolvedMessageSender(name: "Calendar", roleLabel: "Project bot",
                                                            avatar: .projectBot(id: "bot-cal", projectId: "proj-cal", name: "Calendar")))
        check(resolve(messages[2]) == ResolvedMessageSender(name: "Scout", roleLabel: "Persona",
                                                            avatar: .persona(id: "scout", name: "Scout")))
        check(resolve(messages[3]) == ResolvedMessageSender(name: "Layout worker", roleLabel: nil,
                                                            avatar: .worker(projectId: "proj-field", name: "Layout worker")))
        check(resolve(messages[4]) == .unknown, "Missing sender identity falls back to Unknown agent")
        check(resolve(messages[6]) == ResolvedMessageSender(name: "Field Notes", roleLabel: "Project bot",
                                                            avatar: .projectBot(id: "bot-field", projectId: "proj-field", name: "Field Notes")))
        check(resolve(messages[7]) == .unknown, "Unverified foreign legacy senderThreadId never leaks")

        // Worker thread rows preserve agent handoff as a prompt boundary and strip relay headers.
        let workerRows = WorkerTranscript.rows([page.items[3]], runs: [], activeRunId: nil, projectBot: false)
        if case .message(let workerPrompt) = workerRows.first {
            check(workerPrompt.isAgentHandoff && workerPrompt.text == "Ready for review")
        } else { check(false, "Worker thread must retain agent handoff prompt") }

        // Main chat: agent messages become .agent rows (never .user), preserve chronology and follow-ups,
        // and fall back to Unknown agent for foreign or generic-brief threads.
        let mainHuman = ChatMessage(id: "m-human", role: "user", text: "Check status",
                                    work_id: "w1", run_id: nil, created_at: "2026-12-06T10:00:00Z", photos: nil)
        let mainAgent = ChatMessage(id: "m-agent", role: "agent", text: relay,
                                    work_id: nil, run_id: nil, created_at: "2026-12-06T10:00:01Z", photos: nil,
                                    createdBy: "agent", senderThreadId: "bot-field-thread")
        let mainForeign = ChatMessage(id: "m-foreign", role: "agent", text: "Private update",
                                      work_id: nil, run_id: nil, created_at: "2026-12-06T10:00:02Z", photos: nil,
                                      createdBy: "agent", senderThreadId: "foreign-thread")
        let mainFollowUp = ChatMessage(id: "m-followup", role: "user", text: "Thanks",
                                       work_id: "w2", run_id: nil, created_at: "2026-12-06T10:00:03Z", photos: nil)
        let mainReply = ChatMessage(id: "m-reply", role: "assistant", text: "Done",
                                    work_id: "w2", run_id: "r2", created_at: "2026-12-06T10:00:04Z", photos: nil)
        check(mainAgent.isAgentMessage && mainAgent.visibleText == "Ready for review")
        let projected = ConversationInput(optimistic: [:], older: [], recent: [mainHuman, mainFollowUp, mainReply],
                                          replies: [], thread: [mainHuman, mainAgent, mainForeign, mainFollowUp, mainReply],
                                          activity: [:]).project()
        let kinds = projected.rows.compactMap { row -> String? in
            switch row {
            case .user(let m): "user:\(m.id)"
            case .agent(let m): "agent:\(m.id)"
            case .response(_, let ms): "reply:\(ms[0].id)"
            default: nil
            }
        }
        check(kinds == ["user:m-human", "agent:m-agent", "agent:m-foreign", "user:m-followup", "reply:m-reply"],
              "Main chat keeps agent messages distinct from user messages in exact chronology. Got \(kinds)")
        func resolveMain(_ message: ChatMessage) -> ResolvedMessageSender {
            message.resolvedMainSender(
                mainThreadId: "main-thread", mainName: "Tot",
                personaByThread: { $0 == "scout-thread" ? ("scout", "Scout") : nil },
                projectBotByThread: { $0 == "bot-field-thread" ? ("bot-field", "proj-field", "Field Notes") : nil },
                workerByThread: { $0 == "generic-worker" ? ("proj-field", "Act as the reviewer for this task.") : nil },
                projectIdForBot: { _ in nil }
            )
        }
        check(resolveMain(mainAgent) == ResolvedMessageSender(name: "Field Notes", roleLabel: "Project bot",
                                                              avatar: .projectBot(id: "bot-field", projectId: "proj-field", name: "Field Notes")))
        check(resolveMain(mainForeign) == .unknown)
        let genericWorker = ChatMessage(id: "m-generic", role: "agent", text: "Hi", work_id: nil, run_id: nil,
                                        created_at: "2026-12-06T10:00:02Z", photos: nil,
                                        createdBy: "agent", senderThreadId: "generic-worker")
        check(resolveMain(genericWorker) == .unknown, "Generic brief titles are never shown as worker names")
        print("Sender attribution, alignment, privacy fallbacks and chronology passed")
    }

    @MainActor static func fidelity() throws {
        try activeTasks()
        try projectActivity()
        try projectBotText()
        try senderAttribution()
        try threadCards()
        let grant = ConnectionRecord(endpoint: "https://tot.example", instanceId: "i", origin: "https://tot.example",
                                     deviceId: "device", accessToken: "fixture-not-a-token", expiresAt: 2000, scopes: ["read", "chat:write"])
        let readOnly = ConnectionRecord(endpoint: grant.endpoint, instanceId: "i", origin: grant.origin,
                                        deviceId: "device", accessToken: "fixture-not-a-token", expiresAt: 2000, scopes: ["read"])
        func eligibility(_ connection: ConnectionRecord?, verified: Bool = true, pairing: Bool = false,
                         busy: Bool = false, uploading: Bool = false, pending: Bool = false,
                         text: String = "Hello", photos: Int = 0) -> SendAvailability {
            .evaluate(connection: connection, verifiedHost: verified, pairingRequired: pairing,
                      busy: busy, uploading: uploading, pending: pending, text: text, photos: photos)
        }
        // A healthy authenticated HTTP projection permits submission while SSE reconnects.
        // No display-phase string and no running-worker flag can silently disable it.
        check(eligibility(grant) == .ready)
        let persistent = ConnectionRecord(endpoint: grant.endpoint, instanceId: grant.instanceId, origin: grant.origin,
                                          deviceId: grant.deviceId, accessToken: grant.accessToken, expiresAt: nil, scopes: grant.scopes)
        check(eligibility(persistent) == .ready)
        let decoded = try JSONDecoder().decode(ConnectionRecord.self, from: JSONEncoder().encode(persistent))
        check(decoded.expiresAt == nil && decoded.deviceId == grant.deviceId)
        let client = BackendClient(record: grant)
        defer { client.close() }
        let request = try client.request("/api/state")
        check(request.value(forHTTPHeaderField: "X-Tot-Instance") == grant.instanceId)
        check(eligibility(nil).reason != nil)
        check(eligibility(readOnly).reason?.contains("read-only") == true)
        check(eligibility(grant, pairing: true).reason != nil)
        check(eligibility(grant, verified: false).reason != nil)
        check(eligibility(grant, pending: true).reason?.contains("receipt") == true)
        check(eligibility(grant, busy: true).reason != nil && eligibility(grant, uploading: true).reason != nil)
        check(eligibility(grant, text: "  \n") == .empty)
        check(eligibility(grant, text: "", photos: 1) == .ready)
        check(eligibility(grant, text: String(repeating: "🦉", count: 15001)).reason?.contains("30,000") == true)
        let submission = ComposerDraft.Submission(id: "stable-id", text: "Hello\nworld", photos: ["photo-id"], replyTo: nil)
        let payload = submission.payload
        check(payload["id"] as? String == "stable-id" && payload["text"] as? String == "Hello\nworld")
        check(payload["photos"] as? [String] == ["photo-id"] && payload.count == 4)
        check(payload["clientBrowser"] as? String == "none", "Native requests use the host's background browser, like the web app.")
        let restored = try JSONDecoder().decode(ComposerDraft.Submission.self, from: JSONEncoder().encode(submission))
        check(restored.payload["id"] as? String == "stable-id", "Retry retains the exact id accepted by /api/message.")
        print("Send eligibility: authenticated HTTP, scopes, expiry, pending receipt, upload, UTF-16 limit, stable submission payload: passed")

        let reply = ComposerDraft.Submission(id: "stable-id", text: "Yes", photos: [], replyTo: "assistant-1")
        check(reply.payload["replyTo"] as? String == "assistant-1" && reply.payload.count == 5, "/api/message takes a reply message id string.")
        let task = TaskReference(taskId: "work-1", title: "Fix <dock>", projectId: nil, project: "Tot", workIds: ["work-1"], threadIds: [])
        let wire = TaskReference.attach("Check this ", task)
        check(wire.hasPrefix("Check this \n\n<tot-task-reference>{") && wire.hasSuffix("}</tot-task-reference>"))
        check(wire.contains(#"Fix \u003cdock>"#), "Like the web, < in the reference JSON is escaped.")
        check(TaskReference.split(wire).reference == task && TaskReference.split(wire).text == "Check this")
        check(TaskReference.attach("", task).hasPrefix("\n\n<tot-task-reference>"), "Attachment-only drafts keep the web suffix shape.")
        check(TaskReference.split("plain <tot-task-reference>not json</tot-task-reference>").reference == nil)
        var draft = ComposerDraft(); draft.reply = .init(messageId: "assistant-1", excerpt: "Hi"); draft.task = task
        let saved = try JSONDecoder().decode(ComposerDraft.self, from: JSONEncoder().encode(draft))
        check(saved.reply == draft.reply && saved.task == task, "Reply and task references persist with the draft.")
        let older = try JSONDecoder().decode(ComposerDraft.self, from: Data(#"{"text":"old","photos":[]}"#.utf8))
        check(older.task == nil && older.reply == nil, "Drafts saved before references still load.")
        print("References: reply id payload, web task suffix round trip, draft persistence: passed")

        let document = MarkdownDocument("# Heading\n\n> **Quoted** [link](https://tot.example)\n>\n> second paragraph\n\n```swift\nlet literal = \"**not emphasis**\"\n```\n\n- item\n- two")
        check(document.blocks.count == 4)
        check(document.blocks[0].kind == .heading(1, "Heading"))
        if case .quote(let children) = document.blocks[1].kind {
            check(children.count == 2)
            check(children[0].kind == .paragraph("**Quoted** [link](https://tot.example)"))
        } else { check(false, "Quote markers must become a quote block.") }
        check(document.blocks[2].kind == .code("swift", "let literal = \"**not emphasis**\""))
        check(document.blocks[3].kind == .list(["• item", "• two"]))
        check(MarkdownDocument("```\npartial streamed code").blocks[0].kind == .code("", "partial streamed code"))
        let inline = try AttributedString(markdown: "[Host](https://tot.example) and `code`", options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        check(inline.runs.contains { $0.link?.absoluteString == "https://tot.example" })
        print("Markdown: block quote separation, headings, literal fenced and partial streamed code, lists, native links: passed")

        let facts = #"{"type":"facts","title":"Week 11 injury update","rows":[{"label":"Bijan Robinson","value":"Questionable"}],"source":{"label":"ESPN","url":"https://espn.com"}}"#
        let resultReply = "Here is the update.\n\n```tot-result\n\(facts)\n```\n\nStart **Bijan** if he plays.\n\n```json\n{\"literal\": true}\n```"
        let segments = ResultSegment.split(resultReply)
        check(segments.count == 3, "Prose, card and later prose with genuine code keep their order")
        if case .card(let card) = segments[1] { check(card.title == "Week 11 injury update") } else { check(false, "A valid tot-result block is a native card") }
        if case .markdown(let code) = segments[2] { check(code.hasPrefix("Start **Bijan**") && code.contains("```json")) } else { check(false, "Other fenced code stays Markdown") }
        check(ResultSegment.split("Before\n\n```tot-result\n{\"type\":\"facts\"}\n```") == [.markdown("Before")], "Invalid presentation data is hidden, not shown as code")
        check(ResultSegment.split("Streaming\n\n```tot-result\n{\"type\":\"fa") == [.markdown("Streaming")], "A still-streaming block stays hidden")
        check(ResultSegment.split("````md\n```tot-result\n\(facts)\n```\n````").count == 1, "An example inside a longer fence stays literal")
        check(!ResultSegment.prose(resultReply).contains("tot-result"))
        check(TotResultCard(json: #"{"type":"score","league":"NFL","status":"final","teams":[{"name":"A","score":116.6},{"name":"B","score":98.25}],"source":{"label":"Sleeper"}}"#) != nil)
        check(TotResultCard(json: #"{"type":"score","league":"NFL","status":"final","teams":[{"name":"A","score":null},{"name":"B","score":3}],"source":{"label":"Sleeper"}}"#) == nil, "A final score needs both scores")
        check(TotResultCard(json: #"{"type":"agenda","title":"Today","timeZone":"America/New_York","events":[{"title":"Standup","allDay":null}],"source":{"label":"Calendar"}}"#) != nil)
        check(TotResultCard(json: #"{"type":"facts","title":"x","rows":[{"label":"a","value":"b"}],"source":{"label":"s","url":"http://insecure.example"}}"#) == nil, "Source links must be HTTPS")
        print("Result cards: shared contract shapes, ordering, hidden invalid or streaming blocks, literal code: passed")

        let sample = #"{"instanceId":"i","messages":[],"preferences":{},"selection":{"providerId":"codex","modelId":"sol","options":{"reasoningEffort":"low","fastMode":true}},"coordinator":{"backend":"tot-t3","composerCatalog":{"providers":[{"providerInstanceId":"codex","models":[{"id":"sol","label":"Sol","options":[{"id":"reasoningEffort","label":"Reasoning","type":"select","options":[{"id":"low","label":"Low"}],"currentValue":"low"}]}]}]}}}"#
        let state = try JSONDecoder().decode(BackendState.self, from: Data(sample.utf8))
        check(state.selection?.options?["fastMode"] == .flag(true))
        check(state.coordinator?.composerCatalog?.providers.first?.models.first?.options?.first?.options?.first?.id == "low")
        print("Composer catalog: exact host model IDs, string and boolean settings: passed")
    }

    @MainActor static func threadCards() throws {
        let hash = String(repeating: "a", count: 40)
        let result = ChatMessage(id: "tot-chat-message:env:tot-fact:\(hash)", role: "assistant", text: "**Worker update** · Run completed · Tot: Native cards\n\nImplemented the native cards.\n\n**Handoff**\nPrivate execution details\n_Reported by the worker._", work_id: "w", run_id: "shared", created_at: "2026-10-31T10:00:00Z", photos: nil)
        check(result.sourceID == "tot-fact:\(hash)")
        let card = WorkerResult(result)
        check(card?.status == "Finished" && card?.result == "Implemented the native cards.")
        check(card?.compactPreview == nil)
        var detailed = result
        let lead = "The Polls page is centred. I checked it on desktop and mobile."
        let handoff = "The fix is committed locally on pre-release as ed5c231."
        let notes = String(repeating: "The shared layout puts the title and page in one column. ", count: 8)
        detailed.text = "**Worker update** · Run completed · Tot: Native cards\n\n\(lead) \(handoff)\n\n\(notes)"
        let compact = WorkerResult(detailed)
        check(compact?.compactPreview == lead)
        check(compact?.result.contains(handoff) == true)

        var quoted = result
        quoted.text = "**Worker update** · Run completed · Tot: Native cards\n\n> Installed the update.\n>\n> The remaining check needs a device.\n_Reported by the worker._"
        check(WorkerResult(quoted)?.result == "Installed the update.\n\nThe remaining check needs a device.", "Remove every generated quote prefix, as desktop does, so result details remain readable")
        var ordinary = result
        ordinary.text = "worker t3 thread send is text the user asked about"
        check(WorkerResult(ordinary) == nil)
        let plain = ChatMessage(id: "ordinary", role: "assistant", text: result.text, work_id: nil, run_id: nil, created_at: result.created_at, photos: nil)
        check(WorkerResult(plain) == nil, "Quoted report markup is not a server fact")
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":"task","title":"Native cards","state":"ready-to-test","result":"Native cards are ready.","chatMessages":["tot-fact:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],"chatRuns":["shared"],"threads":[{"threadId":"worker","environmentId":"exact-env","title":"Native cards","status":"completed"}]}"#.utf8))
        let later = ChatMessage(id: "later", role: "assistant", text: "Unrelated shared-run reply", work_id: nil, run_id: "shared", created_at: "2026-10-31T10:01:00Z", photos: nil)
        check(task.conversationHost(in: [result, later]) == result.id, "An exact result wins over a shared run")
        check(task.workers.first?.reference.environmentId == "exact-env")
        let active = try JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":"active","title":"Active work","state":"working","activity":"Still working","chatRuns":["shared"]}"#.utf8))
        check(active.conversationHost(in: [result, later]) == nil, "Active work stays in the dock")
        let fallback = try JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":"fallback","title":"Result","state":"done","result":"Ready","chatRuns":["shared"]}"#.utf8))
        check(fallback.conversationHost(in: [result]) == fallback.conversationHost(in: [result, later]), "Unrelated later replies must not move a result card")
        check(TaskSummary.plainSummary("**Hex** research: see [the report](https://hex.example/r) for details") == "Hex research: see the report for details", "Task previews never show Markdown furniture")
        let unnamed = try JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":"hex","title":"Research","project":"","state":"done","label":"Done","activity":"Found **three** sources"}"#.utf8))
        check(unnamed.outcomeStatus == "Done" && unnamed.outcomeChanged == "Found three sources")
        var live = LiveThread()
        func apply(_ text: String) throws { check(live.apply(try JSONDecoder().decode(LiveThread.Frame.self, from: Data(text.utf8)))) }
        try apply(#"{"type":"snapshot","runs":[{"id":"r","status":"running"}],"replies":[],"activity":[]}"#)
        check(live.coordinatorWorking)
        try apply(#"{"type":"reply","reply":{"id":"reply","runId":"r","text":"Answer","streaming":false,"createdAt":"2026-10-31T10:00:00Z"}}"#)
        check(!live.coordinatorWorking)
        try apply(#"{"type":"activity","activity":{"itemId":"tool","runId":"r","type":"dynamic_tool","title":"worker t3 thread send","createdAt":"2026-10-31T10:00:01Z"}}"#)
        check(live.coordinatorWorking && live.activity.allSatisfy { !$0.isTranscriptActivity })
        try apply(#"{"type":"run","run":{"id":"r","status":"completed"}}"#)
        check(!live.coordinatorWorking)
        print("Native thread cards: exact result/run ownership, environment, fact provenance and working-pill transitions passed")
    }
    @MainActor static func publicMessageSync() throws {
        let first = ChatMessage(id: "first", role: "assistant", text: "First paragraph", work_id: "work", run_id: "run", created_at: "2026-11-02T01:30:30Z", photos: nil)
        let user = ChatMessage(id: "steer", role: "user", text: "One more thing", work_id: "steer", run_id: nil, created_at: "2026-11-02T01:30:31Z", photos: nil)
        let latest = ChatMessage(id: "latest", role: "assistant", text: "Latest answer", work_id: "work", run_id: "run", created_at: "2026-11-02T01:30:35Z", photos: nil)
        let rows = ConversationRow.build(messages: [first, user, latest], activityStarts: [:])
        check(rows.firstIndex { $0.contains(message: user.id) }! < rows.firstIndex { $0.contains(message: latest.id) }!, "A reply after a steering message must stay after that message")
        // A reply cut short by the steer can become durable after the answer that replaced it.
        let late = ConversationInput(optimistic: [:], older: [], recent: [user, latest, first], replies: [], thread: [], activity: [:]).project().rows
        check(late == rows, "A late-durable reply cut short by a steer keeps its place above the steer")
        let promoted = ConversationInput(optimistic: [:], older: [], recent: [user, latest, first], replies: [],
                                         thread: [first, latest, user], activity: [:]).project().rows
        check(promoted == rows, "A queued follow-up keeps its send position when its provider item is finally recorded")
        let sameTime = user.created_at
        let tiedUser = ChatMessage(id: "z-input", role: "user", text: "Follow-up", work_id: nil, run_id: nil,
                                   created_at: sameTime, position: 20, photos: nil)
        let tiedReply = ChatMessage(id: "a-output", role: "assistant", text: "Answer", work_id: nil, run_id: nil,
                                    created_at: sameTime, position: 21, photos: nil)
        let tied = ConversationInput(optimistic: [:], older: [tiedUser], recent: [tiedReply], replies: [],
                                      thread: [], activity: [:]).project()
        check(tied.messages.map(\.id) == [tiedUser.id, tiedReply.id], "Timestamp ties use durable history order, not message ID")
        let persona = ChatMessage(id: "tot-chat-message:native:act-as-reply:run", role: "assistant", text: "[[act-as:fantasy]]\n\nTeam review", work_id: nil, run_id: nil, created_at: "2026-11-02T05:04:57Z", photos: nil)
        check(persona.visibleText == "Team review", "Persona attribution must not leak its wire marker into the answer")
        let history = ConversationHistory.reconcile(previous: [first, user], recent: [latest], older: [], cursor: "before-first", recentCursor: "before-latest")
        check(history.cursor == "before-latest", "Reconnect must bridge a missed window rather than page before the old one")
        check(Set(history.older.map(\.id)) == ["first", "steer"])
        let overlap = ConversationHistory.reconcile(previous: [first, user], recent: [user, latest], older: [first], cursor: "already-loaded", recentCursor: "before-user")
        check(overlap.cursor == "already-loaded", "Overlapping refresh preserves already paged history")
        check(overlap.older.count == 1, "Retained history never duplicates a message")
        check(persona.personaReply?.id == "fantasy")
        print("Public native messages: chronological steering replies and persona content passed")
    }

    @MainActor static func completionRows() throws {
        let opening = ChatMessage(id: "opening", role: "assistant", text: "Working on the accepted task.", work_id: "original-task", run_id: "initial-run", created_at: "2026-10-31T17:14:46Z", photos: nil)
        let followup = ChatMessage(id: "followup", role: "user", text: "My phone is unlocked.", work_id: "followup-work", run_id: nil, created_at: "2026-10-31T20:51:00Z", photos: nil)
        let answer = ChatMessage(id: "answer", role: "assistant", text: "Continuing the phone check.", work_id: "followup-work", run_id: "followup-run", created_at: "2026-10-31T20:51:01Z", photos: nil)
        let fact = ChatMessage(id: "tot-chat-message:env:tot-fact:" + String(repeating: "a", count: 40), role: "assistant", text: "**Worker update** · Run completed · Tot: Native cards\n\nBuild 48 is installed.\n_Reported by the worker._", work_id: "original-task", run_id: nil, created_at: "2026-10-31T20:58:53Z", photos: nil)
        let before = ConversationRow.build(messages: [opening, followup, answer], activityStarts: [:])
        let live = ConversationRow.build(messages: [opening, followup, answer, fact], activityStarts: [:])
        let factRow = live.firstIndex { $0.contains(message: fact.id) }!
        let answerRow = live.firstIndex { $0.contains(message: answer.id) }!
        check(factRow > answerRow, "A finished worker fact belongs at its own canonical time, not the original task response four hours earlier")
        check(live[factRow].id == "message:\(fact.id)", "A completion has its own stable message identity")
        check(before.filter { if case .day = $0 { false } else { true } }.allSatisfy { row in live.contains { $0.id == row.id } }, "Appending a result retains existing row identities")
        let payload: [String: Any] = ["instanceId": "fixture", "preferences": [:], "messages": try JSONSerialization.jsonObject(with: JSONEncoder().encode([opening, followup, answer, fact]))]
        let state = try JSONDecoder().decode(BackendState.self, from: JSONSerialization.data(withJSONObject: payload))
        let restored = ConversationRow.build(messages: state.messages, activityStarts: [:])
        check(restored == live, "Restored history and the live snapshot must place the same completion identically")
        check(WorkerResult(fact)?.summary == "Build 48 is installed.")
        check(WorkerResult(fact)?.requestTitle(savedTitle: "Install Build 48", project: "Tot") == "Install Build 48")
        check(WorkerResult(fact)?.requestTitle(savedTitle: nil, project: "Tot") == "Native cards")
        var proof = ChatMessage(id: "tot-chat-message:env:tot-proof:" + String(repeating: "a", count: 40), role: "assistant", text: "**Proof** · Tot: Wait, what", work_id: "original-task", run_id: nil, created_at: fact.created_at, photos: nil)
        check(!proof.hasContent, "Generated proof logs do not render as chat messages")
        proof.artifacts = [.init(id: "user-result", title: "Screenshot")]
        check(proof.hasContent && proof.visibleText.isEmpty, "Published attachments survive proof text filtering")
        let prose = ChatMessage(id: "authored", role: "assistant", text: proof.text, work_id: nil, run_id: nil, created_at: fact.created_at, photos: nil)
        check(prose.hasContent, "Ordinary conversational proof text remains visible")
        print("Completion chronology: live and restored runless worker facts follow newer conversation, preserve message identity and expose summaries: passed")
    }

    @MainActor static func completionState() throws {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        let raw = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let expected = (raw["messages"] as! [[String: Any]]).filter { ($0["id"] as? String ?? "").contains(":tot-fact:") }
        check(!expected.isEmpty, "Use the current host's existing worker facts")
        let state = try JSONDecoder().decode(BackendState.self, from: data)
        let facts = state.messages.filter { WorkerResult($0) != nil }
        check(facts.count == expected.count, "No server worker completion may be silently dropped while decoding history")
        let rows = ConversationRow.build(messages: state.messages, activityStarts: [:])
        for fact in facts {
            let row = rows.first { $0.contains(message: fact.id) }
            check(row?.id == "message:\(fact.id)", "Each actual host completion must own its chronological row")
        }
        let at = rows.compactMap { row -> String? in
            if case .workerResult(let message) = row { message.created_at } else { nil }
        }
        check(at == facts.map(\.created_at).sorted(), "Native completion order must retain the actual host chronology")
        print("Actual host current window and earlier history: \(facts.count) worker completions decoded, distinct chronological cards and summaries preserved: passed")
    }

}
