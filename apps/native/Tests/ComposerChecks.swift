import Foundation
import UniformTypeIdentifiers

extension ProtocolChecks {
    static func droppedAttachments() async throws {
        let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=")!
        let picked = try ImagePreparation.attachment(png, name: "Photo")
        check(picked.name == "Photo.jpg" && picked.mime == "image/jpeg")
        check(picked.data.starts(with: [0xff, 0xd8, 0xff]), "A screenshot picked from Photos must not send PNG bytes as JPEG.")
        let image: DroppedAttachment
        do { image = try await DroppedAttachment(importing: png, contentType: .png) }
        catch { throw TotError.message("Screenshot PNG transfer failed: \(error)") }
        check(image.data == png && image.file == nil, "A screenshot PNG must import as image data.")
        let prepared = try image.preparedForUpload(imageName: "Dropped image")
        check(prepared.name == "Dropped image.jpg" && prepared.mime == "image/jpeg")
        check(prepared.data.starts(with: [0xff, 0xd8, 0xff]), "Image bytes must match the upload MIME.")

        let jpeg = try await DroppedAttachment(importing: prepared.data, contentType: .jpeg)
        let jpegUpload = try jpeg.preparedForUpload(imageName: "Another image")
        check(jpegUpload.mime == "image/jpeg" && jpegUpload.data.starts(with: [0xff, 0xd8, 0xff]))

        let photoFile = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".png")
        try png.write(to: photoFile)
        defer { try? FileManager.default.removeItem(at: photoFile) }
        let pickedFile = try ImagePreparation.attachment(fileAt: photoFile)
        check(pickedFile.name == photoFile.deletingPathExtension().lastPathComponent + ".jpg")
        check(pickedFile.mime == "image/jpeg" && pickedFile.data.starts(with: [0xff, 0xd8, 0xff]))
        let fileImage = try await DroppedAttachment(importing: photoFile, contentType: .item)
        defer { fileImage.discardCopy() }
        let fileImageUpload = try fileImage.preparedForUpload(imageName: "Dropped image")
        check(fileImageUpload.name.hasSuffix(".jpg"))
        check(fileImageUpload.mime == "image/jpeg" && fileImageUpload.data.starts(with: [0xff, 0xd8, 0xff]))

        let input = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".txt")
        try Data("A dropped local file".utf8).write(to: input)
        defer { try? FileManager.default.removeItem(at: input) }
        let file: DroppedAttachment
        do { file = try await DroppedAttachment(importing: input, contentType: .plainText) }
        catch { throw TotError.message("Local file transfer failed: \(error)") }
        check(file.file != input && file.data == nil, "A file drop must retain its own copy after the provider releases it.")
        if let copy = file.file {
            let preparedFile = try file.preparedForUpload(imageName: "Unused")
            check(preparedFile.name == input.lastPathComponent && preparedFile.mime == "text/plain")
            check(preparedFile.data == Data("A dropped local file".utf8))
            file.discardCopy()
            check(!FileManager.default.fileExists(atPath: copy.path) && FileManager.default.fileExists(atPath: input.path))
        }
        print("Picked and dropped photos stay image attachments with matching bytes and MIME. A local text file stays a file and only its temporary copy is removed.")
    }

    @MainActor static func sentPhotoProjection() throws {
        let uploaded = Photo(id: "upload", type: "image", name: "One.jpg", mimeType: "image/jpeg", sizeBytes: 8, url: "/api/photo?id=upload")
        let second = Photo(id: "upload-two", type: "image", name: "Two.jpg", mimeType: "image/jpeg", sizeBytes: 9, url: "/api/photo?id=upload-two")
        let stored = Photo(id: "native-image", type: "image", name: "One.jpg", mimeType: "image/jpeg", sizeBytes: 8, url: "", threadAttachment: true)
        let storedTwo = Photo(id: "native-two", type: "image", name: "Two.jpg", mimeType: "image/jpeg", sizeBytes: 9, url: "", threadAttachment: true)
        let echo = ChatMessage(id: "message", role: "user", text: "Keep this caption", work_id: nil, run_id: nil,
                               created_at: "2026-11-26T10:00:00Z", photos: [uploaded, second], localEcho: true)
        var saved = echo
        saved.photos = []; saved.localEcho = nil
        func project(_ local: [String: ChatMessage], _ recent: [ChatMessage], _ thread: [ChatMessage]) -> [ChatMessage] {
            ConversationInput(optimistic: local, older: [], recent: recent, replies: [], thread: thread, activity: [:]).project().messages
        }
        check(project([echo.id: echo], [saved], [saved]).first?.photos == [uploaded, second])
        saved.photos = [stored]; saved.text = ""
        check(!saved.hasUserContent(from: echo))
        let partial = project([echo.id: echo], [saved], [saved])
        check(partial.count == 1 && partial[0].photos == [uploaded, second] && partial[0].text == "Keep this caption")
        saved.photos = [stored, storedTwo]; saved.text = echo.text
        check(saved.hasUserContent(from: echo))
        let confirmed = project([echo.id: echo], [], [saved])
        check(confirmed.count == 1 && confirmed[0].photos == [stored, storedTwo] && confirmed[0].localEcho != true)
        saved.text = ""
        check(project([:], [], [saved]).first?.photos == [stored, storedTwo])
        check(try JSONDecoder().decode(ChatMessage.self, from: JSONEncoder().encode(saved)) == saved)

        let json = """
            {"items":[
                {"itemId":"sent","clientRequestId":"stable-send","type":"user_message","position":0,"text":"Keep this caption",
                 "attachments":[{"id":"native+one","name":"One.jpg","type":"image","mimeType":"image/jpeg","sizeBytes":8},
                                {"id":"native-two","name":"Two.png","type":"image","mimeType":"image/png","sizeBytes":9}]},
                {"itemId":"read","type":"command_execution","position":1,"runId":"run","text":"Check"},
                {"itemId":"received","type":"assistant_message","position":2,"runId":"run","text":"",
                 "attachments":[{"id":"received-png","name":"Received.png","type":"image","mimeType":"image/png","sizeBytes":10}]}
            ]}
            """
        let page = try JSONDecoder().decode(WorkerTranscript.Page.self, from: Data(json.utf8))
        let outgoing = WorkerTranscript.Echo(id: "stable-send", text: echo.text, photos: [uploaded, second])
        var receipt = page.items[0]
        receipt.attachments = receipt.attachments.map { Array($0.prefix(1)) }
        check(!outgoing.isAcknowledged(by: receipt), "A partial page cannot clear the outstanding previews.")
        receipt = page.items[0]; receipt.text = nil
        check(!outgoing.isAcknowledged(by: receipt), "An attachment-only receipt cannot clear the caption.")
        check(outgoing.isAcknowledged(by: page.items[0]))
        check(!outgoing.isAcknowledged(by: page.items[2]))

        let reloaded = try JSONDecoder().decode(WorkerTranscript.Page.self, from: JSONEncoder().encode(page))
        let worker = WorkerReference(threadId: "project:thread", environmentId: "exact-host", title: "", status: "")
        let previews = reloaded.items[0].previews(in: worker)
        check(previews.map(\.mimeType) == ["image/jpeg", "image/png"])
        check(previews.first?.url == "/api/agent?threadId=project:thread&itemId=sent&attachmentId=native%2Bone&environmentId=exact-host")
        let rows = WorkerTranscript.rows(reloaded.items, runs: [], activeRunId: nil)
        check(rows.compactMap { if case .message(let item) = $0 { item.id } else { nil } } == ["sent", "received"],
              "An image-only reply stays out of the collapsed work log.")
        print("Mixed sends preserve both images and text until confirmation; image-only history and typed attachment URLs survive reload.")
    }

    static func unreadBoundary() {
        var replies = UnreadReplyBoundary()
        replies.observe(["existing"])
        check(replies.first == nil)
        replies.observe(["old history", "existing", "first arrival", "second arrival"])
        check(replies.first == "first arrival")
        replies.observe(["old history", "existing"])
        replies.observe(["earliest history", "old history", "existing", "first arrival", "second arrival"])
        check(replies.first == "first arrival", "Reload and paging must not move the marker to another reply.")
        replies.setActive(true)
        check(replies.first == nil)
        replies.observe(["existing", "first arrival", "second arrival", "while focused"])
        replies.setActive(false)
        replies.observe(["existing", "first arrival", "second arrival", "while focused"])
        check(replies.first == nil)
        replies.observe(["while focused", "after focus"])
        check(replies.first == "after focus")
        replies.markRead()
        replies.observe(["while focused", "after focus"])
        check(replies.first == nil)
        replies.observe(["new window one", "new window two"])
        check(replies.first == "new window one")
        print("Unread boundary handles ordered arrivals, history insertion, focus, scroll-to-latest and bounded-window catch-up.")
    }

    @MainActor static func directSteeringReceipts() throws {
        let target = ConversationTarget(environmentId: "paired-host", threadId: "main-chat")
        let editor = ComposerState()
        editor.text = "First"
        editor.beginSubmission(id: "start", conversation: target)
        editor.parkSubmission()
        editor.text = "Correction"
        editor.beginSubmission(id: "steer", conversation: target, steerRunId: "active-run")
        editor.parkSubmission()
        editor.text = "Next draft"

        check(editor.outbox.allSatisfy { $0.createdAt?.hasSuffix("Z") == true && NativeTimestampParser.parse($0.transcriptTimestamp) != nil })
        var legacy = editor.outbox[0]
        legacy.createdAt = "2026-11-19T12:34:56.789"
        check(legacy.transcriptTimestamp == "2026-11-19T12:34:56.789Z")

        let restored = ComposerState(try JSONDecoder().decode(ComposerDraft.self, from: JSONEncoder().encode(editor.snapshot)))
        check(restored.pending == nil && restored.outbox.map(\.id) == ["start", "steer"])
        check(restored.outbox.allSatisfy { $0.conversation == target })
        check(restored.outbox.last?.steerRunId == "active-run")
        restored.forget(["steer"])
        check(restored.outbox.map(\.id) == ["start"] && restored.text == "Next draft")
        // A receipt or run can arrive before the bounded thread supplies the bubble's text.
        let echoes = editor.outbox.map {
            ChatMessage(id: $0.id, role: "user", text: $0.text, work_id: $0.id, run_id: nil,
                        created_at: $0.createdAt!, photos: nil, localEcho: true)
        }
        let local = Dictionary(uniqueKeysWithValues: echoes.map { ($0.id, $0) })
        var remote = echoes
        for i in remote.indices {
            remote[i].localEcho = nil
            remote[i].text = ""
        }
        func projected(_ recent: [ChatMessage], _ thread: [ChatMessage]) -> [ChatMessage] {
            ConversationInput(optimistic: local, older: [], recent: recent, replies: [], thread: thread,
                              activity: [:]).project().messages
        }
        check(projected(remote, remote).map(\.text) == ["First", "Correction"])
        remote[0].text = "First"
        remote[1].text = "Correction"
        let confirmed = projected([], remote)
        check(confirmed.map(\.id) == ["start", "steer"] && confirmed.allSatisfy { $0.localEcho != true })
        print("Independent direct-send and steering receipts survived restoration and an out-of-order acknowledgement")
    }

    @MainActor static func interruptedPhoto() throws {
        let old = Photo(id: "expired", type: "image", name: "Photo", mimeType: "image/jpeg", sizeBytes: 8, url: "/api/photo?id=expired")
        let fresh = Photo(id: "fresh", type: old.type, name: old.name, mimeType: old.mimeType, sizeBytes: old.sizeBytes, url: "/api/photo?id=fresh")
        let previous = ComposerDraft.Submission(id: "old-send", text: "Look", photos: [old.id], replyTo: "reply", photoPreviews: [old])
        let editor = ComposerState(.init(text: "Next draft", pending: previous, pendingSeparated: true))
        editor.parkSubmission()
        check(editor.text == "Next draft" && editor.pending == nil && editor.outbox.first?.photos == [old.id])
        editor.beginSubmission(id: "new-send")
        editor.parkSubmission()
        editor.resumeSubmission(previous.id)
        editor.replacePendingPhotos([fresh])
        let restored = ComposerState(try JSONDecoder().decode(ComposerDraft.self, from: JSONEncoder().encode(editor.snapshot)))
        check(restored.pending?.id == previous.id && restored.pending?.photos == [fresh.id] && restored.pending?.replyTo == "reply")
        restored.parkSubmission(needsAttachment: true)
        check(restored.outbox.last?.needsAttachment == true && restored.pending == nil)
        restored.forget([previous.id])
        check(restored.outbox.map(\.id) == ["new-send"])
        print("Interrupted iPhone photo recovery passed")
    }

    @MainActor static func composerRecovery() async throws {
        var saved = ComposerDraft()
        saved.text = "Keep this exact message"
        saved.reply = .init(messageId: "assistant", excerpt: "A reply")
        let editor = ComposerState(saved)
        editor.beginSubmission(id: "outgoing-stable-id")
        check(editor.text.isEmpty && editor.pending?.text == "Keep this exact message")
        editor.text = "A separate next draft"
        let recovery = try JSONDecoder().decode(ComposerDraft.self, from: JSONEncoder().encode(editor.snapshot))
        let restored = ComposerState(recovery)
        check(restored.text == "A separate next draft" && restored.pending?.id == "outgoing-stable-id")
        restored.acceptSubmission()
        check(restored.text == "A separate next draft" && restored.pending == nil, "Host acknowledgement must preserve subsequent typing.")
        saved.pending = .init(id: "legacy", text: saved.text, photos: [], replyTo: "assistant")
        let legacy = ComposerState(saved)
        check(legacy.text.isEmpty && legacy.pending?.text == "Keep this exact message", "Old pending recovery records remain retryable.")

        let persona = ComposerState(ComposerDraft(text: "/designer Check this", reply: .init(messageId: "wrapped", excerpt: "Earlier", personaID: "designer", sourceID: "exact")))
        persona.beginSubmission(id: "stable-persona-id", personaID: "designer", personaText: "Check this")
        let recovered = try JSONDecoder().decode(ComposerDraft.self, from: JSONEncoder().encode(persona.snapshot))
        check(recovered.pending?.endpoint == "/api/act-as/message")
        check(recovered.pending?.payload["id"] as? String == "designer" && recovered.pending?.payload["messageId"] as? String == "stable-persona-id")
        check(recovered.pending?.payload["replyTo"] as? String == "exact")
        check(legacy.pending?.endpoint == "/api/message")

        // Desktop main chat excludes ALL tool/execution rows, including these reported labels.
        for label in ["worker t3 thread send", "t3 worker send", "worker_t3_thread_send", "Working", "tot_requests"] {
            for status in ["running", "completed"] {
                let rich = ComposerState()
        let first = TaskReference(taskId: "a", title: "First", projectId: nil, project: "", workIds: [], threadIds: [])
        let second = TaskReference(taskId: "b", title: "Second", projectId: nil, project: "", workIds: [], threadIds: [])
        rich.task = first; rich.extraTasks = [second]; rich.text = "Review"
        rich.contextRecords = Data(#"[{"kind":"note","label":"Saved"}]"#.utf8)
        rich.beginSubmission(id: "restored-with-context")
        let durable = try JSONDecoder().decode(ComposerDraft.self, from: JSONEncoder().encode(rich.snapshot))
        check(durable.pending?.endpoint == "/api/message/context")
        check(TaskReference.unpack(durable.pending?.text ?? "").tasks == [first, second])
        check((durable.pending?.payload["context"] as? [String: Any])?["records"] != nil)
        let json = try JSONSerialization.data(withJSONObject: ["type": "dynamic_tool", "title": label, "itemId": "internal", "status": status, "workId": "work"])
                let item = try JSONDecoder().decode(LiveThread.Activity.self, from: json)
                check(!item.isTranscriptActivity, "Internal tool activity must never become a main-chat row.")
                let frame = try JSONDecoder().decode(LiveThread.Frame.self, from: JSONSerialization.data(withJSONObject: ["type": "activity", "activity": try JSONSerialization.jsonObject(with: json)]))
                var stream = LiveThread(); check(stream.apply(frame))
                check(stream.activity.filter(\.isTranscriptActivity).isEmpty, "Live activity obeys the historical visibility rule.")
            }
            let user = ChatMessage(id: "real-user", role: "user", text: label, work_id: nil, run_id: nil, created_at: "", photos: nil)
            check(user.hasContent && user.visibleText == label, "Never filter genuine user-authored tool names.")
        }
        for type in ["approval_request", "user_input_request", "error"] {
            let json = try JSONSerialization.data(withJSONObject: ["type": type, "title": "Needs attention", "itemId": "notice"])
            check(try JSONDecoder().decode(LiveThread.Activity.self, from: json).isTranscriptActivity)
        }

        let instance = UUID().uuidString
        defer { if let url = try? ComposerDraft.file(for: instance) { try? FileManager.default.removeItem(at: url) } }
        try await DraftWriter.shared.save(editor.snapshot, instance: instance, revision: 2)
        try await DraftWriter.shared.save(saved, instance: instance, revision: 1)
        check(try ComposerDraft.load(for: instance).text == "A separate next draft", "An older queued save cannot overwrite a newer draft.")

        check(try BrowserAddress.parse("dashboard.builtbypete.dev").scheme == "https")
        check(try BrowserAddress.parse("google.com").absoluteString == "https://google.com")
        let search = try BrowserAddress.parse("native SwiftUI browser")
        check(search.host == "search.brave.com" && URLComponents(url: search, resolvingAgainstBaseURL: false)?.queryItems?.first?.value == "native SwiftUI browser")
        check(try BrowserAddress.parse("haplinux:3000").scheme == "http")
        check(try BrowserAddress.parse("computer.tailnet.ts.net").scheme == "https")
        check(try BrowserAddress.parse("http://localhost:3000").host == "localhost")
        check(BrowserAddress.isLoopback(try BrowserAddress.parse("http://127.0.0.1:3000")))
        check(try BrowserAddress.parse("127.0.0.1").scheme == "http" && BrowserAddress.isLoopback(try BrowserAddress.parse("127.0.0.1")))
        check(try BrowserAddress.parse("127.1.2.3").scheme == "http" && BrowserAddress.isLoopback(try BrowserAddress.parse("127.1.2.3")))
        check(try BrowserAddress.parse("[::1]").scheme == "http" && BrowserAddress.isLoopback(try BrowserAddress.parse("[::1]")))
        check(try BrowserAddress.parse("foo.localhost").scheme == "http" && BrowserAddress.isLoopback(try BrowserAddress.parse("foo.localhost")))
        let publicLoopbackName = try BrowserAddress.parse("127.example.com")
        check(publicLoopbackName.scheme == "https" && !BrowserAddress.isLoopback(publicLoopbackName), "127.example.com is a public host")
        let localhostSuffix = try BrowserAddress.parse("localhost.example.com")
        check(localhostSuffix.scheme == "https" && !BrowserAddress.isLoopback(localhostSuffix), "localhost.example.com is a public host")
        let unspecifiedSuffix = try BrowserAddress.parse("0.0.0.0.example.com")
        check(unspecifiedSuffix.scheme == "https" && !BrowserAddress.isLoopback(unspecifiedSuffix), "0.0.0.0.example.com is a public host")
        check(try BrowserAddress.parse("0.0.0.0").scheme == "http" && !BrowserAddress.isLoopback(try BrowserAddress.parse("0.0.0.0")))
        for invalid in ["javascript:alert(1)", "file:///etc/passwd", "https://user:password@example.com", "https://", "data:text/html,hello"] {
            do { _ = try BrowserAddress.parse(invalid); check(false, "Unsafe browser address accepted") }
            catch { }
        }
        var httpExceptions = HTTPExceptionAllowlist()
        httpExceptions.allow(try BrowserAddress.parse("http://example.com:8080"))
        check(httpExceptions.allows(try BrowserAddress.parse("http://example.com:8080")))
        check(httpExceptions.allows(try BrowserAddress.parse("http://EXAMPLE.com:8080/still-allowed")))
        check(!httpExceptions.allows(try BrowserAddress.parse("http://example.com:80")))
        check(!httpExceptions.allows(try BrowserAddress.parse("http://example.com")))
        check(!httpExceptions.allows(try BrowserAddress.parse("https://example.com:8080")))
        check(!httpExceptions.allows(try BrowserAddress.parse("https://example.com")))
        httpExceptions.allow(try BrowserAddress.parse("http://example.com"))
        check(httpExceptions.allows(try BrowserAddress.parse("http://example.com:80")))
        check(httpExceptions.allows(try BrowserAddress.parse("http://example.com/path")))
        check(httpExceptions.allows(try BrowserAddress.parse("http://example.com:8080")))
        check(!httpExceptions.allows(try BrowserAddress.parse("http://example.com:81")))
        let settings = URL(string: "app-settings:")!
        check(BrowserAddress.isPairingSettingsURL(settings) && !BrowserAddress.permits(settings), "Open Settings must be a system action, not an in-app page.")
        for other in ["https://tot.example", "http://127.0.0.1", "tel:15555550123", "mailto:tot@example.com", "app-settings:root=WIFI", "app-settings://prefs", "javascript:alert(1)", "file:///etc/passwd"] {
            check(URL(string: other).map(BrowserAddress.isPairingSettingsURL) != true, "Only the pairing scanner settings URL can leave the app.")
        }
        try await droppedAttachments()
        print("Composer recovery, subsequent typing, legacy migration, ordered draft persistence and browser address safety: passed")

        let status = try JSONDecoder().decode(LiveThread.Activity.self, from: Data(#"{"itemId":"reasoning-1","type":"reasoning","title":"Working","status":"running","workId":"work-1"}"#.utf8))
        let progress = try JSONDecoder().decode(LiveThread.Activity.self, from: Data(#"{"itemId":"tool-1","type":"dynamic_tool","title":"tot_progress","status":"completed","workId":"work-1","text":"Build verified"}"#.utf8))
        check(!status.isTranscriptActivity && !progress.isTranscriptActivity)
        let reply = ChatMessage(id: "reply-working", role: "assistant", text: "Working on your requested change.", work_id: nil, run_id: nil, created_at: "2026-10-31T10:00:00Z", streaming: true, photos: nil)
        check(reply.hasContent, "Legitimate assistant progress text must not be filtered by its words.")
        print("Main transcript excludes internal tool/reasoning rows and retains genuine progress messages and streamed replies: passed")

        func agent(_ suffix: String, status: String, extra: String = "") throws -> Agent {
            try JSONDecoder().decode(Agent.self, from: Data("{\"threadId\":\"thread-\(suffix)\",\"title\":\"A worker\",\"status\":\"\(status)\",\"projectId\":\"project\",\"projectTitle\":\"Tot\",\"environmentId\":\"here\",\"ownedByTot\":true,\"runId\":\"run-\(suffix)\"\(extra)}".utf8))
        }
        let active = try agent("one", status: "running")
        let second = try agent("two", status: "waiting", extra: ",\"attention\":\"question\"")
        let stale = try agent("old", status: "completed")
        let stopped = try agent("stop", status: "interrupted", extra: ",\"resumable\":true,\"stopMode\":\"stop\"")
        let paused = try agent("pause", status: "interrupted", extra: ",\"resumable\":true,\"stopMode\":\"pause\"")
        let groups = ProjectActivity.groups([active, second, stale, stopped])
        check(groups.count == 1 && groups[0].agents.count == 2 && groups[0].needsAnswer)
        check(groups[0].label(connected: true) == "Tot · Needs your answer")
        check(ProjectActivity.groups([active])[0].label(connected: true) == "Working in Tot")
        check(ProjectActivity.groups([paused])[0].label(connected: true) == "Paused in Tot")
        check(ProjectActivity.groups([active])[0].label(connected: false) == "Tot · Connection lost")
        print("Desktop activity semantics: project grouping, live work, verified questions, explicit pause, stopped/stale exclusion: passed")
    }
}

extension ProtocolChecks {
    /// Docked request answers: each owner gets its accepted wire shape, required questions gate
    /// sending, and a changed schema never reuses an earlier draft.
    static func requestAnswers() throws {
        let json = #"""
        {"key":"k","kind":"question","status":"pending","schemaHash":"s1","blocking":false,
         "questions":[{"id":"scope","question":"Scope?","options":[{"label":"Narrow"},{"label":"Broad","value":"broad "}]},
                      {"id":"checks","question":"Checks?","multiSelect":true,"options":[{"label":"Unit"},{"label":"UI"}]},
                      {"id":"notes","question":"Notes?","required":false}]}
        """#
        let request = try JSONDecoder().decode(PendingRequest.self, from: Data(json.utf8))
        let questions = request.questions ?? []
        check(request.blocking == false)
        var draft = RequestDraft(schemaHash: request.schemaHash)
        check(request.answers(draft, worker: true) == nil, "Required questions gate sending")
        draft.toggle(questions[0], questions[0].options![1])
        draft.toggle(questions[1], questions[1].options![1])
        draft.toggle(questions[1], questions[1].options![0])
        // Worker hosts validate per-question strings, lists for multi-select, and skip optional blanks.
        let worker = try complete(request.answers(draft, worker: true))
        check(worker["scope"] as? String == "broad " && worker["checks"] as? [String] == ["UI", "Unit"] && worker["notes"] == nil)
        // Coordinator requests keep the nested shape every host accepts; optional blanks are explicit.
        let coordinator = try complete(request.answers(draft, worker: false))
        check((coordinator["checks"] as? [String: [String]])?["answers"] == ["UI", "Unit"])
        check((coordinator["notes"] as? [String: [String]])?["answers"] == [])
        // Typing replaces a choice and is sent as text, even for a multi-select question.
        draft.setText(questions[1], "  Only smoke  ")
        let typed = try complete(request.answers(draft, worker: true))
        check(typed["checks"] as? String == "Only smoke" && draft.selected["checks"] == [])
        draft.toggle(questions[1], questions[1].options![0])
        check(draft.custom["checks"] == "" && draft.isSelected(questions[1], questions[1].options![0]))
        // A changed schema starts a fresh draft instead of sending answers to different questions.
        check(draft.schemaHash == "s1")
        let changed = RequestDraft(schemaHash: "s2")
        check(changed.selected.isEmpty && changed.schemaHash != draft.schemaHash)
        let docked = [DockedRequest(request: request, worker: false), DockedRequest(request: request, worker: true)]
        check(Set(docked.map(\.id)).count == 2, "The same key from two owners stays two requests")
    }

    private static func complete(_ value: [String: Any]?) throws -> [String: Any] {
        guard let value else { throw TotError.message("Expected complete answers") }
        return value
    }
}
