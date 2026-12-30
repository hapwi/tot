import SwiftUI
import UIKit

/// The phone navigation uses native scrolling while its parent keeps
/// the current chat, draft and keyboard scroll position mounted beneath this inset panel.
struct ChannelsDrawer: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @Environment(\.layoutDirection) private var direction
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let close: () -> Void
    let drag: (CGFloat) -> Void
    let cancelDrag: () -> Void
    let main: () -> Void
    let openMessage: (String) -> Void
    let openWorker: (WorkerReference) -> Void
    let usage: () -> Void
    let terminals: () -> Void
    let chats: () -> Void
    let review: () -> Void
    let personas: () -> Void
    let settings: () -> Void
    let openChannel: (TotStore.PhoneChannel) -> Void
    let activeChannel: String?
    let openingFolders: [ProjectFolder]
    @State private var projectEntry: NativeProjects.Entry?
    @State private var pinning = false
    @State private var pinError: String?
    @AppStorage("channels.projectsExpanded") private var projectsExpanded = true
    @AppStorage("channels.runningExpanded") private var runningExpanded = true
    @AppStorage("channels.finishedExpanded") private var finishedExpanded = false
    @State private var unreadChats = false
    @State private var query = ""
    @State private var matches: [MessageMatch] = []
    @State private var searched = ""
    @State private var refreshedFolders: [ProjectFolder]?
    @Environment(\.dynamicTypeSize) private var textSize

    private var offline: Bool {
        store.api == nil || store.phase != "Connected" || store.restoredSnapshot
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            List {
                if offline {
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small).accessibilityHidden(true)
                        Text(store.hostUpdateTitle ?? "Reconnecting to Tot…")
                            .font(.footnote)
                            .accessibilityIdentifier("tot.channels.reconnecting")
                    }
                    .foregroundStyle(.secondary)
                }
                if query.isEmpty {
                    shortcuts
                }
                projects
                if query.isEmpty, !offline { activity }
            }
            .listStyle(.sidebar)
            .scrollContentBackground(.hidden)
            .background(theme.background)
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("tot.channels.projects")
            .listSectionSpacing(8)
            .contentMargins(.vertical, 4, for: .scrollContent)
            .contentMargins(.horizontal, 10, for: .scrollContent)
            Divider().padding(.horizontal, 14)
            HStack(spacing: 4) {
                TokenUsageView(openUsage: usage)
                Spacer(minLength: 0)
                utility("Terminals", symbol: "terminal", id: "terminals", action: terminals)
                utility("Settings", symbol: "gearshape", id: "settings", action: settings)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
        }
        .background(theme.background)
        .sheet(isPresented: Binding(get: { projectEntry != nil }, set: { if !$0 { projectEntry = nil } }),
               onDismiss: {
            refreshedFolders = store.api?.projectFolders.rows
            Task { await store.refreshPhoneActivity() }
        }) {
            if let projectEntry {
                NavigationStack {
                    NativeProjects(entry: projectEntry)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Done") { self.projectEntry = nil }
                            }
                        }
                }.phoneDrawerSurface()
            }
        }
        .alert("Couldn’t update pin", isPresented: Binding(get: { pinError != nil }, set: { if !$0 { pinError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(pinError ?? "") }
        .clipShape(.rect(cornerRadius: 26))
        .shadow(color: .black.opacity(0.14), radius: 16, y: 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.channels.drawer")
        .accessibilityAction(.escape) { close() }
        .gesture(ChannelsDismissPan(direction: direction, close: close, drag: drag, cancelDrag: cancelDrag))
        .task(id: query) {
            let term = query
            guard !term.isEmpty, !term.hasPrefix("@"), !term.hasPrefix(">") else {
                matches = []
                searched = ""
                return
            }
            do { try await Task.sleep(for: .milliseconds(140)) } catch { return }
            let rows = store.conversationRows
            let search = Task.detached(priority: .userInitiated) { MessageMatch.find(term, in: rows) }
            let result = await withTaskCancellationHandler { await search.value } onCancel: { search.cancel() }
            guard !Task.isCancelled, query == term else { return }
            matches = result
            searched = term
        }
        .task(id: scene) {
            guard scene == .active else { return }
            while !Task.isCancelled {
                if let api = store.api, RuneWorkspaceView.canOpen(api.record),
                   let rooms = try? await PhoneRoom.list(api), store.api === api {
                    unreadChats = rooms.contains { $0.unread(api) }
                }
                await store.refreshPhoneActivity()
                try? await Task.sleep(for: .seconds(4))
            }
        }
        .task(id: store.api.map(ObjectIdentifier.init)) {
            guard let api = store.api else { return }
            refreshedFolders = api.projectFolders.rows
            await api.warmProjectFolders()
            guard store.api === api else { return }
            refreshedFolders = api.projectFolders.rows
        }
    }

    private var header: some View {
        HStack(spacing: 0) {
            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                TextField("Search", text: $query)
                    .accessibilityLabel("Find projects, workers or messages")
                    .accessibilityAddTraits(.isSearchField)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                if !query.isEmpty {
                    Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                        .foregroundStyle(.secondary)
                }
            }
            .font(.subheadline)
            .padding(.horizontal, 10)
            .frame(minHeight: 36)
            .background(theme.muted, in: .rect(cornerRadius: 11))
            .padding(.trailing, 4)
            if store.connection?.scopes.contains("settings:write") == true {
                utility("Add project", symbol: "plus", id: "add") { projectEntry = .add }
                    .disabled(offline)
            }
            utility("Close channels", symbol: "xmark", id: "close", action: close)
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.plain)
        .padding(.leading, 14)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
    }

    private var shortcuts: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: textSize.isAccessibilitySize ? 200 : 132), spacing: 4)], spacing: 0) {
            destination("Tot chat", id: "main", selected: activeChannel == nil, action: main) {
                CompanionView().frame(width: 22, height: 22)
            }
            destination("Personas", id: "personas", selected: personaSelected, unread: personaUnread, action: personas) {
                Image(systemName: "person.2")
            }
            if let connection = store.connection, RuneWorkspaceView.canOpen(connection) {
                destination("Chats", id: "chats", unread: unreadChats, action: chats) {
                    Image(systemName: "bubble.left.and.bubble.right")
                }
                destination("Review", id: "review", action: review) {
                    Image(systemName: "checklist")
                }
            }
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
    }

    private var availableTools: [(String, () -> Void)] {
        var tools = [("Tot chat", main), ("Personas", personas), ("Usage", usage),
                     ("Terminals", terminals), ("Settings", settings)]
        if let connection = store.connection, RuneWorkspaceView.canOpen(connection) {
            tools += [("Chats", chats), ("Review", review)]
        }
        return tools
    }

    private var personaSelected: Bool {
        store.phonePersonas.contains { $0.id == activeChannel }
    }

    private var personaUnread: Bool {
        store.phonePersonas.contains { persona in
            store.phonePersonaThreads(persona.id).contains { $0.unread == true }
        }
    }

    @ViewBuilder private var projects: some View {
        let workersOnly = query.hasPrefix("@")
        let toolsOnly = query.hasPrefix(">")
        let term = String(query.dropFirst(workersOnly || toolsOnly ? 1 : 0)).trimmingCharacters(in: .whitespaces)
        let search = MessageQuery(term)
        let channels = workersOnly || toolsOnly ? [] : store.drawerProjectChannels(folders: refreshedFolders ?? openingFolders)
            .filter { term.isEmpty || search.contains($0.title) }
        let pinned = channels.filter(\.pinned)
        let others = channels.filter { !$0.pinned }
        let workers = query.isEmpty || toolsOnly ? [] : store.searchableWorkers.filter {
            term.isEmpty || search.contains($0.title) || $0.projectTitle.map(search.contains) == true
        }
        let people = query.isEmpty || workersOnly || toolsOnly ? [] : store.phonePersonas.filter {
            search.contains($0.title)
        }
        let messages = searched == query ? matches : []
        if toolsOnly {
            let tools = availableTools.filter { term.isEmpty || $0.0.localizedStandardContains(term) }
            if tools.isEmpty {
                ContentUnavailableView.search(text: query)
            } else {
                Section("Tools") {
                    ForEach(tools, id: \.0) { tool in
                        Button(tool.0, action: tool.1)
                    }
                }
            }
        } else if channels.isEmpty && workers.isEmpty && people.isEmpty && messages.isEmpty && (!offline || !query.isEmpty) {
            if query.isEmpty {
                ContentUnavailableView("No projects yet", systemImage: "folder")
            } else if workersOnly || searched == query {
                ContentUnavailableView.search(text: query)
                    .accessibilityIdentifier("tot.channels.no-results")
            }
        } else {
            if !pinned.isEmpty {
                Section("Pinned") { projectRows(pinned) }
            }
            if !others.isEmpty {
                Section(isExpanded: query.isEmpty ? $projectsExpanded : .constant(true)) {
                    projectRows(others)
                } header: {
                    HStack {
                        Text("Projects")
                        Spacer()
                        Text(others.count, format: .number).monospacedDigit()
                            .contentTransition(reduceMotion ? .identity : .numericText())
                            .accessibilityIdentifier("tot.channels.project-count")
                    }
                }
            }
            if !people.isEmpty {
                Section("Personas") {
                    ForEach(people) { person in
                        Button(person.title) { openChannel(person) }
                    }
                }
            }
            if !workers.isEmpty {
                Section("Workers") {
                    ForEach(workers) { worker in
                        Button { openWorker(worker) } label: {
                            VStack(alignment: .leading) {
                                Text(worker.title).lineLimit(2)
                                Text([worker.projectTitle, worker.status.capitalized].compactMap { $0 }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            if !messages.isEmpty {
                Section("Loaded Tot messages") {
                    ForEach(messages) { match in
                        Button { openMessage(match.id) } label: {
                            Text(match.excerpt).lineLimit(3)
                        }
                    }
                }
            }
        }
    }

    private func projectRows(_ channels: [TotStore.DrawerProjectChannel]) -> some View {
        ForEach(channels) { project in
            let route = project.channel
            let unread = project.unread
            destination(project.title, id: "project." + project.id,
                        selected: route != nil && activeChannel == route?.id,
                        unread: unread, working: project.working, action: {
                if let route { openChannel(route) } else { projectEntry = .settings(project.id) }
            }) {
                ProjectIconView(projectId: project.id, size: 22, name: project.title)
            }
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .contextMenu {
                if let route {
                    Button("Open chat", systemImage: "bubble.left") { openChannel(route) }
                    if store.connection?.scopes.contains("chat:write") == true {
                        Button(project.pinned ? "Unpin" : "Pin", systemImage: project.pinned ? "pin.slash" : "pin") {
                            pin(route.id, pinned: !project.pinned)
                        }.disabled(offline || pinning)
                    }
                }
                Button("Copy name", systemImage: "doc.on.doc") { UIPasteboard.general.string = project.title }
                Button("Project settings", systemImage: "gearshape") { projectEntry = .settings(project.id) }
                if store.connection?.scopes.contains("settings:write") == true,
                   (refreshedFolders ?? openingFolders).contains(where: { $0.id == project.id && !$0.remote }) {
                    Button("Remove project…", systemImage: "trash", role: .destructive) {
                        projectEntry = .remove(project.id)
                    }.disabled(offline)
                }
            }
        }
    }

    private func pin(_ id: String, pinned: Bool) {
        guard !pinning, let api = store.api else { return }
        pinning = true
        Task {
            defer { pinning = false }
            do {
                try await api.post("/api/projects/pin", ["id": id, "pinned": pinned])
                if store.api === api { await store.refreshPhoneActivity() }
            } catch {
                if store.api === api { pinError = error.localizedDescription }
            }
        }
    }

    @ViewBuilder private var activity: some View {
        if let environment = store.personaEnvironment {
            let running = store.phoneFlightProjects.flatMap { project in
                project.workers.filter(\.isInFlight).map { worker in
                    (worker.reference(environment: environment, project: project.name), worker)
                }
            }
            let live = Set(running.map { $0.0.id })
            let extra = store.phoneFlightWorkers.filter { !live.contains($0.reference.id) }
            let ongoing = live.union(extra.map { $0.reference.id })
            let finished = store.searchableWorkers.filter {
                !ongoing.contains($0.id) && ["completed", "done", "finished", "failed", "cancelled", "interrupted", "stopped"].contains($0.status)
            }
            if !running.isEmpty || !extra.isEmpty {
                Section("Running tasks (\(running.count + extra.count))", isExpanded: $runningExpanded) {
                    ForEach(running, id: \.0.id) { reference, worker in
                        workRow(reference, status: worker.snooze?.detail ?? worker.statusLabel,
                                started: worker.timing?.endMs == nil ? worker.timing?.startMs : nil,
                                waiting: worker.paused == true || worker.snooze != nil || worker.attention != nil)
                            .contextMenu {
                                Button("Open thread", systemImage: "bubble.left") { openWorker(reference) }
                            } preview: {
                                VStack(alignment: .leading, spacing: 8) {
                                    ProjectWorkerRow(worker)
                                    if let note = worker.preview, !note.isEmpty {
                                        Text(note).font(.footnote).lineLimit(5)
                                    }
                                }
                                .padding().frame(maxWidth: 320)
                            }
                    }
                    ForEach(extra) { agent in
                        workRow(agent.reference, status: agent.activityStatusLabel,
                                waiting: agent.attention != nil || agent.activityStatusLabel == "Paused")
                    }
                }
            }
            if !finished.isEmpty {
                Section("Finished (\(finished.count))", isExpanded: $finishedExpanded) {
                    ForEach(finished) { worker in
                        workRow(worker, status: worker.status.capitalized, finished: true)
                    }
                }
            }
        }
    }

    private func workRow(_ worker: WorkerReference, status: String, started: Double? = nil,
                         waiting: Bool = false, finished: Bool = false) -> some View {
        Button { openWorker(worker) } label: {
            HStack(spacing: 9) {
                Circle().fill(waiting ? theme.waiting : finished ? theme.mutedForeground : theme.settled)
                    .frame(width: 7, height: 7).frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(worker.title).font(.subheadline)
                    Text([worker.projectTitle, status].compactMap { $0 }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(.secondary)
                }
                .lineLimit(textSize.isAccessibilitySize ? nil : 1)
                Spacer(minLength: 0)
                if !waiting, !textSize.isAccessibilitySize, let started,
                   case let date = Date(timeIntervalSince1970: started / 1000), date <= .now {
                    Text(date, style: .timer).font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary).fixedSize()
                }
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
    }

    private func destination<Icon: View>(_ title: String, id: String, selected: Bool = false,
                                        unread: Bool = false, working: Bool = false,
                                        action: @escaping () -> Void, @ViewBuilder icon: () -> Icon) -> some View {
        Button(action: action) {
            HStack(spacing: 9) {
                icon().font(.body).frame(width: 22).accessibilityHidden(true)
                Text(title).font(.subheadline.weight(selected ? .semibold : .regular))
                    .lineLimit(textSize.isAccessibilitySize ? nil : 1)
                Spacer(minLength: 0)
                if working { ProgressView().controlSize(.small).accessibilityLabel("Working") }
                if unread { UnreadIndicator() }
            }
            .foregroundStyle(selected ? Color.accentColor : theme.foreground)
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .background(selected ? Color.accentColor.opacity(0.12) : .clear, in: .rect(cornerRadius: 10))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("tot.channels." + id)
    }

    private func utility(_ title: String, symbol: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.body)
                .frame(width: 44, height: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityIdentifier("tot.channels." + id)
    }
}

struct UnreadIndicator: View {
    var body: some View {
        Circle().fill(Color.accentColor).frame(width: 9, height: 9).accessibilityLabel("Unread")
    }
}

/// Give horizontal dismissal precedence over row taps without taking over vertical scrolling.
private struct ChannelsDismissPan: UIGestureRecognizerRepresentable {
    let direction: LayoutDirection
    let close: () -> Void

    let drag: (CGFloat) -> Void
    let cancelDrag: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.cancelsTouchesInView = true
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) {
        context.coordinator.sign = direction == .rightToLeft ? 1 : -1
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let sign = context.coordinator.sign
        let distance = pan.translation(in: pan.view?.window).x * sign
        switch pan.state {
        case .changed: drag(distance)
        case .ended:
            let velocity = pan.velocity(in: pan.view?.window).x * sign
            if distance > 32 || (distance > 8 && velocity > 450) { close() }
            else { cancelDrag() }
        case .cancelled, .failed: cancelDrag()
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var sign: CGFloat = -1

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let pan = gesture as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view?.window)
            return velocity.x * sign > abs(velocity.y) * 1.5
        }

        func gestureRecognizer(_ gesture: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard let scroll = other.view as? UIScrollView else { return other is UITapGestureRecognizer }
            return other === scroll.panGestureRecognizer
        }
    }
}

private extension MessageMatch {
    nonisolated static func find(_ query: String, in rows: [ConversationRow]) -> [Self] {
        var results: [Self] = []
        let search = MessageQuery(query)
        for row in rows.reversed() {
            guard !Task.isCancelled else { return [] }
            let messages: [ChatMessage]
            switch row {
            case .user(let message), .agent(let message), .workerResult(let message): messages = [message]
            case .response(_, let group), .routine(_, let group): messages = group
            case .day, .workLog, .visual: continue
            }
            for message in messages.reversed() {
                if let match = search.match(message.id, text: message.text) { results.append(match) }
            }
        }
        return results
    }
}

struct ThreadMessageSearch: View {
    enum Source {
        case main([ConversationRow])
        case thread([WorkerTranscript.Row])
    }
    let source: () -> Source
    let cursor: () -> MessageSearchCursor?
    let readEarlier: @MainActor () async -> Bool
    let select: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var matches: [MessageMatch] = []
    @State private var searched = ""
    @State private var batch: UUID?
    @State private var notice: String?
    @State private var nearest: String?
    @FocusState private var focused: Bool

    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                List {
                    if term.isEmpty {
                        Text("Search messages in this conversation.").foregroundStyle(.secondary)
                    } else if searched != term {
                        ProgressView("Searching…")
                    } else {
                        if batch != nil {
                            HStack {
                                ProgressView("Searching earlier messages…")
                                Spacer()
                                Button("Stop") { batch = nil }
                            }
                        } else if cursor() != nil {
                            Button("Search earlier messages", systemImage: "clock.arrow.circlepath") {
                                notice = nil
                                batch = UUID()
                            }
                        }
                        if let notice { Text(notice).foregroundStyle(.secondary) }
                        if matches.isEmpty {
                            if batch == nil {
                                Text(cursor() == nil ? "No matches in this conversation." : "No matches in loaded messages.")
                                    .foregroundStyle(.secondary)
                            }
                        } else {
                            Section("Loaded messages (\(matches.count))") {
                                ForEach(matches) { match in
                                    Button { select(match.id) } label: {
                                        Text(verbatim: match.excerpt).lineLimit(4)
                                    }
                                    .id(match.id)
                                }
                            }
                        }
                    }
                }
                .onChange(of: nearest) { _, id in
                    if let id { proxy.scrollTo(id, anchor: .center) }
                }
            }
            .navigationTitle("Find in conversation")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .searchFocused($focused)
            .onAppear { focused = true }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .task(id: term) {
                batch = nil
                notice = nil
                nearest = nil
                let value = term
                guard !value.isEmpty else { searched = ""; matches = []; return }
                do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
                let result = await find(value)
                guard !Task.isCancelled, term == value else { return }
                matches = result
                searched = value
            }
            .task(id: batch) {
                guard let id = batch else { return }
                await searchEarlier(id: id, value: term)
            }
        }
    }

    private func searchEarlier(id: UUID, value: String) async {
        defer { if batch == id { batch = nil } }
        var scan = EarlierMessageSearch(matches: matches)
        while !Task.isCancelled, batch == id, term == value {
            switch scan.step(matches: matches, cursor: cursor()) {
            case .end: return
            case .found(let hit): nearest = hit; return
            case .limit: notice = "Searched eight pages. Search again to continue."; return
            case .stalled: notice = "Earlier messages couldn’t be loaded. Try again."; return
            case .read: break
            }
            let success = await readEarlier()
            guard !Task.isCancelled, batch == id, term == value else { return }
            let result = await find(value)
            guard !Task.isCancelled, batch == id, term == value else { return }
            matches = result
            if !success { notice = "Earlier messages couldn’t be loaded. Try again."; return }
        }
    }

    private func find(_ value: String) async -> [MessageMatch] {
        let search: Task<[MessageMatch], Never>
        switch source() {
        case .main(let rows):
            search = Task.detached(priority: .userInitiated) { MessageMatch.find(value, in: rows) }
        case .thread(let rows):
            let messages = rows.compactMap { row -> WorkerTranscript.Item? in
                guard case .message(let item) = row else { return nil }
                return item
            }
            search = Task.detached(priority: .userInitiated) {
                var results: [MessageMatch] = []
                let query = MessageQuery(value)
                for item in messages.reversed() {
                    if Task.isCancelled { break }
                    if let text = item.text, let match = query.match(item.id, text: text) {
                        results.append(match)
                    }
                }
                return results
            }
        }
        return await withTaskCancellationHandler { await search.value } onCancel: { search.cancel() }
    }
}
