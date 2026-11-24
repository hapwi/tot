import SwiftUI

struct ConversationView: View {
    @Environment(\.conversationTheme) private var theme
    @Binding var questionTarget: String?
    init(questionTarget: Binding<String?> = .constant(nil)) { _questionTarget = questionTarget }

    var body: some View {
        GeometryReader { resting in
            KeyboardViewport(content: ConversationContent(restingHeight: resting.size.height, questionTarget: $questionTarget))
        }
        .ignoresSafeArea(.keyboard, edges: .bottom)
        .background { theme.background.ignoresSafeArea() }
    }
}

private struct ConversationContent: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .callout) private var editorLineHeight: CGFloat = 25
    /// One compact card (44pt collapsed request bar or 40pt activity pill) and the gap to the composer.
    @ScaledMetric(relativeTo: .footnote) private var cardSlot: CGFloat = 50
    private static let cardGap: CGFloat = 6
    @State private var userScrolling = false
    @State private var tail = TranscriptTail()
    /// Jump-to-latest is carrying the reader to the end; cleared on arrival or by the reader's own drag.
    @State private var returning = false
    @State private var scroller = TranscriptScroller()
    private static let historyBatch = 20
    @State private var firstDisplayedID: String?
    @State private var pageAnchor: String?
    @State private var visibleHistoryAnchor: String?
    let restingHeight: CGFloat
    @Binding var questionTarget: String?
    init(restingHeight: CGFloat, questionTarget: Binding<String?>) {
        self.restingHeight = restingHeight
        _questionTarget = questionTarget
    }
    @State private var openWorker: WorkerReference?
    @State private var workerQuestion: String?
    @State private var dockFocus: String?
    @State private var position = ScrollPosition(edge: .bottom)

    var body: some View {
        GeometryReader { viewport in
            transcript
                .safeAreaInset(edge: .bottom, spacing: 0) { composerDock(in: viewport) }
                .overlayPreferenceValue(DockBounds.self) { anchors in
                    if !anchors.isEmpty {
                        GeometryReader { surface in
                            TranscriptJumpButton(tail: tail) {
                                // Coasting history keeps its own inertia, which fights the jump. End it first
                                // so the jump's native animation alone carries the reader down.
                                returning = true
                                userScrolling = false
                                tail.following = true
                                if let view = scroller.view {
                                    view.stopScrollingAndZooming()
                                    scroller.moveToBottom(animated: !reduceMotion)
                                } else {
                                    position.scrollTo(edge: .bottom)
                                }
                            }
                            .position(x: surface.size.width / 2, y: anchors.map { surface[$0].minY }.min()! - 25)
                        }
                    }
                }
        }
        .sheet(item: $openWorker) { worker in
            NavigationStack { WorkerThreadView(worker: worker, requestKey: workerQuestion).toolbar { Button("Done") { openWorker = nil } } }.sheetSizing()
        }
    }

    private var transcript: some View {
        ScrollViewReader { proxy in
            let allRows = store.conversationRows
            let start = firstDisplayedID.flatMap { id in allRows.firstIndex { $0.id == id } }
                ?? max(0, allRows.count - Self.historyBatch)
            let rows = allRows[start...]
            ScrollView {
                VStack(spacing: 0) {
                    history(firstRow: rows.first?.id, start: start)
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
                        }
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 48)
                    }
                    // Measure the current page at its real height. Estimated heights in a long
                    // lazy transcript can leave the viewport below its last rendered message.
                    ForEach(rows) { row in
                        transcriptRow(row)
                            .transition(.identity)
                    }
                    Color.clear.frame(height: 4)
                        .accessibilityHidden(true)
                        .overlay(alignment: .bottom) {
                            // Observe the last 96 points of actual content. A long transcript’s
                            // estimated scroll geometry can disagree with the displayed bottom.
                            Color.clear.frame(height: 96)
                                .onScrollVisibilityChange(threshold: 0.5) { visible in
                                    if visible {
                                        tail.atEnd = true
                                        // Hide the arrow now. Let a manual glide finish before reattaching
                                        // the size-change anchor to the newest row.
                                        if !userScrolling { tail.following = true }
                                        returning = false
                                        if !rows.isEmpty { tail.landed = true }
                                    }
                                }
                                .onScrollVisibilityChange(threshold: 0.01) { visible in
                                    if !visible {
                                        tail.atEnd = false
                                        if userScrolling { tail.following = false }
                                    }
                                }
                        }
                }
                .scrollTargetLayout()
                .background(TranscriptScrollerLocator(scroller: scroller))
            }
            // History that arrives after an empty first frame gets a fresh scroll view, so its initial
            // offset is placed at the end of real rows instead of carried over from no content.
            .id(rows.isEmpty && (store.state == nil || store.restoredSnapshot))
            .scrollEdgeEffectHidden(true, for: .bottom)
            .accessibilityIdentifier("tot.transcript")
            #if DEBUG
            // Fixture-only probe: separates a missing store row from one the lazy stack never rendered.
            .accessibilityValue(ProcessInfo.processInfo.environment["TOT_UI_VIEWPORT_FIXTURE"] == "1"
                ? "rows=\(rows.count) last=\(rows.last?.id ?? "-") following=\(tail.following) atEnd=\(tail.atEnd) scrolling=\(userScrolling)" : "")
            #endif
            .scrollPosition($position, anchor: .bottom)
            .scrollIndicators(.hidden)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(.bottom, for: .alignment)
            // UIKit clamps the offset when the keyboard retreats and the visible area grows.
            // Only pull the tail into view if layout has moved it farther below the viewport.
            .onScrollGeometryChange(for: TranscriptScrollExtent.self) { TranscriptScrollExtent($0) } action: { old, new in
                guard new.endOffset > old.endOffset, tail.following, !userScrolling,
                      !returning, !scroller.readerControlsScroll else { return }
                if scroller.view != nil { scroller.moveToBottom(animated: false) }
                else { position.scrollTo(edge: .bottom) }
            }
            .onScrollPhaseChange { _, phase in
                let wasScrolling = userScrolling
                // A drag always belongs to the reader, including one that interrupts a jump to latest.
                if phase == .interacting { returning = false; tail.landed = true }
                // Tracking starts before the keyboard and composer begin to change the inset.
                userScrolling = !returning && (phase == .tracking || phase == .interacting || phase == .decelerating)
                if userScrolling && !tail.atEnd {
                    tail.following = false
                }
                if phase == .idle {
                    if returning && !tail.atEnd {
                        // Rendered text can change the content extent during the glide.
                        position.scrollTo(edge: .bottom)
                    } else if wasScrolling {
                        tail.following = tail.atEnd
                        if !tail.following { revealEarlier(above: visibleHistoryAnchor) }
                    }
                }
            }
            .task(id: rows.isEmpty || scenePhase != .active) {
                guard !rows.isEmpty, scenePhase == .active, tail.following, !userScrolling,
                      !scroller.readerControlsScroll, questionTarget == nil else { return }
                if firstDisplayedID == nil { firstDisplayedID = rows.first?.id }
                position.scrollTo(edge: .bottom)
            }
            // A notification opens its request in the composer dock; the reader's place is unchanged.
            .onChange(of: questionTarget, initial: true) { _, key in
                if let key { dockFocus = key; questionTarget = nil }
            }
            .onChange(of: store.jumpTarget) { _, target in
                // Web `REPLY_JUMP_EVENT`: show the replied response; reading it pauses live follow.
                guard let target else { return }
                store.jumpTarget = nil
                guard let index = allRows.firstIndex(where: { $0.id == target || $0.contains(message: target) }) else { return }
                let row = allRows[index]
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
                // At the tail, layout changes keep the insertion and composer resize in view.
                guard pending != nil, !tail.following || userScrolling || returning else { return }
                scroller.view?.stopScrollingAndZooming()
                userScrolling = false
                returning = true
                tail.following = true
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { position.scrollTo(edge: .bottom) }
            }
            .scrollDismissesKeyboard(.interactively)
            .scrollEdgeEffectStyle(.soft, for: .top)
        }
    }

    // The inset reserves exactly the dock’s intrinsic height in the same layout pass as a send.
    private func composerDock(in geometry: GeometryProxy) -> some View {
        let lift = max(0, restingHeight - geometry.size.height)
        let travel = min(300, max(120, restingHeight * 0.38))
        return VStack(spacing: 0) {
            Color.clear.frame(height: cardSlot)
                .allowsHitTesting(false).accessibilityHidden(true)
            ComposerView(maxEditorLines: max(1, min(8, min(208, geometry.size.height * 0.32) / editorLineHeight)),
                         keyboardExpansion: min(1, lift / travel))
        }
        .overlayPreferenceValue(ComposerGlassBounds.self) { glass in
            GeometryReader { dock in
                let glassInset = glass.map { max(0, dock[$0].minX) } ?? 0
                Color.clear.allowsHitTesting(false)
                    .overlay(alignment: .top) { dockCards(height: geometry.size.height, glassInset: glassInset) }
            }
        }
        .frame(maxWidth: 736).frame(maxWidth: .infinity)
        .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 8)
        .fixedSize(horizontal: false, vertical: true)
        .transformAnchorPreference(key: DockBounds.self, value: .bounds) { $0.append($1) }
    }

    /// Error, activity, request and connection cards above the composer. Their bottom sits a card gap above the
    /// composer and they grow upward over the reserved slot and, when taller, over the transcript.
    /// Empty space around them passes touches to the transcript behind.
    private func dockCards(height: CGFloat, glassInset: CGFloat) -> some View {
        let docked = store.dockedRequests(for: nil)
        return VStack(spacing: 8) {
            ErrorBanner()
            VStack(spacing: Self.cardGap) {
                // Pills keep the same small inset from the composer glass whether it is compact or expanded.
                AgentsBar()
                    .padding(.horizontal, glassInset)
                // Bounded by the room above the keyboard; the transcript keeps a readable strip.
                DockSlot(present: !docked.isEmpty) {
                    RequestDock(requests: docked, maxHeight: min(520, max(200, height * 0.6)),
                                openThread: { worker, key in workerQuestion = key; openWorker = worker },
                                focus: $dockFocus)
                }
                BrowserSignInPrompts()
                DockSlot(present: store.reconnectingConversation,
                         insertion: reduceMotion ? .identity : .activityPillEntrance(),
                         removal: reduceMotion ? .identity : .activityPillExit()) { connectionNotice }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        // Card changes animate locally; nothing outside the cards moves with them.
        .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: DockLayout(store: store, requests: docked))
        .anchorPreference(key: DockBounds.self, value: .bounds) { [$0] }
        .alignmentGuide(.top) { $0[.bottom] - (cardSlot - Self.cardGap) }
    }

    private func transcriptRow(_ row: ConversationRow) -> some View {
        let arriving = if case .user(let message) = row { store.sendEntrances.contains(message.id) } else { false }
        return TranscriptRowContent(row: row, speaker: store.precedingSpeakers[row.id],
                                    arriving: arriving, dockFocus: $dockFocus)
            .equatable()
            .frame(maxWidth: 736).frame(maxWidth: .infinity)
            .padding(.horizontal, 16).padding(.bottom, 16)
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
                Task {
                    if start == 0 { await store.loadOlder() }
                    revealEarlier(above: firstRow)
                }
            } label: {
                HStack(spacing: 6) {
                    if store.busy { ProgressView().controlSize(.mini) }
                    Text(store.busy ? "Loading earlier messages…" : "Load earlier messages")
                }
                .font(.tot(.footnote)).frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.plain).foregroundStyle(theme.mutedForeground)
            .disabled(store.busy).padding(.bottom, 8)
            .onScrollVisibilityChange { visible in
                visibleHistoryAnchor = visible && start > 0 ? firstRow : nil
            }
        }
    }

    private func revealEarlier(above firstRow: String?) {
        let rows = store.conversationRows
        guard let firstRow, let index = rows.firstIndex(where: { $0.id == firstRow }), index > 0 else { return }
        pageAnchor = firstRow
        firstDisplayedID = rows[max(0, index - Self.historyBatch)].id
    }

    /// Truthful stream state while the transcript stays visible (web "Reconnecting…" notice).
    private var connectionNotice: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small).accessibilityHidden(true)
            Text("Reconnecting to host")
        }
        .font(.tot(.caption))
        .padding(.horizontal, 12).padding(.vertical, 8)
        .glassEffect(.regular, in: .capsule)
        .allowsHitTesting(false)
    }

}

/// A streaming update should only rebuild the content of rows whose inputs actually changed.
private struct TranscriptRowContent: View, Equatable {
    let row: ConversationRow
    let speaker: Speaker?
    let arriving: Bool
    @Binding var dockFocus: String?

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.row == rhs.row && lhs.speaker == rhs.speaker && lhs.arriving == rhs.arriving
    }

    var body: some View {
        switch row {
        case .day(let date): DayMarker(date: date)
        case .user(let message): UserMessageView(message: message, arriving: arriving)
        case .workerResult(let message): ResponseView(workId: nil, messages: [message], continues: speaker)
        case .response(let workId, let messages):
            ResponseView(workId: workId, messages: messages, continues: speaker, openQuestion: { dockFocus = $0 })
        case .routine(let run, let messages): RoutineRunView(run: run, messages: messages)
        case .workLog(let workId): WorkLogRowView(workId: workId)
        case .visual(_, let card): ConversationVisualView(card: card)
        }
    }
}

/// Layout changes which can move the end of a transcript. Offset changes alone do not count.
struct TranscriptScrollExtent: Equatable {
    let contentHeight: CGFloat
    let viewportHeight: CGFloat
    let bottomInset: CGFloat
    var endOffset: CGFloat { contentHeight + bottomInset - viewportHeight }

    init(_ geometry: ScrollGeometry) {
        contentHeight = geometry.contentSize.height
        viewportHeight = geometry.containerSize.height
        bottomInset = geometry.contentInsets.bottom
    }
}

// The end marker updates the button independently while a drag is still moving the transcript.
@MainActor @Observable private final class TranscriptTail {
    var atEnd = true
    var following = true
    var landed = false
}

private struct TranscriptJumpButton: View {
    let tail: TranscriptTail
    let scroll: () -> Void

    var body: some View {
        JumpToLatestButton(visible: tail.landed && !tail.following && !tail.atEnd, scroll: scroll)
    }
}

/// The transcript's UIKit scroll view, so jump-to-latest can end momentum SwiftUI has no API to stop.
@MainActor private final class TranscriptScroller {
    weak var view: UIScrollView?

    var readerControlsScroll: Bool {
        guard let view else { return false }
        return view.isTracking || view.isDragging || view.isDecelerating
    }

    func moveToBottom(animated: Bool) {
        guard let view else { return }
        let y = max(-view.adjustedContentInset.top,
                    view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height)
        guard abs(view.contentOffset.y - y) > 0.5 else { return }
        view.setContentOffset(CGPoint(x: view.contentOffset.x, y: y), animated: animated)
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

private struct TranscriptScrollerLocator: UIViewRepresentable {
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
    let personas: [String]
    let requests: [String]
    @MainActor init(store: TotStore, requests: [DockedRequest]) {
        activity = !store.projectActivity.isEmpty || store.coordinatorActivityLabel != nil
        reconnecting = store.reconnectingConversation
        personas = store.personaActivity.map(\.id)
        self.requests = requests.map(\.id)
    }
}

/// The composer inset and the floating cards; jump-to-latest sits above whichever is higher.
private struct DockBounds: PreferenceKey {
    static let defaultValue: [Anchor<CGRect>] = []
    static func reduce(value: inout [Anchor<CGRect>], nextValue: () -> [Anchor<CGRect>]) { value += nextValue() }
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
