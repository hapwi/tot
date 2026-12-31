import SwiftUI

struct ConversationView: View {
    @Environment(\.scenePhase) private var scene
    private var viewedThread: String? {
        guard scene == .active, store.phase == "Connected", !store.restoredSnapshot else { return nil }
        return store.state?.coordinator?.session?.threadId
    }

    @Environment(\.layoutDirection) private var layoutDirection
    @State private var lastVisibleRow: String?
    @State private var restoredReadingKey: String?
    @State private var preparingReadingPosition = true
    @State private var readerTookControl = false
    @State private var returnedSince: Date?
    @State private var returnedAt = Date()
    @State private var sendMotion = MessageSendTransitionCoordinator()
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .callout) private var editorLineHeight: CGFloat = 25
    @ScaledMetric(relativeTo: .caption2) private var rowSpacing = TranscriptEnd.rowSpacing
    /// One 44pt card and the gap to the composer.
    @ScaledMetric(relativeTo: .footnote) private var cardSlot: CGFloat = 50
    private static let cardGap: CGFloat = 6
    @State private var userScrolling = false
    @State private var dragStartOffset: CGFloat?
    @State private var dragSequence = 0
    @State private var tail = TranscriptTail()
    @State private var newReplies = UnreadReplyBoundary()
    /// Jump-to-latest is carrying the reader to the end; cleared on arrival or by the reader's own drag.
    @State private var returning = false
    @State private var scroller = TranscriptScroller()
    @State private var firstDisplayedID: String?
    @State private var pageAnchor: String?
    @State private var historyVisible = false
    @State private var dockViewport = ComposerDockViewport()
    @Binding var questionTarget: String?
    private let composerCovered: Bool
    private let openActivity: () -> Void
    init(questionTarget: Binding<String?> = .constant(nil),
         composerCovered: Bool = false, openActivity: @escaping () -> Void) {
        _questionTarget = questionTarget
        self.composerCovered = composerCovered
        self.openActivity = openActivity
    }
    @State private var openWorker: WorkerReference?
    @State private var workerQuestion: String?
    @State private var dockFocus: String?
    @State private var position = ScrollPosition(edge: .bottom)

    var body: some View {
        transcript
            .safeAreaBar(edge: .bottom, spacing: 0) { composerDock }
            .safeAreaInset(edge: .top, spacing: 0) {
                if let returnedSince, readingKey == restoredReadingKey {
                    ReturnSummary(since: returnedSince, until: returnedAt) { self.returnedSince = nil }
                }
            }
            .overlayPreferenceValue(TranscriptBoundsKey.self) { bounds in
                if let anchor = bounds.composer {
                    GeometryReader { surface in
                        let composer = surface[anchor]
                        Color.clear.allowsHitTesting(false)
                            .overlay(alignment: .topLeading) {
                                // These controls extend into the transcript, beyond the composer's hit region.
                                dockCards(height: dockViewport.visibleHeight, activityInsets: bounds.activityInsets ?? .init())
                                    .frame(width: composer.width)
                                    .alignmentGuide(.top) { $0[.bottom] }
                                    .offset(x: composer.minX, y: composer.minY - Self.cardGap)
                            }
                    }
                }
            }
            .overlayPreferenceValue(TranscriptBoundsKey.self) { bounds in
                if let dock = bounds.dock {
                    GeometryReader { surface in
                        let cards = bounds.cards.map { surface[$0] }
                        let cardTop = cards.flatMap { $0.height > 1 ? $0.minY : nil }
                        let composerTop = bounds.composer.map { surface[$0].minY } ?? surface[dock].minY
                        let readableBottom = min(cardTop ?? .infinity, composerTop)
                        let dockTop = min(cardTop ?? .infinity, surface[dock].minY)
                        let latestBottom = bounds.latest.map { surface[$0].maxY }
                        let latestIsReadable = latestBottom.map { $0 <= readableBottom + 2 }
                        TranscriptJumpButton(tail: tail, latestIsReadable: latestIsReadable) {
                            returnToLatest()
                        }
                        .onChange(of: latestIsReadable, initial: true) { _, readable in
                            tail.latestIsReadable = readable == true
                        }
                        .position(x: layoutDirection == .rightToLeft ? 38 : surface.size.width - 38, y: dockTop - 25)
                    }
                }
            }
            .measureComposerViewport(dockViewport)
            .background { theme.background.ignoresSafeArea() }
            .onDisappear { saveReadingPosition(); sendMotion.cancel() }
            .onChange(of: scene) { _, phase in
                guard let key = readingKey else { return }
                if phase == .background {
                    saveReadingPosition()
                    UserDefaults.standard.set(Date.now, forKey: key + ".left")
                } else if phase == .active {
                    returnedAt = .now
                    returnedSince = UserDefaults.standard.object(forKey: key + ".left") as? Date
                }
            }
            .onChange(of: store.connection?.instanceId) { _, _ in sendMotion.cancel() }
            .onChange(of: reduceMotion) { _, reduced in if reduced { sendMotion.cancel() } }
            .sheet(item: $openWorker) { worker in
                NavigationStack { WorkerThreadView(worker: worker, requestKey: workerQuestion).toolbar { Button("Done") { openWorker = nil } } }.sheetSizing()
            }
    }

    private var transcript: some View {
        ScrollViewReader { proxy in
            let allRows = store.conversationRows
            let start = firstDisplayedID.flatMap { id in allRows.firstIndex { $0.id == id } }
                ?? max(0, allRows.count - TranscriptEnd.historyBatch)
            let rows = allRows[start...]
            // A date heading can move to the new page. Anchor the first actual message.
            let firstRow = rows.prefix(2).first { row in
                if case .day = row { return false }
                return true
            }?.id
            let historyReady = rows.isEmpty || (tail.landed && !preparingReadingPosition)
            PhoneTranscriptViewport(position: $position, scroller: scroller,
                                    followsLatest: tail.following && !userScrolling) {
                VStack(spacing: 0) {
                    history(firstRow: firstRow, start: start)
                    // An empty saved copy is not an empty conversation; keep loading visible until
                    // the host confirms its history.
                    if store.state == nil || (rows.isEmpty && store.restoredSnapshot) {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(store.state == nil ? "Connecting to \(store.nickname)…" : "Loading conversation…")
                        }
                        .font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                        .frame(maxWidth: .infinity).padding(.vertical, 48)
                        .accessibilityIdentifier("tot.transcript.loading")
                    } else if rows.isEmpty && store.draft.pending == nil && store.coordinatorRequests.isEmpty && store.workerRequests.isEmpty {
                        VStack(spacing: 12) {
                            CompanionView().frame(width: 72, height: 72)
                            Text("What are we working on?").font(.tot(.title3, weight: .medium))
                            if store.composerText.isEmpty, store.state?.discovery?.projects?.isEmpty == false {
                                Button("Review recent project changes") {
                                    store.composerText = "Summarize what changed in my projects this week, with evidence."
                                }.buttonStyle(.bordered)
                            }
                        }
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 48)
                    }
                    // Measure the current page at its real height. Estimated heights in a long
                    // lazy transcript can leave the viewport below its last rendered message.
                    ForEach(rows) { row in
                        transcriptRow(row, isLatest: row.id == rows.last?.id).transition(.identity)
                    }
                    Color.clear.frame(height: TranscriptEnd.trailingSpace + (rows.isEmpty ? 0 : rowSpacing)).accessibilityHidden(true)
                }
            }
            // History that arrives after an empty first frame gets a fresh scroll view, so its initial
            // offset is placed at the end of real rows instead of carried over from no content.
            .id(rows.isEmpty && (store.state == nil || store.restoredSnapshot))
            .opacity(historyReady ? 1 : 0)
            .allowsHitTesting(historyReady)
            .accessibilityHidden(!historyReady)
            .animation(nil, value: historyReady)
            .overlay {
                if !historyReady { ProgressView().accessibilityLabel("Loading conversation") }
            }
            .accessibilityIdentifier("tot.transcript")
            #if DEBUG
            // Fixture-only probe: separates a missing store row from one the lazy stack never rendered.
            .accessibilityValue(ProcessInfo.processInfo.environment["TOT_UI_VIEWPORT_FIXTURE"] == "1"
                ? "rows=\(rows.count) last=\(rows.last?.id ?? "-") following=\(tail.following) atEnd=\(tail.atEnd) scrolling=\(userScrolling)" : "")
            #endif
            .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.01) { visible in
                guard !tail.following || userScrolling else { return }
                let visibleIDs = Set(visible)
                lastVisibleRow = rows.first { visibleIDs.contains($0.id) }?.id
            }
            .onScrollGeometryChange(for: TranscriptEnd.Changes.self) { geometry in
                TranscriptEnd(geometry).changes(dragStart: dragStartOffset)
            } action: { previous, next in
                let atEnd = next.atEnd || scroller.atEnd == true
                if tail.atEnd != atEnd { tail.atEnd = atEnd }
                if !rows.isEmpty, !tail.landed, tail.following, next.viewportHeight > 0 {
                    if !next.settledAtEnd { moveToLatest(animated: false) }
                    // SwiftUI and UIKit can report different safe-area insets. A UIKit scroll
                    // may already be at its clamped end without another SwiftUI geometry change.
                    if next.settledAtEnd || scroller.settledAtEnd {
                        tail.landed = true
                        tail.atEnd = true
                    }
                }
                if atEnd {
                    if !userScrolling, !tail.following { tail.following = true }
                    if returning { returning = false }
                    if firstDisplayedID != nil, tail.following, !userScrolling, (next.settledAtEnd || scroller.settledAtEnd) {
                        firstDisplayedID = nil
                    }
                } else if userScrolling, next.draggedIntoHistory, tail.following {
                    // Increasing the offset moves toward the latest message. Only a drag
                    // in the other direction should leave live follow and offer a jump back.
                    tail.following = false
                } else if returning, abs(previous.bottom - next.bottom) > 0.5 {
                    // The outgoing row or keyboard can change the extent after the return starts.
                    moveToLatest(animated: !reduceMotion)
                } else if tail.landed && tail.following && !userScrolling,
                          abs(next.viewportHeight - previous.viewportHeight) > 0.5 {
                    // A user-positioned scroll view can keep its old offset when the keyboard
                    // resizes the viewport. Correct it in this layout, without a second animation.
                    moveToLatest(animated: false)
                }
            }
            .onScrollPhaseChange { _, phase, context in
                let wasScrolling = userScrolling
                if phase == .tracking || (phase == .interacting && dragStartOffset == nil) {
                    dragSequence &+= 1
                    dragStartOffset = TranscriptEnd(context.geometry).offset
                    // Keep the same rows under the reader if the live tail advances mid-drag.
                    if firstDisplayedID == nil { firstDisplayedID = rows.first?.id }
                }
                // A drag always belongs to the reader, including one that interrupts a jump to latest.
                if phase == .interacting {
                    sendMotion.cancel()
                    readerTookControl = true
                    returning = false
                    tail.landed = true
                }
                // Tracking starts before the keyboard and composer begin to change the inset.
                userScrolling = !returning && (phase == .tracking || phase == .interacting || phase == .decelerating)
                if phase == .idle {
                    let movedEarlier = dragStartOffset.map { TranscriptEnd(context.geometry).offset < $0 - 2 } ?? false
                    dragStartOffset = nil
                    if returning && !tail.atEnd {
                        moveToLatest(animated: false)
                    } else if wasScrolling {
                        let settled = TranscriptEnd(context.geometry)
                        let atEnd = settled.atEnd || scroller.atEnd == true
                        tail.atEnd = atEnd
                        if atEnd || tail.latestIsReadable {
                            newReplies.markRead()
                            tail.following = true
                            // Restore the semantic bottom edge after a manual scroll. Do this
                            // only at the physical end so a small drag never snaps back.
                            if settled.bottom - settled.offset <= 1 || scroller.settledAtEnd {
                                if position.edge != .bottom { position.scrollTo(edge: .bottom) }
                                firstDisplayedID = nil
                            }
                        }
                        if !tail.following, historyVisible, movedEarlier, store.phase == "Connected",
                           !store.restoredSnapshot, !preparingReadingPosition {
                            requestEarlier(above: firstRow, start: start)
                        }
                    }
                }
            }
            .task(id: viewedThread) {
                if let viewedThread { await store.api?.viewMainThread(viewedThread) }
            }
            .task(id: rows.isEmpty ? nil : (readingKey ?? "") + (store.phase == "Connected" && !store.restoredSnapshot ? ".live" : ".cached")) {
                guard !rows.isEmpty else { return }
                guard let key = readingKey, restoredReadingKey != key else {
                    preparingReadingPosition = false
                    return
                }
                defer { if !Task.isCancelled { preparingReadingPosition = false } }
                if let saved = UserDefaults.standard.string(forKey: key), !readerTookControl {
                    while !store.conversationRows.contains(where: { $0.id == saved }) && store.hasOlder {
                        guard store.phase == "Connected", !store.restoredSnapshot else { return }
                        guard !readerTookControl, !Task.isCancelled, readingKey == key else { return }
                        let count = store.conversationRows.count
                        await store.loadOlder()
                        if store.conversationRows.count <= count { break }
                    }
                    guard !Task.isCancelled, readingKey == key else { return }
                    if !readerTookControl, let index = store.conversationRows.firstIndex(where: { $0.id == saved }) {
                        tail.following = false
                        lastVisibleRow = saved
                        firstDisplayedID = store.conversationRows[max(0, index - TranscriptEnd.historyBatch)].id
                        await Task.yield()
                        if !Task.isCancelled && !readerTookControl {
                            proxy.scrollTo(saved, anchor: .top)
                            tail.landed = true
                            await Task.yield()
                            if !Task.isCancelled && !readerTookControl && (scroller.atEnd == true || tail.atEnd) {
                                tail.atEnd = true
                                tail.following = true
                            }
                        }
                    } else if store.restoredSnapshot && !readerTookControl { return }
                }
                restoredReadingKey = key
                returnedAt = .now
                returnedSince = UserDefaults.standard.object(forKey: key + ".left") as? Date
            }
            // A notification opens its request in the composer dock; the reader's place is unchanged.
            .onChange(of: questionTarget, initial: true) { _, key in
                if let key { dockFocus = key; questionTarget = nil }
            }
            .onChange(of: store.jumpTarget, initial: true) { _, target in
                // Web `REPLY_JUMP_EVENT`: show the replied response; reading it pauses live follow.
                guard let target else { return }
                store.jumpTarget = nil
                readerTookControl = true
                guard let index = allRows.firstIndex(where: { $0.id == target || $0.contains(message: target) }) else { return }
                let row = allRows[index]
                // A drawer result can open Tot chat before its initial bottom landing.
                preparingReadingPosition = false
                tail.landed = true
                tail.following = false
                if index < start {
                    pageAnchor = row.id
                    firstDisplayedID = row.id
                } else {
                    withAnimation(reduceMotion ? nil : .snappy) { proxy.scrollTo(row.id, anchor: .top) }
                }
            }
            .onChange(of: firstDisplayedID) { _, _ in
                guard let pageAnchor else { return }
                self.pageAnchor = nil
                if !tail.following { proxy.scrollTo(pageAnchor, anchor: .top) }
            }
            .onChange(of: store.lastOutgoingMessageId) { _, pending in
                // At the end, the native size anchor follows the new row. A send from history
                // can change the extent after the first scroll target, so use Jump to Latest.
                guard pending != nil,
                      !tail.following || !(scroller.atEnd ?? tail.atEnd) || userScrolling || returning else { return }
                returnToLatest()
            }
            .onChange(of: store.state == nil || store.restoredSnapshot ? nil : store.confirmedReplyIDs,
                      initial: true) { _, ids in
                if let ids { newReplies.observe(ids) }
            }
        }
    }

    private var readingKey: String? {
        guard let record = store.connection, let state = store.state, state.instanceId == record.instanceId else { return nil }
        return "Tot.reader.\(record.instanceId).\(record.deviceId).\(state.coordinator?.session?.threadId ?? "conversation")"
    }

    private func saveReadingPosition() {
        guard let key = readingKey, key == restoredReadingKey else { return }
        if tail.following { UserDefaults.standard.removeObject(forKey: key) }
        else if let lastVisibleRow { UserDefaults.standard.set(lastVisibleRow, forKey: key) }
    }

    private func returnToLatest() {
        newReplies.markRead()
        readerTookControl = true
        userScrolling = false
        dragStartOffset = nil
        tail.following = true
        pageAnchor = nil
        scroller.view?.stopScrollingAndZooming()
        if scroller.atEnd == true || tail.atEnd {
            returning = false
            tail.atEnd = true
            return
        }
        returning = true
        moveToLatest(animated: !reduceMotion)
    }

    private func moveToLatest(animated: Bool) {
        if scroller.view != nil {
            scroller.moveToBottom(animated: animated)
        } else {
            withAnimation(animated ? .easeOut(duration: 0.22) : nil) { position.scrollTo(edge: .bottom) }
        }
    }

    private var composerDock: some View {
        let lift = dockViewport.keyboardLift
        return VStack(spacing: 0) {
            Color.clear.frame(height: cardSlot)
                .allowsHitTesting(false).accessibilityHidden(true)
            ComposerView(sendMotion: sendMotion, maxEditorLines: dockViewport.editorLines(at: editorLineHeight),
                         keyboardExpansion: dockViewport.keyboardExpansion, keyboardLift: lift,
                         onFocus: { newReplies.setActive($0) })
                .transformEnvironment(\.chatCovered) { $0 = $0 || composerCovered || openWorker != nil }
                .transformAnchorPreference(key: TranscriptBoundsKey.self, value: .bounds) { $0.composer = $1 }
        }
        .frame(maxWidth: 736).frame(maxWidth: .infinity)
        .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 8)
        .fixedSize(horizontal: false, vertical: true)
        .transformAnchorPreference(key: TranscriptBoundsKey.self, value: .bounds) { $0.dock = $1 }
    }

    /// Error, activity, request and connection cards above the composer. Their bottom sits a card gap above the
    /// composer and they grow upward over the reserved slot and, when taller, over the transcript.
    /// Empty space around them passes touches to the transcript behind.
    private func dockCards(height: CGFloat, activityInsets: EdgeInsets) -> some View {
        let docked = store.dockedRequests(for: nil)
        return VStack(spacing: 8) {
            ErrorBanner()
            VStack(spacing: Self.cardGap) {
                // Bounded by the room above the keyboard; the transcript keeps a readable strip.
                DockSlot(present: !docked.isEmpty) {
                    RequestDock(requests: docked, maxHeight: min(520, max(200, height * 0.6)),
                                openThread: { worker, key in workerQuestion = key; openWorker = worker },
                                focus: $dockFocus)
                }
                BrowserSignInPrompts()
                DockSlot(present: store.hostUpdateTitle != nil || store.reconnectingConversation,
                         insertion: reduceMotion ? .identity : .activityPillEntrance(),
                         removal: reduceMotion ? .identity : .activityPillExit()) { connectionNotice }
            }
            AgentsBar(openActivity: openActivity)
                .padding(activityInsets)
        }
        .fixedSize(horizontal: false, vertical: true)
        // Card changes animate locally; nothing outside the cards moves with them.
        .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: DockLayout(store: store, requests: docked))
        .transformAnchorPreference(key: TranscriptBoundsKey.self, value: .bounds) { $0.cards = $1 }
    }

    private func transcriptRow(_ row: ConversationRow, isLatest: Bool) -> some View {
        TranscriptRowContent(row: row, speaker: store.precedingSpeakers[row.id], sendMotion: sendMotion, dockFocus: $dockFocus)
            .equatable()
            .frame(maxWidth: 736).frame(maxWidth: .infinity)
            .padding(.horizontal, 16)
            .transformAnchorPreference(key: TranscriptBoundsKey.self, value: .bounds) {
                if isLatest { $0.latest = $1 }
            }
            .modifier(TranscriptUnreadMarker(visible: newReplies.first.map { row.contains(message: $0) } == true,
                                             spacing: rowSpacing, horizontalInset: 16))
            .background {
                GeometryReader { geometry in
                    Color.clear.onChange(of: geometry.size.height) { old, new in
                        guard !row.isStreaming, !tail.following, !tail.atEnd, !returning, !userScrolling,
                              !scroller.readerControlsScroll else { return }
                        // Only a resize needs a viewport coordinate. Scrolling alone leaves the
                        // geometry of every message on the page out of the scroll update.
                        scroller.keepReaderPlace(rowTop: geometry.frame(in: .scrollView(axis: .vertical)).minY,
                                                 grownBy: new - old)
                    }
                }
                .allowsHitTesting(false)
            }
            .id(row.id)
    }

    /// The top of the list: "Load earlier" while the host has older messages. The first row stays
    /// where the reader saw it once the older page is inserted above it.
    @ViewBuilder
    private func history(firstRow: String?, start: Int) -> some View {
        if start > 0 || store.hasOlder {
            Button {
                tail.following = false
                requestEarlier(above: firstRow, start: start)
            } label: {
                HStack(spacing: 6) {
                    if store.loadingHistory { ProgressView().controlSize(.mini) }
                    Text(store.loadingHistory ? "Loading earlier messages…" : "Load earlier messages")
                }
                .font(.tot(.footnote)).frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.plain).foregroundStyle(theme.mutedForeground)
            .disabled(store.loadingHistory || store.busy).padding(.bottom, 8)
            .onScrollVisibilityChange { historyVisible = $0 }
            .onDisappear { historyVisible = false }
        }
    }

    private func requestEarlier(above firstRow: String?, start: Int) {
        if start > 0 { revealEarlier(above: firstRow); return }
        guard store.hasOlder, !store.loadingHistory, !store.busy else { return }
        let key = readingKey
        let drag = dragSequence
        let previous = firstDisplayedID
        let previousIndex = store.conversationRows.firstIndex { $0.id == firstRow }
        firstDisplayedID = firstRow
        Task {
            await store.loadOlder()
            // A jump to latest, a new drag or a host switch supersedes this anchor.
            guard readingKey == key, drag == dragSequence, !tail.following, !userScrolling,
                  firstDisplayedID == firstRow else { return }
            guard let previousIndex, let index = store.conversationRows.firstIndex(where: { $0.id == firstRow }),
                  index > previousIndex else {
                firstDisplayedID = previous
                return
            }
            revealEarlier(above: firstRow)
        }
    }

    private func revealEarlier(above firstRow: String?) {
        let rows = store.conversationRows
        guard let firstRow, let index = rows.firstIndex(where: { $0.id == firstRow }), index > 0 else { return }
        pageAnchor = firstRow
        firstDisplayedID = rows[max(0, index - TranscriptEnd.historyBatch)].id
    }

    /// Truthful stream state while the transcript stays visible (web "Reconnecting…" notice).
    private var connectionNotice: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(store.hostUpdateTitle ?? store.conversationConnectionTitle ?? "Reconnecting to Tot")
                if store.hostUpdateTitle == nil, let synced = store.lastSynced {
                    Text("Last synced \(synced.formatted(date: .abbreviated, time: .shortened))").foregroundStyle(.secondary)
                }
            }
        }
        .font(.tot(.caption))
        .padding(.horizontal, 12).padding(.vertical, 8)
        .glassEffect(.regular, in: .capsule)
        .allowsHitTesting(false)
    }

}

/// Show host-recorded worker results from the time the phone was away.
private struct ReturnSummary: View {
    @Environment(TotStore.self) private var store
    let since: Date
    let until: Date
    let dismiss: () -> Void
    @State private var expanded = false

    var body: some View {
        let results = store.conversationRows.compactMap { row -> ChatMessage? in
            guard case .workerResult(let message) = row,
                  let date = NativeTimestampParser.parse(message.created_at),
                  date > since, date <= until else { return nil }
            return message
        }
        if !results.isEmpty {
            HStack(alignment: .top) {
                DisclosureGroup("While you were away · \(results.count)", isExpanded: $expanded) {
                    ScrollView {
                        VStack(alignment: .leading) {
                            ForEach(results) { message in
                                if let result = WorkerResult(message) {
                                    Button("\(result.title) · \(result.status)") { store.jumpTarget = message.id; dismiss() }
                                }
                            }
                            ForEach(store.projectActivity.flatMap(\.agents).filter(\.isExecuting)) { agent in
                                Text("\(agent.title) · Running")
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(maxHeight: 125)
                }
                Button("Dismiss", systemImage: "xmark", action: dismiss).labelStyle(.iconOnly)
            }
            .font(.tot(.footnote)).padding(.horizontal).padding(.vertical, 6)
            .background(.regularMaterial)
        }
    }
}

/// A streaming update should only rebuild the content of rows whose inputs actually changed.
private struct TranscriptRowContent: View, Equatable {
    @Environment(TotStore.self) private var store
    let row: ConversationRow
    let speaker: Speaker?
    let sendMotion: MessageSendTransitionCoordinator
    @Binding var dockFocus: String?

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.row == rhs.row && lhs.speaker == rhs.speaker
    }

    var body: some View {
        switch row {
        case .day(let date): DayMarker(date: date)
        case .user(let message):
            VStack(spacing: 8) {
                UserMessageView(message: message, sendMotion: sendMotion, animatesEntrance: store.animatesSendEntrance(message.id))
                ProjectExchanges(message: message)
            }
        case .agent(let message): AgentHandoffView(message: message)
        case .workerResult(let message): ResponseView(workId: nil, messages: [message], continues: speaker)
        case .response(let workId, let messages):
            ResponseView(workId: workId, messages: messages, continues: speaker, openQuestion: { dockFocus = $0 })
        case .routine(let run, let messages): RoutineRunView(run: run, messages: messages)
        case .workLog(let workId): WorkLogRowView(workId: workId)
        case .visual(_, let card): ConversationVisualView(card: card)
        }
    }
}

/// The same native viewport hosts Tot, project, Persona and worker histories.
/// Each route supplies its rows. Chrome and a composer, when present, sit outside it.
struct PhoneTranscriptViewport<Content: View>: View {
    @Binding var position: ScrollPosition
    let scroller: TranscriptScroller
    let followsLatest: Bool
    var horizontalInset: CGFloat = 0
    var maxContentWidth: CGFloat? = nil
    var topInset: CGFloat = 0
    var showsTopScrollEdge = false
    @ViewBuilder let content: () -> Content

    var body: some View {
        ScrollView {
            content()
                .scrollTargetLayout()
                .frame(maxWidth: maxContentWidth)
                .frame(maxWidth: .infinity)
                .padding(.top, topInset)
                .background { TranscriptScrollerLocator(scroller: scroller) }
        }
        .contentMargins(.horizontal, horizontalInset, for: .scrollContent)
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.always)
        .scrollDismissesKeyboard(.interactively)
        .scrollEdgeEffectHidden(true, for: .bottom)
        .scrollEdgeEffectHidden(!showsTopScrollEdge, for: .top)
        .scrollPosition($position, anchor: .bottom)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        // Follow resizes only while reading the newest reply, not while browsing history.
        .defaultScrollAnchor(followsLatest ? .bottom : nil, for: .sizeChanges)
    }
}

struct TranscriptEnd {
    static let historyBatch = 20
    static let rowSpacing: CGFloat = 16
    static let trailingSpace: CGFloat = 4
    let bottom: CGFloat
    let offset: CGFloat
    let viewportHeight: CGFloat
    let atEnd: Bool

    struct Changes: Equatable {
        let bottom: CGFloat
        let viewportHeight: CGFloat
        let atEnd: Bool
        let settledAtEnd: Bool
        let draggedIntoHistory: Bool
    }

    func changes(dragStart: CGFloat?) -> Changes {
        Changes(bottom: bottom, viewportHeight: viewportHeight, atEnd: atEnd, settledAtEnd: offset >= bottom - 0.5,
                draggedIntoHistory: dragStart.map { offset < $0 - 2 } ?? false)
    }

    init(_ geometry: ScrollGeometry) {
        bottom = Self.bottom(height: geometry.contentSize.height, viewport: geometry.containerSize.height,
                             topInset: geometry.contentInsets.top, bottomInset: geometry.contentInsets.bottom)
        viewportHeight = geometry.containerSize.height - geometry.contentInsets.bottom
        // Overscroll past the end is bounce, not movement into older messages.
        offset = min(geometry.contentOffset.y, bottom)
        atEnd = Self.isAtEnd(offset: offset, bottom: bottom)
    }

    static func isAtEnd(offset: CGFloat, bottom: CGFloat) -> Bool {
        // Once the last row is readable, only its padding and the tail spacer remain.
        offset >= bottom - rowSpacing - trailingSpace - 2
    }

    static func bottom(height: CGFloat, viewport: CGFloat, topInset: CGFloat, bottomInset: CGFloat) -> CGFloat {
        max(-topInset, height + bottomInset - viewport)
    }
}

// Observe the end independently while a drag is still moving the transcript.
@MainActor @Observable private final class TranscriptTail {
    var atEnd = true
    var following = true
    var landed = false
    var latestIsReadable = false
}

/// These measurements shape the dock. SwiftUI's safe area positions it above the keyboard.
@MainActor @Observable final class ComposerDockViewport {
    private var visible = CGSize(width: 0, height: 640)
    private var resting: CGSize?
    @ObservationIgnored private var unobstructed: CGSize?

    var visibleHeight: CGFloat { visible.height }
    var keyboardExpansion: CGFloat {
        let travel = min(300, max(120, (resting?.height ?? visible.height) * 0.38))
        return min(1, keyboardLift / travel)
    }
    func editorLines(at lineHeight: CGFloat) -> CGFloat {
        max(1, min(8, min(208, visibleHeight * 0.32) / lineHeight))
    }
    var keyboardLift: CGFloat {
        guard let resting, abs(resting.width - visible.width) <= 1 else { return 0 }
        return max(0, resting.height - visible.height)
    }

    func recordVisible(_ size: CGSize) {
        visible = size
        updateRestingSize()
    }

    func recordUnobstructed(_ size: CGSize) {
        unobstructed = size
        updateRestingSize()
    }

    private func updateRestingSize() {
        guard let unobstructed, abs(unobstructed.width - visible.width) <= 1 else { return }
        if let resting, abs(resting.width - unobstructed.width) <= 1 {
            // The keyboard-ignoring probe can overshoot at dismissal. At the same width,
            // accept a new resting height only when the two viewports agree.
            guard abs(visible.height - unobstructed.height) <= 1,
                  abs(resting.height - unobstructed.height) > 1 else { return }
        }
        resting = unobstructed
    }
}

extension View {
    func measureComposerViewport(_ viewport: ComposerDockViewport) -> some View {
        onGeometryChange(for: CGSize.self) { $0.size } action: { viewport.recordVisible($0) }
            .background {
                Color.clear
                    .onGeometryChange(for: CGSize.self) { $0.size } action: { viewport.recordUnobstructed($0) }
                    .ignoresSafeArea(.keyboard, edges: .bottom)
            }
    }
}

private struct TranscriptJumpButton: View {
    let tail: TranscriptTail
    let latestIsReadable: Bool?
    let scroll: () -> Void

    var body: some View {
        // Hide at the physical end even if tall floating dock cards (such as connection notices
        // stacked with AgentsBar) extend above the last row's bottom edge, while still hiding
        // when only the empty reserved card slot sits below a fully readable latest message.
        JumpToLatestButton(
            visible: TranscriptJumpVisibility.isVisible(
                landed: tail.landed,
                following: tail.following,
                atEnd: tail.atEnd,
                latestIsReadable: latestIsReadable
            ),
            scroll: scroll
        )
    }
}

/// The transcript's UIKit scroll view, so jump-to-latest can end momentum SwiftUI has no API to stop.
@MainActor final class TranscriptScroller {
    weak var view: UIScrollView?

    var readerControlsScroll: Bool {
        guard let view else { return false }
        return view.isTracking || view.isDragging || view.isDecelerating
    }

    var atEnd: Bool? {
        view.map { TranscriptEnd.isAtEnd(offset: $0.contentOffset.y, bottom: bottomOffset(for: $0)) }
    }

    var settledAtEnd: Bool {
        guard let view, view.bounds.height > 0, view.contentSize.height > 0 else { return false }
        return view.contentOffset.y >= bottomOffset(for: view) - 0.5
    }

    func moveToBottom(animated: Bool) {
        guard let view else { return }
        let y = bottomOffset(for: view)
        guard abs(view.contentOffset.y - y) > 0.5 else { return }
        view.setContentOffset(CGPoint(x: view.contentOffset.x, y: y), animated: animated)
    }

    private func bottomOffset(for view: UIScrollView) -> CGFloat {
        TranscriptEnd.bottom(height: view.contentSize.height, viewport: view.bounds.height,
                             topInset: view.adjustedContentInset.top, bottomInset: view.adjustedContentInset.bottom)
    }

    /// A history row's rich text renders after the row appears (the Markdown SDK starts every new text
    /// view empty) and cards finish loading late, so a row realized at the top edge while scrolling up
    /// grows after its first layout. With the top-anchored history scroll, that growth pushed everything
    /// the reader sees down. A row whose top is above the viewport grows upward out of view instead,
    /// like web `maintainVisibleContentPosition`; rows at or below the top edge keep normal layout.
    func keepReaderPlace(rowTop: CGFloat, grownBy delta: CGFloat) {
        guard rowTop < 0, abs(delta) >= 0.5, let view else { return }
        let minimum = -view.adjustedContentInset.top
        let maximum = max(minimum, view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height)
        view.contentOffset.y = min(maximum, max(minimum, view.contentOffset.y + delta))
    }
}

struct TranscriptScrollerLocator: UIViewRepresentable {
    let scroller: TranscriptScroller

    func makeUIView(context: Context) -> Probe {
        let probe = Probe()
        probe.scroller = scroller
        probe.isUserInteractionEnabled = false
        probe.isAccessibilityElement = false
        return probe
    }

    func updateUIView(_ probe: Probe, context: Context) {
        probe.scroller = scroller
    }

    final class Probe: UIView {
        weak var scroller: TranscriptScroller?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            var view = superview
            while let current = view, !(current is UIScrollView) { view = current.superview }
            scroller?.view = view as? UIScrollView
        }
    }
}

/// What changes the floating cards above the composer.
private struct DockLayout: Equatable {
    let activity: Bool
    let reconnecting: Bool
    let requests: [String]
    @MainActor init(store: TotStore, requests: [DockedRequest]) {
        activity = store.composerActivity().visible
        reconnecting = store.hostUpdateTitle != nil || store.reconnectingConversation
        self.requests = requests.map(\.id)
    }
}

/// Resolve the last row and the dock together so keyboard and scroll changes share a coordinate space.
struct TranscriptBoundsKey: PreferenceKey {
    struct Bounds {
        var latest: Anchor<CGRect>?
        var dock: Anchor<CGRect>?
        var composer: Anchor<CGRect>?
        var activityInsets: EdgeInsets?
        var cards: Anchor<CGRect>?
    }

    static var defaultValue: Bounds { Bounds() }

    static func reduce(value: inout Bounds, nextValue: () -> Bounds) {
        let next = nextValue()
        value.latest = next.latest ?? value.latest
        value.dock = next.dock ?? value.dock
        value.composer = next.composer ?? value.composer
        value.activityInsets = next.activityInsets ?? value.activityInsets
        value.cards = next.cards ?? value.cards
    }
}

/// Web `Marker` separator: a centered day label between hairlines.
private struct DayMarker: View {
    @Environment(\.conversationTheme) private var theme
    let date: Date

    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(theme.border).frame(height: 1)
            Text(label).font(.tot(.caption)).foregroundStyle(theme.mutedForeground).fixedSize()
            Rectangle().fill(theme.border).frame(height: 1)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .ignore).accessibilityLabel(label)
        .accessibilityAddTraits(.isHeader)
    }

    private var label: String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return String(localized: "Today") }
        if calendar.isDateInYesterday(date) { return String(localized: "Yesterday") }
        return date.formatted(.dateTime.weekday(.wide).month(.wide).day())
    }
}


/// The gap belongs to the row whether or not there is a marker. Neither the scroll target
/// nor its height changes when focus clears the marker.
struct TranscriptUnreadMarker: ViewModifier {
    let visible: Bool
    let spacing: CGFloat
    var horizontalInset: CGFloat = 0

    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            Color.clear.frame(height: spacing)
                .overlay {
                    if visible {
                        NewMessageDivider()
                            .padding(.horizontal, horizontalInset)
                            .transition(.identity)
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(!visible)
                .transaction { $0.animation = nil }
            content
        }
    }
}

private struct NewMessageDivider: View {
    @Environment(\.conversationTheme) private var theme

    var body: some View {
        HStack(spacing: 8) {
            Rectangle().fill(theme.border).frame(height: 1)
            Text("New messages").font(.tot(.caption2, weight: .semibold)).lineLimit(1).layoutPriority(1)
            Rectangle().fill(theme.border).frame(height: 1)
        }
        .foregroundStyle(theme.mutedForeground)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("New messages")
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("tot.unread-divider")
    }
}
