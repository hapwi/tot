import SwiftUI

/// Web `AgentThreadView`: T3 turn folds over the supported recent-window reads, polled every five
/// seconds while visible. Verified requests are answered through the host.
struct WorkerThreadView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    let worker: WorkerReference
    var requestKey: String? = nil
    @State private var revealedKey: String?
    @State private var items: [WorkerTranscript.Item] = []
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
    @State private var showJump = false
    @State private var initialBottomApplied = false
    private let latestAnchor = "tot-worker-latest"

    /// Web `threadDisclosures` and the agent thread cache: reopening a thread keeps what was read and opened.
    @MainActor private static var cache: [String: Cached] = [:]
    private struct Cached {
        var items: [WorkerTranscript.Item]
        var page: WorkerTranscript.Page?
        var before: Int?
        var after: Int?
        var expanded: Set<String>
    }
    private var cacheKey: String { "\(store.connection?.instanceId ?? ""):\(worker.environmentId ?? "primary"):\(worker.threadId)" }

    // The reference is a navigation snapshot; the store's agent list is the live status.
    private var agent: Agent? {
        store.agents.first { $0.threadId == worker.threadId && $0.environmentId == worker.environmentId }
    }
    private var activeRunId: String? { page?.thread?.activeRunId }
    private var status: String {
        let thread = page?.thread
        let run = page?.recentRuns?.first { $0.runId == (thread?.activeRunId ?? thread?.latestRunId ?? agent?.runId) }
        return run?.status ?? thread?.status ?? agent?.status ?? worker.status
    }
    private var title: String { page?.thread?.title ?? agent?.title ?? worker.title }

    var body: some View {
        ScrollViewReader { proxy in
            let rows = WorkerTranscript.rows(items, runs: page?.recentRuns ?? [], activeRunId: activeRunId)
            let requests = store.workerRequests.filter { $0.belongs(to: worker) }
            ScrollView {
                VStack(spacing: 0) {
                    LazyVStack(alignment: .leading, spacing: 24) {
                        historyHeader
                        ForEach(rows) { row in rowView(row).id(row.id) }
                        ForEach(requests) { request in
                            RequestView(request: request, worker: true).id(request.key + (request.schemaHash ?? "")).id("request:" + request.key)
                        }
                        ForEach((page?.artifacts ?? []).filter { $0.itemId == nil }) { PublishedResultButton(id: $0.id, title: $0.title, artifact: true) }
                    }
                    .frame(maxWidth: 720).frame(maxWidth: .infinity).padding(.horizontal, 20).padding(.top, 8)
                    Color.clear.frame(height: 16).id(latestAnchor)
                }
            }
            .scrollIndicators(.hidden)
                .scrollPosition($position)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(following ? .bottom : nil, for: .sizeChanges)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentSize.height + geometry.contentInsets.bottom
                    - (geometry.contentOffset.y + geometry.containerSize.height) <= 40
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
                guard !rows.isEmpty, !initialBottomApplied, revealedKey == nil else { return }
                await Task.yield()
                position.scrollTo(edge: .bottom)
                try? await Task.sleep(for: .milliseconds(120))
                guard following else { return }
                position.scrollTo(edge: .bottom)
                initialBottomApplied = true
            }
            .onChange(of: requests.map(\.key), initial: true) { _, keys in
                if let requestKey, revealedKey != requestKey, keys.contains(requestKey) {
                    following = false; initialBottomApplied = true; showJump = true
                    proxy.scrollTo("request:" + requestKey, anchor: .center)
                    revealedKey = requestKey
                } else if following && !userScrolling { position.scrollTo(edge: .bottom) }
            }
            .onChange(of: rows.last?.id) { _, _ in
                if following && !userScrolling { position.scrollTo(edge: .bottom) }
            }
            .overlay(alignment: .bottom) {
                if initialBottomApplied && showJump && !atEnd {
                    Button {
                        following = true
                        showJump = false
                        withAnimation(reduceMotion ? nil : .snappy) { position.scrollTo(edge: .bottom) }
                    } label: {
                        Label("Jump to latest", systemImage: "arrow.down").font(.tot(.footnote, weight: .medium))
                            .padding(.horizontal, 14).frame(height: 36)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .frame(minHeight: 44)
                    .padding(.bottom, 8)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .bottom)))
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: showJump && !atEnd)
            .safeAreaInset(edge: .bottom, spacing: 0) { footer }
        }
        .background(theme.background)
        .preference(key: FullHeightDetail.self, value: true)
        .navigationTitle(title).inlineNavigationTitle()
        .toolbar {
            // Web header: the project, then the thread title.
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(title).font(.tot(.subheadline, weight: .medium)).lineLimit(1)
                    if let project = agent?.projectTitle {
                        Text(project).font(.tot(.caption2)).foregroundStyle(theme.mutedForeground).lineLimit(1)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
            }
        }
        .refreshable { await read() }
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
            if !loaded {
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Reading recent activity…") }
                    .font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground).padding(.vertical, 24)
            } else if items.isEmpty && error == nil && !store.workerRequests.contains(where: { $0.belongs(to: worker) }) {
                Text("No messages in this thread yet.").font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                    .padding(.vertical, 24)
            }
        }
        .frame(maxWidth: .infinity)
    }

    /// Web footer: provider, model and project, then status and the read-only marker.
    private var footer: some View {
        VStack(spacing: 0) {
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
            Text([agent?.driverKind, agent?.model, agent?.projectTitle].compactMap { $0 }.joined(separator: " · "))
                .lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 8)
            if agent?.isExecuting == true || status == "running" { ProgressView().controlSize(.mini) }
            Text(status.capitalized).lineLimit(1)
            if store.connection?.canAnswer != true { Text("Read-only") }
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
        ForEach((page?.artifacts ?? []).filter { $0.itemId != nil && $0.itemId == item.itemId }) { PublishedResultButton(id: $0.id, title: $0.title, artifact: true) }
        let text = (item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if item.isUser {
            let clamped = item.isTaskUpdate && !expanded.contains(item.id)
            VStack(alignment: .trailing, spacing: 4) {
                if item.isTaskUpdate {
                    Text("Sent by another agent").font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                }
                HStack(spacing: 0) {
                    Spacer(minLength: 32)
                    VStack(alignment: .trailing, spacing: 10) {
                        Text(verbatim: text).font(.tot(.subheadline)).lineSpacing(4).textSelection(.enabled)
                            .lineLimit(clamped ? 6 : nil).frame(maxWidth: .infinity, alignment: .leading)
                        if item.isTaskUpdate && (text.count > 300 || text.split(separator: "\n").count > 6) {
                            Button(expanded.contains(item.id) ? "Show less" : "Show full message") { toggle(item.id) }
                                .font(.tot(.caption)).foregroundStyle(theme.mutedForeground).buttonStyle(.plain)
                        }
                        moreText(item)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16).padding(.vertical, 12)
                    .background(item.isTaskUpdate ? theme.muted : store.tintColor.opacity(colorScheme == .dark ? 0.26 : 0.12),
                                in: UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18, bottomTrailingRadius: 6, topTrailingRadius: 18))
                }
            }
        } else if item.isAssistant {
            VStack(alignment: .leading, spacing: 6) {
                MarkdownView(text: text).foregroundStyle(theme.foreground.opacity(0.9))
                moreText(item)
            }
        } else {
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
        following = false
        if expanded.contains(key) { expanded.remove(key) } else { expanded.insert(key) }
        Self.cache[cacheKey, default: Cached(items: items, page: page, before: before, after: after, expanded: [])].expanded = expanded
    }

    private func restore() {
        guard let cached = Self.cache[cacheKey] else { return }
        items = cached.items; page = cached.page; before = cached.before; after = cached.after
        expanded = cached.expanded; loaded = true
    }

    private var threadQuery: String {
        let thread = worker.threadId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        guard let environment = worker.environmentId?.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return thread }
        return thread + "&environmentId=" + environment
    }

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
            merge(next.items)
            if older || after == nil { before = next.historyBefore }
            if !older, let last = next.items.last?.position { after = max(0, last - 1) }
            if !older || page == nil { page = next }
            loaded = true
            error = nil
            Self.cache[cacheKey] = Cached(items: items, page: page, before: before, after: after, expanded: expanded)
        } catch is CancellationError {
        } catch {
            loaded = true
            self.error = error.localizedDescription
        }
    }

    private func merge(_ incoming: [WorkerTranscript.Item]) {
        var byID = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, next in next })
        for var item in incoming {
            if let existing = byID[item.id], let kept = existing.text, let fresh = item.text,
               item.nextTextOffset != nil, kept.count > fresh.count, kept.hasPrefix(fresh) {
                item.text = kept
                item.nextTextOffset = existing.nextTextOffset
            }
            byID[item.id] = item
        }
        items = byID.values.sorted { ($0.position ?? 0) < ($1.position ?? 0) }
    }

    private func expandText(_ item: WorkerTranscript.Item) async {
        guard let api = store.api, let offset = item.nextTextOffset, let itemId = item.itemId, !reading else { return }
        reading = true; defer { reading = false }
        do {
            let id = itemId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
            let next: WorkerTranscript.Page = try await api.get("/api/agent?threadId=\(threadQuery)&itemId=\(id)&textOffset=\(offset)")
            guard let continuation = next.items.first(where: { $0.itemId == itemId }) else {
                throw TotError.message("T3 did not return the requested text continuation.")
            }
            if let index = items.firstIndex(where: { $0.id == item.id }) {
                items[index].text = (items[index].text ?? "") + (continuation.text ?? "")
                items[index].nextTextOffset = continuation.nextTextOffset
                Self.cache[cacheKey]?.items = items
            }
        } catch { self.error = error.localizedDescription }
    }
}
