import SwiftUI

struct ConversationView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .callout) private var editorLineHeight: CGFloat = 25
    @ScaledMetric(relativeTo: .footnote) private var activityRowHeight: CGFloat = 44
    // Following pauses only when the reader scrolls away, not when a message grows.
    @State private var following = true
    @State private var userScrolling = false
    @State private var atEnd = true
    @State private var showJump = false
    @State private var initialBottomApplied = false
    @State private var request: PresentedRequest?
    @State private var showDecisions = false
    private let latestAnchor = "tot-conversation-latest"

    private struct PresentedRequest: Identifiable {
        let value: PendingRequest
        let worker: Bool
        var id: String { value.key + (value.schemaHash ?? "") }
    }

    var body: some View {
        GeometryReader { geometry in
            ScrollViewReader { proxy in
                let rows = store.conversationRows
                List {
                    Group {
                        history(proxy: proxy, firstRow: rows.first?.id)
                        if store.state == nil {
                            HStack(spacing: 8) {
                                ProgressView().controlSize(.small)
                                Text("Connecting to \(store.nickname)…")
                            }
                            .font(.tot(.subheadline)).foregroundStyle(TotPalette.mutedForeground)
                            .frame(maxWidth: .infinity).padding(.vertical, 48)
                        } else if rows.isEmpty && store.draft.pending == nil {
                            VStack(spacing: 8) {
                                Text("What are we working on?").font(.tot(.title3, weight: .medium))
                                Text("One continuing conversation with your head developer.")
                                    .font(.tot(.subheadline)).foregroundStyle(TotPalette.mutedForeground)
                            }
                            .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 48)
                        }
                        ForEach(rows) { row in
                            rowView(row).frame(maxWidth: 736).frame(maxWidth: .infinity)
                                .padding(.horizontal, 16).padding(.bottom, 16).id(row.id)
                        }
                        Color.clear.frame(height: 1).id(latestAnchor).accessibilityHidden(true)
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                }
                .listStyle(.plain)
                .environment(\.defaultMinListRowHeight, 0)
                .listRowSpacing(0)
                .scrollContentBackground(.hidden)
                .contentMargins(.horizontal, 0, for: .scrollContent)
                .scrollIndicators(.hidden)
                .onScrollGeometryChange(for: CGSize.self) {
                    CGSize(width: $0.contentSize.height, height: $0.containerSize.height - $0.contentInsets.top - $0.contentInsets.bottom)
                } action: { _, _ in
                    guard following, !userScrolling else { return }
                    Task { @MainActor in
                        await Task.yield()
                        if following && !userScrolling { proxy.scrollTo(latestAnchor, anchor: .bottom) }
                    }
                }
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                // While following, keyboard, dock and streaming size changes keep the end in view;
                // while reading history, nothing moves the reader's place.
                .defaultScrollAnchor(following ? .bottom : .top, for: .sizeChanges)
                .onScrollGeometryChange(for: Bool.self) { geometry in
                    geometry.visibleRect.maxY - geometry.contentInsets.bottom >= geometry.contentSize.height - 40
                } action: { _, end in
                    atEnd = end
                    if end {
                        showJump = false
                        if userScrolling { following = true }
                    } else if userScrolling {
                        following = false
                        showJump = true
                    }
                }
                .onScrollPhaseChange { _, phase in
                    userScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
                    if phase == .idle {
                        if atEnd { following = true; showJump = false }
                        else if !following { showJump = true }
                    }
                }
                .task(id: rows.isEmpty) {
                    guard !rows.isEmpty, !initialBottomApplied else { return }
                    await Task.yield()
                    proxy.scrollTo(latestAnchor, anchor: .bottom)
                    // Let the initial host window finish layout before positioning the transcript.
                    try? await Task.sleep(for: .milliseconds(120))
                    proxy.scrollTo(latestAnchor, anchor: .bottom)
                    initialBottomApplied = true
                }
                .onChange(of: rows.last?.id) { _, _ in
                    if following && !userScrolling { proxy.scrollTo(latestAnchor, anchor: .bottom) }
                }
                .onChange(of: store.jumpTarget) { _, target in
                    // Web `REPLY_JUMP_EVENT`: show the replied response; reading it pauses live follow.
                    guard let target else { return }
                    store.jumpTarget = nil
                    guard let row = rows.first(where: { $0.contains(message: target) }) else { return }
                    following = false; showJump = true
                    withAnimation(reduceMotion ? nil : .snappy) { proxy.scrollTo(row.id, anchor: .top) }
                }
                .onChange(of: store.draft.pending?.id) { _, pending in
                    // The reader's own send always returns to the end, as on the web.
                    guard pending != nil else { return }
                    following = true; showJump = false
                    proxy.scrollTo(latestAnchor, anchor: .bottom)
                }
                .dismissKeyboardOnScroll()

                .overlay(alignment: .top) { connectionNotice.padding(.top, 4) }
                .scrollEdgeEffectStyle(.soft, for: .top)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    VStack(spacing: 8) {
                        ErrorBanner()
                        decisionControl
                        VStack(spacing: 0) {
                            AgentsBar(maxListHeight: min(256, max(72, geometry.size.height * 0.3)))
                                .frame(minHeight: activityRowHeight + 8)
                            ComposerView(maxEditorLines: max(1, min(8, Int(min(208, geometry.size.height * 0.32) / editorLineHeight))))
                        }
                    }
                    .frame(maxWidth: 736).frame(maxWidth: .infinity)
                    .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 8)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, _ in
                        guard following, !userScrolling else { return }
                        Task { @MainActor in
                            await Task.yield()
                            if following && !userScrolling { proxy.scrollTo(latestAnchor, anchor: .bottom) }
                        }
                    }
                    .overlay(alignment: .top) {
                        if initialBottomApplied && showJump {
                            Button {
                                following = true
                                showJump = false
                                withAnimation(reduceMotion ? nil : .smooth(duration: 0.35)) {
                                    proxy.scrollTo(latestAnchor, anchor: .bottom)
                                }
                            } label: {
                                Image(systemName: "arrow.down").font(.tot(.subheadline, weight: .medium))
                                    .frame(width: 44, height: 44).contentShape(.circle)
                            }
                            .buttonStyle(.plain)
                            .glassEffect(.regular.interactive(), in: .circle)
                            .accessibilityLabel("Scroll to latest message")
                            .offset(y: -52)
                        }
                    }
                }
            }
        }
        // A shape-style background stops at the keyboard; this one also fills the keyboard region,
        // so the area around its rounded corners shows the palette rather than the black window.
        // Only the backdrop ignores the keyboard; the transcript and composer still resize above it.
        .background { TotPalette.background.ignoresSafeArea() }
        .sheet(item: $request) { item in NavigationStack { RequestView(request: item.value, worker: item.worker) }.sheetSizing() }
        .sheet(isPresented: $showDecisions) { NavigationStack { DecisionsView() }.sheetSizing() }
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
                    if let firstRow { proxy.scrollTo(firstRow, anchor: .top) }
                }
            } label: {
                HStack(spacing: 6) {
                    if store.busy { ProgressView().controlSize(.mini) }
                    Text(store.busy ? "Loading earlier messages…" : "Load earlier messages")
                }
                .font(.tot(.footnote)).frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.plain).foregroundStyle(TotPalette.mutedForeground)
            .disabled(store.busy).padding(.bottom, 8)
        }
    }

    /// Truthful stream state while the transcript stays visible (web "Reconnecting…" notice).
    @ViewBuilder
    private var connectionNotice: some View {
        if let notice = store.connectionNotice {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(notice)
                    if let synced = store.lastSynced {
                        Text("Updated \(Text(synced, style: .relative)) ago").foregroundStyle(TotPalette.mutedForeground)
                    }
                }
                if store.phase != "Pairing required" {
                    Button("Retry") { store.reconnect() }.fontWeight(.medium).frame(minHeight: 32)
                }
            }
            .font(.tot(.caption))
            .padding(.horizontal, 12).padding(.vertical, 6)
            .glassEffect(.regular, in: .capsule)
            .accessibilityElement(children: .combine)
        }
    }

    // Adapted from web pending-input dock: one request opens directly; several open the full queue.
    @ViewBuilder
    private var decisionControl: some View {
        let open = store.coordinatorRequests.map { ($0, false) } + store.workerRequests.map { ($0, true) }
        if let first = open.first {
            let pending = first.0
            Button {
                if open.count == 1 { request = PresentedRequest(value: pending, worker: first.1) } else { showDecisions = true }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "questionmark.bubble").foregroundStyle(TotPalette.waiting)
                    Text(open.count == 1 ? pending.heading : "\(open.count) open decisions").lineLimit(1)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.tot(.caption, weight: .medium)).foregroundStyle(TotPalette.mutedForeground)
                }
                .font(.tot(.subheadline)).padding(.horizontal, 14).frame(minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .background(TotPalette.card, in: .rect(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(TotPalette.border) }
            .accessibilityHint(open.count == 1 ? "Opens the request" : "Opens all waiting decisions")
        }
    }
}



/// Web `Marker` separator: a centered day label between hairlines.
private struct DayMarker: View {
    let date: Date

    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(TotPalette.border).frame(height: 1)
            Text(label).font(.tot(.caption)).foregroundStyle(TotPalette.mutedForeground).fixedSize()
            Rectangle().fill(TotPalette.border).frame(height: 1)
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
