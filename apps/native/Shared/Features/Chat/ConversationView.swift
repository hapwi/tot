import SwiftUI

struct ConversationView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.openURL) private var openURL
    @Binding var questionTarget: String?
    init(questionTarget: Binding<String?> = .constant(nil)) { _questionTarget = questionTarget }

    var body: some View {
        KeyboardViewport {
            ConversationTranscript(questionTarget: $questionTarget)
                .modifier(ConversationThemeModifier())
                .environment(store)
                .environment(\.openURL, openURL)
                .font(.tot(.body))
                .tint(Color(uiColor: .label))
        }
        .ignoresSafeArea(.all, edges: [.top, .bottom])
        .background { theme.background.ignoresSafeArea() }
    }
}

/// Give both the transcript and its composer the same viewport as the keyboard moves.
/// The hosted scroll view handles the composer inset; UIKit owns the keyboard boundary.
///
/// The hosted SwiftUI content does not take part in UIKit's keyboard animation: resizing the host
/// inside that animation lays the content out at its final size at once, so the composer would
/// jump to its resting place before the keyboard arrives. A plain UIKit view pinned to the keyboard
/// layout guide receives the keyboard's own animation instead, and the host follows that view's
/// on-screen extent frame by frame. Interactive dismissal moves the guide without an animation, so
/// the host follows the finger directly, including a reversal or a cancelled dismissal.
private struct KeyboardViewport<Content: View>: UIViewControllerRepresentable {
    @ViewBuilder var content: () -> Content

    final class Controller: UIViewController {
        let host: UIHostingController<Content>
        /// Spans the keyboard's overlap with this view; UIKit animates it with the keyboard.
        private let keyboard = UIView()
        private var bottom: NSLayoutConstraint?
        private var link: CADisplayLink?

        init(_ content: Content) {
            host = UIHostingController(rootView: content)
            super.init(nibName: nil, bundle: nil)
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .clear
            view.keyboardLayoutGuide.usesBottomSafeArea = false
            keyboard.isUserInteractionEnabled = false
            keyboard.isAccessibilityElement = false
            keyboard.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(keyboard)
            host.safeAreaRegions = .container
            addChild(host)
            let canvas = host.view!
            canvas.backgroundColor = .clear
            canvas.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(canvas)
            let bottom = canvas.bottomAnchor.constraint(equalTo: view.bottomAnchor)
            self.bottom = bottom
            NSLayoutConstraint.activate([
                keyboard.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                keyboard.widthAnchor.constraint(equalToConstant: 1),
                keyboard.topAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
                keyboard.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                canvas.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                canvas.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                canvas.topAnchor.constraint(equalTo: view.topAnchor),
                bottom
            ])
            host.didMove(toParent: self)
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            // An animated keyboard change has just been handed to the guide; follow it from the next frame.
            // Otherwise the guide moved without animation (an interactive drag); this pass applies it.
            if keyboardAnimating { startFollowing() } else { follow(keyboard.bounds.height, now: false) }
        }

        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            stopFollowing()
        }

        private var keyboardAnimating: Bool { keyboard.layer.animationKeys()?.isEmpty == false }

        private func startFollowing() {
            guard link == nil else { return }
            let link = CADisplayLink(target: self, selector: #selector(step))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
            self.link = link
        }

        private func stopFollowing() {
            link?.invalidate()
            link = nil
        }

        @objc private func step() {
            if keyboardAnimating, let shown = keyboard.layer.presentation() {
                follow(shown.bounds.height)
            } else {
                stopFollowing()
                follow(keyboard.bounds.height)
            }
        }

        /// Fit the host above the keyboard's on-screen top edge, outside any running UIKit animation.
        private func follow(_ overlap: CGFloat, now: Bool = true) {
            guard let bottom, bottom.constant != -overlap else { return }
            UIView.performWithoutAnimation {
                bottom.constant = -overlap
                if now { view.layoutIfNeeded() }
            }
        }
    }

    func makeUIViewController(context: Context) -> Controller { Controller(content()) }
    func updateUIViewController(_ controller: Controller, context: Context) { controller.host.rootView = content() }
}

private struct ConversationTranscript: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .callout) private var editorLineHeight: CGFloat = 25
    /// One compact card (44pt collapsed request bar or 40pt activity pill) and the gap to the composer.
    @ScaledMetric(relativeTo: .footnote) private var cardSlot: CGFloat = 50
    private static let cardGap: CGFloat = 6
    // Following pauses only when the reader scrolls away, not when a message grows.
    @State private var following = true
    @State private var userScrolling = false
    @State private var atEnd = true
    /// Jump-to-latest is carrying the reader to the end; cleared on arrival or by the reader's own drag.
    @State private var returning = false
    @State private var scroller = TranscriptScroller()
    @State private var initialBottomApplied = false
    @Binding var questionTarget: String?
    init(questionTarget: Binding<String?> = .constant(nil)) { _questionTarget = questionTarget }
    @State private var openWorker: WorkerReference?
    @State private var workerQuestion: String?
    @State private var dockFocus: String?
    @State private var position = ScrollPosition(edge: .bottom)
    /// The composer glass's current inset from the dock edge; activity pills align inside it.
    @State private var composerInset: CGFloat = ComposerView.compactInset

    var body: some View {
        GeometryReader { geometry in
            ScrollViewReader { proxy in
                let rows = store.conversationRows
                ScrollView {
                    LazyVStack(spacing: 0) {
                        history(proxy: proxy, firstRow: rows.first?.id)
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
                        let preceding = store.precedingSpeakers
                        ForEach(rows) { row in
                            rowView(row, after: preceding[row.id]).frame(maxWidth: 736).frame(maxWidth: .infinity)
                                .padding(.horizontal, 16).padding(.bottom, 16)
                                .onGeometryChange(for: RowExtent.self) { RowExtent($0.frame(in: .scrollView(axis: .vertical))) } action: { old, new in
                                    // While following, the bottom size-change anchor already keeps the end in place.
                                    guard !following, !returning else { return }
                                    scroller.keepReaderPlace(rowTop: new.top, grownBy: new.height - old.height)
                                }
                                .id(row.id)
                        }
                        Color.clear.frame(height: 4)
                            .accessibilityHidden(true)
                    }
                    .scrollTargetLayout()
                    .background(TranscriptScrollerLocator(scroller: scroller))
                }
                // History that arrives after an empty first frame gets a fresh scroll view, so its initial
                // offset is placed at the end of real rows instead of carried over from no content.
                .id(rows.isEmpty)
                .scrollEdgeEffectHidden(true, for: .bottom)
                .accessibilityIdentifier("tot.transcript")
                #if DEBUG
                // Fixture-only probe: separates a missing store row from one the lazy stack never rendered.
                .accessibilityValue(ProcessInfo.processInfo.environment["TOT_UI_VIEWPORT_FIXTURE"] == "1"
                    ? "rows=\(rows.count) last=\(rows.last?.id ?? "-") following=\(following) atEnd=\(atEnd) scrolling=\(userScrolling)" : "")
                #endif
                .scrollPosition($position, anchor: .bottom)
                .scrollIndicators(.hidden)
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                .defaultScrollAnchor(.bottom, for: .alignment)
                // While following, keyboard, composer and streaming size changes keep the end in view;
                // while reading history, nothing moves the reader's place.
                .defaultScrollAnchor(following ? .bottom : nil, for: .sizeChanges)
                // The size-change anchor misses viewport changes while the keyboard is up (the keyboard
                // returning during a send). A following reader is put back on the latest message; a history
                // reader is never moved. Dock cards never change the viewport.
                .onScrollGeometryChange(for: TranscriptViewport.self) { geometry in
                    TranscriptViewport(
                        height: (geometry.containerSize.height - geometry.contentInsets.top - geometry.contentInsets.bottom).rounded(),
                        atEnd: geometry.contentSize.height + geometry.contentInsets.bottom
                            - geometry.contentOffset.y - geometry.containerSize.height <= 4)
                } action: { old, new in
                    atEnd = new.atEnd
                    if new.atEnd {
                        following = true
                        returning = false
                    } else if following && !returning && !userScrolling && old.height != new.height {
                        // The keyboard already animates the viewport. Correct a missed inset in
                        // that frame without starting a second SwiftUI scroll or realizing a row.
                        scroller.moveToBottom(animated: false)
                    }
                }
                .onScrollPhaseChange { _, phase in
                    let wasScrolling = userScrolling
                    // A drag always belongs to the reader, including one that interrupts a jump to latest.
                    if phase == .interacting { returning = false }
                    userScrolling = !returning && (phase == .interacting || phase == .decelerating)
                    if userScrolling {
                        following = false
                    }
                    if phase == .idle {
                        if returning && !atEnd {
                            // Lazy rows can change the content extent during the glide.
                            position.scrollTo(edge: .bottom)
                        } else if wasScrolling {
                            following = atEnd
                        }
                    }
                }
                .task(id: rows.isEmpty) {
                    guard !rows.isEmpty, !initialBottomApplied else { return }
                    initialBottomApplied = true
                    if following && questionTarget == nil { position.scrollTo(edge: .bottom) }
                }
                // A notification opens its request in the composer dock; the reader's place is unchanged.
                .onChange(of: questionTarget, initial: true) { _, key in
                    if let key { dockFocus = key; questionTarget = nil }
                }
                .onChange(of: rows.last?.id) { _, last in
                    if let outgoing = store.lastOutgoingMessageId, last == "message:\(outgoing)" { return }
                    if returning || (following && !userScrolling) { position.scrollTo(edge: .bottom) }
                }
                .onChange(of: store.jumpTarget) { _, target in
                    // Web `REPLY_JUMP_EVENT`: show the replied response; reading it pauses live follow.
                    guard let target else { return }
                    store.jumpTarget = nil
                    guard let row = rows.first(where: { $0.contains(message: target) }) else { return }
                    following = false
                    withAnimation(reduceMotion ? nil : .snappy) { proxy.scrollTo(row.id, anchor: .top) }
                }
                .onChange(of: store.lastOutgoingMessageId) { _, pending in
                    guard pending != nil else { return }
                    following = true
                    position.scrollTo(edge: .bottom)
                }
                .dismissKeyboardOnScroll()

                .scrollEdgeEffectStyle(.soft, for: .top)
                // The transcript inset is the composer plus a fixed slot for one compact card (the working
                // pill, an activity pill or a collapsed request), reserved even while idle. Cards float in
                // that slot and overlay any extra height, so neither the composer nor any transcript row
                // moves when they arrive, change or leave; only the keyboard and the composer's own size
                // change the inset.
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    VStack(spacing: 0) {
                        Color.clear.frame(height: cardSlot)
                            .allowsHitTesting(false).accessibilityHidden(true)
                        ComposerView(maxEditorLines: max(1, min(8, Int(min(208, geometry.size.height * 0.32) / editorLineHeight))))
                    }
                    .onPreferenceChange(ComposerGlassInset.self) { composerInset = $0 }
                    .overlay(alignment: .top) { dockCards(height: geometry.size.height) }
                    .frame(maxWidth: 736).frame(maxWidth: .infinity)
                    .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 8)
                    .fixedSize(horizontal: false, vertical: true)
                    .transformAnchorPreference(key: DockBounds.self, value: .bounds) { $0.append($1) }
                }
                .overlayPreferenceValue(DockBounds.self) { anchors in
                    if !anchors.isEmpty {
                        GeometryReader { surface in
                            JumpToLatestButton(visible: initialBottomApplied && !following && !atEnd) {
                                // Coasting history keeps its own inertia, which fights the jump. End it first
                                // so the jump's native animation alone carries the reader down.
                                returning = true
                                userScrolling = false
                                following = true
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
        }
        .background { theme.background.ignoresSafeArea() }
        .sheet(item: $openWorker) { worker in
            NavigationStack { WorkerThreadView(worker: worker, requestKey: workerQuestion).toolbar { Button("Done") { openWorker = nil } } }.sheetSizing()
        }
    }

    /// Error, activity, request and connection cards above the composer. Their bottom sits a card gap above the
    /// composer and they grow upward over the reserved slot and, when taller, over the transcript.
    /// Empty space around them passes touches to the transcript behind.
    private func dockCards(height: CGFloat) -> some View {
        let docked = store.dockedRequests(for: nil)
        return VStack(spacing: 8) {
            ErrorBanner()
            VStack(spacing: Self.cardGap) {
                // Pills keep the same small inset from the composer glass whether it is compact or expanded.
                AgentsBar(maxListHeight: min(256, max(72, height * 0.3)))
                    .padding(.horizontal, composerInset)
                    .animation(reduceMotion ? nil : .smooth(duration: 0.3), value: composerInset)
                // Bounded by the room above the keyboard; the transcript keeps a readable strip.
                DockSlot(present: !docked.isEmpty) {
                    RequestDock(requests: docked, maxHeight: min(520, max(200, height * 0.6)),
                                openThread: { worker, key in workerQuestion = key; openWorker = worker },
                                focus: $dockFocus)
                }
                DockSlot(present: store.reconnectingConversation) { connectionNotice }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        // Card changes animate locally; nothing outside the cards moves with them.
        .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: DockLayout(store: store, requests: docked))
        .anchorPreference(key: DockBounds.self, value: .bounds) { [$0] }
        .frame(height: height, alignment: .bottom)
        .alignmentGuide(.top) { $0[.bottom] - (cardSlot - Self.cardGap) }
    }

    @ViewBuilder
    private func rowView(_ row: ConversationRow, after speaker: Speaker?) -> some View {
        switch row {
        case .day(let date): DayMarker(date: date)
        case .user(let message): UserMessageView(message: message)
        case .workerResult(let message): ResponseView(workId: nil, messages: [message], continues: speaker)
        case .response(let workId, let messages):
            ResponseView(workId: workId, messages: messages, continues: speaker, openQuestion: { dockFocus = $0 })
        case .routine(let run, let messages): RoutineRunView(run: run, messages: messages)
        case .workLog(let workId): WorkLogRowView(workId: workId)
        case .task(let id): ConversationTaskCard(taskID: id)
        case .visual(_, let card): ConversationVisualView(card: card)
        }
    }

    /// The top of the list: "Load earlier" while the host has older messages. The first row stays
    /// where the reader saw it once the older page is inserted above it.
    @ViewBuilder
    private func history(proxy: ScrollViewProxy, firstRow: String?) -> some View {
        if store.hasOlder {
            Button {
                following = false
                Task {
                    await store.loadOlder()
                    if !following, let firstRow { proxy.scrollTo(firstRow, anchor: .top) }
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
        }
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



/// The transcript's UIKit scroll view, so jump-to-latest can end momentum SwiftUI has no API to stop.
@MainActor private final class TranscriptScroller {
    weak var view: UIScrollView?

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
        view.contentOffset.y = max(-view.adjustedContentInset.top, view.contentOffset.y + delta)
    }
}

/// A row's height and its top edge in the visible scroll area. Only a height change counts as a change,
/// so scrolling does not invoke the place keeper.
private struct RowExtent: Equatable {
    let top: CGFloat
    let height: CGFloat
    init(_ frame: CGRect) { top = frame.minY; height = frame.height }
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.height == rhs.height }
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

    func updateUIView(_ probe: Probe, context: Context) { probe.scroller = scroller }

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
        activity = !store.projectActivity.isEmpty || store.coordinatorActivityLabel != nil || !store.delegatedChildren.isEmpty
        reconnecting = store.reconnectingConversation
        personas = store.personaActivity.map(\.id)
        self.requests = requests.map(\.id)
    }
}

/// The readable transcript height and how far its end sits below the visible area. Only a height
/// change counts as a change, so scrolling does not invoke the repair.
private struct TranscriptViewport: Equatable {
    let height: CGFloat
    let atEnd: Bool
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
