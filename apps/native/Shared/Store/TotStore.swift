import Foundation
import Network
import Observation
import QuartzCore
import UniformTypeIdentifiers

@MainActor @Observable
final class TotStore {
    let replyLayout = ReplyLayoutCache()
    let userText = UserMessageTextCache()
    private(set) var connection: ConnectionRecord?
    private(set) var limits: ProviderLimits?
    private(set) var api: BackendClient? {
        didSet {
            userText.clear()
            replyLayout.clear()
            attachmentPipeline.reset()
            retireConversationSocket()
            snapshotPayload = nil
            historyRead = nil
            directInFlight = []; startingTurns = []; followUps = [:]; sendEntrances = [:]; requestDrafts = [:]
            mainSend = nil
            limits?.close(); limits = api.map { ProviderLimits(api: $0) }
            hostUpdateTracker = HostUpdateTracker()
            if let record = api?.record, let saved = savedHostUpdate(record) {
                hostUpdateTracker.restorePersisted(saved)
            }
        }
    }
    private(set) var state: BackendState?
    @ObservationIgnored private var stateReads = ConversationReadOrder()
    private(set) var live = LiveThread()
    private(set) var phase = "Disconnected"
    private(set) var draft = ComposerState()
    private(set) var busy = false
    private var historyRead: UUID?
    var loadingHistory: Bool { historyRead != nil }
    private(set) var uploading = false
    private(set) var importingAttachments = false
    let attachmentPipeline = ComposerAttachmentPipeline()
    @ObservationIgnored private var threadProjection: ConversationProjection?
    @ObservationIgnored private var snapshotPayload: Data?
    @ObservationIgnored private var feedID = UUID()
    private var chatWriteReady = false
    private var threadCurrent = false
    @ObservationIgnored private var windowTarget: ConversationTarget?
    private var threadWindow: ConversationWindow?
    private var conversationSocket: ConversationSocket?
    @ObservationIgnored private var lastWrite: Task<ConversationSocket.Receipt, Error>?
    private(set) var directInFlight: Set<String> = []
    private var startingTurns: Set<String> = []
    private enum SteeringTarget {
        case run(String)
        case message(String)
        func matches(_ run: ConversationWindow.Run) -> Bool {
            switch self {
            case .run(let id): id == run.id
            case .message(let id): id == run.userMessageId
            }
        }
    }
    @ObservationIgnored private var promotingFollowUp = false
    @ObservationIgnored private var followUps: [String: SteeringTarget] = [:]
    private(set) var sending = false
    private(set) var lastOutgoingMessageId: String?
    private struct MainSend {
        enum Receipt { case starting, waiting, unconfirmed }
        let id: String
        var receipt: Receipt
    }
    private var mainSend: MainSend?
    private(set) var deliveryMeasurement = ""
    @ObservationIgnored private var deliveryStarted: ContinuousClock.Instant?
    @ObservationIgnored private var optimistic: [String: ChatMessage] = [:]
    /// This host's last known turn order (message IDs). Reset with the host, saved with the snapshot.
    @ObservationIgnored private var knownOrder: [String] = []
    /// Messages tapped Send on this device whose bubble has not yet shown its entrance.
    @ObservationIgnored private var sendEntrances: [String: Bool] = [:]
    /// When the host last delivered a full state projection; drives the freshness notice.
    private(set) var lastSynced: Date?
    private(set) var restoredSnapshot = false
    private(set) var connectionIssue: ConnectionIssue?
    private var hostUpdateTracker = HostUpdateTracker()
    var hasObservedLiveHostUpdate: Bool { hostUpdateTracker.liveObserved }
    /// Increments when an action (reply, task reference) should place the cursor in the composer.
    private(set) var composerFocusRequest = 0
    /// A durable message the transcript should scroll to (web `REPLY_JUMP_EVENT`).
    var jumpTarget: String?
    var error: String?
    private(set) var messages: [ChatMessage] = []
    private(set) var precedingSpeakers: [String: Speaker] = [:]
    private(set) var confirmedReplyIDs: [String] = []
    private(set) var conversationRows: [ConversationRow] = []
    private var activityByWork: [String: [LiveThread.Activity]] = [:]
    private(set) var activityStarts: [String: Date] = [:]
    private var workByID: [String: BackendState.Work] = [:]
    private var draftSaveTask: Task<Void, Never>?
    @ObservationIgnored private var transcriptGeneration: UInt64 = 0
    @ObservationIgnored private var saveAfterProjection = false
    @ObservationIgnored private var projectionNeeded = false
    @ObservationIgnored private var projectionTask: Task<Void, Never>?
    private static var draftRevision: UInt64 = 0
    private var older: [ChatMessage] = []
    private struct ActivityWorker: Decodable, Sendable {
        let threadId, rootThreadId, title: String
    }
    private var activityCatalogCurrent = false
    private var activityMainCurrent = false
    private var activityWorkers: [ActivityWorker]?
    private var unfinishedWork: [FlightWork]?
    private var activityPlan: PhoneWorkPlan?
    private var activityPlanEnvironment: String?
    private var personaWorking = false
    private var personaWaiting = false
    private var personaRevision: String?
    private var activePersonas: [PersonaActivity] = []
    private var projectBotActivities: [String: PersonaActivity] = [:]
    @ObservationIgnored private var activityRefreshAPI: BackendClient?
    private var personaImages: [PersonaImageRow] = []
    var selectedPersonas: [String] = []
    var selectedComposerProject: ProjectFolder?
    var selectedPersona: String? {
        get { selectedPersonas.count == 1 ? selectedPersonas.first : nil }
        set { selectedPersonas = newValue.map { [$0] } ?? [] }
    }

    func attachPersona(_ id: String) {
        if id == "actas" { selectedPersona = id; return }
        selectedPersonas.removeAll { $0 == "actas" }
        if !selectedPersonas.contains(id) { selectedPersonas.append(id) }
    }
    private var loadedPersonas = false
    private var personaNames: [String: String] = [:]
    /// Saved personas in host order, with what Tot needs to offer them in an ordinary message.
    private(set) var personaSummaries: [PersonaSummary] = []
    /// Saved persona identity (picture or icon, color) for speaker headers.
    private(set) var personaProfiles: [String: PersonaProfile] = [:]
    func personaName(_ id: String) -> String { personaNames[id] ?? id }
    private var cursor: String?
    private var foreground = false
    @ObservationIgnored private var networkMonitor: NWPathMonitor?
    @ObservationIgnored private var networkPath: NWPath?
    @ObservationIgnored private var streamReceiving = false
    @ObservationIgnored private var streamBackingOff = false
    private var connectionTask: Task<Void, Never>?
    private var snapshotTask: Task<Void, Never>?
    private var refreshID: UUID?
    private var refreshNeeded = false
    private var refreshRevision: Int64?
    private var streamID: UUID?
    private var requestAttempts: Set<String> = []
    private var workerControls: Set<String> = []

    init() {
        #if DEBUG
        if ProcessInfo.processInfo.environment["TOT_UI_SENDER_FIXTURE"] == "1" {
            let record = SenderFixtureHost.record
            connection = record
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [SenderFixtureHost.self]
            api = BackendClient(record: record, configuration: config)
            draft = ComposerState(ComposerDraft())
            phase = "Connected"
            installSenderFixture()
            return
        }
        if ProcessInfo.processInfo.environment["TOT_UI_USAGE_LIMITS_FIXTURE"] == "1" {
            let record = UsageLimitsFixtureHost.record
            connection = record
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [UsageLimitsFixtureHost.self]
            api = BackendClient(record: record, configuration: config)
            return
        }
        if ProcessInfo.processInfo.environment["TOT_UI_APPEARANCE_SYNC_FIXTURE"] == "1" {
            let record = AppearanceFixtureHost.record
            connection = record
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [AppearanceFixtureHost.self]
            api = BackendClient(record: record, configuration: config)
            return
        }
        if ProcessInfo.processInfo.environment["TOT_UI_VIEWPORT_FIXTURE"] == "1" || ProcessInfo.processInfo.environment["TOT_UI_RECONNECT_FIXTURE"] == "1" || ProcessInfo.processInfo.environment["TOT_UI_BROWSER_FIXTURE"] == "1" {
            connection = ConnectionRecord(endpoint: "https://fixture.invalid", instanceId: "00000000-0000-4000-8000-000000000043", origin: "https://fixture.invalid", deviceId: "fixture", accessToken: "", expiresAt: 4102444800000, scopes: ["chat:write", "approvals:answer", "agents:operate"])
            if ProcessInfo.processInfo.environment["TOT_UI_ANSWER_FIXTURE"] == "1", let connection {
                let config = URLSessionConfiguration.ephemeral
                config.protocolClasses = [QuestionAnswerFixtureHost.self]
                api = BackendClient(record: connection, configuration: config)
            }
            if ProcessInfo.processInfo.environment["TOT_UI_ATTACHMENT_FIXTURE"] == "1" {
                let config = URLSessionConfiguration.ephemeral
                config.protocolClasses = [AttachmentFixtureHost.self]
                connection = AttachmentFixtureHost.record
                api = BackendClient(record: AttachmentFixtureHost.record, configuration: config)
            }
            if ProcessInfo.processInfo.environment["TOT_UI_ACTIVITY_COUNT"] != nil,
               ProcessInfo.processInfo.environment["TOT_UI_BUSY_TRANSCRIPT"] != "1" {
                connection = ConnectionRecord(endpoint: "https://fixture.invalid", instanceId: "00000000-0000-4000-8000-000000000043",
                                              origin: "https://fixture.invalid", deviceId: "fixture", accessToken: "",
                                              expiresAt: 4102444800000, scopes: ["read"])
            }
            // Every fixture launch starts from an empty draft so one UI test never inherits another's text.
            draft = ComposerState(ComposerDraft())
            phase = ProcessInfo.processInfo.environment["TOT_UI_RECONNECT_FIXTURE"] == "1" ? "Reconnecting" : "Connected"
            return
        }
        #endif
        loadSavedConnection()
    }

    /// Keychain items and the cached transcript are readable only after the device is unlocked. A
    /// launch that ran before then (prewarming, a locked wake) retries when the app becomes active.
    private func loadSavedConnection() {
        do { if let saved = try CredentialVault.read() { try activate(saved) } }
        catch { self.error = error.localizedDescription }
    }

    #if DEBUG
    func installViewportFixture(_ messages: [ChatMessage], activity: Bool, cards: Bool = false, question: Bool = false, teamQuestion: Bool = false, extraProjectQuestion: Bool = false, activityCount: Int? = nil) {
        let questionKey = ProcessInfo.processInfo.environment["TOT_UI_ANSWER_FIXTURE"] == "1"
            ? QuestionAnswerFixtureHost.key : "fixture-question"
        let pending: [[String: Any]] = question ? [[
            "key": questionKey, "kind": "question", "status": "pending", "live": true, "blocking": true, "schemaHash": "fixture-schema",
            "summary": "Tot needs a decision before continuing.",
            "questions": [
                ["id": "scope", "header": "Scope", "question": "Which scope should the change cover?",
                 "options": [["label": "Narrow", "description": "Only the affected screen"], ["label": "Broad", "description": "Every related screen"]]],
                ["id": "notes", "header": "Notes", "question": "Anything else to keep in mind?", "required": false]
            ]
        ]] : []
        let payload: [String: Any] = [
            "instanceId": "00000000-0000-4000-8000-000000000043", "preferences": [:],
            "coordinator": ["pending": pending, "workerResults": cards ? [["messageId": "fixture-outcome", "environmentId": "fixture", "threadId": "fixture", "runId": "fixture"]] : []],
            "messages": try! JSONSerialization.jsonObject(with: JSONEncoder().encode(messages)),
            "agents": ["agents": activity ? [["threadId": "fixture", "title": "Viewport check", "status": "running", "runId": "fixture", "ownedByTot": true, "projectTitle": "Viewport", "projectId": "fixture", "environmentId": "fixture"]] : []],
        ]
        var snapshot = payload
        if ProcessInfo.processInfo.environment["TOT_UI_COMPLETION_FIXTURE"] == "1", let fact = messages.first(where: { WorkerResult($0) != nil }) {
            snapshot["coordinator"] = ["pending": pending, "workerResults": [["messageId": fact.sourceID, "environmentId": "fixture", "threadId": "fixture", "runId": "fixture"]]]
        }
        if teamQuestion, var request = pending.first {
            request["key"] = "fixture-team-question"
            request["title"] = "Question worker"
            request["threadId"] = "fixture-asking-worker"
            request["environmentId"] = "fixture"
            request["projectId"] = "fixture"
            var scoped = [request]
            if extraProjectQuestion {
                var unrelated = request
                unrelated["key"] = "fixture-other-project-question"
                unrelated["title"] = "Other project worker"
                unrelated["projectId"] = "different-project"
                unrelated["threadId"] = "different-worker"
                scoped.append(unrelated)
                unrelated["key"] = "fixture-other-environment-question"
                unrelated["title"] = "Other environment worker"
                unrelated["projectId"] = "fixture"
                unrelated["environmentId"] = "different-environment"
                scoped.append(unrelated)
            }
            snapshot["pendingInputs"] = scoped
            snapshot["coordinator"] = [:]
            snapshot["agents"] = ["agents": [
                ["threadId": "fixture-asking-worker", "title": "Question worker", "status": "waiting",
                 "runId": "asking-run", "ownedByTot": true, "projectTitle": "Viewport", "projectId": "fixture",
                 "environmentId": "fixture", "attention": "question"],
                ["threadId": "fixture-other-worker", "title": "Read-only worker", "status": "running",
                 "runId": "other-run", "ownedByTot": true, "projectTitle": "Viewport", "projectId": "fixture",
                 "environmentId": "fixture"]
            ]]
        }
        if let activityCount {
            unfinishedWork = []
            let workers = (0..<activityCount).map { index in
                ActivityWorker(threadId: "fixture-worker-\(index)", rootThreadId: index == 0 ? "fixture-project" : "fixture",
                               title: index == 0 ? "Check the iPhone layout" : "Review the export")
            }
            snapshot["coordinator"] = ["session": ["id": "fixture", "state": "idle", "environmentId": "fixture"]]
            activityWorkers = workers
            var projectWorkers = workers.prefix(1).map { worker in
                PersonaActivity.Worker(threadId: worker.threadId, title: worker.title, status: "running",
                                       driverKind: "codex", model: "gpt-6", reasoningLabel: nil,
                                       startedAt: nil, attention: nil, paused: nil, timing: nil)
            }
            if ProcessInfo.processInfo.environment["TOT_UI_TEAM_SNOOZED_FIXTURE"] == "1" {
                projectWorkers.append(PersonaActivity.Worker(
                    threadId: "fixture-snoozed", title: "Finish the fixture checkout", status: "completed",
                    driverKind: "codex", model: "gpt-6", reasoningLabel: nil,
                    startedAt: nil, attention: nil, paused: nil, timing: nil,
                    snooze: .init(kind: "checkout", until: nil, resetAt: nil, autoResume: true)))
            }
            projectBotActivities = ["fixture": PersonaActivity(id: "fixture-bot", name: "Calendar",
                mainProjectThreadId: "fixture-project",
                threads: [.init(threadId: "fixture-project", title: "Calendar", working: nil, attention: nil)],
                workers: projectWorkers)]
        }
        state = try! JSONDecoder().decode(BackendState.self, from: JSONSerialization.data(withJSONObject: snapshot))
        activityCatalogCurrent = true
        if ProcessInfo.processInfo.environment["TOT_UI_SPEAKER_FIXTURE"] == "1" {
            loadedPersonas = true
            personaNames = ["scout": "Scout"]
            personaProfiles = ["scout": PersonaProfile(id: "scout", name: "Scout", icon: nil, color: .indigo, updatedAt: "", projectId: nil)]
        }
        rebuildConversation()
    }

    func setViewportFixtureWorking(_ working: Bool) {
        let payload = working ? #"{"type":"snapshot","runs":[{"id":"fixture-run","status":"running","workId":"fixture-work"}],"replies":[],"activity":[]}"# : #"{"type":"snapshot","runs":[],"replies":[],"activity":[]}"#
        _ = live.apply(try! JSONDecoder().decode(LiveThread.Frame.self, from: Data(payload.utf8)))
        activityMainCurrent = true
    }

    func finishViewportReconnectFixture() {
        phase = "Connected"
        installViewportFixture([ChatMessage(id: "fixture-recovered", role: "user", text: "The saved host recovered.", work_id: nil, run_id: nil, created_at: "2026-10-31T10:00:00Z", photos: nil)], activity: false)
    }

    func installSenderFixture() {
        let messages: [ChatMessage] = [
            ChatMessage(id: "main-user-1", role: "user", text: "Can you coordinate the layout pass?",
                        work_id: "w-1", run_id: nil, created_at: "2026-12-06T10:00:00Z", photos: nil),
            ChatMessage(id: "main-persona-1", role: "assistant", text: "[[act-as:scout]] Checked the spacing tokens across iOS and desktop.",
                        work_id: "w-1", run_id: "r-1", created_at: "2026-12-06T10:00:05Z", photos: nil),
            ChatMessage(id: "main-bot-handoff", role: "agent", text: "Field Notes handed off the verified layout report.",
                        work_id: nil, run_id: nil, created_at: "2026-12-06T10:00:10Z", photos: nil,
                        createdBy: "agent", senderIdentity: .projectBot(id: "project-bot-field", name: "Field Notes"),
                        senderLabel: "Field Notes"),
            ChatMessage(id: "main-unverified", role: "agent", text: "Cross-project status update without disclosed identity.",
                        work_id: nil, run_id: nil, created_at: "2026-12-06T10:00:15Z", photos: nil,
                        createdBy: "agent", senderThreadId: "foreign-private-thread"),
            ChatMessage(id: "main-tot-reply", role: "assistant", text: "Both updates are logged and ready for review.",
                        work_id: "w-2", run_id: "r-2", created_at: "2026-12-06T10:00:20Z", photos: nil),
        ]
        let payload: [String: Any] = [
            "instanceId": SenderFixtureHost.record.instanceId,
            "preferences": ["nickname": "Tot"],
            "coordinator": ["session": ["id": "fixture", "state": "idle", "environmentId": "fixture", "threadId": "tot-chat:main"]],
            "discovery": [
                "projects": [
                    ["id": "proj-field", "title": "Field Notes", "path": "/fixture/field"],
                    ["id": "proj-cal", "title": "Calendar", "path": "/fixture/calendar"],
                ]
            ],
            "messages": try! JSONSerialization.jsonObject(with: JSONEncoder().encode(messages)),
            "agents": [
                "agents": [[
                    "threadId": "fixture-worker", "parentThreadId": "tot-project-bot:field",
                    "title": "Layout worker", "status": "completed", "runId": "worker-run",
                    "ownedByTot": true, "projectTitle": "Field Notes", "projectId": "proj-field",
                    "environmentId": "fixture", "driverKind": "codex", "model": "gpt-6"
                ]]
            ]
        ]
        state = try! JSONDecoder().decode(BackendState.self, from: JSONSerialization.data(withJSONObject: payload))
        activityCatalogCurrent = true
        loadedPersonas = true
        personaNames = [
            "scout": "Scout",
            "project-bot-field": "Field Notes",
            "project-bot-cal": "Calendar",
        ]
        personaProfiles = [
            "scout": PersonaProfile(id: "scout", name: "Scout", icon: nil, color: .indigo, updatedAt: "", projectId: nil),
            "project-bot-field": PersonaProfile(id: "project-bot-field", name: "Field Notes", icon: nil, color: .teal, updatedAt: "", projectId: "proj-field"),
            "project-bot-cal": PersonaProfile(id: "project-bot-cal", name: "Calendar", icon: nil, color: .amber, updatedAt: "", projectId: "proj-cal"),
        ]
        projectBotActivities = [
            "proj-field": PersonaActivity(id: "project-bot-field", name: "Field Notes",
                                          mainProjectThreadId: "tot-project-bot:field",
                                          threads: [.init(threadId: "tot-project-bot:field", title: "Field Notes", working: false, attention: nil)],
                                          workers: []),
            "proj-cal": PersonaActivity(id: "project-bot-cal", name: "Calendar",
                                        mainProjectThreadId: "tot-project-bot:cal",
                                        threads: [.init(threadId: "tot-project-bot:cal", title: "Calendar", working: false, attention: nil)],
                                        workers: []),
        ]
        rebuildConversation()
    }
    #endif

    var nickname: String { state?.preferences.nickname ?? "Tot" }
    var appearance: CompanionAppearance { CompanionAppearance(saved: state?.preferences.appearance ?? UserDefaults.standard.string(forKey: "Tot.appearance")) }
    func openReply(_ route: NotificationRoute) async throws {
        let owner = api
        var seen = Set<MessageSearchCursor>()
        var refreshed = false
        while !Task.isCancelled, owner != nil, api === owner {
            let session = state?.coordinator?.session
            guard route.canOpenReply(instance: connection?.instanceId, environment: session?.environmentId,
                                     thread: session?.threadId) else {
                throw TotError.message("This reply belongs to another conversation.")
            }
            if let message = messages.last(where: {
                route.matchesReply(role: $0.role, run: $0.run_id, work: $0.work_id)
            }) {
                jumpTarget = message.id
                return
            }
            // A notification can beat the first snapshot after the app wakes.
            if !refreshed {
                refreshed = true
                try await refresh()
                guard !Task.isCancelled, api === owner else { return }
                // A normal refresh projects the new rows on a background task.
                // A jump needs them in this turn, even on a single-page chat.
                rebuildConversation()
                continue
            }
            guard let cursor = searchCursor, seen.insert(cursor).inserted, await loadOlder() else {
                throw TotError.message("This reply couldn’t be found in the conversation.")
            }
        }
    }

    func showProof(_ id: String) async throws {
        let owner = api
        while !messages.contains(where: { $0.id == id || $0.sourceID == id }) {
            guard owner != nil, api === owner, let before = cursor, !busy, !loadingHistory else { throw TotError.message("This proof is unavailable in the conversation.") }
            await loadOlder()
            guard cursor != before else { throw TotError.message("Earlier messages could not be loaded.") }
        }
        guard api === owner, let message = messages.first(where: { $0.id == id || $0.sourceID == id }) else { throw TotError.message("The host changed.") }
        jumpTarget = message.id
    }

    func restoreDraft(_ text: String, photos: [Photo], records: Data?, reply: ComposerDraft.ReplyReference?) throws {
        guard connection?.canChat == true, draft.pending == nil, !uploading,
              draft.text.isEmpty, draft.photos.isEmpty, draft.task == nil, draft.reply == nil, draft.contextRecords == nil else {
            throw TotError.message("Save or clear the current draft before restoring this prompt.")
        }
        let unpacked = TaskReference.unpack(text)
        draft.text = unpacked.text; draft.task = unpacked.tasks.first; draft.extraTasks = Array(unpacked.tasks.dropFirst())
        draft.photos = photos; draft.contextRecords = records; draft.reply = reply
        persist(); composerFocusRequest += 1
    }

    func clearSavedContext() { draft.contextRecords = nil; persist() }

    func insertPanelDraft(_ text: String) throws {
        guard connection?.canChat == true, draft.pending == nil else {
            throw TotError.message("Finish the pending message and check chat access before adding to the draft.")
        }
        let value = draft.text.isEmpty ? text : draft.text + "\n\n" + text
        guard value.utf16.count <= 30000 else { throw TotError.message("This would exceed the message limit.") }
        composerText = value
        composerFocusRequest += 1
    }

    func preferences(_ values: [String: Any]) async throws {
        guard let api, connection?.scopes.contains("settings:write") == true else { throw TotError.message("This device needs settings access.") }
        try await api.post("/api/preferences", values)
        try await refresh()
    }
    private var transcriptInput: ConversationInput {
        ConversationInput(optimistic: optimistic, older: older, recent: state?.messages ?? [],
                        replies: live.users + live.replies.map(\.message), thread: threadWindow?.messages ?? [],
                        activity: activityStarts, routines: state?.routineRuns ?? [],
                        personaImages: phase == "Connected" ? personaImages : [], known: knownOrder)
    }

    private func applyTranscript(_ next: ConversationInput.Projection) {
        knownOrder = next.order
        if next.messages != messages { messages = next.messages }
        if next.speakers != precedingSpeakers { precedingSpeakers = next.speakers }
        if next.confirmed != confirmedReplyIDs { confirmedReplyIDs = next.confirmed }
        if next.rows != conversationRows { conversationRows = next.rows }
    }

    private func rebuildConversation() {
        transcriptGeneration &+= 1
        applyTranscript(transcriptInput.project())
    }

    private func scheduleConversation() {
        projectionNeeded = true
        guard projectionTask == nil else { return }
        projectionTask = Task {
            // Publish the first chunk promptly, then coalesce subsequent chunks during the same burst.
            while projectionNeeded {
                let generation = transcriptGeneration
                let input = transcriptInput
                projectionNeeded = false
                let next = await Task.detached(priority: .userInitiated) { input.project() }.value
                // A new local send or a host switch supersedes an in-progress projection.
                if generation == transcriptGeneration {
                    applyTranscript(next)
                    if saveAfterProjection && !projectionNeeded {
                        saveAfterProjection = false
                        saveConversationSnapshot()
                    }
                }
                try? await Task.sleep(for: .milliseconds(40))
            }
            projectionTask = nil
            finishHostUpdateIfReady()
        }
    }

    private func rebuildActivity() {
        var byID: [String: LiveThread.Activity] = [:]
        for item in (state?.work.flatMap { $0.threadActivity ?? [] } ?? []) + live.activity { byID[item.id] = item }
        var grouped: [String: [LiveThread.Activity]] = [:]
        var starts: [String: Date] = [:]
        for item in byID.values where item.isTranscriptActivity {
            guard let workId = item.workId else { continue }
            grouped[workId, default: []].append(item)
            if let at = item.createdAt.flatMap(NativeTimestampParser.parse) { starts[workId] = min(starts[workId] ?? at, at) }
        }
        for key in grouped.keys { grouped[key]?.sort { ($0.createdAt ?? "", $0.itemId) < ($1.createdAt ?? "", $1.itemId) } }
        activityByWork = grouped
        for work in state?.work ?? [] where work.error != nil && starts[work.id] == nil {
            if let at = work.updated_at.flatMap(NativeTimestampParser.parse) { starts[work.id] = at }
        }
        if starts != activityStarts { activityStarts = starts }
    }
    var hasOlder: Bool { cursor != nil || threadWindow?.historyCursor != nil }
    var searchCursor: MessageSearchCursor? {
        hasOlder ? .main(cursor, threadWindow?.historyCursor) : nil
    }
    var agents: [Agent] {
        var byID: [String: Agent] = [:]
        for agent in state?.agents?.all ?? [] { byID[agent.id] = agent }
        return byID.values.sorted { ($0.startedAt ?? "", $0.id) < ($1.startedAt ?? "", $1.id) }
    }
    var executingAgents: [Agent] { agents.filter(\.isExecuting) }
    /// Delegated work still running in this conversation, such as a research child that keeps going
    /// after Tot's turn ends. It clears when the child's own run ends; workers already shown as
    /// project activity are not repeated.
    var delegatedChildren: [ConversationWindow.Child] {
        guard phase == "Connected", threadCurrent, let children = threadWindow?.children, !children.isEmpty else { return [] }
        let shown = Set(projectActivity.flatMap(\.agents)
            .filter { ($0.environmentId ?? personaEnvironment) == personaEnvironment }.map(\.threadId))
        return children.filter { child in child.childThreadId.map { !shown.contains($0) } ?? true }
    }
    var personaActivity: [PersonaActivity] { phase == "Connected" ? activePersonas : [] }
    var personaEnvironment: String? { state?.coordinator?.session?.environmentId }
    struct PhoneChannel: Identifiable, Hashable {
        let id, title: String
        let projectId: String?
        let thread: WorkerReference?
        var projectThreadID: String? = nil
        var conversationKey: String { projectThreadID ?? id }
    }

    var phonePersonas: [PhoneChannel] {
        personaProfiles.values.filter { $0.projectId == nil }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            .map { PhoneChannel(id: $0.id, title: $0.name, projectId: nil, thread: nil) }
    }

    func phonePersonaThreads(_ id: String) -> [PersonaActivity.Thread] {
        allPhonePersonaActivities[id]?.threads ?? []
    }

    func linkedIssues(in worker: WorkerReference) -> [PersonaActivity.LinkedIssue] {
        guard phase == "Connected", worker.environmentId == personaEnvironment else { return [] }
        for bot in projectBotActivities.values {
            if let issues = bot.issueLinks[worker.threadId] { return issues }
        }
        return []
    }

    func unreadPersonaReply(in worker: WorkerReference) -> String? {
        guard phase == "Connected", worker.environmentId == personaEnvironment,
              worker.threadId.hasPrefix("tot-persona:") || worker.threadId.hasPrefix("tot-project-bot:") else { return nil }
        let summaries = worker.threadId.hasPrefix("tot-persona:") ? allPhonePersonaActivities : projectBotActivities
        return summaries.values.lazy.flatMap(\.threads).first {
            $0.id == worker.threadId && $0.unread == true
        }?.latestReplyId
    }

    func phoneThread(for channel: PhoneChannel) -> WorkerReference? {
        guard let environment = personaEnvironment else { return channel.thread }
        if let projectId = channel.projectId {
            if let selected = channel.projectThreadID {
                return projectBotActivities[projectId]?.threads.first { $0.id == selected }?
                    .reference(title: channel.title, environment: environment)
            }
            return projectBotActivities[projectId]?.mainProjectThread?.reference(title: channel.title, environment: environment)
                ?? channel.thread
        }
        guard let id = personaSummaries.first(where: { $0.id == channel.id })?.threadId else { return channel.thread }
        let thread = allPhonePersonaActivities[channel.id]?.threads.first { $0.id == id }
        return thread?.reference(title: channel.title, environment: environment)
            ?? WorkerReference(threadId: id, environmentId: environment, title: channel.title, status: "")
    }

    var phoneFlightProjects: [PersonaActivity] {
        projectBotActivities.values.filter { $0.threads.contains(where: \.isInFlight) || $0.workers.contains(where: \.isInFlight) }.sorted {
            $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }

    struct PhoneTeamKey: Hashable {
        let botId: String
        let environment: String
    }

    enum PhoneTeamHistory {
        case loading(UUID, previous: [PersonaActivity.SettledWorker]?)
        case ready([PersonaActivity.SettledWorker])
        case unavailable

        var workers: [PersonaActivity.SettledWorker]? {
            switch self {
            case .loading(_, let previous): previous
            case .ready(let workers): workers
            case .unavailable: nil
            }
        }
    }

    private var phoneTeamHistory: [PhoneTeamKey: PhoneTeamHistory] = [:]

    func phoneTeamKey(for channel: PhoneChannel) -> PhoneTeamKey? {
        guard channel.projectId != nil, phase == "Connected", let environment = personaEnvironment else { return nil }
        return PhoneTeamKey(botId: channel.id, environment: environment)
    }

    func phoneTeamHistory(for key: PhoneTeamKey) -> PhoneTeamHistory? { phoneTeamHistory[key] }

    var phoneDrawerAPI: BackendClient? {
        #if DEBUG
        api ?? ActivityDrawerFixtureHost.client
        #else
        api
        #endif
    }

    private var phoneFlightStateAPI: BackendClient? {
        #if DEBUG
        api ?? ActivityDrawerFixtureHost.stateClient
        #else
        api
        #endif
    }

    func warmPhoneTeam(_ key: PhoneTeamKey) {
        guard phase == "Connected", personaEnvironment == key.environment else { return }
        if case .loading = phoneTeamHistory[key] { return }
        let receipt = UUID()
        let previous = phoneTeamHistory[key]?.workers
        phoneTeamHistory[key] = .loading(receipt, previous: previous)
        Task {
            let workers = await phoneSettledWorkers(key)
            guard case .loading(let current, _) = phoneTeamHistory[key], current == receipt else { return }
            phoneTeamHistory[key] = (workers ?? previous).map(PhoneTeamHistory.ready) ?? .unavailable
        }
    }

    private func phoneSettledWorkers(_ key: PhoneTeamKey) async -> [PersonaActivity.SettledWorker]? {
        struct Catalog: Decodable, Sendable {
            struct Bot: Decodable, Sendable {
                let id: String
                let settledWorkers: [PersonaActivity.SettledWorker]?
            }
            let projectBots: [Bot]?
            let environmentId: String?
        }
        guard let client = phoneDrawerAPI, phase == "Connected", personaEnvironment == key.environment,
              let query = key.botId.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-"))) else { return nil }
        let stream = streamID
        let catalog: Catalog? = try? await client.projectCatalog("settledProject=\(query)", settledWorkers: .selected)
        guard phoneDrawerAPI === client, streamID == stream, phase == "Connected", !Task.isCancelled,
              catalog?.environmentId == key.environment else { return nil }
        return catalog?.projectBots?.first { $0.id == key.botId }?.settledWorkers
    }

    // Search only workers already available on this host. Opening search must never
    // fan out into a history request for every project.
    var searchableWorkers: [WorkerReference] {
        guard let environment = personaEnvironment else { return [] }
        var seen = Set<String>()
        var results: [WorkerReference] = []
        for agent in localWorkers.reversed() {
            var worker = agent.reference
            worker.expectsQuestion = agent.attention == "question"
            if seen.insert(worker.id).inserted { results.append(worker) }
        }
        for project in projectBotActivities.values.sorted(by: { $0.name < $1.name }) {
            for item in project.workers {
                let worker = item.reference(environment: environment, project: project.name)
                if seen.insert(worker.id).inserted { results.append(worker) }
            }
            let key = PhoneTeamKey(botId: project.id, environment: environment)
            for item in phoneTeamHistory[key]?.workers ?? [] {
                let worker = item.reference(environment: environment, project: project.name)
                if seen.insert(worker.id).inserted { results.append(worker) }
            }
        }
        return results
    }

    var phoneFlightWorkers: [Agent] {
        guard phase == "Connected", !restoredSnapshot, let environment = personaEnvironment else { return [] }
        return agents.filter { agent in
            agent.environmentId == environment && agent.ownedByTot == true &&
                (ProjectActivity.activeStates.contains(agent.status) || agent.isExecuting ||
                 agent.attention == "approval" || agent.attention == "question" ||
                 (agent.resumable == true && agent.stopMode != "stop"))
        }
    }

    struct FlightWork: Decodable, Sendable, Identifiable {
        struct Target: Decodable, Sendable {
            let kind: String
            let threadId: String?
            let url: URL?
        }
        let id, title, status, reason: String
        let projectId: String?
        let target: Target?
    }

    var phoneWorkPlan: PhoneWorkPlan? {
        guard phase == "Connected", !restoredSnapshot, activityCatalogCurrent,
              let environment = personaEnvironment, activityPlanEnvironment == environment else { return nil }
        return activityPlan
    }

    var phoneUnfinishedWork: [FlightWork]? {
        guard phase == "Connected", !restoredSnapshot, activityCatalogCurrent else { return nil }
        guard let plan = phoneWorkPlan else { return unfinishedWork }
        let shown = Set(plan.items.map { "ordered:" + $0.id })
        return unfinishedWork?.filter { !shown.contains($0.id) }
    }

    func flightProjectName(_ id: String?) -> String? {
        id.flatMap { projectBotActivities[$0]?.name }
    }

    var phoneFlightIsEmpty: Bool {
        composerActivity().count == 0 && !hasOtherFlightItems && phoneWorkPlan?.items.isEmpty != false
    }

    private var hasOtherFlightItems: Bool {
        if phoneWorkPlan?.hasOpenSteps == true || phoneUnfinishedWork?.isEmpty == false || !phoneFlightWorkers.isEmpty { return true }
        guard personaEnvironment != nil else { return false }
        return !phoneFlightProjects.isEmpty || personaActivity.contains { $0.visibleThreads.contains(where: \.isInFlight) }
    }

    func phoneProjectIsRunning(_ id: String, thread: String? = nil) -> Bool {
        guard phase == "Connected" else { return false }
        if let thread { return projectBotActivities[id]?.threads.contains { $0.id == thread && $0.isInFlight } == true }
        if projectBotActivities[id]?.isWorking == true { return true }
        // The same grouping as Team also resolves workers whose thread carries only its parent.
        return projectActivity.contains { group in
            group.projectId == id && group.environmentId == personaEnvironment &&
                group.agents.contains { $0.isExecuting && $0.attention == nil }
        }
    }

    func phonePersonaIsRunning(_ id: String) -> Bool {
        phase == "Connected" && allPhonePersonaActivities[id]?.isWorking == true
    }

    func phoneChannel(forProjectBot id: String) -> PhoneChannel? {
        guard let entry = projectBotActivities.first(where: { $0.value.id == id }) else { return nil }
        return PhoneChannel(id: id, title: entry.value.name, projectId: entry.key, thread: nil)
    }

    func projectId(forBotID botID: String) -> String? {
        if let projectId = personaProfiles[botID]?.projectId { return projectId }
        return projectBotActivities.first(where: { $0.value.id == botID })?.key
    }

    func resolvedSender(for message: ChatMessage) -> ResolvedMessageSender {
        let environment = personaEnvironment
        let authorizedProjects = Set((state?.discovery?.projects ?? []).map(\.id))
            .union(projectBotActivities.keys)
        return message.resolvedMainSender(
            mainThreadId: state?.coordinator?.session?.threadId,
            mainName: nickname,
            personaByThread: { threadId in
                if let summary = personaSummaries.first(where: { $0.threadId == threadId }) {
                    return (summary.id, summary.name)
                }
                if let activity = allPhonePersonaActivities.values.first(where: {
                    $0.threads.contains(where: { $0.id == threadId })
                }) {
                    return (activity.id, activity.name)
                }
                return nil
            },
            projectBotByThread: { threadId in
                guard let entry = projectBotActivities.first(where: { $0.value.mainProjectThreadId == threadId }) else {
                    return nil
                }
                return (entry.value.id, entry.key, entry.value.name)
            },
            workerByThread: { threadId in
                guard let agent = agents.first(where: {
                    $0.threadId == threadId && ($0.environmentId == nil || $0.environmentId == environment)
                }) else { return nil }
                if let projectId = agent.projectId, !authorizedProjects.contains(projectId) {
                    return nil
                }
                return (agent.projectId, agent.title)
            },
            projectIdForBot: { botID in projectId(forBotID: botID) }
        )
    }

    func resolvedSender(for item: WorkerTranscript.Item, channel: PhoneChannel?, workerProjectId: String?) -> ResolvedMessageSender {
        let scopedProjectId = channel?.projectId ?? workerProjectId
        let scopedBot = scopedProjectId.flatMap { projectBotActivities[$0] }
        let scopedProjectName = channel?.projectId != nil ? channel?.title : scopedBot?.name
        let scopedBotThreadId = channel?.projectThreadID ?? scopedBot?.mainProjectThreadId ?? (channel?.projectId != nil ? channel?.thread?.threadId : nil)
        let scopedBotId = scopedBot?.id ?? (channel?.projectId != nil ? channel?.id : nil)
        return item.resolvedSender(
            projectId: scopedProjectId,
            projectName: scopedProjectName,
            projectBotThreadId: scopedBotThreadId,
            projectBotId: scopedBotId,
            projectIdForBot: { botID in projectId(forBotID: botID) }
        )
    }

    func phoneProjectTeam(for channel: PhoneChannel) -> ProjectActivity? {
        guard let projectId = channel.projectId else { return nil }
        let environment = personaEnvironment ?? channel.thread?.environmentId
        if let team = projectActivity.first(where: { $0.projectId == projectId && $0.environmentId == environment }) {
            return team
        }
        return ProjectActivity(id: "project:\(environment ?? ""):\(projectId)", projectId: projectId,
                               environmentId: environment, project: channel.title,
                               bot: projectBotActivities[projectId], agents: [])
    }

    private var allPhonePersonaActivities: [String: PersonaActivity] = [:]
    struct DrawerProjectChannel: Identifiable {
        let id: String
        let title: String
        let channel: PhoneChannel?
        let pinned: Bool
        let working: Bool
        let unread: Bool
        let lastActivityAtMs: UInt64
    }

    func drawerProjectChannels(folders: [ProjectFolder]) -> [DrawerProjectChannel] {
        var titles = Dictionary(folders.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
        for (id, bot) in projectBotActivities { titles[id] = bot.name }
        return titles.map { id, title in
            let main = projectBotActivities[id]?.mainProjectThread
            let thread = personaEnvironment.flatMap { environment in
                main?.reference(title: title, environment: environment)
            }
            let activity = projectBotActivities[id]
            let channel = activity.map { PhoneChannel(id: $0.id, title: title, projectId: id, thread: thread) }
            return DrawerProjectChannel(id: id, title: title, channel: channel,
                pinned: activity?.pinned ?? false, working: activity?.isWorking ?? false,
                unread: phase == "Connected" && activity?.threads.contains { $0.unread == true && $0.latestReplyId != nil } == true,
                lastActivityAtMs: activity?.lastActivityAtMs ?? 0)
        }.sorted {
            if $0.pinned != $1.pinned { return $0.pinned }
            if $0.lastActivityAtMs != $1.lastActivityAtMs { return $0.lastActivityAtMs > $1.lastActivityAtMs }
            let order = $0.title.localizedStandardCompare($1.title)
            return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
        }
    }

    func projectBot(for group: ProjectActivity) -> PersonaActivity? {
        guard phase == "Connected", let projectId = group.projectId, let environment = personaEnvironment,
              group.environmentId == environment else { return nil }
        return projectBotActivities[projectId]
    }
    var projectActivity: [ProjectActivity] {
        let agents = agents
        guard phase == "Connected", let environment = personaEnvironment else { return ProjectActivity.groups(agents) }
        let personaThreads = Set(personaActivity.flatMap { persona in
            persona.threads.map(\.id) + persona.workers.map(\.id) +
                persona.children(in: agents, environment: environment).map(\.threadId)
        })
        let projectAgents = agents.filter { $0.environmentId != environment || !personaThreads.contains($0.threadId) }
        return ProjectActivity.groups(projectAgents, bots: projectBotActivities, botEnvironment: environment)
    }
    private var composerCoordinatorWorking: Bool {
        guard phase == "Connected", !restoredSnapshot,
              !mainSendBlocked else { return false }
        if conversationTarget != nil {
            return foreground && threadCurrent && threadWindow?.active != nil
        }
        if activityMainCurrent { return live.coordinatorWorking }
        let session = state?.coordinator?.session
        return activityCatalogCurrent && (session?.executing ??
            (session?.activeRunId != nil && ["running", "in_progress"].contains(session?.state ?? "")))
    }

    private var mainSendBlocked: Bool {
        coordinatorRequests.contains { $0.live == true && $0.blocking != false }
    }

    private var mainSendStatus: ComposerActivity.Reply? {
        guard let mainSend else { return nil }
        if conversationTarget == nil || threadCurrent {
            let status = conversationTarget == nil
                ? live.runs.last(where: { ($0.workId ?? $0.userMessageId) == mainSend.id })?.status ?? workByID[mainSend.id]?.status
                : threadWindow?.runs.last(where: { $0.userMessageId == mainSend.id })?.status
            switch status {
            case "queued": return .queued
            case "preparing", "starting", "running", "in_progress": return mainSendBlocked ? nil : .working
            case nil, "sending": break
            default: return nil
            }
        }
        switch mainSend.receipt {
        case .starting: return mainSendBlocked ? nil : .working
        case .waiting: return nil
        case .unconfirmed:
            return !directInFlight.contains(mainSend.id) && draft.outbox.contains { $0.id == mainSend.id }
                ? .unconfirmed : nil
        }
    }

    private func trackMainSend(_ id: String, expectingStart: Bool) {
        mainSend = MainSend(id: id, receipt: expectingStart ? .starting : .waiting)
        guard expectingStart else { return }
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(15))
            guard let self, self.mainSend?.id == id, self.mainSend?.receipt == .starting else { return }
            self.mainSend?.receipt = .waiting
        }
    }

    private func markMainSendUnconfirmed(_ id: String) {
        if mainSend?.id == id { mainSend?.receipt = .unconfirmed }
    }

    func providerStartup(for thread: String?) -> String? {
        guard phase == "Connected", !restoredSnapshot, let thread else { return nil }
        return state?.providerStartup[thread]
    }

    func composerActivity(channel: PhoneChannel? = nil, threadId: String? = nil) -> ComposerActivity {
        let hasDrawer = channel == nil || channel?.projectId != nil
        guard phase == "Connected", !restoredSnapshot else {
            return .init(waiting: hasDrawer ? .unavailable : nil)
        }
        let persona = channel.flatMap { channel -> PersonaActivity? in
            if let projectId = channel.projectId { return projectBotActivities[projectId] }
            return allPhonePersonaActivities[channel.id]
        }
        let root = threadId ?? channel?.projectThreadID ?? persona?.mainProjectThreadId ?? channel.flatMap { channel in
            personaSummaries.first { $0.id == channel.id }?.threadId
        }
        let thread = activityCatalogCurrent ? persona?.threads.first { $0.id == root } : nil
        let working = channel == nil ? composerCoordinatorWorking :
            (thread?.executing ?? (channel?.projectId != nil && thread?.isWorking == true))

        var workers: [WorkerReference] = []
        if activityCatalogCurrent {
            if let activityWorkers {
                workers = activityWorkers.filter { channel == nil || $0.rootThreadId == root }.map {
                    WorkerReference(threadId: $0.threadId, environmentId: personaEnvironment, title: $0.title, status: "running")
                }
            } else if channel == nil {
                workers = projectActivity.flatMap(\.agents)
                    .filter { $0.runId != nil && $0.status == "running" && $0.attention == nil }.map(\.reference)
            } else if let root, let environment = personaEnvironment {
                let observedChildren = agents.filter {
                    $0.ownedByTot == true && $0.environmentId == environment && $0.parentThreadId == root
                        && $0.runId != nil && $0.status == "running" && $0.attention == nil
                }
                workers = observedChildren.map(\.reference)
                if channel?.projectId != nil {
                    workers += (persona?.workers ?? []).filter {
                        $0.status == "running" && $0.paused != true && $0.attention == nil
                    }.map { WorkerReference(threadId: $0.id, environmentId: environment, title: $0.title, status: $0.status) }
                }
            }
        }
        let workerIDs = Set(workers.map(\.threadId))
        let children = channel == nil && threadCurrent ? (threadWindow?.children ?? []).filter { child in
            child.status == "running" && child.childThreadId.map { !workerIDs.contains($0) } != false
        } : []
        var seen: Set<String> = []
        let runningWorkers = workers.filter { seen.insert($0.id).inserted }
        let queued = channel?.projectId != nil && thread?.queued == true
        let starting = thread?.starting == true && thread?.needsInput != true
        let reply = (channel == nil ? mainSendStatus : nil) ?? (working ? .working : queued ? .queued : starting ? .starting : nil)
        let blocked = channel == nil ? mainSendBlocked : thread?.needsInput == true
        let startup = blocked || reply == .queued || reply == .unconfirmed ? nil :
            providerStartup(for: channel == nil ? state?.coordinator?.session?.threadId : root)
        let waiting: ComposerActivity.Work?
        if !activityCatalogCurrent && (channel == nil || channel?.projectId != nil || root != nil) {
            waiting = .unavailable
        } else if channel == nil && runningWorkers.isEmpty && children.isEmpty {
            let snoozed = Set(projectBotActivities.values.flatMap(\.workers)
                .filter { $0.snooze != nil }.map(\.id)).count
            if snoozed > 0 { waiting = .snoozed(snoozed) }
            else { waiting = hasOtherFlightItems ? .inFlight : nil }
        } else { waiting = nil }
        return ComposerActivity(reply: startup == nil ? reply : .starting, startup: startup, waiting: waiting, workers: runningWorkers, children: children)
    }
    var localWorkers: [Agent] {
        guard let environment = state?.coordinator?.session?.environmentId else { return [] }
        let liveWorkers = state?.agents?.agents.compactMap(\.value) ?? []
        return liveWorkers.filter { $0.environmentId == environment && $0.ownedByTot == true }
            .sorted { ($0.startedAt ?? "", $0.id) < ($1.startedAt ?? "", $1.id) }
    }
    var localWorkerError: String? {
        guard let environment = state?.coordinator?.session?.environmentId else { return nil }
        let messages = state?.agents?.errors?.filter { $0.environmentId == environment }.map(\.message) ?? []
        return messages.isEmpty ? nil : messages.joined(separator: "\n")
    }
    func activity(forWork id: String) -> [LiveThread.Activity] { activityByWork[id] ?? [] }
    /// Whether a request's activity can no longer be running: its work ended, or no record or live run claims it.
    func settled(_ workId: String?) -> Bool {
        guard let workId else { return true }
        if let threadWindow, let run = threadWindow.runs.last(where: { $0.userMessageId == workId || $0.id == work(workId)?.run_id }) {
            return !threadCurrent || !run.isWorking
        }
        if let work = work(workId) { return LiveThread.terminal.contains(work.status) }
        return !live.runs.contains { $0.workId == workId }
    }
    /// Hold a reply's published outputs only while its exact run is still live in this conversation.
    func replyRunWorking(_ id: String?) -> Bool {
        guard let id else { return false }
        if let threadWindow {
            return threadCurrent && threadWindow.runs.contains { $0.id == id && $0.isWorking }
        }
        return live.runs.contains { $0.id == id && !LiveThread.terminal.contains($0.status) }
    }

    func work(_ id: String?) -> BackendState.Work? {
        guard let id else { return nil }
        return workByID[id]
    }
    var conversationConnectionTitle: String? {
        guard state != nil, connection != nil,
              !["Paused", "Disconnected", "Pairing required"].contains(phase) else { return nil }
        return ConnectionIssue.conversationTitle(
            threadCurrent: threadCurrent, hasThreadWindow: threadWindow != nil,
            hostConnected: phase == "Connected", restoredSnapshot: restoredSnapshot,
            writeReady: chatWriteReady, issue: connectionIssue
        )
    }
    var reconnectingConversation: Bool { conversationConnectionTitle != nil }
    var restoringHostUpdate: Bool { hostUpdateTracker.restoring }
    var hostUpdateTitle: String? {
        hostUpdateTracker.title(phase: phase, hasConnectionIssue: connectionIssue != nil)
    }

    private func hostUpdateKey(_ record: ConnectionRecord) -> String {
        "Tot.fleetUpdate.\(record.instanceId).\(record.deviceId)"
    }

    private func savedHostUpdate(_ record: ConnectionRecord) -> BackendClient.HostUpdateNotice.Request? {
        guard let data = UserDefaults.standard.data(forKey: hostUpdateKey(record)) else { return nil }
        return try? JSONDecoder().decode(BackendClient.HostUpdateNotice.Request.self, from: data)
    }

    private func clearPersistedHostUpdate(for record: ConnectionRecord) {
        UserDefaults.standard.removeObject(forKey: hostUpdateKey(record))
        if let data = UserDefaults.standard.data(forKey: "Tot.hostUpdateReceipt"),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           json["deviceId"] as? String == record.deviceId,
           let view = json["view"] as? [String: Any],
           view["instanceId"] as? String == record.instanceId {
            UserDefaults.standard.removeObject(forKey: "Tot.hostUpdateReceipt")
        }
    }

    func observeHostUpdate(_ notice: BackendClient.HostUpdateNotice) {
        guard let api else { return }
        let result = hostUpdateTracker.observe(notice, expectedInstanceId: api.record.instanceId)
        if let request = result.persistRequest {
            UserDefaults.standard.set(try? JSONEncoder().encode(request), forKey: hostUpdateKey(api.record))
        } else if result.clearPersisted {
            clearPersistedHostUpdate(for: api.record)
        }
        if result.scheduleRefresh { scheduleRefresh() }
        if result.retrySocket, let channel = conversationSocket, !threadCurrent {
            Task { await channel.retryIfNeeded() }
        }
    }

    private func finishHostUpdateIfReady() {
        guard let api, hostUpdateTracker.finishRestoreIfReady(
            restoredSnapshot: restoredSnapshot,
            hostConnected: phase == "Connected",
            projecting: projectionTask != nil,
            conversationReady: conversationTarget == nil || (threadCurrent && threadWindow != nil)
        ) else { return }
        clearPersistedHostUpdate(for: api.record)
    }
    var running: Bool {
        guard phase == "Connected" else { return false }
        if let threadWindow { return threadCurrent && threadWindow.active != nil }
        if conversationTarget != nil { return false }
        let chatRunning = live.runs.contains { ["preparing", "starting", "running", "queued"].contains($0.status) }
        let restoring = !live.ready && state?.coordinator?.session?.state == "running" &&
            state?.coordinator?.session?.activeRunId != nil
        return chatRunning || restoring || executingAgents.contains { $0.ownedByTot == true }
    }
    var marbleWaiting: Bool {
        phase == "Connected" && (personaWaiting || decisionCount > 0 ||
            agents.contains { $0.ownedByTot == true && ["approval", "question"].contains($0.attention ?? "") })
    }
    /// The main chat's running step and when its request started, for the status line.
    var coordinatorStep: (step: String?, since: Date?) {
        let session = state?.coordinator?.session
        let since = session?.stepStartedAt.flatMap { value -> Date? in
            let precise = ISO8601DateFormatter()
            precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return precise.date(from: value) ?? ISO8601DateFormatter().date(from: value)
        }
        return (session?.step, since)
    }
    var marbleWorking: Bool {
        if threadWindow != nil || conversationTarget != nil { return foreground && (running || (threadCurrent && !startingTurns.isEmpty) || !directInFlight.isEmpty || personaWorking || !delegatedChildren.isEmpty) }
        return phase == "Connected" && (running || !startingTurns.isEmpty || personaWorking || agents.contains { $0.ownedByTot == true && $0.isExecuting })
    }
    /// Owned native thread runs that finished, for the companion's one-time settle.
    var marbleFinishedRuns: Set<String>? {
        guard phase == "Connected", !restoredSnapshot, state != nil else { return nil }
        return Set(agents.filter { $0.ownedByTot == true && $0.status == "completed" && $0.runId != nil }
            .map { "\($0.threadId)|\($0.runId ?? "")|\($0.updatedAt ?? "")" })
    }
    // Before state catches up, only the ordinary socket send has an independently verified target.
    private var verifiedForDraft: Bool {
        guard let connection, state?.instanceId == connection.instanceId else { return false }
        if !restoredSnapshot { return true }
        return chatWriteReady && conversationTarget != nil && draft.photos.isEmpty && draft.reply == nil &&
            !recipientSelectionApplies && !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/")
    }

    var sendAvailability: SendAvailability {
        SendAvailability.evaluate(connection: connection, verifiedHost: verifiedForDraft,
                                  pairingRequired: phase == "Pairing required", busy: busy || sending,
                                  uploading: uploading || importingAttachments || attachmentPipeline.hasInFlight,
                                  pending: draft.pending != nil, text: draft.text.isEmpty && (draft.task != nil || draft.contextRecords != nil) ? "Context" : draft.text, photos: draft.photos.count)
    }
    var canSend: Bool { sendAvailability == .ready }
    var composerProviders: [ComposerConfiguration.Provider] {
        (state?.coordinator?.backend == "tot-t3" ? state?.coordinator?.composerCatalog : state?.discovery)?.providers ?? []
    }
    var composerModel: ComposerConfiguration.Model? {
        guard let selected = state?.selection else { return nil }
        return composerProviders.first { $0.id == selected.providerId }?.models.first { $0.id == selected.modelId }
    }
    var selectedDriver: String? {
        let id = state?.selection?.providerId
        return composerProviders.first { $0.id == id }?.driverKind ?? id
    }
    var modelLabel: String { composerModel?.label ?? state?.selection?.modelTitle ?? state?.selection?.modelId ?? "Tot chat" }
    var modelSettingsBlocker: String? {
        guard connection?.scopes.contains("settings:write") == true else { return "This device cannot change host settings." }
        guard state?.coordinator?.backend != "tot-provider" else { return "This host manages its coordinator model in the host settings." }
        guard live.runs.isEmpty, state?.coordinator?.session?.state != "running", decisionCount == 0 else {
            return "You can change models once Tot finishes this turn and any open requests are answered."
        }
        guard phase == "Connected" else { return "Reconnect to the host before changing model settings." }
        return nil
    }
    var workerSettingsBlocker: String? {
        guard connection?.fullControl == true else { return "This device needs full control to change worker settings." }
        return phase == "Connected" ? nil : "Reconnect to the host to change worker settings."
    }

    func saveWorkerModel(_ selection: [String: Any]?) async throws {
        if let reason = workerSettingsBlocker { throw TotError.message(reason) }
        guard let api else { throw TotError.message("Reconnect to Tot.") }
        struct Receipt: Decodable, Sendable {
            let workerModel: ComposerConfiguration.Selection?
            enum CodingKeys: CodingKey { case workerModel }
            init(from decoder: Decoder) throws {
                let container = try decoder.container(keyedBy: CodingKeys.self)
                guard container.contains(.workerModel) else { throw TotError.message("Update the host to change the worker model.") }
                workerModel = try container.decodeIfPresent(ComposerConfiguration.Selection.self, forKey: .workerModel)
            }
        }
        let value: Any = selection.map { $0 as Any } ?? NSNull()
        let _: Receipt = try await api.postResult("/api/preferences", ["workerModel": value])
        try await refresh()
    }
    func selectModel(providerID: String, modelID: String, worker: Bool = false, option: (String, ComposerConfiguration.Value)? = nil) async throws {
        if let reason = worker ? workerSettingsBlocker : modelSettingsBlocker { throw TotError.message(reason) }
        guard let api, let model = composerProviders.first(where: { $0.id == providerID && (!worker || $0.canRunChildTask != false) })?.models.first(where: { $0.id == modelID }) else {
            throw TotError.message("This model is no longer advertised by the host. Refresh its catalog.")
        }
        let selected = worker ? state?.preferences.workerModel : state?.selection
        var values: [String: Any] = [:]
        for descriptor in model.options ?? [] {
            let saved = selected?.providerId == providerID && selected?.modelId == modelID
                ? selected?.options?[descriptor.id] : nil
            if let value = saved ?? descriptor.currentValue ?? descriptor.options?.first(where: { $0.isDefault == true }).map({ .text($0.id) }) {
                values[descriptor.id] = value.json
            }
        }
        if let (id, value) = option {
            guard let descriptor = model.options?.first(where: { $0.id == id }),
                  (descriptor.type == "boolean" && (value == .flag(true) || value == .flag(false))) ||
                    descriptor.options?.contains(where: { .text($0.id) == value }) == true else {
                throw TotError.message("Choose a setting from the current host catalog.")
            }
            values[id] = value.json
        }
        var body: [String: Any] = ["providerId": providerID, "modelId": modelID, "options": values]
        if worker {
            try await saveWorkerModel(body)
            return
        }
        if let mode = selected?.runtimeMode { body["runtimeMode"] = mode }
        try await api.post(state?.coordinator?.backend == "tot-t3" ? "/api/chat/selection" : "/api/selection", body)
        try await refresh()
    }
    var coordinatorRequests: [PendingRequest] { (state?.coordinator?.pending ?? []).filter { $0.status == "pending" } }
    var workerRequests: [PendingRequest] { (state?.pendingInputs ?? []).filter { $0.status == "pending" } }
    /// The composer dock's queue. A worker page shows only its own thread's questions; the main
    /// conversation shows Tot's own requests first, then every project worker's.
    func dockedRequests(for worker: WorkerReference?, projectId: String? = nil) -> [DockedRequest] {
        if let projectId {
            return projectRequests(projectId, environment: worker?.environmentId)
        }
        if let worker { return workerRequests.filter { $0.belongs(to: worker) }.map { DockedRequest(request: $0, worker: true) } }
        return coordinatorRequests.map { DockedRequest(request: $0, worker: false) } + workerRequests.map { DockedRequest(request: $0, worker: true) }
    }

    func projectRequests(_ projectId: String, environment: String?) -> [DockedRequest] {
        guard let environment, !environment.isEmpty else { return [] }
        return workerRequests.filter { $0.projectId == projectId && $0.environmentId == environment }
            .map { DockedRequest(request: $0, worker: true) }
    }
    /// Answers in progress, kept while the dock collapses or another page shows the same request.
    private(set) var requestDrafts: [String: RequestDraft] = [:]
    func requestDraft(for request: PendingRequest) -> RequestDraft {
        guard let saved = requestDrafts[request.key], saved.schemaHash == request.schemaHash else { return RequestDraft(schemaHash: request.schemaHash) }
        return saved
    }
    func updateRequestDraft(_ request: PendingRequest, _ change: (inout RequestDraft) -> Void) {
        var next = requestDraft(for: request)
        change(&next)
        requestDrafts[request.key] = next
    }
    /// Whether answers were started for an earlier version of this request's questions.
    func requestDraftOutdated(_ request: PendingRequest) -> Bool {
        requestDrafts[request.key].map { $0.schemaHash != request.schemaHash } ?? false
    }
    var suggestedReply: BackendState.Coordinator.Suggestion? {
        guard state?.preferences.promptSuggestions != false, !running, !busy, !sending,
              phase == "Connected", connection?.canChat == true, draft.text.isEmpty,
              selectedPersonas.isEmpty, selectedComposerProject == nil,
              draft.photos.isEmpty, draft.reply == nil, draft.task == nil, draft.contextRecords == nil, draft.pending == nil,
              let hint = state?.coordinator?.promptSuggestion, !hint.text.isEmpty,
              hint.threadId == state?.coordinator?.session?.threadId,
              let last = live.runs.last(where: { $0.status != "cancelled" || $0.startedAt != nil }),
              last.status == "completed", last.id == hint.runId else { return nil }
        return hint
    }

    /// A thread named by a notification, live activity or result, titled from the live agent list when known.
    func threadReference(threadId: String, environmentId: String?) -> WorkerReference {
        let agent = agents.first { $0.threadId == threadId && (environmentId == nil || $0.environmentId == nil || $0.environmentId == environmentId) }
        return WorkerReference(threadId: threadId, environmentId: environmentId ?? agent?.environmentId,
                               title: agent?.title ?? "Project work", status: agent?.status ?? "")
    }
    /// The exact thread run that produced a visible worker result message.
    func workerResult(for messageId: String) -> BackendState.Coordinator.WorkerResultLink? {
        state?.coordinator?.workerResults?.first { $0.messageId == messageId }
    }
    var decisionCount: Int {
        coordinatorRequests.count(where: { $0.status == "pending" }) + workerRequests.count(where: { $0.status == "pending" })
    }

    func pair(link: String) async throws {
        guard !busy else { return }
        busy = true; defer { busy = false }
        let record = try await PairingLink.parse(link).exchange()
        try CredentialVault.save(record)
        try activate(record)
    }

    private func activate(_ record: ConnectionRecord) throws {
        let savedDraft = try ComposerDraft.load(for: record.instanceId)
        retireConversationSocket()
        streamID = nil; api?.close(); refreshID = nil; snapshotTask?.cancel(); snapshotTask = nil
        connection = record; api = BackendClient(record: record); draft = ComposerState(savedDraft)
        state = nil; older = []; cursor = nil; live = LiveThread(); requestAttempts = []; optimistic = [:]; knownOrder = []
        draft.parkSubmission()
        for message in draft.outbox { publish(message) }
        workByID = [:]; resetPersonas(); rebuildActivity(); rebuildConversation()
        error = nil; lastSynced = nil; refreshNeeded = false; refreshRevision = nil; restoredSnapshot = false; connectionIssue = nil
        restoreCachedConversation()
        phase = "Connecting"
        reconnect()
    }

    /// Shows this host's saved reading copy at once, before the handshake. Only a copy written for the
    /// paired instance is accepted, and only while nothing fresher is on screen.
    private func restoreCachedConversation() {
        guard state == nil, let record = connection,
              record.expiresAt.map({ $0 > Date().timeIntervalSince1970 * 1000 }) ?? true,
              let saved = try? ConversationSnapshot.load(record.instanceId),
              let restored = try? JSONDecoder().decode(BackendState.self, from: saved.payload),
              restored.instanceId == record.instanceId else { return }
        state = restored; lastSynced = saved.savedAt; restoredSnapshot = true; knownOrder = saved.order
        if saved.speakerDevice == record.deviceId {
            let profiles = (saved.speakers ?? []).map {
                PersonaProfile(id: $0.id, name: $0.name, icon: $0.icon,
                               color: PersonaColor(rawValue: $0.color) ?? .slate,
                               updatedAt: $0.version, projectId: $0.projectId)
            }
            personaProfiles = Dictionary(profiles.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
            let aliases = profiles.compactMap { profile in profile.projectId.map { ("project:" + $0, profile.name) } }
            personaNames = Dictionary(profiles.map { ($0.id, $0.name) } + aliases, uniquingKeysWith: { _, new in new })
        }
        cursor = restored.history?.cursor; rebuildConversation()
    }

    /// The app lifecycle owns the connection, not a transient SwiftUI view task.
    func setForeground(_ active: Bool) {
        foreground = active
        if active {
            // A launch before first unlock could not read Keychain or the protected transcript copy.
            if connection == nil { loadSavedConnection() } else if phase != "Pairing required" { restoreCachedConversation() }
            guard phase != "Pairing required" else { return }
            prepareConversationSocket()
            if connectionTask == nil || streamBackingOff { reconnect() }
        } else {
            // The app may be suspended right after this; write the reading copy before returning.
            saveConversationSnapshot(immediately: true)
            conversationSocket?.pause()
            persist(immediately: true)
            streamID = nil
            connectionTask?.cancel(); connectionTask = nil
            stopWatchingNetwork()
            refreshID = nil; snapshotTask?.cancel(); snapshotTask = nil
            activityCatalogCurrent = false; activityMainCurrent = false
            if connection != nil, phase != "Pairing required" { phase = "Paused" }
        }
    }

    func reconnect() {
        streamID = nil
        connectionTask?.cancel(); connectionTask = nil
        streamBackingOff = false; streamReceiving = false
        guard foreground, api != nil else { return }
        prepareConversationSocket()
        watchNetwork()
        activityCatalogCurrent = false; activityMainCurrent = false
        phase = "Reconnecting"
        connectionTask = Task { [weak self] in await self?.run() }
        if let channel = conversationSocket { Task { await channel.retryIfNeeded() } }
    }

    /// Like T3's connection supervisor, wake the retry loop on a network change.
    private func watchNetwork() {
        guard networkMonitor == nil else { return }
        let monitor = NWPathMonitor()
        networkMonitor = monitor
        monitor.pathUpdateHandler = { [weak self, weak monitor] path in
            Task { @MainActor in
                guard let self, let monitor, self.networkMonitor === monitor else { return }
                let previous = self.networkPath
                self.networkPath = path
                guard let previous, path.status == .satisfied, self.phase != "Pairing required" else { return }
                let interfaces: [NWInterface.InterfaceType] = [.wifi, .cellular, .wiredEthernet, .other, .loopback]
                let changedRoute = interfaces.first(where: previous.usesInterfaceType) != interfaces.first(where: path.usesInterfaceType)
                guard previous.status != .satisfied || changedRoute else { return }
                // Leave an opening handshake and any state download in flight. Only reopen an
                // established event stream on a route change, or wake one sleeping between retries.
                if self.streamReceiving || self.streamBackingOff || self.connectionTask == nil {
                    self.reconnect()
                }
                self.conversationSocket?.probeRoute()
            }
        }
        monitor.start(queue: DispatchQueue(label: "Tot.network"))
    }

    private func stopWatchingNetwork() {
        networkMonitor?.cancel()
        networkMonitor = nil
        networkPath = nil
    }

    private func endSession() {
        stopWatchingNetwork()
        streamID = nil; connectionTask?.cancel(); connectionTask = nil
        streamReceiving = false; streamBackingOff = false
        refreshID = nil; snapshotTask?.cancel(); snapshotTask = nil
        refreshNeeded = false; refreshRevision = nil
        projectionNeeded = false; saveAfterProjection = false
        api?.forgetProjectFolders()
        limits?.close(forget: true)
        api?.close(); api = nil
        if let record = connection {
            WorkerThreadCache.forgetHost(record.instanceId)
            try? ConversationSnapshot.remove(record.instanceId)
            Task { await AvatarImageCache.shared.clear(record) }
        }
        state = nil; older = []; cursor = nil; live = LiveThread()
        optimistic = [:]; knownOrder = []; restoredSnapshot = false; connectionIssue = nil
        workByID = [:]; resetPersonas(); rebuildActivity(); rebuildConversation()
    }

    private func requirePairing(_ error: Error, from client: BackendClient) {
        guard client === api, (error as? TotError)?.requiresPairing == true else { return }
        draft.parkSubmission()
        persist(immediately: true)
        phase = "Pairing required"
        endSession()
        self.error = error.localizedDescription
    }

    func disconnect() {
        do {
            try CredentialVault.remove()
            endSession()
            connection = nil; draft = ComposerState(); phase = "Disconnected"
        } catch { self.error = error.localizedDescription }
    }

    var composerText: String {
        get { draft.text }
        set { draft.text = newValue; persist() }
    }

    /// Look in both host feeds. A finished reply can reach the native thread before the chat snapshot.
    func durableMessage(_ id: String) -> ChatMessage? {
        state?.messages.first { $0.id == id } ?? older.first { $0.id == id }
            ?? threadWindow?.messages.first { $0.id == id && $0.role == "assistant" && $0.streaming != true }
    }

    /// Only a recorded Tot response can be a reply target; the host rejects anything else.
    func canReply(to message: ChatMessage) -> Bool {
        message.role == "assistant" && message.streaming != true && draft.pending == nil && connection?.canChat == true &&
            durableMessage(message.id)?.role == "assistant"
    }

    /// Web composer `withReply`: one reply at a time, the newest replaces any earlier one.
    func reply(to message: ChatMessage) {
        guard canReply(to: message) else { return }
        draft.reply = .init(messageId: message.id, excerpt: message.replyExcerpt,
                            personaID: message.personaReply?.id, sourceID: message.sourceID)
        persist(); composerFocusRequest += 1
    }

    func usePersona(_ id: String) {
        guard loadedPersonas, personaProfiles[id] != nil, draft.reply == nil, draft.pending == nil,
              customizeRequest == nil, connection?.canChat == true else { return }
        attachPersona(id)
        composerFocusRequest += 1
    }

    func canSelectSpeaker(_ id: String) -> Bool {
        loadedPersonas && personaProfiles[id] != nil && draft.pending == nil && !sending && connection?.canChat == true
    }

    func selectSpeaker(_ id: String) {
        guard canSelectSpeaker(id) else { return }
        selectedPersona = id
        selectedComposerProject = nil
        if let reply = draft.reply, reply.personaID != id {
            draft.reply = nil
            persist()
        }
        composerFocusRequest += 1
    }

    func clearReply() {
        guard draft.pending == nil else { return }
        draft.reply = nil; persist(); composerFocusRequest += 1
    }

    func clearTask(_ id: String? = nil) {
        guard draft.pending == nil else { return }
        if id == nil || draft.task?.taskId == id {
            draft.task = draft.extraTasks.isEmpty ? nil : draft.extraTasks.removeFirst()
        } else { draft.extraTasks.removeAll { $0.taskId == id } }
        persist(); composerFocusRequest += 1
    }

    private func persist(immediately: Bool = false) {
        guard let instance = connection?.instanceId else { return }
        draftSaveTask?.cancel()
        Self.draftRevision += 1
        let revision = Self.draftRevision
        let snapshot = draft.snapshot
        draftSaveTask = Task { [weak self] in
            do {
                if !immediately { try await Task.sleep(for: .milliseconds(200)) }
                try Task.checkCancellation()
                try await DraftWriter.shared.save(snapshot, instance: instance, revision: revision)
            } catch is CancellationError { }
            catch { self?.error = "Draft could not be saved: \(error.localizedDescription)" }
        }
    }

    private func saveRecovery() async throws {
        guard let instance = connection?.instanceId else { throw TotError.message("Reconnect before sending.") }
        draftSaveTask?.cancel()
        Self.draftRevision += 1
        try await DraftWriter.shared.save(draft.snapshot, instance: instance, revision: Self.draftRevision)
    }

    private func run() async {
        guard let api else { return }
        let id = UUID()
        streamID = id
        // Cold starts and restricted devices also fetch state without waiting for the first event.
        if (state == nil || restoredSnapshot) && snapshotTask == nil { scheduleRefresh() }
        var delay = 1
        defer {
            if streamID == id {
                refreshID = nil; snapshotTask?.cancel(); snapshotTask = nil
                connectionTask = nil
            }
        }
        while !Task.isCancelled && self.api === api && streamID == id {
            do {
                phase = state == nil ? "Connecting" : "Reconnecting"
                // The opening revision catches any invalidation that happened during the state read.
                try await api.events { [weak self] event, data in
                    try Task.checkCancellation()
                    guard let self, self.api === api, self.streamID == id else { throw CancellationError() }
                    self.streamReceiving = true
                    var refreshActivityOnly = false
                    switch event {
                    case .threadChanged, .threadHistory, .threadHistoryV1:
                        break
                    case .hostUpdate:
                        if let notice = try? JSONDecoder().decode(BackendClient.HostUpdateNotice.self, from: data) {
                            self.observeHostUpdate(notice)
                        }
                    case .userMessage:
                        let message = try JSONDecoder().decode(ChatMessage.self, from: data)
                        self.live.receiveUser(message)
                        self.scheduleConversation()
                    case .thread:
                        let frame = try JSONDecoder().decode(LiveThread.Frame.self, from: data)
                        guard self.live.apply(frame) else { throw TotError.message("Stream resynchronizing…") }
                        if frame.type == "snapshot" { self.activityMainCurrent = true }
                        for run in (frame.runs ?? []) + [frame.run].compactMap({ $0 }) {
                            if let id = run.workId ?? run.userMessageId { self.startingTurns.remove(id) }
                        }
                        if frame.type == "user", let id = frame.id, self.live.coordinatorWorking {
                            self.startingTurns.remove(id)
                        }
                        if frame.type == "activity" || frame.type == "snapshot" { self.rebuildActivity() }
                        if self.threadWindow == nil || frame.type == "snapshot" || frame.type == "activity" {
                            self.scheduleConversation()
                        }
                        if self.threadWindow == nil && (frame.type == "run" || frame.type == "user") { self.scheduleRefresh() }
                    case .initialRevision, .change:
                        if event == .change, self.hostUpdateTracker.clearStalePersistedIfUnconfirmed() {
                            self.clearPersistedHostUpdate(for: api.record)
                        }
                        // The host's initial unnamed event and subsequent `change` events carry revisions.
                        let revision = try JSONDecoder().decode(StateRevision.self, from: data)
                        let needsState = self.restoredSnapshot || self.state == nil ||
                            ((self.state?.rev ?? 0) < revision.rev && revision.affectsNativeState)
                        if needsState {
                            self.scheduleRefresh(through: revision.rev)
                        } else if !self.activityCatalogCurrent {
                            refreshActivityOnly = true
                        }
                    }
                    if self.state != nil && !self.restoredSnapshot && self.phase != "Connected" {
                        self.connectionIssue = nil
                        self.phase = "Connected"; self.prepareConversationSocket()
                    }
                    if refreshActivityOnly && self.phase == "Connected" {
                        Task { _ = await self.refreshPhoneActivity() }
                    }
                    delay = 1
                }
            } catch is CancellationError { return }
            catch {
                guard !Task.isCancelled, self.api === api, streamID == id else { return }
                if (error as? TotError)?.requiresPairing == true {
                    requirePairing(error, from: api)
                    return
                }
                streamReceiving = false
                streamBackingOff = true
                activityCatalogCurrent = false; activityMainCurrent = false
                phase = "Reconnecting"
                connectionIssue = ConnectionIssue.describe(error, endpoint: api.record.endpoint)
                do { try await Task.sleep(for: .seconds(min(30, Double(delay) * Double.random(in: 0.8...1.2)))) } catch { return }
                streamBackingOff = false
                delay = min(delay * 2, 30)
            }
        }
    }

    private struct StateRevision: Decodable {
        let rev: Int64
        let topics: [String]?
        let scopes: [String]?
        var affectsNativeState: Bool {
            let changed = scopes ?? topics ?? []
            if changed.isEmpty { return true }
            let relevant: Set<String> = ["messages", "personas", "routines", "work", "agents", "pendingInputs", "preferences", "connection", "discovery"]
            return !relevant.isDisjoint(with: changed)
        }
    }

    private func scheduleRefresh(through revision: Int64? = nil) {
        if let revision { refreshRevision = max(revision, refreshRevision ?? revision) }
        else { refreshNeeded = true }
        guard snapshotTask == nil else { return }
        let id = UUID()
        refreshID = id
        snapshotTask = Task { [weak self] in
            guard let self else { return }
            defer { if self.refreshID == id { self.snapshotTask = nil } }
            var retryDelay = 1
            while (self.refreshNeeded || self.refreshRevision != nil) && !Task.isCancelled {
                do {
                    if self.state != nil && !self.restoredSnapshot && !self.hostUpdateTracker.needsSnapshot {
                        try await Task.sleep(for: .milliseconds(self.threadCurrent ? 900 : 180))
                    }
                    self.refreshNeeded = false
                    self.refreshRevision = nil
                    try await self.refresh()
                    // An overlapping revision already covered by this response costs no second download.
                    if let wanted = self.refreshRevision, let received = self.state?.rev, received >= wanted {
                        self.refreshRevision = nil
                    }
                    retryDelay = 1
                } catch {
                    guard !Task.isCancelled else { return }
                    if !self.streamReceiving {
                        self.connectionIssue = ConnectionIssue.describe(error, endpoint: self.connection?.endpoint)
                    }
                    self.refreshNeeded = true
                    do { try await Task.sleep(for: .seconds(retryDelay)) } catch { return }
                    retryDelay = min(retryDelay * 2, 30)
                }
            }
        }
    }

    private static let recentMessageCount = 10

    func refresh(resetHistory: Bool = false, forFlightDrawer: Bool = false) async throws {
        guard let api = forFlightDrawer ? phoneFlightStateAPI : api else { return }
        let request = stateReads.begin()
        let query = api.record.fullControl ? "&native=1" : ""
        let restoringUpdateID = restoringHostUpdate ? hostUpdateTracker.current?.id : nil
        let payload: Data
        do { payload = try await api.getData("/api/state?messages=\(Self.recentMessageCount)" + query) }
        catch { requirePairing(error, from: api); throw error }
        let next = try await BackendClient.decode(BackendState.self, from: payload)
        try Task.checkCancellation()
        guard (forFlightDrawer ? phoneFlightStateAPI : self.api) === api,
              next.instanceId == connection?.instanceId else { throw TotError.message("Backend identity changed.") }
        guard stateReads.accept(request, revision: next.rev, current: restoredSnapshot ? nil : state?.rev) else { return }
        let readPersonas = !activityCatalogCurrent || personaWorking || personaWaiting || !loadedPersonas || personaRevision != next.personasRevision
        // The first host state, or one replacing a restored copy, is projected in the same update so the
        // transcript never shows an empty frame between the handshake and its history.
        let firstProjection = state == nil || restoredSnapshot || messages.isEmpty
        if state == nil || resetHistory {
            older = []; cursor = next.history?.cursor
        } else if restoredSnapshot {
            // Keep restored rows older than the host's current window until paging replaces them; the
            // window itself is authoritative, so nothing inside it is resurrected from the copy.
            let boundary = next.messages.compactMap { NativeTimestampParser.parse($0.created_at) }.min()
            let earlier = boundary.map { edge in (state?.messages ?? []).filter {
                $0.localEcho != true && (NativeTimestampParser.parse($0.created_at).map { $0 < edge } ?? false)
            } } ?? []
            let history = ConversationHistory.reconcile(previous: earlier, recent: next.messages, older: [],
                                                        cursor: cursor ?? next.history?.cursor, recentCursor: next.history?.cursor)
            older = history.older.sorted { ($0.created_at, $0.id) < ($1.created_at, $1.id) }
            cursor = earlier.isEmpty ? next.history?.cursor : history.cursor
        } else {
            let history = ConversationHistory.reconcile(previous: state?.messages ?? [], recent: next.messages,
                                                        older: older, cursor: cursor, recentCursor: next.history?.cursor)
            older = history.older; cursor = history.cursor
        }
        state = next
        if foreground {
            limits?.load()
            if let path = networkPath, !path.isExpensive, !path.isConstrained { api.warmSettings() }
        }
        restoredSnapshot = false; connectionIssue = nil; phase = "Connected"
        prepareConversationSocket()
        snapshotPayload = payload
        workByID = Dictionary(next.work.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
        if threadWindow == nil { startingTurns = startingTurns.filter { id in
            if next.messages.contains(where: { $0.role == "assistant" && $0.work_id == id }) { return false }
            guard let work = workByID[id] else { return draft.pending?.id == id || optimistic[id] != nil }
            if let run = work.run_id, live.runs.contains(where: { $0.id == run }) { return false }
            return ["sending", "queued", "preparing", "starting", "running"].contains(work.status ?? "")
        } }
        lastSynced = .now
        UserDefaults.standard.set(next.preferences.appearance, forKey: "Tot.appearance")
        live.retire(durable: next.messages, work: next.work)
        retireEchoes(in: next.messages)
        rebuildActivity()
        if firstProjection {
            rebuildConversation()
            saveConversationSnapshot()
        } else {
            saveAfterProjection = true
            scheduleConversation()
        }
        if let restoringUpdateID, hostUpdateTracker.markSnapshotReceived(forUpdateID: restoringUpdateID) {
            finishHostUpdateIfReady()
        }
        reconcileOutbox(next.messages)
        if readPersonas { _ = await refreshPhoneActivity() }
    }

    /// One exact, session-bound activity snapshot backs Channels and In flight.
    @discardableResult
    func refreshPhoneActivity(forDrawer: Bool = false) async -> Bool {
        guard let api = forDrawer ? phoneDrawerAPI : api, phase == "Connected" else { return false }
        if activityRefreshAPI === api { return true }
        activityRefreshAPI = api
        defer { if activityRefreshAPI === api { activityRefreshAPI = nil } }
        let revision = state?.personasRevision
        struct Persona: Decodable, Sendable {
            let id: String; let name: String; let working: Bool?; let attention: String?; let threads: [PersonaActivity.Thread]?
            let icon: String?; let color: String?; let updatedAt: String?
            let description: String?; let threadId: String?
            let projectId: String?
            let projectBot: Bool?
            let pinned: Bool?
            let lastActivityAtMs: UInt64?
            let teams: [PersonaActivity.Team]?
            let workers: [PersonaActivity.Worker]?
            let issueLinks: [String: [PersonaActivity.LinkedIssue]]?
            let imageGenerations: [Lossy<ConversationVisual.PersonaImage>]?
            var activity: PersonaActivity {
                var candidates = threads ?? []
                if let threadId, !candidates.contains(where: { $0.id == threadId }) {
                    candidates.append(.init(threadId: threadId, title: "Main conversation", working: working, attention: attention))
                }
                return PersonaActivity(id: id, name: name, mainProjectThreadId: projectBot == true ? threadId : nil,
                                       threads: candidates, workers: workers ?? [], teams: teams ?? [],
                                       issueLinks: issueLinks ?? [:], pinned: pinned ?? false, lastActivityAtMs: lastActivityAtMs ?? 0)
            }
        }
        struct Catalog: Decodable, Sendable {
            let personas: [Persona]
            let projectBots: [Persona]?
            let activityWorkers: [ActivityWorker]?
            let activityWorkersCurrent: Bool?
            let unfinishedWork: [FlightWork]?
            let workPlan: PhoneWorkPlan?
            let environmentId: String?
        }
        let stream = streamID
        let catalog: Catalog? = try? await api.projectCatalog("inFlight=1", settledWorkers: .none)
        guard let catalog, (forDrawer ? phoneDrawerAPI : self.api) === api, stream == streamID,
              phase == "Connected", !Task.isCancelled else { return false }
        activityCatalogCurrent = true
        if catalog.activityWorkersCurrent != false { activityWorkers = catalog.activityWorkers }
        unfinishedWork = catalog.unfinishedWork ?? []
        activityPlan = catalog.workPlan
        activityPlanEnvironment = catalog.environmentId
        let recipients = catalog.personas + (catalog.projectBots ?? [])
        allPhonePersonaActivities = Dictionary(catalog.personas.map { ($0.id, $0.activity) },
            uniquingKeysWith: { _, new in new })
        activePersonas = catalog.personas.map(\.activity).filter { $0.isWorking || $0.needsInput }
        projectBotActivities = Dictionary((catalog.projectBots ?? []).compactMap { bot in
            bot.projectId.map { ($0, bot.activity) }
        }, uniquingKeysWith: { _, new in new })
        personaWaiting = activePersonas.contains(where: \.needsInput) || projectBotActivities.values.contains(where: \.needsInput)
        personaWorking = activePersonas.contains(where: \.isWorking) || projectBotActivities.values.contains(where: \.isWorking) ||
            recipients.contains { $0.threadId == nil && $0.working == true && $0.attention == nil }
        personaRevision = revision
        loadedPersonas = true
        let projectAliases = (catalog.projectBots ?? []).compactMap { bot in
            bot.projectId.map { ("project:" + $0, bot.name) }
        }
        personaNames = Dictionary(recipients.map { ($0.id, $0.name) } + projectAliases, uniquingKeysWith: { _, new in new })
        personaSummaries = catalog.personas.map {
            PersonaSummary(id: $0.id, name: $0.name, description: $0.description ?? "", threadId: $0.threadId)
        }
        let profiles = Dictionary(recipients.map {
            ($0.id, PersonaProfile(id: $0.id, name: $0.name, icon: $0.icon,
                                   color: $0.color.flatMap(PersonaColor.init(rawValue:)) ?? .slate, updatedAt: $0.updatedAt ?? "",
                                   projectId: $0.projectBot == true ? $0.projectId : nil))
        }, uniquingKeysWith: { _, new in new })
        if profiles != personaProfiles {
            personaProfiles = profiles
            threadProjection?.receivePersonas(Array(profiles.values))
            saveConversationSnapshot()
        }
        let images = recipients.flatMap { persona in
            guard persona.working == true else { return [PersonaImageRow]() }
            return (persona.imageGenerations ?? []).compactMap(\.value)
                .filter { $0.status.active }.map { PersonaImageRow(image: $0, personaName: persona.name) }
        }
        if images != personaImages {
            personaImages = images
            scheduleConversation()
        }
        return true
    }

    private func resetPersonas() {
        activityCatalogCurrent = false; activityMainCurrent = false
        activityWorkers = nil
        unfinishedWork = nil
        activityPlan = nil
        activityPlanEnvironment = nil
        loadedPersonas = false
        personaRevision = nil
        activePersonas = []
        projectBotActivities = [:]
        phoneTeamHistory = [:]
        allPhonePersonaActivities = [:]
        personaImages = []
        personaNames = [:]
        personaSummaries = []
        personaProfiles = [:]
        selectedPersona = nil
        selectedComposerProject = nil
        personaWorking = false
        personaWaiting = false
    }

    func loadVisual(_ lookup: ConversationVisual.Lookup) async throws {
        guard let channel = conversationSocket else { throw TotError.message("Reconnect to load this card.") }
        let item = try await channel.readTurnItem(lookup)
        try Task.checkCancellation()
        if conversationSocket === channel { threadProjection?.receiveVisual(item, lookup: lookup) }
    }

    func visualURL(_ reference: HTMLVisualReference) async throws -> URL {
        guard let channel = conversationSocket else { throw TotError.message("Reconnect to load this visual.") }
        let url = try await channel.visualURL(reference)
        guard conversationSocket === channel else { throw CancellationError() }
        return url
    }

    var imageConversation: ConversationSocket? { conversationSocket }

    func linkedImage(_ path: String) async throws -> Data {
        guard let channel = conversationSocket else { throw TotError.message("Reconnect to load this image.") }
        let data = try await channel.linkedImage(path)
        guard conversationSocket === channel else { throw CancellationError() }
        return data
    }

    func threadImage(_ photo: Photo) async throws -> Data {
        guard let channel = conversationSocket else { throw TotError.message("Reconnect to load this image.") }
        let data = try await channel.threadImage(photo)
        guard conversationSocket === channel else { throw CancellationError() }
        return data
    }

    private func retireEchoes(in messages: [ChatMessage]) {
        guard !optimistic.isEmpty else { return }
        for message in messages where message.hasContent {
            guard let echo = optimistic[message.id] else { continue }
            guard message.hasUserContent(from: echo) else { continue }
            if let api, let uploaded = echo.photos, let saved = message.photos {
                AttachmentImage.carryPreviews(from: uploaded, to: saved, api: api, conversation: conversationSocket?.target)
            }
            optimistic.removeValue(forKey: message.id)
        }
    }

    private func reconcileOutbox(_ messages: [ChatMessage]) {
        let ids = Set(messages.map(\.id))
        if let pending = draft.pending, ids.contains(pending.id) { accepted() }
        if draft.outbox.contains(where: { ids.contains($0.id) }) {
            draft.forget(ids); persist(immediately: true)
        }
    }

    @discardableResult
    func loadOlder() async -> Bool {
        // Paging is a read. Keep sending and dictation available while it runs.
        guard let api, hasOlder, !busy, !loadingHistory else { return false }
        let request = UUID()
        historyRead = request
        defer { if historyRead == request { historyRead = nil } }
        let nativeCursor = threadWindow?.historyCursor
        let channel = conversationSocket
        let feed = threadProjection
        // The public page contains worker and persona replies that can sit outside the native
        // visible turn items. Retrieve both pages, independently, and reconcile by message ID.
        async let timeline = loadNativeHistory(nativeCursor, channel: channel, feed: feed)
        let messageError = await loadPublicHistory(api)
        let timelineError = await timeline
        guard self.api === api, historyRead == request, !Task.isCancelled else { return false }
        rebuildConversation()
        if let error = timelineError ?? messageError { self.error = error; return false }
        return true
    }

    private func loadPublicHistory(_ api: BackendClient) async -> String? {
        guard let cursor else { return nil }
        struct Page: Decodable, Sendable { let messages: [ChatMessage]; let cursor: String? }
        do {
            let encoded = cursor.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
            let page: Page = try await api.get("/api/messages?limit=100&before=" + encoded)
            guard self.api === api, self.cursor == cursor, !Task.isCancelled else { return nil }
            guard page.cursor != cursor else { return "Earlier messages could not be loaded. Try again." }
            reconcileOutbox(page.messages)
            retireEchoes(in: page.messages)
            older = ConversationHistory.prepend(page.messages, to: older, recent: state?.messages ?? [])
            self.cursor = page.cursor
            return nil
        } catch is CancellationError { return nil }
          catch { requirePairing(error, from: api); return error.localizedDescription }
    }

    private func loadNativeHistory(_ cursor: String?, channel: ConversationSocket?, feed: ConversationProjection?) async -> String? {
        guard let cursor, let channel, let feed else { return nil }
        do {
            let page = try await channel.readHistory(before: cursor)
            guard conversationSocket === channel, threadWindow?.historyCursor == cursor, !Task.isCancelled else { return nil }
            let accepted = await feed.prependHistory(page, before: cursor)
            if !accepted, conversationSocket === channel, threadWindow?.historyCursor == cursor, !Task.isCancelled {
                return "Earlier chat cards could not load. Try again."
            }
            return nil
        } catch is CancellationError { return nil }
          catch { return error.localizedDescription }
    }

    func send(id: String, animateText: Bool) {
        guard canSend else {
            if let reason = sendAvailability.reason { error = reason }
            return
        }
        let text = TaskReference.attach(draft.text, draft.task, draft.extraTasks)
        guard text.utf16.count <= 30000 else { error = "Messages can contain at most 30,000 characters."; return }
        if let notice = composerNotice { error = notice; return }
        let outgoingDraft = draft
        deliveryStarted = .now
        let trimmed = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let command = trimmed.firstMatch(of: /^\/([a-zA-Z0-9-]+)\b/)
        let recipient: String?, wireText: String
        let grouped: Bool
        var body: String?
        var participants: [String]?
        do {
            let route = try DesktopDraftRules.route(trimmed, names: personaNames, selected: selectedPersona, reply: draft.reply)
            let delivery = composerDelivery(trimmed, createsPersona: route.create, personaID: route.id)
            grouped = delivery.grouped
            let attachedProject = delivery.project
            recipient = delivery.id
            let plain = route.command ? command.map { String(trimmed[$0.range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines) } ?? trimmed : trimmed
            let decorated = try DesktopDraftRules.text(draft.text, context: draft.contextRecords)
            let referenced = TaskReference.attach(decorated.isEmpty && draft.contextRecords != nil ? "Review the attached context." : decorated, draft.task, draft.extraTasks)
            // A quoted Tot reply answers Tot; a hidden selection must not tell Tot to stay silent.
            if grouped {
                let selected = personaSummaries.filter { selectedPersonas.contains($0.id) || $0.id == route.id }
                wireText = try DesktopDraftRules.recipients(referenced, project: selectedComposerProject, personas: selected, direct: route.id != nil)
                if attachedProject != nil { participants = selected.map(\.id) }
            } else {
                wireText = recipient != nil ? referenced
                    : try DesktopDraftRules.actAs(referenced, personas: personaSummaries, selected: draft.reply == nil ? selectedPersona : nil)
            }
            guard wireText.utf16.count <= 30000 else { throw TotError.message("The message and its references exceed 30,000 characters.") }
            if recipient != nil {
                let addressed = try DesktopDraftRules.text(plain, context: draft.contextRecords)
                body = TaskReference.attach(addressed.isEmpty && !draft.photos.isEmpty ? "Review these attachments." : addressed, draft.task, draft.extraTasks)
            }
            if !grouped && draft.reply == nil && customizeRequest == nil && (route.create || selectedPersonas.count <= 1) {
                selectedPersona = route.selected
            }
        } catch { self.error = error.localizedDescription; return }
        if recipient != nil {
            guard let body, !body.isEmpty, body.utf16.count <= 20000 else {
                error = "Write a message of up to 20,000 characters for this persona."; return
            }
        }
        // Files, quoted replies and Act As use the host's existing attachment and recipient bindings.
        let target = recipient == nil && draft.photos.isEmpty && draft.reply == nil ? conversationTarget : nil
        outgoingDraft.beginSubmission(id: id, personaID: recipient, personaText: body, wireText: wireText,
                                      conversation: target, steerRunId: target == nil || trimmed.hasPrefix("/") ? nil : activeChatRunId,
                                      participants: participants)
        attachmentPipeline.reset()
        guard let pending = outgoingDraft.pending else { return }
        if target != nil, !trimmed.hasPrefix("/") {
            if let active = threadWindow?.active, threadCurrent {
                followUps[pending.id] = .run(active.id)
            } else if let previous = lastOutgoingMessageId, directInFlight.contains(previous) || startingTurns.contains(previous) || optimistic[previous] != nil {
                followUps[pending.id] = followUps[previous] ?? .message(previous)
            }
        }
        sendEntrances[pending.id] = animateText
        publish(pending, newSend: true)
        lastOutgoingMessageId = pending.id
        if recipient == nil && !grouped && command == nil {
            let session = state?.coordinator?.session
            let queued = live.runs.contains { $0.status == "queued" } ||
                threadWindow?.runs.contains { $0.status == "queued" } == true
            trackMainSend(pending.id, expectingStart: !mainSendBlocked && !composerCoordinatorWorking &&
                threadWindow?.active == nil && (session?.state == nil || session?.state == "idle") &&
                !queued && followUps[pending.id] == nil && pending.steerRunId == nil)
        } else {
            mainSend = nil
        }
        deliveryMeasurement = "display=\(elapsedDelivery())ms"
        if pending.conversation != nil {
            outgoingDraft.parkSubmission()
            _ = sendDirect(pending, from: outgoingDraft)
        } else {
            Task {
                guard draft === outgoingDraft, outgoingDraft.pending?.id == pending.id else { return }
                await dispatch(pending, from: outgoingDraft)
            }
        }
    }

    /// Desktop `/customize` keeps its command in the message and needs words describing the change.
    var customizeRequest: String? {
        guard let match = draft.text.firstMatch(of: /^\s*\/customize(?=\s|$)/.ignoresCase()) else { return nil }
        return String(draft.text[match.range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Whether messages currently go to the selected persona or Create a persona. A quoted reply
    /// and `/customize` take precedence over the selection without clearing it.
    var recipientSelectionApplies: Bool {
        (!selectedPersonas.isEmpty || selectedComposerProject != nil) && draft.reply == nil && customizeRequest == nil
    }

    /// In ordinary chat there is no recipient chip to resolve on every keystroke.
    var composerRecipientName: String? {
        guard recipientSelectionApplies || draft.reply?.personaID != nil else { return nil }
        let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let route = try? DesktopDraftRules.route(text, names: personaNames, selected: selectedPersona, reply: draft.reply) else { return nil }
        let delivery = composerDelivery(text, createsPersona: route.create, personaID: route.id)
        return delivery.project?.title ?? delivery.id.flatMap { personaNames[$0] }
    }

    private func composerDelivery(_ text: String, createsPersona: Bool, personaID: String?) -> (id: String?, project: ProjectFolder?, grouped: Bool) {
        let grouped = recipientSelectionApplies && !createsPersona && (selectedComposerProject != nil || selectedPersonas.count > 1)
        let project = grouped && selectedComposerProject?.remote == false && !DesktopDraftRules.addressesTot(text)
            ? selectedComposerProject : nil
        return (project.map { "project:" + $0.id } ?? (grouped ? nil : personaID), project, grouped)
    }

    /// Desktop's composer notices that keep a draft from sending until it is corrected.
    var composerNotice: String? {
        if customizeRequest == "", draft.photos.isEmpty { return "Describe the change, like “make the chat text larger.”" }
        if recipientSelectionApplies, selectedPersonas.contains(where: { $0 != "actas" && personaNames[$0] == nil }) {
            return loadedPersonas ? "The selected persona is unavailable. Remove it or choose another." : "Loading the selected persona…"
        }
        return nil
    }

    /// Tap-to-visible: the bubble's first appearance, then the first display refresh after that frame is committed.
    func markSendVisible(_ id: String) {
        guard lastOutgoingMessageId == id, deliveryStarted != nil else { return }
        let appeared = elapsedDelivery()
        NextDisplayRefresh.run { [weak self] in
            guard let self, self.lastOutgoingMessageId == id else { return }
            self.deliveryMeasurement += " appear=\(appeared)ms visible=\(self.elapsedDelivery())ms"
        }
    }
    /// One entrance per send: acknowledgement, refetch and lazy-row reappearance find it claimed.
    func claimSendEntrance(_ id: String) -> Bool { sendEntrances.removeValue(forKey: id) != nil }
    func animatesSendEntrance(_ id: String) -> Bool { sendEntrances[id] == true }

    var activeChatRunId: String? {
        if let threadWindow { return threadCurrent ? threadWindow.steerableRunId : nil }
        if conversationTarget != nil { return nil }
        return live.runs.last(where: { $0.status == "running" })?.id ?? (live.ready ? nil : state?.coordinator?.session?.activeRunId)
    }

    private var conversationTarget: ConversationTarget? {
        guard connection?.fullControl == true, state?.coordinator?.backend == "tot-t3", state?.coordinator?.nativeClient == true,
              let session = state?.coordinator?.session, let environment = session.environmentId,
              let thread = session.threadId, !thread.isEmpty, !environment.isEmpty else { return nil }
        return ConversationTarget(environmentId: environment, threadId: thread)
    }

    private func saveConversationSnapshot(immediately: Bool = false) {
        guard let payload = snapshotPayload, let connection else { return }
        let instance = connection.instanceId
        let recent = Array(messages.lazy.filter { $0.localEcho != true }.suffix(Self.recentMessageCount))
        let saved = Set(recent.map(\.id))
        let order = knownOrder.filter(saved.contains)
        let ids = Set(recent.compactMap { $0.personaReply?.id ?? $0.userPresentation.recipient?.id })
        let speakers = personaProfiles.values.filter { ids.contains($0.id) }.map {
            ConversationSnapshot.SpeakerIdentity(id: $0.id, name: $0.name, icon: $0.icon,
                                                 color: $0.color.rawValue, version: $0.updatedAt, projectId: $0.projectId)
        }
        try? ConversationSnapshot.save(payload, instance: instance, messages: recent, order: order,
                                       speakerDevice: connection.deviceId, speakers: speakers, immediately: immediately)
    }

    private func retireConversationSocket(keepMessages: Bool = false) {
        feedID = UUID()
        threadCurrent = false; chatWriteReady = false
        threadProjection?.close()
        threadProjection = nil
        if !keepMessages { threadWindow = nil; windowTarget = nil; followUps.removeAll() }
        promotingFollowUp = false
        conversationSocket?.close()
        conversationSocket = nil
        lastWrite = nil
    }

    private func prepareConversationSocket() {
        let target = conversationTarget
        guard conversationSocket?.target != target else { return }
        retireConversationSocket(keepMessages: windowTarget == target && target != nil)
        guard foreground, let target, let api else { return }
        let id = feedID
        let feed = ConversationProjection(target: target) { [weak self] window in
            guard let self, self.api === api, self.feedID == id else { return }
            self.windowTarget = target
            self.threadWindow = window
            let observed = Set(window.observed)
            self.retireEchoes(in: window.messages)
            self.startingTurns.subtract(window.messages.compactMap { $0.run_id != nil ? $0.id : nil })
            self.startingTurns.subtract(window.runs.compactMap(\.userMessageId))
            if self.draft.outbox.contains(where: { $0.conversation == target && observed.contains($0.id) }) {
                let confirmed = Set(self.draft.outbox.filter { $0.conversation == target && observed.contains($0.id) }.map(\.id))
                self.draft.forget(confirmed)
                self.persist(immediately: true)
            }
            self.advanceFollowUps()
            self.scheduleConversation()
        }
        threadProjection = feed
        feed.receivePersonas(Array(personaProfiles.values))
        let channel = ConversationSocket(api: api, target: target, onThreadBatch: { [weak feed] data in feed?.receiveBatch(data) },
                                         onWriteAvailability: { [weak self] ready in
            guard self?.feedID == id else { return }
            self?.chatWriteReady = ready
        }, onAvailability: { [weak self] ready in
            guard self?.feedID == id else { return }
            self?.threadCurrent = ready
            if ready { self?.advanceFollowUps(); self?.finishHostUpdateIfReady() }
        })
        conversationSocket = channel
        Task { await channel.warm() }
    }

    // Intake may accept a follow-up while the provider is starting. Move that exact queued
    // message into the intended turn as soon as the provider advertises native steering.
    private func advanceFollowUps() {
        guard threadCurrent, !promotingFollowUp, !followUps.isEmpty, let window = threadWindow,
              let channel = conversationSocket else { return }
        followUps = followUps.filter { message, target in
            guard let parent = window.runs.last(where: target.matches) else { return true }
            return parent.isWorking && !window.messages.contains { $0.id == message && $0.run_id == parent.id }
        }
        guard let active = window.active, window.steerableRunId == active.id,
              let queued = window.runs.first(where: { run in
                  run.status == "queued" && run.userMessageId.flatMap { followUps[$0] }?.matches(active) == true
              }), let message = queued.userMessageId else { return }
        followUps.removeValue(forKey: message)
        promotingFollowUp = true
        Task {
            do { try await channel.steerQueued(run: queued.id, into: active.id) }
            catch {
                if self.conversationSocket === channel, self.threadWindow?.runs.contains(where: { $0.id == queued.id && $0.status == "queued" }) == true {
                    self.error = "Your follow-up is queued. The host could not steer the current response."
                }
            }
            if self.conversationSocket === channel {
                self.promotingFollowUp = false
                self.advanceFollowUps()
            }
        }
    }

    private func retryDirect(_ message: ComposerDraft.Submission) async throws {
        guard conversationTarget == message.conversation else {
            throw TotError.message("Reconnect to the original conversation to retry this message.")
        }
        await sendDirect(message, from: draft)?.value
    }

    private func sendDirect(_ message: ComposerDraft.Submission, from editor: ComposerState) -> Task<Void, Never>? {
        guard let api, !directInFlight.contains(message.id) else { return nil }
        guard foreground, (!restoredSnapshot || chatWriteReady), message.conversation == conversationTarget else {
            persist(immediately: true)
            return nil
        }
        prepareConversationSocket()
        guard let channel = conversationSocket else { persist(immediately: true); return nil }
        directInFlight.insert(message.id)
        startingTurns.insert(message.id)
        let previous = lastWrite
        let write = Task {
            // Preserve tap order across disk writes and reconnects. Earlier server receipts
            // are independent, so the next steering message can already be on the wire.
            _ = try? await previous?.value
            guard self.conversationSocket === channel, self.draft === editor else { throw CancellationError() }
            try await saveRecovery()
            guard self.conversationSocket === channel, self.draft === editor else { throw CancellationError() }
            return try await channel.write(message)
        }
        lastWrite = write
        return Task {
            do {
                let receipt = try await write.value
                for try await _ in receipt {}
                guard self.api === api, self.draft === editor else { return }
                editor.forget([message.id])
                if lastOutgoingMessageId == message.id { deliveryMeasurement += " ack=\(elapsedDelivery())ms" }
                persist(immediately: true)
                if threadWindow == nil { scheduleRefresh() }
            } catch {
                guard self.api === api, self.draft === editor else { return }
                markMainSendUnconfirmed(message.id)
                startingTurns.remove(message.id)
                followUps.removeValue(forKey: message.id)
                persist(immediately: true)
                if foreground { scheduleRefresh() }
            }
            directInFlight.remove(message.id)
        }
    }

    func retrySubmission(_ id: String) async throws {
        guard !sending, !uploading, draft.pending == nil, let api else { return }
        // The host may have accepted the original send while the phone was disconnected.
        try await refresh()
        guard self.api === api, !sending, draft.pending == nil else { return }
        if let saved = draft.outbox.first(where: { $0.id == id }), saved.conversation != nil {
            try await retryDirect(saved)
            return
        }
        draft.resumeSubmission(id)
        if let pending = draft.pending { await dispatch(pending, from: draft) }
    }

    func editFailedAttachment(_ id: String) {
        guard let message = draft.outbox.first(where: { $0.id == id && $0.needsAttachment == true }) else { return }
        let tasks = TaskReference.unpack(message.text)
        let text = TaskReference.attach(message.editorText ?? tasks.text, tasks.tasks.first, Array(tasks.tasks.dropFirst()))
        let reply = message.editorReply ?? message.replyTo.map {
            ComposerDraft.ReplyReference(messageId: $0, excerpt: durableMessage($0)?.visibleText ?? "Earlier message",
                                         personaID: message.personaID, sourceID: message.personaReplyID)
        }
        do {
            try restoreDraft(text, photos: [], records: message.contextRecords, reply: reply)
            selectedPersona = message.personaID
            draft.forget([id]); optimistic.removeValue(forKey: id)
            rebuildConversation(); persist(immediately: true)
        } catch { self.error = error.localizedDescription }
    }

    private func dispatch(_ message: ComposerDraft.Submission, from outgoingDraft: ComposerState) async {
        guard let api else { outgoingDraft.parkSubmission(); return }
        let eligibility = SendAvailability.evaluate(connection: connection,
            verifiedHost: !restoredSnapshot && state?.instanceId == connection?.instanceId && state != nil,
            pairingRequired: phase == "Pairing required", busy: false, uploading: uploading,
            pending: false, text: message.text, photos: message.photos.count)
        guard eligibility == .ready else { outgoingDraft.parkSubmission(); persist(immediately: true); return }
        let current = { self.api === api && self.draft === outgoingDraft && outgoingDraft.pending?.id == message.id }
        if message.personaID == nil { startingTurns.insert(message.id) }
        sending = true; defer { sending = false }
        var needsAttachment = false
        do {
            try await saveRecovery()
            guard current() else { return }
            deliveryMeasurement += " dispatch=\(elapsedDelivery())ms"
            do {
                try await api.post(message.endpoint, message.payload)
            } catch let error as TotError where error.expiredAttachment {
                guard current() else { return }
                // Host rejected intake before claiming these files. Recover the originals in order.
                needsAttachment = true
                guard let originals = message.photoPreviews, !originals.isEmpty,
                      originals.map(\.id) == message.photos else { throw TotError.message("Choose the attachment again.") }
                var replacements: [Photo] = []
                do {
                    for photo in originals {
                        let bytes = try await api.media(photo.url)
                        guard current() else { throw CancellationError() }
                        replacements.append(try await api.upload(bytes, name: photo.name, mime: photo.mimeType))
                    }
                    guard current() else { throw CancellationError() }
                } catch {
                    // None of these temporary replacements has been submitted.
                    for photo in replacements { try? await api.post("/api/photo/discard", ["id": photo.id]) }
                    throw error
                }
                outgoingDraft.replacePendingPhotos(replacements)
                guard let renewed = outgoingDraft.pending else { return }
                publish(renewed)
                try await saveRecovery()
                guard current() else { return }
                needsAttachment = false
                try await api.post(renewed.endpoint, renewed.payload)
            }
            guard current() else { return }
            deliveryMeasurement += " ack=\(elapsedDelivery())ms"
            accepted()
            scheduleRefresh()
        } catch {
            guard current() else { return }
            markMainSendUnconfirmed(message.id)
            startingTurns.remove(message.id)
            outgoingDraft.parkSubmission(needsAttachment: needsAttachment || (error as? TotError)?.expiredAttachment == true)
            if (error as? TotError)?.requiresPairing == true { requirePairing(error, from: api); return }
            persist(immediately: true)
            scheduleRefresh()
        }
    }

    private func publish(_ pending: ComposerDraft.Submission, newSend: Bool = false) {
        let message = ChatMessage(id: pending.id, role: "user", text: pending.personaText ?? pending.text,
            work_id: pending.id, run_id: nil, created_at: pending.transcriptTimestamp,
            photos: pending.photoPreviews, reply_to_message_id: pending.replyTo, localEcho: true,
            pendingRecipient: pending.personaID.map { .init(id: $0, name: personaName($0)) })
        optimistic[pending.id] = message
        if newSend, let date = NativeTimestampParser.parse(message.created_at) {
            transcriptGeneration &+= 1
            let previous = messages.last.flatMap { NativeTimestampParser.parse($0.created_at) }
            messages.append(message)
            if previous.map({ !Calendar.current.isDate($0, inSameDayAs: date) }) ?? true {
                conversationRows.append(.day(date))
            }
            conversationRows.append(.user(message))
            if projectionTask != nil { projectionNeeded = true }
        } else {
            rebuildConversation()
        }
    }

    private func elapsedDelivery() -> Int {
        guard let start = deliveryStarted else { return 0 }
        let elapsed = start.duration(to: .now).components
        return Int(elapsed.seconds * 1000 + elapsed.attoseconds / 1_000_000_000_000_000)
    }

    private func accepted() { draft.acceptSubmission(); persist(immediately: true) }

    func stageAttachments(_ action: (BackendClient) async -> Void) async {
        guard let api, connection?.canChat == true, !uploading, draft.pending == nil else { return }
        importingAttachments = true
        defer { importingAttachments = false }
        await action(api)
    }

    func enqueueAttachment(_ source: ImagePreparation.StagedInput, using api: BackendClient) {
        guard self.api === api, connection?.canChat == true, draft.pending == nil else { return }
        attachmentPipeline.enqueue(
            source: source,
            api: api,
            existingCount: { [weak self] in self?.draft.photos.count ?? 0 },
            existingImageBytes: { [weak self] in
                self?.draft.photos.filter { !$0.isFile }.reduce(0) { $0 + $1.sizeBytes } ?? 0
            },
            isCurrentAPI: { [weak self] in self?.api === api && self?.draft.pending == nil },
            rememberPreview: { data, photo, client in
                await AttachmentImage.rememberUpload(data, photo: photo, api: client)
            },
            onReady: { [weak self] photos in
                guard let self, self.api === api else { return }
                self.draft.photos.append(contentsOf: photos)
                self.persist()
            },
            onError: { [weak self] message in
                guard let self, self.api === api else { return }
                self.error = message
            }
        )
    }

    func retryPendingAttachment(_ id: String) {
        error = nil
        attachmentPipeline.retry(id: id)
    }

    func removePendingAttachment(_ id: String) {
        attachmentPipeline.remove(id: id)
    }

    func importAttachments(_ action: (BackendClient) async -> Void) async {
        guard let api, connection?.canChat == true, !uploading, draft.pending == nil else { return }
        uploading = true
        importingAttachments = true
        defer {
            importingAttachments = false
            uploading = false
        }
        await action(api)
    }

    func uploadAttachment(using api: BackendClient,
                          prepare: @escaping @Sendable () throws -> ImagePreparation.Attachment) async {
        do {
            guard self.api === api else { return }
            guard draft.photos.count < 100 else { throw TotError.message("Attach up to 100 files per message.") }
            let prepared = try await Task.detached(priority: .userInitiated, operation: prepare).value
            guard self.api === api else { return }
            guard !prepared.mime.hasPrefix("image/") ||
                draft.photos.filter({ !$0.isFile }).reduce(prepared.data.count, { $0 + $1.sizeBytes }) <= 80 * 1024 * 1024 else {
                throw TotError.message("Images in one message must total at most 80 MiB.")
            }
            let photo = try await api.upload(prepared.data, name: prepared.name, mime: prepared.mime)
            await AttachmentImage.rememberUpload(prepared.data, photo: photo, api: api)
            guard self.api === api else { return }
            draft.photos.append(photo)
            persist()
        } catch {
            if self.api === api { self.error = error.localizedDescription }
        }
    }

    func remove(_ photo: Photo) async {
        guard let api, draft.pending == nil, !uploading else { return }
        uploading = true; defer { uploading = false }
        do {
            try await api.post("/api/photo/discard", ["id": photo.id])
            draft.photos.removeAll { $0.id == photo.id }; persist()
        } catch { self.error = error.localizedDescription }
    }

    private var stopTarget: (work: String, run: String)? {
        if let threadWindow {
            guard threadCurrent, let run = threadWindow.active, let work = run.userMessageId else { return nil }
            return (work, run.id)
        }
        if conversationTarget != nil { return nil }
        if let run = live.runs.last, let work = run.workId { return (work, run.id) }
        guard !live.ready, state?.coordinator?.session?.activeRunId != nil else { return nil }
        if let workId = state?.coordinator?.session?.activeWorkId,
           let work = state?.work.first(where: { $0.id == workId }), let run = work.run_id { return (work.id, run) }
        if let work = state?.work.first(where: {
            $0.kind == "chat" && ["tot-provider", "tot-t3"].contains($0.source?.backend ?? "") && !LiveThread.terminal.contains($0.status)
        }), let run = work.run_id { return (work.id, run) }
        return nil
    }
    var canStop: Bool { stopTarget != nil && connection?.scopes.contains("agents:operate") == true }
    /// Reserve the primary stop symbol while an accepted chat send acquires its actual run ID.
    var awaitingStopTarget: Bool {
        guard connection?.scopes.contains("agents:operate") == true, let id = lastOutgoingMessageId else { return false }
        return startingTurns.contains(id) || directInFlight.contains(id) ||
            (draft.pending?.id == id && draft.pending?.personaID == nil)
    }
    func stop() async {
        guard let api, canStop, let target = stopTarget else { return }
        do { try await api.post("/api/interrupt", ["workId": target.work, "runId": target.run]); try await refresh() }
        catch { self.error = error.localizedDescription }
    }

    func canControl(_ agent: Agent) -> Bool {
        phase == "Connected" && connection?.scopes.contains("agents:operate") == true &&
        agent.ownedByTot == true && agent.runId != nil && !workerControls.contains(agent.id)
    }

    func control(_ selected: Agent) async throws {
        guard let api, let runId = selected.runId, canControl(selected),
              let current = agents.first(where: { $0.id == selected.id }), current.runId == runId,
              current.resumable == selected.resumable else {
            throw TotError.message("This worker changed. Refresh its status before acting.")
        }
        workerControls.insert(selected.id)
        defer { workerControls.remove(selected.id) }
        var body: [String: Any] = ["threadId": selected.threadId, "runId": runId]
        if let environment = selected.environmentId { body["environmentId"] = environment }
        if selected.resumable == true {
            try await api.post("/api/agent/resume", body)
        } else {
            struct Receipt: Decodable, Sendable { let status: String }
            body["stopMode"] = "pause"
            var receipt: Receipt = try await api.postResult("/api/agent/stop", body)
            var query = URLComponents()
            query.path = "/api/agent/stop"
            query.queryItems = [URLQueryItem(name: "threadId", value: selected.threadId), URLQueryItem(name: "runId", value: runId)]
            if let environment = selected.environmentId { query.queryItems?.append(.init(name: "environmentId", value: environment)) }
            let deadline = Date().addingTimeInterval(60)
            while receipt.status == "pending" && Date() < deadline {
                try await Task.sleep(for: .milliseconds(1500))
                guard self.api === api else { throw TotError.message("Reconnect to check this worker's pause receipt.") }
                receipt = try await api.get(query.string ?? "")
            }
            guard receipt.status == "confirmed" else { throw TotError.message("Pause is not confirmed yet. Check this worker on the host before retrying.") }
        }
        try await refresh()
    }

    func attempted(_ request: PendingRequest) -> Bool { requestAttempts.contains(request.key) }
    func answer(_ request: PendingRequest, worker: Bool, decision: String? = nil, answers: [String: Any] = [:]) async throws {
        guard let api, let connection, connection.canAnswer, !requestAttempts.contains(request.key) else {
            throw TotError.message("This answer needs reconciliation before another attempt.")
        }
        let requests = worker ? workerRequests : coordinatorRequests
        guard phase == "Connected", !restoredSnapshot, state?.instanceId == connection.instanceId,
              let current = requests.first(where: { $0.key == request.key }), current.kind == request.kind,
              current.responding != true, current.schemaHash == request.schemaHash, worker ? current.schemaHash != nil : current.live == true else {
            throw TotError.message("Reconnect to the host to verify this request.")
        }
        // Persist attempts before sending; an uncertain permission must never be replayed automatically.
        let marker = "Tot.request.\(connection.instanceId).\(request.key)"
        guard !UserDefaults.standard.bool(forKey: marker) else { throw TotError.message("This decision was already attempted. Reconcile it on the host.") }
        requestAttempts.insert(request.key); UserDefaults.standard.set(true, forKey: marker)
        var payload: [String: Any] = ["key": request.key]
        if let decision { payload["decision"] = decision }
        else { payload["answers"] = answers }
        // Hosts that publish a coordinator schema reject an answer to a changed one.
        if let schemaHash = request.schemaHash { payload["schemaHash"] = schemaHash }
        try await api.post(worker ? "/api/pending-input/answer" : "/api/coordinator/answer", payload)
        try await refresh()
    }
}

/// Runs once on the first display refresh after the current update is committed to the screen.
@MainActor private final class NextDisplayRefresh: NSObject {
    private let action: @MainActor () -> Void
    private var link: CADisplayLink?
    private init(_ action: @escaping @MainActor () -> Void) { self.action = action }

    static func run(_ action: @escaping @MainActor () -> Void) {
        let refresh = NextDisplayRefresh(action)
        // The link retains its target until it is invalidated.
        let link = CADisplayLink(target: refresh, selector: #selector(tick))
        refresh.link = link
        link.add(to: .main, forMode: .common)
    }

    @objc private func tick() {
        link?.invalidate(); link = nil
        action()
    }
}

/// A saved persona as an ordinary message describes it to Tot.
struct PersonaSummary: Equatable, Sendable {
    let id, name, description: String
    let threadId: String?
}

/// A persona's saved name and picture, as the transcript shows it beside its replies.
struct PersonaProfile: Equatable, Sendable {
    let id, name: String
    let icon: String?
    let color: PersonaColor
    let updatedAt: String
    let projectId: String?
}
