import SwiftUI

/// Web `AgentThreadView`: T3 turn folds over the supported recent-window reads, polled every five
/// seconds while visible. Verified requests are answered through the host.
struct WorkerThreadView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let worker: WorkerReference
    var requestKey: String? = nil
    @State private var dockFocus: String?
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
    @State private var following = true
    @State private var userScrolling = false
    @State private var atEnd = true
    @State private var latestReadable = false
    @State private var dragStart: CGFloat?
    @State private var initialBottomApplied = false
    /// Saved history paints at once; run state comes from the store until this open has read the host.
    @State private var fresh = false

    /// Web `threadDisclosures` and the worker conversation cache: reopening keeps what was read and opened.
    private var cacheKey: String { WorkerThreadCache.key(instance: store.connection?.instanceId ?? "", worker: worker) }
    private var cacheEntry: WorkerThreadCache.Entry {
        WorkerThreadCache.Entry(items: items, page: page, before: before, after: after, expanded: expanded)
    }

    // The reference is a navigation snapshot; the store's agent list is the live status.
    private var agent: Agent? {
        store.agents.first { $0.threadId == worker.threadId && $0.environmentId == worker.environmentId }
    }
    private var activeRunId: String? { fresh || agent?.isExecuting == true ? page?.thread?.activeRunId : nil }
    private var status: String {
        let thread = page?.thread
        let run = page?.recentRuns?.first { $0.runId == (thread?.activeRunId ?? thread?.latestRunId ?? agent?.runId) }
        if !fresh, let agent { return agent.status }
        return run?.status ?? thread?.status ?? agent?.status ?? worker.status
    }
    private var title: String { page?.thread?.title ?? agent?.title ?? worker.title }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                LazyVStack(alignment: .leading, spacing: 24) {
                    historyHeader
                    ForEach(rows) { row in rowView(row).id(row.id) }
                    ForEach((page?.artifacts ?? []).filter { $0.itemId == nil }) {
                        InlineHTMLVisual(reference: $0.visual, storedArtifact: true)
                    }
                }
                .frame(maxWidth: 720).frame(maxWidth: .infinity).padding(.horizontal, 20).padding(.top, 8)
                // The trailing space isn't unread content. Observe the end of the displayed
                // rows separately from the lazy stack's estimated scroll extent.
                Color.clear.frame(height: 1).accessibilityHidden(true)
                    .onScrollVisibilityChange(threshold: 0.5) { latestReadable = $0 }
                Color.clear.frame(height: 15).accessibilityHidden(true)
            }
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden)
        .scrollPosition($position, anchor: .bottom)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(following && !userScrolling ? .bottom : nil, for: .sizeChanges)
        .onScrollGeometryChange(for: WorkerScrollEnd.Changes.self) { geometry in
            WorkerScrollEnd(geometry).changes(dragStart: dragStart)
        } action: { _, next in
            if atEnd != next.atEnd { atEnd = next.atEnd }
            if next.atEnd && !userScrolling && !following { following = true }
            else if !next.atEnd, userScrolling, next.draggedIntoHistory, following {
                following = false
            }
        }
        .onScrollPhaseChange { _, phase, context in
            let wasScrolling = userScrolling
            let end = WorkerScrollEnd(context.geometry)
            if phase == .tracking || (phase == .interacting && dragStart == nil) { dragStart = end.offset }
            userScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
            if phase == .idle {
                dragStart = nil
                if wasScrolling && (end.atEnd || latestReadable) { following = true }
            }
        }
        .task(id: rows.isEmpty) {
            guard !rows.isEmpty, !initialBottomApplied else { return }
            await Task.yield()
            guard !Task.isCancelled else { return }
            initialBottomApplied = true
            if following && !userScrolling { position.scrollTo(edge: .bottom) }
        }
        // The opened question shows expanded in the dock; the transcript keeps its own place.
        .onAppear { if let requestKey { dockFocus = requestKey } }
        .overlay(alignment: .bottom) {
            JumpToLatestButton(visible: initialBottomApplied && !following && !atEnd && !latestReadable) {
                following = true
                withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) { position.scrollTo(edge: .bottom) }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { footer }
        // A question arrives and leaves together with the transcript inset.
        .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: store.dockedRequests(for: worker).map(\.id))
        // Measured outside the inset, so the dock's own height never feeds back into its limit.
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { viewportHeight = $0 }
        .overlay {
            if !loaded {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Reading recent activity…").font(.tot(.subheadline))
                }
                .foregroundStyle(theme.mutedForeground)
                .accessibilityIdentifier("tot.worker-thread.loading")
            }
        }
        .background { theme.background.ignoresSafeArea() }
        .preference(key: FullHeightDetail.self, value: true)
        .navigationTitle(title).inlineNavigationTitle()
        .toolbar {
            // Web header: the thread title, then its project, model and reasoning effort.
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(title).font(.tot(.subheadline, weight: .medium)).lineLimit(1)
                    let detail = [agent?.projectTitle, agent?.model, agent?.reasoning?.label].compactMap { $0 }
                    if !detail.isEmpty {
                        Text(detail.joined(separator: " · ")).font(.tot(.caption2)).foregroundStyle(theme.mutedForeground)
                            .lineLimit(1).truncationMode(.middle)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
            }
        }
        .refreshable { await read() }
        .onChange(of: activeRunId) { _, _ in rebuildRows() }
        .onAppear { if !loaded { restore() } }
        // Web agent-thread: the first read never waits; the repeating refresh pauses in the background.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            if !loaded { restore() }
            await read()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard !Task.isCancelled else { return }
                await read()
            }
        }
    }

    @ViewBuilder
    private var historyHeader: some View {
        VStack(spacing: 10) {
            if page?.thread?.relationshipToParent == "subagent" {
                Text("Subagent · read-only").font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
            }
            if let before, before > 0 {
                Button {
                    following = false
                    Task { await read(older: true) }
                } label: {
                    HStack(spacing: 6) {
                        if readingOlder { ProgressView().controlSize(.mini) }
                        Text("Load earlier activity")
                    }.font(.tot(.footnote)).frame(minHeight: 44)
                }
                .buttonStyle(.plain).foregroundStyle(theme.mutedForeground).disabled(readingOlder)
            }
            if loaded && items.isEmpty && error == nil && !store.workerRequests.contains(where: { $0.belongs(to: worker) }) {
                Text("No messages in this thread yet.").font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                    .padding(.vertical, 24)
            }
        }
        .frame(maxWidth: .infinity)
    }

    /// Web footer: provider, model and project, then status and the read-only marker.
    private var footer: some View {
        let docked = store.dockedRequests(for: worker)
        return VStack(spacing: 0) {
            DockSlot(present: !docked.isEmpty) {
                RequestDock(requests: docked, maxHeight: min(520, max(200, viewportHeight * 0.6)), focus: $dockFocus)
                    .frame(maxWidth: 720).frame(maxWidth: .infinity)
                    .padding(.horizontal, 12).padding(.bottom, 8)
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
            footerBar
        }
    }

    private var footerBar: some View {
        HStack(spacing: 6) {
            Text([agent?.driverKind, agent?.model, agent?.reasoning?.label, agent?.projectTitle].compactMap { $0 }.joined(separator: " · "))
                .lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 8)
            if agent?.isExecuting == true || status == "running" { ProgressView().controlSize(.mini) }
            Text(status.capitalized).lineLimit(1)
            Text("Read-only")
        }
        .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
        .padding(.horizontal, 20).frame(minHeight: 40)
        .background(alignment: .top) { Rectangle().fill(theme.border).frame(height: 1) }
        .background(theme.background)
    }

    @ViewBuilder
    private func rowView(_ row: WorkerTranscript.Row) -> some View {
        switch row {
        case .message(let item): itemView(item)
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

    @ViewBuilder
    private func itemView(_ item: WorkerTranscript.Item) -> some View {
        let text = (item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if item.isUser, !text.isEmpty || item.nextTextOffset != nil {
            let clamped = item.isTaskUpdate && !expanded.contains(item.id)
            VStack(alignment: .trailing, spacing: 4) {
                if item.isTaskUpdate {
                    Text("Sent by another agent").font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                }
                HStack(spacing: 0) {
                    Spacer(minLength: 32)
                    VStack(alignment: .trailing, spacing: 10) {
                        Text(verbatim: text).modifier(TranscriptBodyStyle()).textSelection(.enabled)
                            .lineLimit(clamped ? 6 : nil).frame(maxWidth: .infinity, alignment: .leading)
                        if item.isTaskUpdate && (text.count > 300 || text.split(separator: "\n").count > 6) {
                            Button(expanded.contains(item.id) ? "Show less" : "Show full message") { toggle(item.id) }
                                .font(.tot(.caption)).foregroundStyle(theme.mutedForeground).buttonStyle(.plain)
                        }
                        moreText(item)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16).padding(.vertical, 12)
                    .background(theme.muted,
                                in: UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18, bottomTrailingRadius: 6, topTrailingRadius: 18))
                }
            }
        } else if item.isAssistant {
            VStack(alignment: .leading, spacing: 6) {
                ResultMarkdown(text: text).foregroundStyle(theme.foreground.opacity(0.9))
                moreText(item)
            }
        } else if !item.isUser {
            activityView(item, text: text)
        }
    }

    private func activityView(_ item: WorkerTranscript.Item, text: String) -> some View {
        let open = expanded.contains(item.id)
        return VStack(alignment: .leading, spacing: 6) {
            Button { if !text.isEmpty { toggle(item.id) } } label: {
                HStack(spacing: 8) {
                    Group {
                        if item.running { ProgressView().controlSize(.mini) }
                        else if item.failed { Image(systemName: "exclamationmark.circle").foregroundStyle(theme.destructive) }
                        else {
                            Image(systemName: item.type == "command_execution" ? "terminal"
                                  : item.type == "file_change" ? "pencil.line"
                                  : item.type == "reasoning" ? "brain" : "wrench")
                        }
                    }.frame(width: 16)
                    Text(WorkerTranscript.label(item)).lineLimit(1)
                        .foregroundStyle(item.failed ? theme.destructive : theme.foreground.opacity(0.85))
                    if !text.isEmpty {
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
            .disabled(text.isEmpty)
            if open {
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: text).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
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

    private func restore() {
        guard let cached = WorkerThreadCache.entry(cacheKey) else { return }
        items = cached.items; page = cached.page; before = cached.before; after = cached.after
        expanded = cached.expanded; loaded = true
        rebuildRows()
    }

    private var threadQuery: String { WorkerThreadCache.query(worker) }

    /// The first read takes the recent window; later reads continue after the last position seen, so
    /// polls never leave a gap and never drop older pages or text the reader already expanded.
    private func read(older: Bool = false) async {
        guard let api = store.api, !reading else { return }
        reading = true; defer { reading = false }
        if older { readingOlder = true }
        defer { if older { readingOlder = false } }
        do {
            let suffix = older ? "&beforePosition=\(before ?? 0)" : after.map { "&afterPosition=\($0)" } ?? "&window=recent"
            let next: WorkerTranscript.Page = try await api.get("/api/agent?threadId=\(threadQuery)\(suffix)")
            let updated = merge(next.items)
            if older || after == nil { before = next.historyBefore }
            if !older, let last = next.items.last?.position { after = max(0, last - 1) }
            let pageChanged = page == nil || (!older && (page?.thread != next.thread ||
                page?.recentRuns != next.recentRuns || page?.artifacts != next.artifacts))
            if pageChanged { page = next }
            loaded = true
            fresh = true
            error = nil
            if updated || pageChanged {
                rebuildRows()
                WorkerThreadCache.store(cacheEntry, key: cacheKey)
            }
        } catch is CancellationError {
        } catch {
            loaded = true
            self.error = error.localizedDescription
        }
    }

    private func rebuildRows() {
        rows = WorkerTranscript.rows(items, runs: page?.recentRuns ?? [], activeRunId: activeRunId,
            artifacts: page?.artifacts ?? [], projectBot: worker.threadId.hasPrefix("tot-project-bot:"))
    }

    private func merge(_ incoming: [WorkerTranscript.Item]) -> Bool {
        guard !incoming.isEmpty else { return false }
        var byID = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, next in next })
        for var item in incoming {
            if let existing = byID[item.id], let kept = existing.text, let fresh = item.text,
               item.nextTextOffset != nil, kept.count > fresh.count, kept.hasPrefix(fresh) {
                item.text = kept
                item.nextTextOffset = existing.nextTextOffset
            }
            byID[item.id] = item
        }
        let next = byID.values.sorted { ($0.position ?? 0) < ($1.position ?? 0) }
        guard items != next else { return false }
        items = next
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

private struct WorkerScrollEnd {
    let offset: CGFloat
    let atEnd: Bool

    struct Changes: Equatable {
        let atEnd: Bool
        let draggedIntoHistory: Bool
    }

    func changes(dragStart: CGFloat?) -> Changes {
        Changes(atEnd: atEnd, draggedIntoHistory: dragStart.map { offset < $0 - 2 } ?? false)
    }

    init(_ geometry: ScrollGeometry) {
        let bottom = max(-geometry.contentInsets.top,
            geometry.contentSize.height + geometry.contentInsets.bottom - geometry.containerSize.height)
        offset = min(geometry.contentOffset.y, bottom)
        atEnd = offset >= bottom - 18 // 16 points after the last row, plus rounding.
    }
}
