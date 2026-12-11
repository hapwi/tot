#if DEBUG
import SwiftUI
import os

/// Isolated native layout fixture. It never reads credentials or contacts a host.
struct ViewportFixtureView: View {
    @Environment(TotStore.self) private var store
    @State private var activity = false
    @State private var sent: ChatMessage?
    @State private var cards = false
    @State private var working = false
    @State private var activityRefreshes = 0
    @State private var question = false
    @State private var result = ProcessInfo.processInfo.environment["TOT_UI_RESULT_FIXTURE"] == "1"

    private let completionScenario = ProcessInfo.processInfo.environment["TOT_UI_COMPLETION_FIXTURE"] == "1"
    private let richResult = ProcessInfo.processInfo.environment["TOT_UI_RICH_RESULT_FIXTURE"] == "1"
    private let busyTranscript = ProcessInfo.processInfo.environment["TOT_UI_BUSY_TRANSCRIPT"] == "1"
    private let speakerScenario = ProcessInfo.processInfo.environment["TOT_UI_SPEAKER_FIXTURE"] == "1"
    @State private var proofBrowser = BrowserModel()
    @State private var showProofBrowser = false
    @State private var showTeam = false
    @State private var showQuestionProject = false
    @State private var fixtureVoice = LiveVoice()
    private let workerQuestionScenario = ProcessInfo.processInfo.environment["TOT_UI_TEAM_QUESTION_FIXTURE"] == "1"
    private let attachmentScenario = ProcessInfo.processInfo.environment["TOT_UI_ATTACHMENT_FIXTURE"] == "1"

    private var resultText: String {
        let body = richResult
            ? "The update is installed.\n\n> Quoted result stays readable with a [Proof link](https://example.com/proof).\n\nRead the [Full details](https://example.com/details)."
            : "Native thread cards are ready.\n\nThe existing worker thread remains available."
        let quoted = body.split(separator: "\n", omittingEmptySubsequences: false).map { "> " + $0 }.joined(separator: "\n")
        return "**Worker update** · Run completed · Viewport: Native cards\n\n" + quoted + "\n\n**Handoff**\nPrivate fixture handoff\n_Reported by the worker._"
    }

    private var messages: [ChatMessage] {
        if attachmentScenario {
            return [AttachmentFixtureHost.message]
        }
        return (completionScenario ? [ChatMessage(id: "fixture-original", role: "assistant", text: "Working on the original task.", work_id: "fixture-original-work", run_id: "fixture-original-run", created_at: "2026-10-31T09:00:00Z", photos: nil)] : []) + (0..<40).map { index in
            let speaker = speakerScenario && index < 35 && index.isMultiple(of: 3)
            let text = busyTranscript
                ? "History message \(index). **The same transcript stays readable while work is in progress.** [Review the recorded result](https://example.com/report) without leaving the conversation. The next update will appear here."
                : "History message \(index). A stable reading position in the native conversation."
            return ChatMessage(id: "fixture-\(index)", role: speaker || busyTranscript ? "assistant" : "user", text: speaker ? "[[act-as:scout]] **Scout's note.** \(text)" : text,
                               work_id: nil, run_id: nil, created_at: String(format: "2026-10-31T10:00:%02dZ", index), photos: nil)
        } + (sent.map { [$0] } ?? []) + (cards ? [ChatMessage(id: "fixture-outcome", role: "assistant", text: "The native result is ready for review.", work_id: nil, run_id: nil, created_at: "2026-10-31T10:01:30Z", photos: nil)] : []) + (result ? [ChatMessage(id: "tot-fact:" + String(repeating: "a", count: 40), role: "assistant", text: resultText, work_id: completionScenario ? "fixture-original-work" : nil, run_id: nil, created_at: "2026-10-31T10:02:00Z", photos: nil)] : [])
    }

    var body: some View {
        if let count = ProcessInfo.processInfo.environment["TOT_UI_ACTIVITY_COUNT"].flatMap(Int.init) {
            RootView()
                .onAppear { store.installViewportFixture(messages, activity: false, activityCount: count) }
                .overlay(alignment: .top) {
                    if ProcessInfo.processInfo.environment["TOT_UI_ACTIVITY_TRANSITION_FIXTURE"] == "1" {
                        Button("Refresh fixture activity \(activityRefreshes)") {
                            Task {
                                await store.refreshPhoneActivity(forDrawer: true)
                                activityRefreshes += 1
                            }
                        }
                        .padding(.top, 65)
                    }
                }
        } else {
            viewport
        }
    }

    private var viewport: some View {
        NavigationStack {
            ConversationView(openActivity: {})
                .toolbar {
                    if workerQuestionScenario {
                        ToolbarItemGroup(placement: .bottomBar) {
                            Button("Team") {
                                prepareWorkerQuestion()
                                showTeam = true
                            }
                            Button("Worker questions") { prepareWorkerQuestion(extra: true) }
                            Button("Project chat") { showQuestionProject = true }
                        }
                    } else if attachmentScenario {
                        ToolbarItem(placement: .bottomBar) { Button("Project files") { showQuestionProject = true } }
                    } else {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Activity") { activity.toggle(); update() }
                        }
                        ToolbarItemGroup(placement: .topBarTrailing) {
                            Button("Short") { insert("See") }
                            Button("Long") { insert(String(repeating: "Long messages wrap naturally. ", count: 24)) }
                            Button("Ack") { sent?.localEcho = false; update() }
                        }
                        ToolbarItemGroup(placement: .bottomBar) {
                            if completionScenario { Button("Result") { result.toggle(); update() } }
                            Button("Cards") { cards.toggle(); update() }
                            Button("Working") { working.toggle(); store.setViewportFixtureWorking(working) }
                            Button("Question") { question.toggle(); update() }
                        }
                    }
                }
        }
        .environment(\.openURL, OpenURLAction { url in
            guard richResult, BrowserAddress.permits(url) else { return .discarded }
            proofBrowser.open(url.absoluteString); showProofBrowser = true
            return .handled
        })
        .fullScreenCover(isPresented: $showProofBrowser) { BrowserView(model: proofBrowser) }
        .fullScreenCover(isPresented: $showTeam) {
            if let group = store.projectActivity.first {
                NavigationStack { ProjectActivityView(group: group, team: true) }
            }
        }
        .fullScreenCover(isPresented: $showQuestionProject) {
            NavigationStack {
                let bot = WorkerReference(threadId: attachmentScenario ? AttachmentFixtureHost.threadID : "fixture-bot",
                                          environmentId: "fixture", title: "Viewport project", status: "waiting")
                let channel = TotStore.PhoneChannel(id: "fixture-bot", title: bot.title, projectId: "fixture", thread: bot)
                PhoneChannelView(channel: channel, hostID: "fixture", openChannels: {}, openTeam: { _ in },
                                 voice: fixtureVoice, openVoice: {}, callDock: AnyView(EmptyView()))
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(attachmentScenario ? "Close project files" : "Done") { showQuestionProject = false }
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            Button {
                                update()
                            } label: {
                                Label("Confirm fixture receipt", systemImage: "checkmark")
                            }
                            .accessibilityIdentifier("tot.fixture.confirm-question")
                        }
                    }
            }
        }
        .onAppear { update() }
    }

    private func prepareWorkerQuestion(extra: Bool = false) {
        store.installViewportFixture(messages, activity: false, question: true,
                                      teamQuestion: true, extraProjectQuestion: extra)
    }

    private func insert(_ text: String) {
        sent = ChatMessage(id: "fixture-sent", role: "user", text: text, work_id: nil, run_id: nil, created_at: "2026-10-31T10:01:00Z", photos: nil, localEcho: true)
        update()
    }

    private func update() { store.installViewportFixture(messages, activity: activity, cards: cards, question: question) }
}

struct ReconnectionFixtureView: View {
    @Environment(TotStore.self) private var store

    var body: some View {
        RootView()
            .onAppear {
                if ProcessInfo.processInfo.environment["TOT_UI_RECONNECT_ACTIVITY_FIXTURE"] == "1" {
                    store.installViewportFixture([], activity: false, activityCount: 0)
                }
            }
            .overlay(alignment: .bottom) {
                Button("Restore fixture host") { store.finishViewportReconnectFixture() }.padding()
            }
    }
}

struct AppearanceSyncFixtureView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.colorScheme) private var scheme
    @Environment(\.conversationTheme) private var theme

    var body: some View {
        NavigationStack {
            if store.state != nil {
                NativeThemes().toolbar {
                    ToolbarItem(placement: .principal) {
                        Text("\(scheme == .dark ? "dark" : "light") \(theme.visualColors["--background"] ?? "missing")")
                            .accessibilityIdentifier("tot.fixture.appearance")
                    }
                }
            } else { ProgressView() }
        }
        .task { try? await store.refresh() }
    }
}

final class AttachmentFixtureHost: URLProtocol, @unchecked Sendable {
    static let threadID = "tot-project-bot:fixture-files"
    static let record = ConnectionRecord(endpoint: "https://attachment.fixture.invalid",
        instanceId: "00000000-0000-4000-8000-000000000046", origin: "https://attachment.fixture.invalid",
        deviceId: "fixture", accessToken: "fixture", expiresAt: nil, scopes: ["read"])
    private static let files: [(id: String, name: String, mime: String, data: Data)] = [
        ("markdown", "Agent draft.md", "application/octet-stream", Data("# Investment draft\n\nA fixture sentence from the agent.".utf8)),
        ("text", "Notes.txt", "text/plain", Data("Plain text from the agent.".utf8)),
        ("document", "Field Notes.rtf", "application/rtf", Data(#"{\rtf1\ansi Document from the agent.}"#.utf8)),
        ("pdf", "Field Notes.pdf", "application/pdf", pdf),
        ("binary", "Export.bin", "application/octet-stream", Data([0, 1, 2, 3])),
        ("denied", "Restricted.md", "text/markdown", Data()),
        ("image", "Screenshot.png", "image/png", Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1cAAAAASUVORK5CYII=")!),
    ]
    static var message: ChatMessage {
        ChatMessage(id: "generated", role: "assistant", text: "Files from the agent.", work_id: nil, run_id: nil,
                    created_at: "2026-10-31T10:00:00Z", photos: files.filter { !["document", "pdf"].contains($0.id) }.map { file in
            Photo(id: file.id, type: file.id == "image" ? "image" : "file", name: file.name, mimeType: file.mime,
                  sizeBytes: file.data.count, url: "/api/media?messageId=generated&attachmentId=\(file.id)")
        })
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "attachment.fixture.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, request.httpMethod == "GET",
              request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture",
              request.value(forHTTPHeaderField: "Origin") == Self.record.origin,
              request.value(forHTTPHeaderField: "X-Tot-Instance") == Self.record.instanceId else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func has(_ name: String, _ value: String) -> Bool { query.contains { $0.name == name && $0.value == value } }
        let project = url.path == "/api/agent" && has("threadId", Self.threadID) && has("environmentId", "fixture")
        if project && (has("window", "recent") || has("afterPosition", "0")) && query.count == 3 {
            let attachments = Self.files.filter { ["document", "pdf"].contains($0.id) }.map { file in
                ["id": file.id, "name": file.name, "mimeType": file.mime, "type": "file", "sizeBytes": file.data.count] as [String: Any]
            }
            let body: [String: Any] = ["items": [["itemId": "generated", "type": "assistant_message", "position": 1,
                                                  "text": "Files from the project agent.", "attachments": attachments]],
                                       "hasMore": false]
            respond(to: url, status: 200, mime: "application/json", data: try! JSONSerialization.data(withJSONObject: body))
            return
        }
        guard let file = Self.files.first(where: {
            has("attachmentId", $0.id) && ((url.path == "/api/media" && has("messageId", "generated") && query.count == 2)
                                          || (project && has("itemId", "generated") && query.count == 4))
        }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        let denied = file.id == "denied"
        respond(to: url, status: denied ? 403 : 200, mime: denied ? "application/json" : file.mime,
                data: denied ? Data(#"{"error":"Attachment access denied."}"#.utf8) : file.data)
    }

    private func respond(to url: URL, status: Int, mime: String, data: Data) {
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
            headerFields: ["X-Tot-Instance": Self.record.instanceId, "Content-Type": mime])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    // test/fixtures/documents/field-notes.pdf, inlined for the simulator's isolated transport.
    private static let pdf = Data(base64Encoded: "JVBERi0xLjQKJZGSk5QACjEgMCBvYmoKPDwgL1R5cGUgL0NhdGFsb2cgL1BhZ2VzIDIgMCBSID4+CmVuZG9iagoyIDAgb2JqCjw8IC9UeXBlIC9QYWdlcyAvQ291bnQgMiAvS2lkcyBbMyAwIFIgNCAwIFJdID4+CmVuZG9iagozIDAgb2JqCjw8IC9UeXBlIC9QYWdlIC9QYXJlbnQgMiAwIFIgL01lZGlhQm94IFswIDAgNDAwIDUyMF0gL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gL0NvbnRlbnRzIDYgMCBSID4+CmVuZG9iago0IDAgb2JqCjw8IC9UeXBlIC9QYWdlIC9QYXJlbnQgMiAwIFIgL01lZGlhQm94IFswIDAgNDAwIDUyMF0gL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gL0NvbnRlbnRzIDcgMCBSID4+CmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKNiAwIG9iago8PCAvTGVuZ3RoIDE3NiA+PgpzdHJlYW0KMC4xNiAwLjIzIDAuNDAgcmcgNDUgNDcwIDMxMCAzIHJlIGYgQlQgL0YxIDIyIFRmIDQ1IDQyOCBUZCAoRmllbGQgTm90ZXMpIFRqIC9GMSAxMyBUZiAwIC0zNCBUZCAoQXR0YWNobWVudCBwcmV2aWV3IGZpeHR1cmUpIFRqIDAgLTI3IFRkIChQYWdlIG9uZTogcHJlcGFyYXRpb24gYW5kIHNjb3BlLikgVGogRVQKZW5kc3RyZWFtCmVuZG9iago3IDAgb2JqCjw8IC9MZW5ndGggMTM1ID4+CnN0cmVhbQowLjE2IDAuMjMgMC40MCByZyA0NSA0NzAgMzEwIDMgcmUgZiBCVCAvRjEgMjIgVGYgNDUgNDI4IFRkIChTZWNvbmQgUGFnZSkgVGogL0YxIDEzIFRmIDAgLTM0IFRkIChSZXZpZXcgYW5kIGRlbGl2ZXIgdGhlIGRvY3VtZW50LikgVGogRVQKZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTYgMDAwMDAgbiAKMDAwMDAwMDA2NSAwMDAwMCBuIAowMDAwMDAwMTI4IDAwMDAwIG4gCjAwMDAwMDAyNTQgMDAwMDAgbiAKMDAwMDAwMDM4MCAwMDAwMCBuIAowMDAwMDAwNDUwIDAwMDAwIG4gCjAwMDAwMDA2NzcgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA4IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo4NjMKJSVFT0YK")!
}

final class ActivityDrawerFixtureHost: URLProtocol, @unchecked Sendable {
    private static let endpoint = "https://activity-drawer.fixture.invalid"
    private static let instance = "00000000-0000-4000-8000-000000000043"
    private static let lock = NSLock()
    private nonisolated(unsafe) static var flightReads = 0
    private nonisolated(unsafe) static var lastFlightRead: TimeInterval?
    private nonisolated(unsafe) static var earlyFlightRead = false
    private nonisolated(unsafe) static var stateReads = 0
    private static let environment = ProcessInfo.processInfo.environment

    @MainActor static let client: BackendClient? = {
        guard environment["TOT_UI_VIEWPORT_FIXTURE"] == "1",
              ["TOT_UI_TEAM_HISTORY_DELAY", "TOT_UI_FLIGHT_LIVE_FIXTURE", "TOT_UI_FLIGHT_CANCEL_FIXTURE",
               "TOT_UI_ACTIVITY_TRANSITION_FIXTURE"].contains(where: { environment[$0] != nil }) else { return nil }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ActivityDrawerFixtureHost.self]
        let record = ConnectionRecord(endpoint: endpoint, instanceId: instance, origin: endpoint,
            deviceId: "fixture", accessToken: "fixture", expiresAt: nil, scopes: ["read"])
        return BackendClient(record: record, configuration: config)
    }()

    @MainActor static var stateClient: BackendClient? {
        environment["TOT_UI_FLIGHT_CANCEL_FIXTURE"] == "1" ? client : nil
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "activity-drawer.fixture.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        if let url = request.url, url.path == "/api/state", Self.environment["TOT_UI_FLIGHT_CANCEL_FIXTURE"] == "1" {
            let read = Self.lock.withLock { Self.stateReads += 1; return Self.stateReads }
            if read == 1 { return }
            reply(["error": "Fixture host could not load activity."], url: url, status: 503)
            return
        }
        guard let url = request.url, url.path == "/api/act-as" else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        switch url.query {
        case "settledProject=fixture-bot": settled(url)
        case "inFlight=1":
            let (read, early) = Self.lock.withLock {
                let now = ProcessInfo.processInfo.systemUptime
                if let last = Self.lastFlightRead, now - last < 4.5 { Self.earlyFlightRead = true }
                Self.lastFlightRead = now
                Self.flightReads += 1
                return (Self.flightReads, Self.earlyFlightRead)
            }
            if Self.environment["TOT_UI_ACTIVITY_TRANSITION_FIXTURE"] == "1" {
                let project: [String: Any] = ["projectId": "fixture", "id": "fixture-bot", "name": "Calendar",
                    "projectBot": true, "threadId": "fixture-project",
                    "threads": [["threadId": "fixture-project", "title": "Calendar", "starting": read == 2, "queued": read == 3]]]
                let work = read == 3 ? [["id": "fixture-hold", "title": "Waiting for review",
                    "status": "On hold", "reason": "Waiting for a fixture decision"]] : []
                reply(["personas": [], "projectBots": [project], "unfinishedWork": work,
                       "activityWorkers": [], "activityWorkersCurrent": read > 1], url: url)
                return
            }
            let work = (1...28).map { index in
                ["id": "flight-\(index)", "title": index == 1
                    ? (early ? "Unexpected early refresh" : "Activity poll \(read)") : "In-flight job \(index)",
                 "status": "blocked", "reason": "Waiting for a fixture decision"]
            }
            reply(["personas": [], "unfinishedWork": work], url: url)
        default: client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
        }
    }

    private func settled(_ url: URL) {
        let delay = ProcessInfo.processInfo.environment["TOT_UI_TEAM_HISTORY_DELAY"].flatMap(Double.init) ?? 0
        DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self else { return }
            let workers = (1...55).map { index in
                ["threadId": "fixture-settled-\(index)", "title": "Finished worker \(index)",
                 "driverKind": "codex", "model": "gpt-6", "status": "completed"]
            }
            reply(["environmentId": "fixture", "projectBots": [["id": "fixture-bot", "settledWorkers": workers]]], url: url)
        }
    }

    private func reply(_ body: [String: Any], url: URL, status: Int = 200) {
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
            headerFields: ["X-Tot-Instance": Self.instance])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: body))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

struct UsageLimitsFixtureView: View {
    @State private var open = false

    var body: some View {
        Button("Open provider limits") { open = true }
            .sheet(isPresented: $open) {
                NavigationStack {
                    UsageLimitsView().toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Done") { open = false } }
                    }
                }
            }
    }
}

final class UsageLimitsFixtureHost: URLProtocol, @unchecked Sendable {
    static let record = ConnectionRecord(endpoint: "https://usage.fixture.invalid",
        instanceId: "00000000-0000-4000-8000-000000000045", origin: "https://usage.fixture.invalid",
        deviceId: "usage-fixture", accessToken: "fixture", expiresAt: nil,
        scopes: ["read", "chat:write", "settings:write", "agents:operate", "approvals:answer", "t3:connect", "work:manage"])
    private static let lock = NSLock()
    private nonisolated(unsafe) static var reads = 0
    private nonisolated(unsafe) static var refreshed = false

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "usage.fixture.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let status: Int
        let body: [String: Any]
        switch (request.httpMethod, request.url?.path) {
        case ("GET", "/api/usage/limits"):
            status = 200
            body = Self.lock.withLock {
                Self.reads += 1
                let now = Date.now
                let checkedAt = now.ISO8601Format()
                let codex: [String: Any] = ["id": "codex", "provider": "codex", "label": "Codex", "stale": true,
                    "checkedAt": checkedAt, "windows": [["id": "weekly", "label": "Weekly", "usedPercent": 25]]]
                let antigravity: [String: Any] = ["id": "antigravity-default", "provider": "antigravity", "label": "Antigravity",
                    "plan": "Google account", "stale": false, "checkedAt": checkedAt, "windows": [
                        ["id": "gemini-5h", "label": "Gemini · 5-hour", "usedPercent": 37,
                         "resetsAt": now.addingTimeInterval(3600).ISO8601Format()],
                        ["id": "3p-weekly", "label": "Claude & GPT (shared) · Weekly", "usedPercent": 100],
                    ]]
                if Self.reads > 1 && !Self.refreshed {
                    return ["accounts": [antigravity, codex], "notices": [], "links": []]
                }
                let message = Self.refreshed ? "Gemini · 5-hour: Waiting for a post-reset reading." : "Limits not reported yet."
                return ["accounts": [codex], "notices": [["driver": "antigravity", "subject": "Antigravity", "message": message]], "links": []]
            }
        case ("POST", "/api/usage/refresh"):
            Self.lock.withLock { Self.refreshed = true }
            status = 200
            body = ["ok": true]
        default:
            status = 404
            body = ["error": "Unexpected usage fixture request."]
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
            headerFields: ["X-Tot-Instance": Self.record.instanceId])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: body))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class QuestionAnswerFixtureHost: URLProtocol, @unchecked Sendable {
    static let key = "fixture-answer-\(UUID().uuidString)"
    private static let sent = OSAllocatedUnfairLock(initialState: false)

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "fixture.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let instance = request.value(forHTTPHeaderField: "X-Tot-Instance") else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let pairs = [
            ["question": "Which scope should the change cover?", "answer": "Narrow"],
            ["question": "Anything else to keep in mind?", "answer": "Keep the preview intact."]
        ]
        var body: [String: Any] = [:]
        var status = 200
        switch (request.httpMethod, url.path) {
        case ("POST", "/api/coordinator/answer"):
            let data = request.httpBody ?? request.httpBodyStream.map { stream in
                stream.open(); defer { stream.close() }
                var bytes = [UInt8](repeating: 0, count: 2048)
                let count = stream.read(&bytes, maxLength: bytes.count)
                return Data(bytes.prefix(max(0, count)))
            }
            let payload = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            let answers = payload?["answers"] as? [String: [String: [String]]]
            if payload?["key"] as? String == Self.key, payload?["schemaHash"] as? String == "fixture-schema",
               answers == ["scope": ["answers": ["Narrow"]], "notes": ["answers": ["Keep the preview intact."]]] {
                Self.sent.withLock { $0 = true }
            } else { status = 400; body = ["error": "Unexpected fixture question payload"] }
        case ("GET", "/api/state"):
            let text = pairs.map { ($0["question"] ?? "") + "\n" + ($0["answer"] ?? "") }.joined(separator: "\n\n")
            let messages: [[String: Any]] = Self.sent.withLock { $0 } ? [
                ["id": "async-answer:fixture", "role": "user", "text": text,
                 "created_at": "2026-10-31T10:05:00Z", "questionAnswers": pairs]
            ] : []
            body = ["instanceId": instance, "preferences": [:], "messages": messages]
        default: break
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
            headerFields: ["X-Tot-Instance": instance, "Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: body))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class AppearanceFixtureHost: URLProtocol, @unchecked Sendable {
    static let record = ConnectionRecord(endpoint: "https://appearance.fixture.invalid",
        instanceId: "00000000-0000-4000-8000-000000000044", origin: "https://appearance.fixture.invalid",
        deviceId: "fixture", accessToken: "fixture", expiresAt: nil, scopes: ["read", "settings:write"])
    private static let lock = NSLock()
    private nonisolated(unsafe) static var preferences = ["theme": "dark", "lightPalette": "tot-bot", "darkPalette": "t3-code"]

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "appearance.fixture.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let path = request.url?.path
        let body: [String: Any]
        let status: Int
        switch (request.httpMethod, path) {
        case ("GET", "/api/state"):
            status = 200
            body = ["instanceId": Self.record.instanceId, "messages": [],
                    "preferences": Self.lock.withLock { Self.preferences }]
        case ("GET", "/api/act-as"):
            status = 200
            body = [:]
        case ("POST", "/api/preferences"):
            if let data = request.httpBody ?? request.httpBodyStream.flatMap({ stream in
                stream.open(); defer { stream.close() }
                var bytes = [UInt8](repeating: 0, count: 1024)
                let count = stream.read(&bytes, maxLength: bytes.count)
                return count > 0 ? Data(bytes.prefix(count)) : nil
            }), let patch = try? JSONDecoder().decode([String: String].self, from: data), patch.count == 1,
               let field = patch.keys.first, ["theme", "lightPalette", "darkPalette"].contains(field) {
                Self.lock.withLock { Self.preferences.merge(patch) { _, new in new } }
                status = 200
                body = ["ok": true]
            } else {
                status = 400
                body = ["error": "Expected one host appearance preference."]
            }
        default:
            status = 404
            body = ["error": "Unexpected appearance fixture request."]
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
            headerFields: ["X-Tot-Instance": Self.record.instanceId])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: body))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

struct SenderFixtureView: View {
    enum Surface: String, CaseIterable { case main = "Main", project = "Project", worker = "Worker" }
    @State private var surface: Surface = .main
    @State private var voice = LiveVoice()

    private let projectChannel = TotStore.PhoneChannel(
        id: "project-bot-field",
        title: "Field Notes",
        projectId: "proj-field",
        thread: WorkerReference(threadId: "tot-project-bot:field", environmentId: "fixture", title: "Field Notes", status: "completed")
    )
    private let workerReference = WorkerReference(
        threadId: "fixture-worker",
        environmentId: "fixture",
        title: "Layout worker",
        status: "completed",
        driverKind: "codex",
        model: "gpt-6",
        projectTitle: "Field Notes"
    )

    var body: some View {
        NavigationStack {
            Group {
                switch surface {
                case .main:
                    ConversationView(openActivity: {})
                case .project:
                    PhoneChannelView(channel: projectChannel, hostID: SenderFixtureHost.record.instanceId,
                                     openChannels: {}, openTeam: { _ in },
                                     voice: voice, openVoice: {}, callDock: AnyView(EmptyView()))
                case .worker:
                    WorkerThreadView(worker: workerReference)
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                HStack(spacing: 8) {
                    ForEach(Surface.allCases, id: \.self) { option in
                        Button(option.rawValue) { surface = option }
                            .buttonStyle(.bordered)
                            .accessibilityIdentifier("tot.fixture.surface.\(option.rawValue.lowercased())")
                    }
                }
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity)
                .background(.ultraThinMaterial)
            }
        }
    }
}

final class SenderFixtureHost: URLProtocol, @unchecked Sendable {
    static let record = ConnectionRecord(
        endpoint: "https://sender.fixture.invalid",
        instanceId: ProcessInfo.processInfo.environment["TOT_UI_CHANNEL_SEND_OFFLINE"] ?? "00000000-0000-4000-8000-000000000045",
        origin: "https://sender.fixture.invalid",
        deviceId: "fixture",
        accessToken: "fixture",
        expiresAt: 4102444800000,
        scopes: ["read", "chat:write"]
    )

    override class func canInit(with request: URLRequest) -> Bool {
        request.url?.host == "sender.fixture.invalid"
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let threadId = query.first(where: { $0.name == "threadId" })?.value
        let isUpdates = query.first(where: { $0.name == "updates" })?.value == "1"
        if request.httpMethod == "POST", url.path == "/api/project-chat/message",
           ProcessInfo.processInfo.environment["TOT_UI_CHANNEL_SEND_OFFLINE"] != nil {
            DispatchQueue.global().asyncAfter(deadline: .now() + 8) { [weak self] in
                guard let self else { return }
                client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            }
            return
        }
        if isUpdates {
            let response = HTTPURLResponse(url: url, statusCode: 501, httpVersion: nil,
                headerFields: ["X-Tot-Instance": Self.record.instanceId, "Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"error":"fixture"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        let body: [String: Any]
        let status: Int
        switch (request.httpMethod, url.path, threadId) {
        case ("GET", "/api/agent", "tot-project-bot:field"):
            status = 200
            body = [
                "artifacts": [],
                "hasMore": false,
                "thread": ["title": "Field Notes", "status": "completed"],
                "recentRuns": [],
                "items": [
                    [
                        "itemId": "proj-main-handoff", "type": "user_message",
                        "createdBy": "user", "creationSource": "server", "status": "completed",
                        "position": 0, "timelineAt": "2026-12-06T10:00:00.000Z",
                        "senderIdentity": ["kind": "main", "name": "Tot"], "senderLabel": "Tot",
                        "text": "The iPhone screenshot shows a project handoff on the right side."
                    ],
                    [
                        "itemId": "proj-other-bot", "type": "user_message",
                        "createdBy": "agent", "creationSource": "server", "status": "completed",
                        "position": 1, "timelineAt": "2026-12-06T10:00:01.000Z",
                        "senderIdentity": ["kind": "projectBot", "id": "project-bot-cal", "name": "Calendar"],
                        "senderLabel": "Calendar",
                        "text": "Calendar handed off the shared date formatter update."
                    ],
                    [
                        "itemId": "proj-persona", "type": "user_message",
                        "createdBy": "agent", "creationSource": "mcp", "status": "completed",
                        "position": 2, "timelineAt": "2026-12-06T10:00:02.000Z",
                        "senderIdentity": ["kind": "persona", "id": "scout", "name": "Scout"],
                        "senderLabel": "Scout",
                        "text": "Scout verified the avatar fallback contrast."
                    ],
                    [
                        "itemId": "proj-worker", "type": "user_message",
                        "createdBy": "agent", "creationSource": "mcp", "status": "completed",
                        "position": 3, "timelineAt": "2026-12-06T10:00:03.000Z",
                        "senderIdentity": ["kind": "worker", "name": "Layout worker"],
                        "senderLabel": "Layout worker",
                        "text": "Layout worker finished checking the transcript margins."
                    ],
                    [
                        "itemId": "proj-unknown", "type": "user_message",
                        "createdBy": "agent", "creationSource": "mcp", "status": "completed",
                        "position": 4, "timelineAt": "2026-12-06T10:00:04.000Z",
                        "text": "Unverified sender note without identity metadata."
                    ],
                    [
                        "itemId": "proj-human", "type": "user_message",
                        "createdBy": "user", "creationSource": "mobile", "status": "completed",
                        "position": 5, "timelineAt": "2026-12-06T10:00:05.000Z",
                        "text": "Keep only my messages on the right."
                    ],
                    [
                        "itemId": "proj-reply", "type": "assistant_message",
                        "createdBy": "agent", "creationSource": "provider", "status": "completed",
                        "position": 6, "timelineAt": "2026-12-06T10:00:06.000Z",
                        "text": "Understood. Every agent message now sits on the left."
                    ],
                ],
            ]
        case ("GET", "/api/agent", "fixture-worker"):
            status = 200
            body = [
                "artifacts": [],
                "hasMore": false,
                "thread": ["title": "Layout worker", "status": "completed"],
                "recentRuns": [],
                "items": [
                    [
                        "itemId": "worker-bot-prompt", "type": "user_message",
                        "createdBy": "agent", "creationSource": "server", "status": "completed",
                        "position": 0,
                        "senderIdentity": ["kind": "projectBot", "id": "project-bot-field", "name": "Field Notes"],
                        "senderLabel": "Field Notes",
                        "text": "Inspect the project chat message alignment."
                    ],
                    [
                        "itemId": "worker-reply", "type": "assistant_message",
                        "createdBy": "agent", "creationSource": "provider", "status": "completed",
                        "position": 1,
                        "text": "Worker reply stays on the left side."
                    ],
                    [
                        "itemId": "worker-unverified-steer", "type": "user_message",
                        "createdBy": "agent", "creationSource": "mcp", "status": "completed",
                        "position": 2,
                        "text": "Follow-up from an unverified agent."
                    ],
                ],
            ]
        default:
            status = 404
            body = ["error": "Unexpected sender fixture request."]
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
            headerFields: ["X-Tot-Instance": Self.record.instanceId, "Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: body))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

struct BrowserFixtureView: View {
    @State private var open = true
    @State private var browser = BrowserModel()

    var body: some View {
        Text("Browser closed")
            .fullScreenCover(isPresented: $open) { BrowserView(model: browser) }
    }
}

struct BrowserScrollProbe: Hashable {
    let x: CGFloat
    let description: String
    init(_ geometry: ScrollGeometry) {
        x = geometry.contentOffset.x
        description = "x=\(x),content=\(geometry.contentSize),container=\(geometry.containerSize),insets=\(geometry.contentInsets)"
    }
}

enum BrowserViewportProbe {
    static let script = #"""
    return JSON.stringify({url: location.href, userAgent: navigator.userAgent,
      platform: navigator.platform, touchPoints: navigator.maxTouchPoints,
      screenWidth: screen.width, screenHeight: screen.height, pixelRatio: devicePixelRatio,
      innerWidth, innerHeight, documentWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      viewportMeta: document.querySelector('meta[name="viewport"]')?.content ?? null,
      visualWidth: visualViewport?.width, visualHeight: visualViewport?.height,
      scale: visualViewport?.scale, offsetTop: visualViewport?.offsetTop});
    """#
}
#endif
