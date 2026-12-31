import SwiftUI
import UniformTypeIdentifiers
import PhotosUI
import GameController

private struct ThreadIssueLinks: View {
    let issues: [PersonaActivity.LinkedIssue]

    var body: some View {
        if !issues.isEmpty {
            Section("Linked issues") {
                ForEach(issues) { issue in
                    if let url = issue.destination {
                        Link(destination: url) {
                            Label {
                                Text(verbatim: "#\(issue.number) · \(issue.title)")
                            } icon: {
                                Image(systemName: issue.state == "closed" ? "checkmark.circle" : "circle")
                            }
                        }
                        .accessibilityLabel("\(issue.repository) issue \(issue.number), \(issue.title), \(issue.state)")
                    }
                }
            }
        }
    }
}

/// Shared transcript for phone channels and workers. Only the enclosing channel view
/// can send ordinary messages; worker controls here only resolve verified host requests.
struct WorkerThreadView: View {
    @Environment(\.openProjectChat) private var openChat
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(PhoneAppearance.motion) private var motion = true
    @ScaledMetric(relativeTo: .caption2) private var rowSpacing = TranscriptEnd.rowSpacing
    private static let transcriptTopInset: CGFloat = 8
    let worker: WorkerReference
    var requestKey: String? = nil
    var decisionRequestID: String? = nil
    var channel: TotStore.PhoneChannel? = nil
    var findRequest = 0
    @State private var showingFind = false
    @State private var findTarget: String?
    @State private var completedReplies: [String] = []
    var composerActive = false
    var sentMessageRevision = 0
    var outgoing: [WorkerTranscript.Echo] = []
    var sendMotion: MessageSendTransitionCoordinator? = nil
    var onObservedMessages: (([WorkerTranscript.Item]) -> Void)? = nil
    var onLatestRow: ((String?) -> Void)? = nil
    var onEditPrompt: ((String, [Photo]) -> Void)? = nil
    @State private var newReplies = UnreadReplyBoundary()
    private struct QueueState: Decodable, Sendable {
        struct Entry: Decodable, Identifiable, Sendable {
            let runId: String
            let ordinal: Int
            let held: Bool
            let summary: String?
            let text: String?
            let canCancel: Bool
            let sendNowTargetRunId: String?
            let sendNowReason: String?
            var id: String { runId }
        }
        let threadId: String
        let environmentId: String
        let runId: String
        let status: String
        let supportsExactControl: Bool?
        let canSettle: Bool?
        let queue: [Entry]?
        let steeringNotice: String?
    }
    @State private var lifecycle: QueueState?
    @State private var queue: [QueueState.Entry] = []
    @State private var queueOpen = false
    @State private var queueBusy: String?
    @State private var queueUpdated: Date?
    @State private var queueError: String?
    @State private var steeringNotice: String?
    private enum QuestionLookup: Equatable {
        case checking, noQuestion, unavailable
    }
    @State private var dockFocus: String?
    @State private var questionLookup: QuestionLookup = .checking
    @State private var openedQuestion = false
    @State private var viewportHeight: CGFloat = 640
    @State private var items: [WorkerTranscript.Item] = []
    @State private var rows: [WorkerTranscript.Row] = []
    @State private var page: WorkerTranscript.Page?
    @State private var before: Int?
    @State private var after: Int?
    @State private var loaded = false
    @State private var error: String?
    @State private var readingOlder = false
    @State private var reading = false
    @State private var expanded: Set<String> = []
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var scroller = TranscriptScroller()
    @State private var following = true
    @State private var userScrolling = false
    @State private var atEnd = true
    @State private var latestReadable = false
    @State private var positioned = false
    @State private var firstDisplayedID: String?
    @State private var historyAnchor: String?
    @State private var dragStart: CGFloat?
    /// Saved history paints at once; run state comes from the store until this open has read the host.
    @State private var fresh = false
    @State private var openedFromProjectCache = false
    @State private var historyAccessLost = false
    @State private var appliedHistoryReset: UUID?
    @State private var activityItems: [WorkerTranscript.Item] = []
    @State private var activityDetails: [String: WorkerTranscript.WorkerDetail] = [:]
    @State private var loadingDetails: Set<String> = []
    @State private var loadingActivity = false
    @State private var activityRefreshPending = false

    private var isWorkerMessagesFirst: Bool {
        channel == nil && !WorkerThreadCache.isProjectConversation(worker)
    }

    private var usesWorkerProgress: Bool {
        isWorkerMessagesFirst && items.contains(where: { $0.workerOrder != nil })
    }

    /// Web `threadDisclosures` and the worker conversation cache: reopening keeps what was read and opened.
    private var cacheKey: String { WorkerThreadCache.key(instance: store.connection?.instanceId ?? "", worker: worker) }
    private var cacheEntry: WorkerThreadCache.Entry {
        WorkerThreadCache.Entry(items: items, page: page, before: before, after: after, expanded: expanded)
    }
    private var warmRevisit: WorkerThreadCache.Entry? {
        guard !loaded, let api = store.api else { return nil }
        return WorkerThreadCache.revisit(cacheKey, api: api)
    }

    // The reference is a navigation snapshot; the store's agent list is the live status.
    private var agent: Agent? {
        store.agents.first { $0.threadId == worker.threadId && $0.environmentId == worker.environmentId }
    }
    private var visibleUnreadReply: String? {
        guard fresh, scenePhase == .active, !userScrolling, (atEnd || latestReadable),
              let reply = store.unreadPersonaReply(in: worker),
              rows.contains(where: { row in
                  if case .message(let item) = row { return item.messageId == reply && !item.running }
                  return false
              }) else { return nil }
        return reply
    }

    private var activeRunId: String? { fresh || agent?.isExecuting == true ? page?.thread?.activeRunId : nil }
    private var title: String { page?.thread?.title ?? agent?.title ?? worker.title }
    private var requests: [DockedRequest] {
        let requests = store.dockedRequests(for: worker, projectId: channel?.projectId)
        guard let decisionRequestID else { return requests }
        return requests.filter { $0.request.requestId == decisionRequestID }
    }
    private var workerIsWorking: Bool {
        guard requests.isEmpty else { return false }
        if fresh, let thread = page?.thread {
            guard let runID = thread.activeRunId else { return false }
            let status = page?.recentRuns?.first { $0.runId == runID }?.status ?? thread.status
            return ["preparing", "starting", "running", "in_progress", "inProgress", "started", "streaming"].contains(status ?? "")
        }
        return agent?.isExecuting == true
    }
    private var activelyUpdating: Bool {
        if agent?.isExecuting == true || activeRunId != nil { return true }
        if let project = channel?.projectId {
            return store.phoneProjectIsRunning(project, thread: channel?.projectThreadID)
        }
        if let channel { return store.phonePersonaIsRunning(channel.id) }
        return false
    }

    private struct RefreshKey: Equatable {
        let scene: ScenePhase
        let connection: ObjectIdentifier?
        let thread: String
    }
    private struct SentKey: Equatable {
        let scene: ScenePhase
        let revision: Int
    }

    var body: some View {
        if channel != nil {
            transcript
        } else {
            transcript
                .preference(key: FullHeightDetail.self, value: true)
                .navigationTitle(title).inlineNavigationTitle()
                .toolbar { workerHeader }
                .toolbarBackground(theme.background, for: .navigationBar)
                .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        }
    }

    private var transcript: some View {
        ZStack {
            if loaded || !outgoing.isEmpty {
                let visible = historyReady || !outgoing.isEmpty
                GeometryReader { viewport in
                    transcriptScroll(minimumHeight: max(0, viewport.size.height - Self.transcriptTopInset))
                }
                .opacity(visible ? 1 : 0)
                .allowsHitTesting(visible)
                .accessibilityHidden(!visible)
                .animation(nil, value: visible)
            }
            if (!loaded || !historyReady) && outgoing.isEmpty && !openedFromProjectCache && warmRevisit == nil {
                ProgressView("Loading conversation…")
                    .font(.tot(.subheadline))
                    .foregroundStyle(theme.mutedForeground)
                    .padding(16)
                    .accessibilityIdentifier("tot.worker-thread.loading")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The opened question shows expanded in the dock; the transcript keeps its own place.
        .onAppear {
            if let requestKey { dockFocus = requestKey }
            if let cached = warmRevisit {
                openedFromProjectCache = true
                restore(cached)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            JumpToLatestButton(visible: loaded && !rows.isEmpty && !following && !atEnd && !latestReadable) {
                newReplies.markRead()
                following = true
                dragStart = nil
                userScrolling = false
                if let scrollView = scroller.view {
                    scrollView.stopScrollingAndZooming()
                    scroller.moveToBottom(animated: !reduceMotion)
                } else {
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) { position.scrollTo(edge: .bottom) }
                }
            }
            .padding(.trailing, 16)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { footer }
        .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: requests.map(\.id))
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { viewportHeight = $0 }
        .background { theme.background.ignoresSafeArea() }
        .onChange(of: scenePhase == .active && (channel == nil ? following && !userScrolling : composerActive),
                  initial: true) { _, reading in newReplies.setActive(reading) }
        .onChange(of: fresh ? completedReplies : nil, initial: true) { _, ids in
            if let ids { newReplies.observe(ids) }
        }
        .onChange(of: findRequest) { showingFind = true }
        .sheet(isPresented: $showingFind) {
            ThreadMessageSearch(source: { .thread(rows) }, cursor: {
                guard let before, before > 0 else { return nil }
                return .thread(before)
            }, readEarlier: {
                guard !reading, let api = store.api, let before, before > 0 else { return false }
                await read(older: true)
                return store.api === api && !historyAccessLost && error == nil && (self.before ?? 0) < before
            }) { id in
                findTarget = id
                showingFind = false
            }
            .id(cacheKey)
        }
        .task(id: visibleUnreadReply) {
            guard let messageId = visibleUnreadReply, let api = store.api,
                  let environmentId = worker.environmentId else { return }
            try? await api.post("/api/persona-chat/read", [
                "environmentId": environmentId, "threadId": worker.threadId, "messageId": messageId,
            ])
        }
        .onChange(of: activeRunId) { _, _ in rebuildRows() }
        .onChange(of: rows.last?.id, initial: true) { _, id in onLatestRow?(id) }
        .onChange(of: outgoing.last?.id) { _, id in
            if id != nil { following = true; position.scrollTo(edge: .bottom) }
        }
        // A work-status update must not cancel the first read during navigation.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            if !Task.isCancelled { await read() }
        }
        .task(id: scenePhase) {
            if scenePhase == .active, channel == nil, worker.expectsQuestion || decisionRequestID != nil,
               requests.isEmpty {
                await checkWorkerQuestion()
            }
        }
        .onChange(of: requests.isEmpty, initial: true) { _, empty in
            if !empty { openedQuestion = true }
        }
        .task(id: RefreshKey(scene: scenePhase, connection: store.api.map(ObjectIdentifier.init), thread: threadQuery)) {
            guard scenePhase == .active, let api = store.api else { return }
            let feed = api.threadRefreshes(
                query: threadQuery,
                projectConversation: WorkerThreadCache.isProjectConversation(worker),
                workerMessages: isWorkerMessagesFirst,
                working: { activelyUpdating }
            )
            defer { feed.stop() }
            // Slow control reads must never hold up streamed messages. Coalesce
            // refresh signals while the previous queue request is in flight.
            let signals = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
            let controls = Task {
                for await _ in signals.stream {
                    await readQueue(from: api)
                }
            }
            defer { signals.continuation.finish(); controls.cancel() }
            signals.continuation.yield()
            for await update in feed.updates {
                if channel == nil { signals.continuation.yield() }
                let wasUpdating = activelyUpdating || activityItems.contains(where: \.running)
                if case .history(let page, let reset) = update, store.api === api {
                    if reading {
                        await reconcileUpdate(from: api, delivered: page, reset: reset)
                    }
                    else { await read(delivered: page, reset: reset) }
                    if usesWorkerProgress && (wasUpdating || activelyUpdating) {
                        Task { await loadWorkerActivity(api: api) }
                    }
                } else if case .reload(let reset) = update {
                    await reconcileUpdate(from: api, reset: reset)
                    if usesWorkerProgress && (wasUpdating || activelyUpdating) {
                        Task { await loadWorkerActivity(api: api) }
                    }
                }
            }
        }
        .task(id: SentKey(scene: scenePhase, revision: sentMessageRevision)) {
            guard sentMessageRevision > 0, scenePhase == .active, let api = store.api else { return }
            await reconcileUpdate(from: api)
        }
    }

    private func reconcileUpdate(from api: BackendClient, delivered eventPage: WorkerTranscript.Page? = nil, reset: UUID? = nil) async {
        // Keep the dirty signal until a first read, earlier page, or expanded item finishes.
        while reading, !Task.isCancelled {
            do { try await Task.sleep(for: .milliseconds(30)) } catch { return }
        }
        guard !Task.isCancelled, store.api === api else { return }
        if let eventPage, !historyAccessLost,
           reset == nil || reset == appliedHistoryReset,
           isCoveredByCurrentState(eventPage) {
            return
        }
        await read(delivered: eventPage, reset: reset)
    }

    private func isCoveredByCurrentState(_ incoming: WorkerTranscript.Page) -> Bool {
        guard loaded, !items.isEmpty,
              let incomingLast = incoming.items.last?.position,
              let currentLast = items.last?.position,
              incomingLast <= currentLast else { return false }
        let byID = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        let itemsMatch = incoming.items.allSatisfy { item in
            guard let existing = byID[item.id] else { return false }
            var incoming = item
            incoming.preserveContent(from: existing)
            return incoming == existing
        }
        guard itemsMatch else { return false }
        if incomingLast < currentLast { return true }
        return page?.thread == incoming.thread &&
            page?.recentRuns == incoming.recentRuns &&
            page?.artifacts == incoming.artifacts
    }

    // Rows are measured while hidden, then shown at the final offset in one paint.
    private var historyReady: Bool { positioned || rows.isEmpty }

    private func transcriptScroll(minimumHeight: CGFloat) -> some View {
        ScrollViewReader { proxy in
            let start = firstDisplayedID.flatMap { id in rows.firstIndex { $0.id == id } }
                ?? max(0, rows.count - TranscriptEnd.historyBatch)
            PhoneTranscriptViewport(position: $position, scroller: scroller,
                                    followsLatest: following && !userScrolling,
                                    horizontalInset: 16, maxContentWidth: 736, topInset: Self.transcriptTopInset,
                                    showsTopScrollEdge: channel != nil) {
                // Like Tot chat, measure the bounded page at real height before anchoring to the end.
                VStack(alignment: .leading, spacing: 0) {
                    historyHeader(start: start)
                    let visible = WorkerTranscript.insertEchoes(outgoing, in: Array(rows[start...]), items: items)
                    ForEach(visible) { row in
                        transcriptRow(row)
                    }
                    ForEach((page?.artifacts ?? []).filter { $0.itemId == nil }) {
                        InlineHTMLVisual(reference: $0.visual, storedArtifact: true)
                            .padding(.bottom, rowSpacing)
                    }
                    Color.clear.frame(height: TranscriptEnd.trailingSpace + (visible.isEmpty ? 0 : rowSpacing))
                        .accessibilityHidden(true)
                        .onScrollVisibilityChange(threshold: 0.5) { visible in
                            latestReadable = visible
                        }
                }
                // Give a short transcript a real bottom edge instead of scrolling its last row
                // under the title bar while SwiftUI is still placing the initial window.
                .frame(minHeight: minimumHeight, alignment: .bottomLeading)
            }
            .accessibilityIdentifier(channel == nil ? "tot.worker.transcript" : "tot.channel.transcript")
            .onChange(of: findTarget) { _, target in
                guard let target else { return }
                findTarget = nil
                guard let index = rows.firstIndex(where: { $0.id == target }) else { return }
                following = false
                positioned = true
                if index < start {
                    historyAnchor = target
                    firstDisplayedID = target
                } else {
                    firstDisplayedID = rows[start].id
                    proxy.scrollTo(target, anchor: .top)
                }
            }
            .onChange(of: firstDisplayedID) { _, _ in
                guard let anchor = historyAnchor else { return }
                historyAnchor = nil
                if !following { proxy.scrollTo(anchor, anchor: .top) }
            }
            .onScrollGeometryChange(for: TranscriptEnd.Changes.self) { geometry in
                TranscriptEnd(geometry).changes(dragStart: dragStart)
            } action: { previous, next in
                if atEnd != next.atEnd { atEnd = next.atEnd }
                // Only pin the history window while reading. Keeping the initial ID forever
                // makes every live update lay out the entire session.
                if firstDisplayedID != nil, following, !userScrolling, next.settledAtEnd {
                    firstDisplayedID = nil
                }
                if !next.atEnd, userScrolling, next.draggedIntoHistory, following {
                    following = false
                } else if !positioned, following, !userScrolling, !rows.isEmpty, next.viewportHeight > 0 {
                    if !next.settledAtEnd { scroller.moveToBottom(animated: false) }
                    if next.settledAtEnd || scroller.settledAtEnd { positioned = true }
                } else if positioned, following, !userScrolling, abs(next.viewportHeight - previous.viewportHeight) > 0.5 {
                    scroller.moveToBottom(animated: false)
                }
            }
            .onScrollPhaseChange { _, phase, context in
                let wasScrolling = userScrolling
                let end = TranscriptEnd(context.geometry)
                if phase == .tracking || (phase == .interacting && dragStart == nil) {
                    dragStart = end.offset
                    if firstDisplayedID == nil { firstDisplayedID = rows[start...].first?.id }
                }
                userScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
                if phase == .idle {
                    dragStart = nil
                    if wasScrolling && (end.atEnd || latestReadable) {
                        newReplies.markRead()
                        following = true
                        if end.bottom - end.offset <= 1 || scroller.settledAtEnd {
                            if position.edge != .bottom { position.scrollTo(edge: .bottom) }
                            firstDisplayedID = nil
                        }
                    }
                }
            }
            .refreshable { await read() }
        }
    }

    private func transcriptRow(_ row: WorkerTranscript.Row) -> some View {
        rowView(row)
            .modifier(TranscriptUnreadMarker(visible: row.id == newReplies.first, spacing: rowSpacing))
            .id(row.id)
    }

    @ToolbarContentBuilder
    private var workerHeader: some ToolbarContent {
        // Web header: the thread title, then its project, model and reasoning effort.
        ToolbarItem(placement: .principal) {
            VStack(spacing: 0) {
                HStack(spacing: 5) {
                    if workerIsWorking {
                        Group {
                            if motion && !reduceMotion {
                                ProgressView().controlSize(.mini).tint(theme.settled)
                            } else {
                                TotIcon.inFlight.image(13).foregroundStyle(theme.settled)
                            }
                        }
                        .frame(width: 16, height: 16)
                        .accessibilityHidden(true)
                    }
                    Text(title).font(.tot(.subheadline, weight: .medium)).lineLimit(1)
                }
                let provider = agent?.driverKind ?? worker.driverKind
                let detail = [agent?.projectTitle ?? worker.projectTitle, agent?.model ?? worker.model,
                              agent?.reasoning?.label ?? worker.reasoningLabel].compactMap { $0 }
                if let startup = store.providerStartup(for: worker.threadId) {
                    Text("\(startup)…").font(.tot(.caption2)).foregroundStyle(theme.mutedForeground).lineLimit(1)
                } else if !detail.isEmpty {
                    HStack(spacing: 5) {
                        if let provider { ProviderMark(driver: provider, size: 12).accessibilityHidden(true) }
                        Text(detail.joined(separator: " · ")).lineLimit(1).truncationMode(.middle)
                    }
                    .font(.tot(.caption2)).foregroundStyle(theme.mutedForeground)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(store.providerStartup(for: worker.threadId) ?? (workerIsWorking ? "Working" : ""))
            .accessibilityIdentifier("tot.worker-thread.header")
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button("Find in conversation", systemImage: "magnifyingglass") { showingFind = true }
                .keyboardShortcut("f", modifiers: .command)
        }
        ToolbarItem(placement: .topBarTrailing) { ContextButton(worker: worker) }
        let issues = store.linkedIssues(in: worker)
        let controls = lifecycle.flatMap { state in
            state.supportsExactControl == true &&
                (state.status == "paused" || state.status == "running" || state.canSettle == true) ? state : nil
        }
        if controls != nil || !issues.isEmpty {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if let controls {
                        Group {
                            if controls.status == "paused" {
                                Button("Resume worker", systemImage: "play") { Task { await changeLifecycle("resume", controls) } }
                            } else if controls.status == "running" {
                                Button("Pause worker", systemImage: "pause") { Task { await changeLifecycle("pause", controls) } }
                            }
                            if controls.canSettle == true {
                                Button("Settle worker", systemImage: "checkmark") { Task { await changeLifecycle("settle", controls) } }
                            }
                        }
                        .disabled(queueBusy != nil)
                    }
                    ThreadIssueLinks(issues: issues)
                } label: {
                    Label("Worker actions", systemImage: "ellipsis.circle")
                }
            }
        }
    }

    @ViewBuilder
    private func historyHeader(start: Int) -> some View {
        VStack(spacing: 10) {
            if start > 0 || (before ?? 0) > 0 {
                Button {
                    following = false
                    guard let anchor = rows[start...].first?.id else { return }
                    Task {
                        if start == 0 { await read(older: true) }
                        guard let index = rows.firstIndex(where: { $0.id == anchor }), index > 0 else { return }
                        historyAnchor = anchor
                        firstDisplayedID = rows[max(0, index - TranscriptEnd.historyBatch)].id
                    }
                } label: {
                    HStack(spacing: 6) {
                        if readingOlder { ProgressView().controlSize(.mini) }
                        Text(usesWorkerProgress ? "Load earlier messages" : "Load earlier activity")
                    }.font(.tot(.footnote)).frame(minHeight: 44)
                }
                .buttonStyle(.plain).foregroundStyle(theme.mutedForeground).disabled(readingOlder)
            }
            if loaded && items.isEmpty && outgoing.isEmpty && error == nil && requests.isEmpty {
                Text("No messages in this thread yet.").font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                    .padding(.vertical, 24)
            }
        }
        .frame(maxWidth: .infinity)
    }

    /// Only actionable requests and recoverable errors need space below the transcript.
    private var footer: some View {
        let docked = requests
        return VStack(spacing: 0) {
            DockSlot(present: !docked.isEmpty) {
                RequestDock(requests: docked, maxHeight: min(520, max(200, viewportHeight * 0.6)), focus: $dockFocus)
                    .frame(maxWidth: 720).frame(maxWidth: .infinity)
                    .padding(.horizontal, 12).padding(.bottom, 8)
            }
            if !queue.isEmpty && !historyAccessLost { queuedMessages }
            if let queueError = queueError ?? steeringNotice, !historyAccessLost {
                Text(queueError).font(.tot(.caption)).foregroundStyle(theme.destructive)
                    .padding(.horizontal, 16).padding(.bottom, 4)
            }
            if let error {
                HStack(alignment: .firstTextBaseline) {
                    Text(error).foregroundStyle(theme.destructive).lineLimit(4)
                    Spacer(minLength: 4)
                    Button("Retry") { Task { await read() } }.fontWeight(.medium).frame(minHeight: 32)
                }
                .font(.tot(.footnote)).padding(.horizontal, 12).padding(.vertical, 6)
                .background(theme.card, in: .rect(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.destructive.opacity(0.35)) }
                .padding(.horizontal, 16).padding(.bottom, 8)
            }
        }
    }

    private var queuedMessages: some View {
        DisclosureGroup(isExpanded: $queueOpen) {
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(queue) { entry in
                        VStack(alignment: .leading, spacing: 4) {
                            DisclosureGroup {
                                Text(entry.text ?? entry.summary ?? "Queued message")
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .textSelection(.enabled)
                            } label: {
                                Text(entry.summary ?? "Queued message").lineLimit(1)
                            }
                            if let reason = entry.sendNowReason {
                                Text(reason).foregroundStyle(theme.mutedForeground)
                            }
                            HStack {
                                if entry.held { Text("Held").foregroundStyle(theme.mutedForeground) }
                                Spacer(minLength: 4)
                                Button("Send now") { Task { await changeQueue(entry, sendNow: true) } }
                                    .accessibilityLabel("Send queued message \(entry.ordinal) now")
                                    .accessibilityHint(entry.sendNowReason ?? (entry.sendNowTargetRunId == nil
                                                        ? "Live steering is unavailable."
                                                        : "Joins the current turn without stopping it."))
                                    .frame(minHeight: 44)
                                    .disabled(queueBusy != nil || entry.sendNowTargetRunId == nil ||
                                              store.connection?.scopes.contains("chat:write") != true)
                                if entry.canCancel {
                                    Button("Cancel") { Task { await changeQueue(entry, sendNow: false) } }
                                        .accessibilityLabel("Cancel queued message \(entry.ordinal)")
                                        .frame(minHeight: 44)
                                        .disabled(queueBusy != nil)
                                }
                            }
                        }
                        if entry.id != queue.last?.id { Divider() }
                    }
                }
            }
            .frame(maxHeight: 154)
        } label: {
            Label("\(queue.count) queued", systemImage: "clock")
                .frame(minHeight: 44)
        }
        .font(.tot(.footnote))
        .padding(.horizontal, 10)
        .background(theme.card, in: .rect(cornerRadius: 12))
        .padding(.horizontal, 24).padding(.bottom, 5)
        .accessibilityIdentifier("tot.worker.queue")
    }

    private func readQueue(from api: BackendClient, force: Bool = false) async {
        guard channel == nil, let environmentId = worker.environmentId,
              store.connection?.scopes.contains("agents:operate") == true,
              force || queueUpdated.map({ Date.now.timeIntervalSince($0) >= 1 }) != false
        else { return }
        queueUpdated = .now
        let detail: QueueState? = try? await api.postResult("/api/agent/native-control", [
            "action": "read", "threadId": worker.threadId, "environmentId": environmentId,
        ])
        guard !Task.isCancelled, store.api === api else { return }
        let matches = detail?.threadId == worker.threadId && detail?.environmentId == environmentId
        lifecycle = matches ? detail : nil
        queue = matches ? detail?.queue ?? [] : []
        steeringNotice = matches ? detail?.steeringNotice : nil
        if queue.isEmpty { queueOpen = false }
    }

    private func changeLifecycle(_ action: String, _ target: QueueState) async {
        guard queueBusy == nil, lifecycle?.runId == target.runId, let api = store.api else { return }
        queueBusy = target.runId
        queueError = nil
        defer { queueBusy = nil }
        do {
            struct Receipt: Decodable, Sendable {
                let threadId: String
                let runId: String
                let status: String
                let messageId: String?
            }
            let receipt: Receipt = try await api.postResult("/api/agent/native-control", [
                "action": action, "threadId": target.threadId, "environmentId": target.environmentId, "runId": target.runId,
            ])
            guard store.api === api else { return }
            let confirmed = switch action {
            case "pause": receipt.runId == target.runId && ["pausing", "paused", "completed"].contains(receipt.status)
            case "resume": receipt.messageId != nil
            default: receipt.runId == target.runId && receipt.status == "confirmed"
            }
            guard confirmed && receipt.threadId == target.threadId else {
                throw TotError.message("Tot did not confirm the selected worker action.")
            }
            try? await store.refresh()
        } catch {
            guard store.api === api else { return }
            queueError = error.localizedDescription
        }
        await readQueue(from: api, force: true)
    }

    private func changeQueue(_ entry: QueueState.Entry, sendNow: Bool) async {
        guard queueBusy == nil, queue.contains(where: { $0.id == entry.id }),
              let environmentId = worker.environmentId, let api = store.api,
              sendNow ? entry.sendNowTargetRunId != nil : entry.canCancel else { return }
        queueBusy = entry.id
        queueError = nil
        defer { queueBusy = nil }
        var payload = [
            "action": sendNow ? "send-queued-now" : "cancel-queued",
            "threadId": worker.threadId, "environmentId": environmentId, "runId": entry.runId,
        ]
        if sendNow { payload["targetRunId"] = entry.sendNowTargetRunId }
        do {
            struct Receipt: Decodable, Sendable { let status: String; let runId: String; let threadId: String }
            let result: Receipt = try await api.postResult("/api/agent/native-control", payload)
            guard store.api === api else { return }
            guard result.status == "confirmed", result.threadId == worker.threadId, result.runId == entry.runId else {
                throw TotError.message("Tot could not confirm the queue change.")
            }
        } catch {
            guard store.api === api else { return }
            queueError = error.localizedDescription
        }
        await readQueue(from: api, force: true)
    }

    private func checkWorkerQuestion() async {
        guard let api = store.api, let environmentId = worker.environmentId, !environmentId.isEmpty else {
            questionLookup = .unavailable
            return
        }
        questionLookup = .checking
        struct Reply: Decodable, Sendable { let requests: [PendingRequest] }
        do {
            let reply: Reply = try await api.get("/api/pending-input?threadId=\(threadQuery)")
            try Task.checkCancellation()
            guard store.api === api else { return }
            try await store.refresh()
            questionLookup = reply.requests.contains(where: { $0.status == "unverified" })
                ? .unavailable : .noQuestion
        } catch is CancellationError {
        } catch {
            guard store.api === api else { return }
            questionLookup = .unavailable
        }
    }

    @ViewBuilder
    private func rowView(_ row: WorkerTranscript.Row) -> some View {
        switch row {
        case .message(let item): itemView(item)
        case .outgoing(let echo):
            ChannelMessageBubble(id: echo.id, text: echo.text, photos: echo.photos, motion: sendMotion)
        case .visual(let publication): InlineHTMLVisual(reference: publication.visual, storedArtifact: true)
        case .turn(let key, let turnItems, let label, let active, let failed):
            VStack(alignment: .leading, spacing: 8) {
                Button { toggle(key) } label: {
                    HStack(spacing: 8) {
                        if active { ProgressView().controlSize(.mini) }
                        Text(label)
                        if failed {
                            Image(systemName: "exclamationmark.circle").foregroundStyle(theme.destructive)
                                .accessibilityLabel("Includes failed activity")
                        }
                        Image(systemName: "chevron.right").imageScale(.small)
                            .rotationEffect(.degrees(expanded.contains(key) ? 90 : 0))
                        Spacer(minLength: 0)
                    }
                    .font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityValue(expanded.contains(key) ? "Expanded" : "Collapsed")
                if expanded.contains(key) {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(turnItems) { item in itemView(item) }
                    }
                    .padding(.leading, 16)
                    .overlay(alignment: .leading) { Rectangle().fill(theme.border).frame(width: 1) }
                }
            }
        }
    }

    private func conversation(_ id: String, thread: String? = nil) -> TotStore.PhoneChannel? {
        guard var project = store.phoneChannel(forProjectBot: id) else {
            return store.phonePersonas.first { $0.id == id }
        }
        if let thread, store.phoneThread(for: project)?.threadId != thread {
            project.projectThreadID = thread
            guard store.phoneThread(for: project) != nil else { return nil }
        }
        return project
    }

    @ViewBuilder
    private func conversationLink<Content: View>(_ target: TotStore.PhoneChannel?, @ViewBuilder content: () -> Content) -> some View {
        if let target, let openChat {
            Button { openChat(target) } label: { content() }
                .buttonStyle(.plain)
                .accessibilityHint("Open conversation")
        } else {
            content()
        }
    }

    @ViewBuilder
    private func senderHeader(_ item: WorkerTranscript.Item, _ sender: ResolvedMessageSender, size: CGFloat) -> some View {
        let target: TotStore.PhoneChannel? = switch item.senderIdentity {
        case .projectBot(let id, _): conversation(id, thread: item.senderThreadId)
        case .persona(let id, _): conversation(id)
        default: nil
        }
        conversationLink(target) {
            MessageSenderHeader(sender: sender, avatarSize: size, identifier: "tot.sender.\(item.id)")
        }
    }

    @ViewBuilder
    private func itemView(_ item: WorkerTranscript.Item) -> some View {
        let text = (item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let echo = item.clientRequestId.flatMap { id in outgoing.first { $0.id == id } }
        let photos = item.previews(in: worker)
        let displayedPhotos = echo.flatMap { $0.isAcknowledged(by: item) ? nil : $0.photos } ?? photos
        if item.isSystem {
            EmptyView()
        } else if let exchange = item.consultation {
            let target = conversation(exchange.id)
            VStack(spacing: 6) {
                conversationLink(target) { Text("Messaged \(exchange.name)") }
                if exchange.reply != nil {
                    conversationLink(target) { Text("Message from \(exchange.name)") }
                } else if ["completed", "failed", "cancelled", "interrupted"].contains(exchange.status) {
                    conversationLink(target) { Text("No reply from \(exchange.name)") }
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
        } else if item.isAgentHandoff, !text.isEmpty || !displayedPhotos.isEmpty || item.nextTextOffset != nil {
            let sender = store.resolvedSender(for: item, channel: channel, workerProjectId: agent?.projectId)
            switch MessageAlignment.forUserMessage(isAgentMessage: true, isUserWritableThread: channel?.projectId != nil) {
            case .leading where sender.avatar == .main:
                VStack(spacing: 8) {
                    senderHeader(item, sender, size: 22)
                    MessageAttachments(photos: displayedPhotos, published: true)
                }
                .frame(maxWidth: .infinity)
            case .leading:
                VStack(alignment: .leading, spacing: 8) {
                    senderHeader(item, sender, size: 22)
                    AgentMessageInset(id: item.id) {
                        MessageAttachments(photos: displayedPhotos, published: true)
                        if !text.isEmpty { ResultMarkdown(text: text).foregroundStyle(theme.foreground.opacity(0.9)) }
                        moreText(item)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .contain)
                .accessibilityLabel(sender.accessibilityLabel)
                .accessibilityIdentifier("tot.channel.agent-message.\(item.id)")
            case .trailing:
                let clamped = !expanded.contains(item.id)
                VStack(alignment: .trailing, spacing: 6) {
                    senderHeader(item, sender, size: 18)
                    if !displayedPhotos.isEmpty {
                        MessageAttachments(photos: displayedPhotos, trailingImages: true).padding(.leading, 48)
                    }
                    if !text.isEmpty || item.nextTextOffset != nil {
                        HStack(spacing: 0) {
                            Spacer(minLength: 48)
                            VStack(alignment: .trailing, spacing: 10) {
                                Text(verbatim: text).modifier(TranscriptBodyStyle()).textSelection(.enabled)
                                    .lineLimit(clamped ? 6 : nil).frame(maxWidth: .infinity, alignment: .leading)
                                if text.count > 300 || text.split(separator: "\n").count > 6 {
                                    Button(expanded.contains(item.id) ? "Show less" : "Show full message") { toggle(item.id) }
                                        .font(.tot(.caption)).foregroundStyle(theme.mutedForeground).buttonStyle(.plain)
                                }
                                moreText(item)
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 16).padding(.vertical, 12)
                            .background(theme.transcriptBubble, in: .rect(cornerRadius: 12))
                            .accessibilityIdentifier("tot.worker.agent-bubble.\(item.id)")
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .accessibilityElement(children: .contain)
                .accessibilityLabel(sender.accessibilityLabel)
                .accessibilityIdentifier("tot.worker.agent-message.\(item.id)")
            }
        } else if item.isHumanUser, item.nextTextOffset == nil {
            let body = text.isEmpty ? echo?.text ?? "" : text
            if !body.isEmpty || !displayedPhotos.isEmpty {
                ChannelMessageBubble(id: item.clientRequestId ?? item.id, text: body, photos: displayedPhotos,
                                     motion: sendMotion, questionAnswers: item.questionAnswers)
                    .contextMenu {
                        if let onEditPrompt, item.questionAnswers == nil, store.connection?.canChat == true {
                            Button("Edit and retry", systemImage: "pencil") { onEditPrompt(body, displayedPhotos) }
                        }
                    }
            }
        } else if item.isHumanUser, !text.isEmpty || !displayedPhotos.isEmpty || item.nextTextOffset != nil {
            VStack(alignment: .trailing, spacing: 4) {
                if !displayedPhotos.isEmpty {
                    MessageAttachments(photos: displayedPhotos, trailingImages: true).padding(.leading, 48)
                }
                if !text.isEmpty || item.nextTextOffset != nil {
                    HStack(spacing: 0) {
                        Spacer(minLength: 48)
                        VStack(alignment: .trailing, spacing: 10) {
                            Text(verbatim: text).modifier(TranscriptBodyStyle()).textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            moreText(item)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .background(theme.transcriptBubble, in: .rect(cornerRadius: 12))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("tot.channel.message.\(item.clientRequestId ?? item.id)")
        } else if item.isAssistant {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 7) {
                    if let channel {
                        ChannelAvatar(channel: channel, size: 22)
                        Text(channel.title)
                        Text(channel.projectId != nil ? "Project bot" : "Persona")
                            .font(.tot(.caption))
                            .foregroundStyle(theme.mutedForeground)
                    } else {
                        ProviderMark(driver: agent?.driverKind ?? worker.driverKind, size: 18).frame(width: 22, height: 22)
                        Text(agent?.model ?? worker.model ?? "Worker")
                    }
                }
                .font(.tot(.footnote, weight: .medium))
                .foregroundStyle(theme.foreground.opacity(0.85))
                .lineLimit(1)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("tot.reply.sender.\(item.id)")
                MessageAttachments(photos: photos, published: true)
                if !text.isEmpty { ResultMarkdown(text: text).foregroundStyle(theme.foreground.opacity(0.9)) }
                moreText(item)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(channel == nil ? "tot.worker.reply.\(item.id)" : "tot.channel.reply.\(item.id)")
        } else if !item.isUser {
            activityView(item, text: text)
            MessageAttachments(photos: photos, published: true)
        }
    }

    private func detailHeading(_ base: String, truncated: Bool?, redacted: Bool?) -> String {
        switch (truncated == true, redacted == true) {
        case (true, true): "\(base) · Partial · Redacted"
        case (true, false): "\(base) · Partial"
        case (false, true): "\(base) · Redacted"
        case (false, false): base
        }
    }

    private func activityIcon(_ item: WorkerTranscript.Item) -> String {
        if item.type == "command_execution" || item.workerContext?.command == true { return "terminal" }
        if item.type == "reasoning" { return "brain" }
        if item.type == "file_change" || item.title == "File edit" { return "pencil.line" }
        if item.type == "file_search" || item.title == "File search" { return "magnifyingglass" }
        if item.title == "File read" { return "doc.text" }
        if item.type == "web_search" || item.title == "Web search" || item.title == "Fetch web page" { return "globe" }
        return "wrench"
    }

    private func activityView(_ item: WorkerTranscript.Item, text: String) -> some View {
        let open = expanded.contains(item.id)
        let hasLazyDetail = item.workerProgress == true && item.itemId != nil
        let expandable = !text.isEmpty || hasLazyDetail
        let fetched = activityDetails[item.id]
        let inputText = (fetched?.input ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let detailText = (fetched?.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let isCommand = item.type == "command_execution" || item.workerContext?.command == true
        let isMonospaced = isCommand || item.type == "dynamic_tool" || item.type == "file_change" || item.type == "file_search"
        return VStack(alignment: .leading, spacing: 6) {
            Button {
                guard expandable else { return }
                toggle(item.id)
                if hasLazyDetail, expanded.contains(item.id), let itemId = item.itemId,
                   activityDetails[item.id] == nil || item.running {
                    Task { await loadWorkerDetail(item: item, itemId: itemId) }
                }
            } label: {
                HStack(spacing: 8) {
                    Group {
                        if item.running { ProgressView().controlSize(.mini) }
                        else if item.failed { Image(systemName: "exclamationmark.circle").foregroundStyle(theme.destructive) }
                        else { Image(systemName: activityIcon(item)) }
                    }.frame(width: 16)
                    Text(WorkerTranscript.label(item)).lineLimit(1)
                        .foregroundStyle(item.failed ? theme.destructive : theme.foreground.opacity(0.85))
                    if expandable {
                        Image(systemName: "chevron.right").imageScale(.small).foregroundStyle(theme.mutedForeground.opacity(0.6))
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    Spacer(minLength: 0)
                    if item.failed { Text("Failed").font(.tot(.caption)).foregroundStyle(theme.destructive) }
                    else if item.running { Text("Running").font(.tot(.caption)).foregroundStyle(theme.mutedForeground) }
                }
                .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(!expandable)
            if open {
                VStack(alignment: .leading, spacing: 6) {
                    if !inputText.isEmpty {
                        Text(detailHeading(fetched?.inputLabel ?? (isCommand ? "Command" : "Input"),
                                           truncated: fetched?.inputTruncated, redacted: fetched?.inputRedacted))
                            .font(.tot(.caption2)).foregroundStyle(theme.mutedForeground)
                        Text(verbatim: inputText).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if !detailText.isEmpty {
                        if let label = fetched?.label, !label.isEmpty {
                            Text(detailHeading(label, truncated: fetched?.truncated, redacted: fetched?.redacted))
                                .font(.tot(.caption2)).foregroundStyle(theme.mutedForeground)
                        }
                        Text(verbatim: detailText)
                            .font(isMonospaced ? .system(.caption, design: .monospaced) : .tot(.footnote))
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else if !text.isEmpty && !hasLazyDetail {
                        Text(verbatim: text).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else if loadingDetails.contains(item.id) {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.mini)
                            Text("Loading details…").font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                        }
                    } else if !text.isEmpty && fetched?.state == "unavailable" {
                        Text(verbatim: text).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                    } else if let fetched {
                        let note = switch fetched.state {
                        case "hidden": isCommand ? "Output hidden" : "Tool payload hidden"
                        case "expired": "Output removed by history cleanup"
                        case "empty": "No output"
                        case "waiting": "Waiting for output…"
                        default: inputText.isEmpty ? "No additional detail recorded" : "No output recorded"
                        }
                        Text(note).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                    } else if !text.isEmpty {
                        Text(verbatim: text).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        Text("No additional detail recorded").font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                    }
                    moreText(item)
                }
                .padding(10)
                .background(theme.muted, in: .rect(cornerRadius: 10))
            }
        }
    }

    @ViewBuilder
    private func moreText(_ item: WorkerTranscript.Item) -> some View {
        if item.nextTextOffset != nil {
            Button("Show more") { Task { await expandText(item) } }.font(.tot(.caption, weight: .medium)).disabled(reading)
        }
    }

    private func toggle(_ key: String) {
        // Opening a fold must not pull the reader to the end.
        if !atEnd && !latestReadable { following = false }
        if expanded.contains(key) { expanded.remove(key) } else { expanded.insert(key) }
        WorkerThreadCache.store(cacheEntry, key: cacheKey, persist: false)
    }

    private func restore(_ cached: WorkerThreadCache.Entry) {
        items = cached.items; page = cached.page; before = cached.before; after = cached.after
        expanded = cached.expanded; loaded = true
        rebuildRows()
        onObservedMessages?(items)
    }

    private var threadQuery: String { WorkerThreadCache.query(worker) }

    /// The first read takes the recent window; later reads continue after the last position seen, so
    /// polls never leave a gap and never drop older pages or text the reader already expanded.
    private func read(older: Bool = false, delivered eventPage: WorkerTranscript.Page? = nil, reset: UUID? = nil) async {
        guard !reading else { return }
        reading = true; defer { reading = false }
        if older { readingOlder = true }
        defer { if older { readingOlder = false } }
        let key = cacheKey
        let api = store.api
        let replacing = (reset != nil && reset != appliedHistoryReset) ||
            (eventPage?.replacesTimeline(items) == true)
        let window = replacing ? .recent : WorkerTranscript.ReadWindow(older: older, fresh: fresh,
            keepReadingPosition: loaded && (!following || userScrolling), before: before, after: after)
        guard let api else {
            if !loaded, let cached = await WorkerThreadCache.restore(key),
               !Task.isCancelled, cacheKey == key, store.api == nil {
                restore(cached)
            }
            return
        }
        do {
            let delivered = historyAccessLost ? nil : eventPage
            let next: WorkerTranscript.Page
            if let delivered, window == .recent {
                next = delivered
            } else if let delivered, case .after(let cursor) = window,
                      let first = delivered.items.first?.position, first - 1 <= cursor,
                      let last = delivered.items.last?.position, last >= cursor {
                next = delivered
            } else {
                next = try await WorkerThreadCache.readPage(worker, window: window, messagesFirst: isWorkerMessagesFirst, api: api)
            }
            try Task.checkCancellation()
            guard store.api === api else { return }
            historyAccessLost = false
            if replacing || (window == .recent && fresh && next.replacesTimeline(items)) {
                let replacement = WorkerThreadCache.Entry.opening(next, cached: nil)
                appliedHistoryReset = reset
                activityItems = []
                activityDetails = [:]
                firstDisplayedID = nil
                historyAnchor = nil
                fresh = true
                error = nil
                restore(replacement)
                WorkerThreadCache.store(replacement, key: key, verifiedBy: api)
                if usesWorkerProgress { Task { await loadWorkerActivity(api: api) } }
                return
            }
            if window == .recent && !fresh {
                let cached = loaded ? cacheEntry : await WorkerThreadCache.restore(key)
                try Task.checkCancellation()
                guard store.api === api, !loaded || (following && !userScrolling) else { return }
                let opening = WorkerThreadCache.Entry.opening(next, cached: cached)
                firstDisplayedID = nil
                historyAnchor = nil
                if loaded { position.scrollTo(edge: .bottom) }
                fresh = true
                error = nil
                restore(opening)
                WorkerThreadCache.store(opening, key: key, verifiedBy: api)
                if usesWorkerProgress { Task { await loadWorkerActivity(api: api) } }
                return
            }
            let updated = merge(next.items)
            if older || after == nil { before = next.historyBefore }
            if !older, let last = next.items.last?.position { after = max(0, last - 1) }
            let pageChanged = page == nil || (!older && (page?.thread != next.thread ||
                page?.recentRuns != next.recentRuns || page?.artifacts != next.artifacts))
            if pageChanged { page = next }
            loaded = true
            if !older { fresh = true }
            error = nil
            if updated || pageChanged {
                rebuildRows()
                WorkerThreadCache.store(cacheEntry, key: key, verifiedBy: api)
            }
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, store.api === api else { return }
            let cacheAllowed = Self.canReadCache(after: error)
            let accessLost = switch error as? TotError {
            case .http(let status, _): [401, 403, 404].contains(status)
            case .message(let message): message == BackendClient.wrongInstance
            default: false
            }
            if accessLost || (openedFromProjectCache && !cacheAllowed) {
                showingFind = false
                historyAccessLost = accessLost
                activityItems = []
                activityDetails = [:]
                WorkerThreadCache.forget(key)
                openedFromProjectCache = false
                fresh = false
                restore(.init(items: [], page: nil, before: nil, after: nil))
            } else if !loaded, cacheAllowed, let cached = await WorkerThreadCache.restore(key) {
                guard !Task.isCancelled, store.api === api else { return }
                restore(cached)
            }
            guard !Task.isCancelled, store.api === api else { return }
            loaded = true
            self.error = error.localizedDescription
        }
    }

    private static func canReadCache(after error: Error) -> Bool {
        if error is URLError { return true }
        if case .http(let status, _) = error as? TotError { return (500..<600).contains(status) }
        return false
    }

    private func loadWorkerActivity(api: BackendClient) async {
        guard usesWorkerProgress, store.api === api else { return }
        if loadingActivity {
            activityRefreshPending = true
            return
        }
        loadingActivity = true
        defer {
            loadingActivity = false
            if activityRefreshPending {
                activityRefreshPending = false
                if !Task.isCancelled, !historyAccessLost {
                    Task { await loadWorkerActivity(api: api) }
                }
            }
        }
        do {
            let activityPage = try await WorkerThreadCache.readWorkerActivity(worker, api: api)
            guard !Task.isCancelled, store.api === api, !historyAccessLost else { return }
            let next = activityPage.items.filter { !$0.isUser && !$0.isAssistant }
            if next != activityItems {
                activityItems = next
                rebuildRows()
            }
            for item in next where expanded.contains(item.id) && item.workerProgress == true {
                guard let itemId = item.itemId else { continue }
                let stale = item.running || activityDetails[item.id]?.state == "waiting"
                if stale { Task { await loadWorkerDetail(item: item, itemId: itemId) } }
            }
        } catch {
            if case TotError.http(let status, _) = error, [401, 403, 404].contains(status) {
                historyAccessLost = true
                activityItems = []
                activityDetails = [:]
                WorkerThreadCache.forget(cacheKey)
                restore(.init(items: [], page: nil, before: nil, after: nil))
            }
        }
    }

    private func loadWorkerDetail(item: WorkerTranscript.Item, itemId: String) async {
        guard let api = store.api, !loadingDetails.contains(item.id) else { return }
        loadingDetails.insert(item.id)
        defer { loadingDetails.remove(item.id) }
        do {
            if let detail = try await WorkerThreadCache.readWorkerDetail(worker, itemId: itemId, api: api),
               store.api === api {
                activityDetails[item.id] = detail
            }
        } catch {}
    }

    private func rebuildRows() {
        let merged = usesWorkerProgress
            ? WorkerTranscript.mergeWorkerActivity(messages: items, activity: activityItems)
            : items
        rows = WorkerTranscript.rows(merged, runs: page?.recentRuns ?? [], activeRunId: activeRunId,
            artifacts: page?.artifacts ?? [], projectBot: worker.threadId.hasPrefix("tot-project-bot:"))
        completedReplies = rows.compactMap { row in
            guard case .message(let item) = row, item.isAssistant, !item.running else { return nil }
            return item.id
        }
    }

    private func merge(_ incoming: [WorkerTranscript.Item]) -> Bool {
        guard !incoming.isEmpty else { return false }
        var byID = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, next in next })
        for var item in incoming {
            if let existing = byID[item.id] { item.preserveContent(from: existing) }
            byID[item.id] = item
        }
        let next = byID.values.sorted { ($0.position ?? 0) < ($1.position ?? 0) }
        guard items != next else { return false }
        items = next
        onObservedMessages?(incoming.compactMap { byID[$0.id] })
        return true
    }

    private func expandText(_ item: WorkerTranscript.Item) async {
        guard let api = store.api, let offset = item.nextTextOffset, let itemId = item.itemId, !reading else { return }
        reading = true; defer { reading = false }
        do {
            let id = itemId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
            let next: WorkerTranscript.Page = try await api.get("/api/agent?threadId=\(threadQuery)&itemId=\(id)&textOffset=\(offset)")
            guard let continuation = next.items.first(where: { $0.itemId == itemId }) else {
                throw TotError.message("The host could not load the rest of this message.")
            }
            if let index = items.firstIndex(where: { $0.id == item.id }) {
                items[index].text = (items[index].text ?? "") + (continuation.text ?? "")
                items[index].nextTextOffset = continuation.nextTextOffset
                rebuildRows()
                WorkerThreadCache.store(cacheEntry, key: cacheKey, persist: false)
            }
        } catch { self.error = error.localizedDescription }
    }
}

/// Project and persona chats use the same native transcript and material as Tot chat.
/// Only a registered project bot or persona gets a composer, never a worker.
struct PhoneChannelView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .footnote) private var activitySlot: CGFloat = 50
    @ScaledMetric(relativeTo: .callout) private var editorLineHeight: CGFloat = 25
    let channel: TotStore.PhoneChannel
    let hostID: String
    let openChannels: () -> Void
    let openTeam: (TotStore.PhoneChannel) -> Void
    @AppStorage private var text: String
    @State private var showKnowledge = false
    @State private var showContext = false
    @State private var findRequest = 0
    @State private var sentThreadId: String?
    @State private var sentMessageRevision = 0
    @State private var pendingFiles: [Photo] = []
    @State private var attachmentPipeline = ComposerAttachmentPipeline()
    @State private var importing = false
    @State private var choosingPhoto = false
    @State private var pickedPhotos: [PhotosPickerItem] = []
    @State private var dropTargeted = false
    @State private var uploading = false
    private var hasAttachmentUpload: Bool { uploading || attachmentPipeline.hasInFlight }
    @State private var sending = false
    @AppStorage private var savedAttempt: Data
    @State private var outgoing: [WorkerTranscript.Echo] = []
    @State private var latestTranscriptRow: String?
    @State private var error: String?
    @State private var dictation = ComposerDictation()
    @State private var composerFocused = false
    @State private var sendMotion = MessageSendTransitionCoordinator()
    @State private var dockViewport = ComposerDockViewport()

    private struct Receipt: Decodable, Sendable {
        let delivered: Bool
        let threadId: String?
    }

    private struct Submission: Codable {
        var id = UUID().uuidString.lowercased()
        let text: String
        let draftText: String
        let files: [Photo]
    }

    init(channel: TotStore.PhoneChannel, hostID: String, openChannels: @escaping () -> Void,
         openTeam: @escaping (TotStore.PhoneChannel) -> Void) {
        self.channel = channel
        self.hostID = hostID
        self.openChannels = openChannels
        self.openTeam = openTeam
        _text = AppStorage(wrappedValue: "", "tot.channel.draft." + hostID + "." + channel.conversationKey)
        _savedAttempt = AppStorage(wrappedValue: Data(), "tot.channel.submission." + hostID + "." + channel.conversationKey)
    }

    private var reference: WorkerReference? {
        if let sentThreadId {
            return WorkerReference(threadId: sentThreadId, environmentId: store.personaEnvironment,
                                   title: channel.title, status: "")
        }
        return store.phoneThread(for: channel)
    }

    private var canWrite: Bool { store.connection?.instanceId == hostID && store.connection?.canChat == true }
    private var hasMessage: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pendingFiles.isEmpty }

    private var canManageKnowledge: Bool {
        channel.projectId != nil && store.connection?.fullControl == true
    }

    private var channelTitle: some View {
        HStack(spacing: 6) {
            ChannelAvatar(channel: channel, size: 24)
            Text(channel.title)
                .font(.tot(.subheadline, weight: .semibold))
                .lineLimit(1).truncationMode(.middle)
            if reference != nil || canManageKnowledge {
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
        }
        .foregroundStyle(theme.foreground)
        .frame(minHeight: 44)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(channel.title)
        .accessibilityAddTraits(.isHeader)
    }

    private var channelHeader: some View {
        let hasTeam = channel.projectId != nil
        // Equal outer columns keep the title on the screen midpoint.
        let buttonSize: CGFloat = 44
        let spacing: CGFloat = 8
        return HStack(spacing: spacing) {
            Button(action: openChannels) {
                Label("Channels", systemImage: "sidebar.left").labelStyle(.iconOnly)
                    .frame(width: buttonSize, height: buttonSize).contentShape(.circle)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .circle)
            .accessibilityIdentifier("tot.channels")
            .frame(width: buttonSize, alignment: .leading)

            Group {
                if reference != nil || canManageKnowledge {
                    Menu {
                        if reference != nil {
                            Button("Find in conversation", systemImage: "magnifyingglass") { findRequest += 1 }
                            Button("Context", systemImage: "chart.pie") { showContext = true }
                        }
                        if canManageKnowledge {
                            Button("Project knowledge", systemImage: "book") { showKnowledge = true }
                        }
                        if let reference { ThreadIssueLinks(issues: store.linkedIssues(in: reference)) }
                    } label: { channelTitle }
                    .buttonStyle(.plain)
                    .menuIndicator(.hidden)
                } else {
                    channelTitle
                }
            }
            .accessibilityIdentifier("tot.channel.title")
            .frame(maxWidth: .infinity)

            HStack(spacing: spacing) {
                if hasTeam {
                    Button { openTeam(channel) } label: {
                        Label("Project team", systemImage: "person.2").labelStyle(.iconOnly)
                            .frame(width: buttonSize, height: buttonSize).contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .circle)
                    .accessibilityIdentifier("tot.channel.team")
                }
            }
            .frame(width: buttonSize, alignment: .trailing)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
    }

    var body: some View {
        Group {
            if let reference {
                WorkerThreadView(worker: reference, channel: channel, findRequest: findRequest, composerActive: composerFocused,
                                 sentMessageRevision: sentMessageRevision, outgoing: outgoing,
                                 sendMotion: sendMotion,
                                 onObservedMessages: observeMessages,
                                 onLatestRow: { latestTranscriptRow = $0 },
                                 onEditPrompt: editPrompt)
                    .id(reference.id)
            } else if !outgoing.isEmpty {
                ScrollView {
                    ForEach(outgoing) { echo in
                        ChannelMessageBubble(id: echo.id, text: echo.text, photos: echo.photos, motion: sendMotion)
                    }
                        .padding(.horizontal, 16)
                }.defaultScrollAnchor(.bottom)
            } else {
                ContentUnavailableView("No messages yet", systemImage: "bubble.left",
                                       description: Text("Start a conversation with \(channel.title)."))
            }
        }
        .toolbarVisibility(.hidden, for: .navigationBar)
        .safeAreaBar(edge: .top, spacing: 0) { channelHeader }
        .scrollEdgeEffectStyle(.soft, for: .top)
        .sheet(isPresented: $showContext) {
            if let reference { ContextReportSheet(worker: reference) }
        }
        .sheet(isPresented: $showKnowledge) {
            if let projectID = channel.projectId {
                ProjectKnowledgeView(hostID: hostID, projectID: projectID)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if reference == nil, let projectId = channel.projectId {
                let requests = store.projectRequests(projectId, environment: store.personaEnvironment)
                if !requests.isEmpty {
                    RequestDock(requests: requests, maxHeight: 320, focus: .constant(nil))
                        .frame(maxWidth: 720).frame(maxWidth: .infinity)
                        .padding(.horizontal, 12).padding(.bottom, 8)
                }
            }
        }
        .safeAreaBar(edge: .bottom, spacing: 0) { channelComposerDock }
        .measureComposerViewport(dockViewport)
        .background { theme.background.ignoresSafeArea() }
        .modifier(ComposerDictationLifecycle(dictation: dictation))
        .task(id: store.phoneTeamKey(for: channel)) {
            if let key = store.phoneTeamKey(for: channel) { store.warmPhoneTeam(key) }
        }
        .onDisappear { sendMotion.cancel() }
        .onAppear { if !sending { restoreAttempt() } }
        .onChange(of: scene) { _, phase in
            if phase != .active { sendMotion.cancel() }
        }
        .onChange(of: reduceMotion) { _, reduced in if reduced { sendMotion.cancel() } }
        .onChange(of: canWrite) { _, allowed in if !allowed { dictation.cancel() } }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            Task { await attach(result) }
        }
        .photosPicker(isPresented: $choosingPhoto, selection: $pickedPhotos, maxSelectionCount: 100,
                      selectionBehavior: .ordered, matching: .images)
        .onChange(of: pickedPhotos) { _, photos in
            guard !photos.isEmpty else { return }
            pickedPhotos = []
            Task { await attachPhotos(photos) }
        }
    }

    private var channelComposerDock: some View {
        let expansion = needsExpandedComposerLayout || (composerFocused && GCKeyboard.coalesced != nil)
            ? 1 : dockViewport.keyboardExpansion
        let progress = ComposerInputLayout.morphProgress(at: expansion)
        return VStack(spacing: 0) {
            Color.clear.frame(height: activitySlot)
                .accessibilityHidden(true).allowsHitTesting(false)
                .overlay(alignment: .bottom) {
                    AgentsBar(channel: channel, threadId: reference?.threadId,
                              openActivity: channel.projectId.map { _ in { openTeam(channel) } })
                        .padding(ComposerInputLayout.activityInsets(at: progress))
                        .frame(maxWidth: 736).frame(maxWidth: .infinity)
                        .padding(.horizontal, 12).padding(.bottom, 3)
                }
            composer(progress: progress)
        }
    }

    private var needsExpandedComposerLayout: Bool {
        !text.isEmpty || !pendingFiles.isEmpty || !attachmentPipeline.isEmpty || uploading || dynamicTypeSize.isAccessibilitySize
    }

    private func composer(progress: CGFloat) -> some View {
        let maxLines = dockViewport.editorLines(at: editorLineHeight)
        let compactLines = min(3, maxLines)
        let lineLimit = compactLines + (maxLines - compactLines)
            * (composerFocused ? 1 : ComposerInputLayout.morphProgress(at: dockViewport.keyboardExpansion))
        let voiceActive = dictation.phase != .idle
        return VStack(alignment: .leading, spacing: 6) {
            if let error {
                Text(error).font(.tot(.footnote)).foregroundStyle(theme.destructive)
                    .lineLimit(2).accessibilityAddTraits(.updatesFrequently)
            }
            VStack(alignment: .leading, spacing: 0) {
                if !pendingFiles.isEmpty || !attachmentPipeline.isEmpty || uploading {
                    ComposerAttachmentStrip(
                        photos: pendingFiles,
                        pending: attachmentPipeline.items,
                        uploading: uploading,
                        canRemove: canWrite && !hasAttachmentUpload && !sending,
                        remove: { photo in pendingFiles.removeAll { $0.id == photo.id } },
                        retryPending: { error = nil; attachmentPipeline.retry(id: $0) },
                        removePending: { attachmentPipeline.remove(id: $0) }
                    )
                    .padding(.top, 10)
                }
                ComposerInputLayout(progress: progress, actionsWidth: hasMessage ? 88 : 44) {
                    Color.clear.frame(width: 44, height: 44)
                        .anchorPreference(key: ComposerControlSlots.self, value: .bounds) { .init(attachment: $0) }
                        .allowsHitTesting(false).accessibilityHidden(true)
                    ComposerTextView(text: $text, focused: $composerFocused,
                        editable: canWrite, voiceActive: voiceActive,
                        keyboardLift: dockViewport.keyboardLift, composerCompact: progress == 0,
                        maximumLines: lineLimit, sendMotion: sendMotion, editorLabel: "Message \(channel.title)",
                        pasteAttachments: pasteAttachments, editorIdentifier: "tot.channel.composer")
                        .opacity(voiceActive ? 0 : 1)
                        .allowsHitTesting(!voiceActive)
                        .accessibilityHidden(voiceActive)
                    Color.clear.allowsHitTesting(false).accessibilityHidden(true)
                    Color.clear.frame(width: 44, height: 44)
                        .anchorPreference(key: ComposerControlSlots.self, value: .bounds) { .init(submission: $0) }
                        .allowsHitTesting(false).accessibilityHidden(true)
                    DictationWaveform(phase: dictation.phase, active: voiceActive, reveal: voiceActive ? 1 : 0,
                                      level: { dictation.microphoneLevel() })
                        .allowsHitTesting(false)
                    ZStack {
                        if hasMessage && !voiceActive {
                            Button(action: beginChannelDictation) {
                                Image(systemName: "waveform").frame(width: 44, height: 44).contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .disabled(!canWrite || sending || hasAttachmentUpload)
                            .accessibilityLabel("Continue dictating")
                        }
                    }
                    Text("Message \(channel.title)")
                        .font(.tot(.callout)).foregroundStyle(theme.mutedForeground)
                        .lineLimit(1).opacity(text.isEmpty && !voiceActive ? 1 : 0)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .glassEffect(.regular, in: .rect(cornerRadius: 26))
            .overlay {
                RoundedRectangle(cornerRadius: 26).strokeBorder(Color.primary, lineWidth: 2)
                    .opacity(dropTargeted && canWrite && !uploading && !sending ? 1 : 0)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            .dropDestination(for: DroppedAttachment.self) { items, _ in
                dropAttachments(items)
            } isTargeted: { dropTargeted = $0 }
            .padding(.horizontal, ComposerInputLayout.glassInset(at: progress))
            .overlayPreferenceValue(ComposerControlSlots.self) { slots in
                GeometryReader { proxy in
                    if let slot = slots.attachment {
                        let rect = proxy[slot]
                        AttachmentMenuButton(enabled: canWrite && !uploading && !sending, uploading: uploading,
                            cancel: voiceActive ? { dictation.cancel() } : nil, identifier: "tot.channel.attach") { action in
                            switch action {
                            case .photos: choosingPhoto = true
                            case .file: importing = true
                            }
                        }
                        .frame(width: rect.width, height: rect.height)
                        .position(x: rect.midX, y: rect.midY)
                    }
                    if let slot = slots.submission {
                        let rect = proxy[slot]
                        submissionControl
                            .frame(width: rect.width, height: rect.height)
                            .position(x: rect.midX, y: rect.midY)
                    }
                }
            }
            .animation(reduceMotion ? nil : ComposerMotion.spring, value: needsExpandedComposerLayout)
        }
        .frame(maxWidth: 736).frame(maxWidth: .infinity)
        .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 8)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var submissionControl: some View {
        let phase = dictation.phase
        let symbol = phase != .idle ? "checkmark" : sending || hasMessage ? "arrow.up" : "waveform"
        let busy = sending || hasAttachmentUpload || phase == .transcribing
        let label = phase != .idle ? (phase == .transcribing ? "Transcribing dictation" : "Finish dictation")
            : sending ? "Sending message" : hasAttachmentUpload ? "Uploading attachment" : hasMessage ? "Send" : "Dictate"
        return Button {
            if phase == .recording { dictation.finish() }
            else if hasMessage { Task { await send() } }
            else { beginChannelDictation() }
        } label: {
            ComposerActionGlyph(symbol: symbol, dimmed: phase == .preparing || sending, busy: busy,
                                transition: symbol == "waveform" ? .opacity : .symbolEffect(.replace.downUp.wholeSymbol,
                                                                                          options: .speed(1.25)))
        }
        .buttonStyle(ComposerPrimaryButtonStyle())
        .accessibilityIdentifier("tot.channel.composer-action")
        .accessibilityLabel(label)
        .disabled(!canWrite || busy || phase == .preparing)
    }

    private func beginChannelDictation() {
        let original = text
        dictation.start { words in
            guard canWrite, text == original else { return }
            let gap = original.last.map { $0.isWhitespace ? "" : " " } ?? ""
            text = original + gap + words
        }
    }

    private func enqueueAttachment(_ source: ImagePreparation.StagedInput, using api: BackendClient) {
        guard store.api === api, canWrite, !sending else { return }
        attachmentPipeline.enqueue(
            source: source,
            api: api,
            existingCount: { pendingFiles.count },
            existingImageBytes: { pendingFiles.filter { !$0.isFile }.reduce(0) { $0 + $1.sizeBytes } },
            isCurrentAPI: { store.api === api && canWrite },
            rememberPreview: { data, photo, client in
                await AttachmentImage.rememberUpload(data, photo: photo, api: client)
            },
            onReady: { photos in
                guard store.api === api else { return }
                pendingFiles.append(contentsOf: photos)
            },
            onError: { message in
                guard store.api === api else { return }
                self.error = message
            }
        )
    }

    private func attachPhotos(_ photos: [PhotosPickerItem]) async {
        guard !sending, let api = store.api, canWrite else { return }
        uploading = true
        error = nil
        defer { uploading = false }
        for photo in photos {
            guard store.api === api, canWrite else { return }
            do {
                let data = try await photo.attachmentData()
                enqueueAttachment(ImagePreparation.stagedImage(data, name: "Photo"), using: api)
            } catch { if store.api === api { self.error = error.localizedDescription } }
        }
    }

    private func editPrompt(_ prompt: String, files: [Photo]) {
        Task {
            guard !hasAttachmentUpload, !sending, canWrite, text.isEmpty,
                  pendingFiles.isEmpty, savedAttempt.isEmpty else {
                error = "Save or clear your current draft first."
                return
            }
            uploading = true
            defer { uploading = false }
            do {
                try await store.copySentPrompt(photos: files) { copies in
                    guard canWrite, !sending, text.isEmpty, pendingFiles.isEmpty, savedAttempt.isEmpty else {
                        throw TotError.message("Your draft changed. It was kept intact.")
                    }
                    text = prompt
                    pendingFiles = copies
                    composerFocused = true
                }
            } catch { self.error = error.localizedDescription }
        }
    }

    private func send() async {
        guard let api = store.api, canWrite, hasMessage, !sending, !hasAttachmentUpload else { return }
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let bodyText = message.isEmpty ? "Review these attachments." : message
        guard bodyText.utf16.count <= 20_000 else { error = "Write a message of up to 20,000 characters."; return }
        let files = pendingFiles
        let retained = try? JSONDecoder().decode(Submission.self, from: savedAttempt)
        let submission = retained.flatMap { $0.text == bodyText && $0.files == files ? $0 : nil }
            ?? Submission(text: bodyText, draftText: self.text, files: files)
        guard let recovery = try? JSONEncoder().encode(submission) else { return }
        savedAttempt = recovery
        sending = true
        error = nil
        defer { sending = false }
        if !reduceMotion, !message.isEmpty { _ = sendMotion.begin(id: submission.id) }
        outgoing.removeAll { $0.id == submission.id }
        outgoing.append(WorkerTranscript.Echo(id: submission.id, text: bodyText, photos: files,
                                              afterItem: latestTranscriptRow, afterPending: outgoing.last?.id))
        text = ""
        pendingFiles = []
        attachmentPipeline.reset()
        UIImpactFeedbackGenerator(style: .soft).impactOccurred()
        var body: [String: Any] = ["id": channel.id, "text": bodyText, "messageId": submission.id, "clientBrowser": "none"]
        if let selected = channel.projectThreadID { body["threadId"] = selected }
        else if channel.projectId == nil, let sentThreadId { body["threadId"] = sentThreadId }
        if !files.isEmpty { body["photos"] = files.map(\.id) }
        let path = channel.projectId == nil ? "/api/persona-chat" : "/api/project-chat"
        do {
            let receipt: Receipt = try await api.postResult(path + (files.isEmpty ? "/message" : "/photo-message"), body)
            guard store.api === api else { return }
            guard receipt.delivered else { throw TotError.message("Tot didn’t confirm delivery. Your draft is still here.") }
            sentThreadId = receipt.threadId ?? sentThreadId
            sentMessageRevision += 1
            savedAttempt = Data()
            Task { try? await store.refresh() }
        } catch {
            guard store.api === api else { return }
            // The connection can lose the response after the host accepted the message.
            // A matching durable message already reconciled this exact send.
            guard savedAttempt == recovery else { return }
            sendMotion.cancel()
            outgoing.removeAll { $0.id == submission.id }
            restoreAttempt()
            self.error = error is URLError ? "Delivery unconfirmed. Your draft is ready to retry." : error.localizedDescription
        }
    }

    private func observeMessages(_ items: [WorkerTranscript.Item]) {
        guard let api = store.api, let thread = reference else { return }
        let conversation = thread.environmentId.map { ConversationTarget(environmentId: $0, threadId: thread.threadId) }
        let received = Dictionary(items.compactMap { item in item.clientRequestId.map { ($0, item) } },
                                  uniquingKeysWith: { _, next in next })
        outgoing.removeAll { echo in
            guard let item = received[echo.id], echo.isAcknowledged(by: item) else { return false }
            AttachmentImage.carryPreviews(from: echo.photos, to: item.previews(in: thread), api: api, conversation: conversation)
            return true
        }
        guard let saved = try? JSONDecoder().decode(Submission.self, from: savedAttempt),
              let item = received[saved.id],
              WorkerTranscript.Echo(id: saved.id, text: saved.text, photos: saved.files).isAcknowledged(by: item) else { return }
        if text == saved.draftText && pendingFiles == saved.files {
            text = ""
            pendingFiles = []
        }
        savedAttempt = Data()
        error = nil
    }

    private func restoreAttempt() {
        guard text.isEmpty, pendingFiles.isEmpty,
              let submission = try? JSONDecoder().decode(Submission.self, from: savedAttempt) else { return }
        text = submission.draftText
        pendingFiles = submission.files
    }

    private func dropAttachments(_ items: [DroppedAttachment]) -> Bool {
        guard !items.isEmpty, canWrite, !sending, let api = store.api else {
            items.forEach { $0.discardCopy() }
            return false
        }
        uploading = true
        error = nil
        Task {
            defer {
                items.forEach { $0.discardCopy() }
                uploading = false
            }
            for item in items {
                guard store.api === api, canWrite else { return }
                do {
                    let staged = try await Task.detached(priority: .userInitiated) {
                        try item.stagedForUpload(imageName: "Dropped image")
                    }.value
                    enqueueAttachment(staged, using: api)
                } catch { if store.api === api { self.error = error.localizedDescription } }
            }
        }
        return true
    }

    private func pasteAttachments(_ providers: [NSItemProvider]) {
        guard canWrite, !sending, let api = store.api else { return }
        uploading = true
        error = nil
        Task {
            defer { uploading = false }
            for provider in providers {
                guard store.api === api, canWrite else { return }
                do {
                    let item = try await DroppedAttachment.load(from: provider)
                    defer { item.discardCopy() }
                    let staged = try await Task.detached(priority: .userInitiated) {
                        try item.stagedForUpload(imageName: "Pasted image")
                    }.value
                    enqueueAttachment(staged, using: api)
                } catch { self.error = error.localizedDescription }
            }
        }
    }

    private func attach(_ result: Result<[URL], any Error>) async {
        guard !sending, let api = store.api, canWrite else { return }
        uploading = true
        error = nil
        defer { uploading = false }
        do {
            for url in try result.get() {
                guard store.api === api, canWrite else { return }
                let staged = try await Task.detached(priority: .userInitiated) {
                    try ImagePreparation.stagedFile(at: url)
                }.value
                enqueueAttachment(staged, using: api)
            }
        } catch {
            guard store.api === api else { return }
            self.error = error.localizedDescription
        }
    }
}

private struct ChannelMessageBubble: View {
    @Environment(\.conversationTheme) private var theme
    let id: String
    let text: String
    let photos: [Photo]
    let motion: MessageSendTransitionCoordinator?
    var questionAnswers: [QuestionAnswer]? = nil

    var body: some View {
        let flight = motion.flatMap { $0.isFlying(id: id) ? $0 : nil }
        VStack(alignment: .trailing, spacing: 6) {
            MessageAttachments(photos: photos, trailingImages: true)
            if !text.isEmpty {
                Group {
                    if let questionAnswers, !questionAnswers.isEmpty {
                        QuestionAnswerContent(answers: questionAnswers)
                    } else {
                        SelectableTranscriptText(text: AttributedString(text), color: theme.foreground, fitWidth: true,
                                                 sendDestination: flight.map { ($0, id) })
                    }
                }
                    .padding(.horizontal, 16).padding(.vertical, 12)
                    .background {
                        if let flight { SentBubbleSurface(fill: theme.transcriptBubble, motion: flight, messageID: id) }
                        else { RoundedRectangle(cornerRadius: 12).fill(theme.transcriptBubble) }
                    }
                    .accessibilityIdentifier("tot.channel.bubble.\(id)")
            }
        }
        .padding(.leading, 48)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.channel.message.\(id)")
    }
}

private struct ChannelAvatar: View {
    @Environment(TotStore.self) private var store
    let channel: TotStore.PhoneChannel
    let size: CGFloat

    var body: some View {
        Group {
            if let projectId = channel.projectId {
                ProjectIconView(projectId: projectId, size: size, name: channel.title)
            } else {
                let profile = store.personaProfiles[channel.id]
                PersonaTile(id: channel.id, icon: profile?.icon, color: profile?.color ?? .slate,
                            updatedAt: profile?.updatedAt ?? "", size: size)
            }
        }
        .accessibilityHidden(true)
    }
}
