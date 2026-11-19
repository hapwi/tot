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

/// Give both the transcript and its composer the same viewport as the keyboard tracks a drag.
/// The hosted scroll view handles the composer inset; UIKit owns the keyboard boundary.
private struct KeyboardViewport<Content: View>: UIViewControllerRepresentable {
    @ViewBuilder var content: () -> Content

    final class Controller: UIViewController {
        let host: UIHostingController<Content>
        init(_ content: Content) {
            host = UIHostingController(rootView: content)
            super.init(nibName: nil, bundle: nil)
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .clear
            view.keyboardLayoutGuide.usesBottomSafeArea = false
            host.safeAreaRegions = .container
            addChild(host)
            let canvas = host.view!
            canvas.backgroundColor = .clear
            canvas.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(canvas)
            NSLayoutConstraint.activate([
                canvas.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                canvas.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                canvas.topAnchor.constraint(equalTo: view.topAnchor),
                canvas.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor)
            ])
            host.didMove(toParent: self)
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
    // Following pauses only when the reader scrolls away, not when a message grows.
    @State private var following = true
    @State private var userScrolling = false
    @State private var atEnd = true
    @State private var initialBottomApplied = false
    @Binding var questionTarget: String?
    init(questionTarget: Binding<String?> = .constant(nil)) { _questionTarget = questionTarget }
    @State private var openWorker: WorkerReference?
    @State private var workerQuestion: String?
    @State private var dockFocus: String?
    @State private var position = ScrollPosition(edge: .bottom)

    var body: some View {
        GeometryReader { geometry in
            ScrollViewReader { proxy in
                let rows = store.conversationRows
                ScrollView {
                    LazyVStack(spacing: 0) {
                        history(proxy: proxy, firstRow: rows.first?.id)
                        if store.state == nil {
                            HStack(spacing: 8) {
                                ProgressView().controlSize(.small)
                                Text("Connecting to \(store.nickname)…")
                            }
                            .font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                            .frame(maxWidth: .infinity).padding(.vertical, 48)
                        } else if rows.isEmpty && store.draft.pending == nil && store.coordinatorRequests.isEmpty && store.workerRequests.isEmpty {
                            VStack(spacing: 12) {
                                CompanionView().frame(width: 72, height: 72)
                                Text("What are we working on?").font(.tot(.title3, weight: .medium))
                            }
                            .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 48)
                        }
                        ForEach(rows) { row in
                            rowView(row).frame(maxWidth: 736).frame(maxWidth: .infinity)
                                .padding(.horizontal, 16).padding(.bottom, 16).id(row.id)
                        }
                        Color.clear.frame(height: 4)
                            .id("tot.transcript.end")
                            .accessibilityHidden(true)
                    }
                    .scrollTargetLayout()
                }
                .scrollEdgeEffectHidden(true, for: .bottom)
                .accessibilityIdentifier("tot.transcript")
                #if DEBUG
                // Fixture-only probe: separates a missing store row from one the lazy stack never rendered.
                .accessibilityValue(ProcessInfo.processInfo.environment["TOT_UI_VIEWPORT_FIXTURE"] == "1"
                    ? "rows=\(rows.count) last=\(rows.last?.id ?? "-") following=\(following) atEnd=\(atEnd) scrolling=\(userScrolling)" : "")
                #endif
                .scrollPosition($position, anchor: .bottom)
                .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.1) { ids in
                    let visible = ids.contains("tot.transcript.end")
                    atEnd = visible
                    if visible { following = true }
                    else if userScrolling {
                        following = false
                    }
                }
                .scrollIndicators(.hidden)
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                .defaultScrollAnchor(.bottom, for: .alignment)
                // While following, keyboard, dock and streaming size changes keep the end in view;
                // while reading history, nothing moves the reader's place.
                .defaultScrollAnchor(following ? .bottom : nil, for: .sizeChanges)
                // The size-change anchor misses viewport changes while the keyboard is up (activity or a
                // request docking, the keyboard returning during a send). A following reader is put back on
                // the latest message; a history reader is never moved.
                .onScrollGeometryChange(for: TranscriptViewport.self) { geometry in
                    TranscriptViewport(
                        height: (geometry.containerSize.height - geometry.contentInsets.top - geometry.contentInsets.bottom).rounded(),
                        remaining: geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY)
                } action: { _, new in
                    guard following, !userScrolling, new.remaining > 1 else { return }
                    position.scrollTo(id: "tot.transcript.end", anchor: .bottom)
                }
                .onScrollPhaseChange { _, phase in
                    let wasScrolling = userScrolling
                    userScrolling = phase == .interacting || phase == .decelerating
                    if userScrolling {
                        following = false
                    }
                    if wasScrolling && phase == .idle { following = atEnd }
                }
                .task(id: rows.isEmpty) {
                    guard !rows.isEmpty, !initialBottomApplied else { return }
                    initialBottomApplied = true
                    if following && questionTarget == nil { position.scrollTo(id: "tot.transcript.end", anchor: .bottom) }
                }
                // A notification opens its request in the composer dock; the reader's place is unchanged.
                .onChange(of: questionTarget, initial: true) { _, key in
                    if let key { dockFocus = key; questionTarget = nil }
                }
                .onChange(of: rows.last?.id) { _, last in
                    if let outgoing = store.lastOutgoingMessageId, last == "message:\(outgoing)" { return }
                    if following && !userScrolling { position.scrollTo(id: "tot.transcript.end", anchor: .bottom) }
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
                    position.scrollTo(id: "tot.transcript.end", anchor: .bottom)
                }
                .dismissKeyboardOnScroll()

                .overlay(alignment: .top) { connectionNotice.padding(.top, 4) }
                .scrollEdgeEffectStyle(.soft, for: .top)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    let docked = store.dockedRequests(for: nil)
                    VStack(spacing: 8) {
                        ErrorBanner()
                        VStack(spacing: 6) {
                            AgentsBar(maxListHeight: min(256, max(72, geometry.size.height * 0.3)))
                            if !docked.isEmpty {
                                // Bounded by the room above the keyboard; the transcript keeps a readable strip.
                                RequestDock(requests: docked, maxHeight: min(520, max(200, geometry.size.height * 0.6)),
                                            openThread: { worker, key in workerQuestion = key; openWorker = worker },
                                            focus: $dockFocus)
                            }
                            ComposerView(maxEditorLines: max(1, min(8, Int(min(208, geometry.size.height * 0.32) / editorLineHeight))))
                        }
                    }
                    .frame(maxWidth: 736).frame(maxWidth: .infinity)
                    .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 8)
                    .fixedSize(horizontal: false, vertical: true)
                    // Activity and requests arrive and leave in one transaction with the transcript inset:
                    // a following reader stays on the latest message, a history reader keeps their place.
                    .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: DockLayout(store: store, requests: docked))
                    .anchorPreference(key: ComposerBounds.self, value: .bounds) { $0 }
                }
                .overlayPreferenceValue(ComposerBounds.self) { anchor in
                    if let anchor {
                        GeometryReader { surface in
                            JumpToLatestButton(visible: initialBottomApplied && !following && !atEnd) {
                                following = true
                                proxy.scrollTo("tot.transcript.end", anchor: .bottom)
                            }
                            .position(x: surface.size.width / 2, y: surface[anchor].minY - 25)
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

    @ViewBuilder
    private func rowView(_ row: ConversationRow) -> some View {
        switch row {
        case .day(let date): DayMarker(date: date)
        case .user(let message): UserMessageView(message: message)
        case .workerResult(let message): ResponseView(workId: nil, messages: [message])
        case .response(let workId, let messages): ResponseView(workId: workId, messages: messages)
        case .workLog(let workId): WorkLogRowView(workId: workId)
        case .task(let id): ConversationTaskCard(taskID: id)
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
    @ViewBuilder
    private var connectionNotice: some View {
        if store.reconnectingConversation {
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

}



/// What changes the height of the dock above the composer, apart from typing.
private struct DockLayout: Equatable {
    let activity: Bool
    let requests: [String]
    @MainActor init(store: TotStore, requests: [DockedRequest]) {
        activity = !store.projectActivity.isEmpty || store.coordinatorActivityLabel != nil
        self.requests = requests.map(\.id)
    }
}

/// The readable transcript height and how far its end sits below the visible area. Only a height
/// change counts as a change, so scrolling does not invoke the repair.
private struct TranscriptViewport: Equatable {
    let height: CGFloat
    let remaining: CGFloat
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.height == rhs.height }
}

private struct ComposerBounds: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = nextValue() ?? value }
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
