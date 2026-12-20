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
        NavigationStack {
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
                    Section {
                        destination("Tot chat", id: "main", selected: activeChannel == nil, action: main) {
                            CompanionView().frame(width: 30, height: 30)
                        }
                        destination("Personas", id: "personas", selected: personaSelected,
                                    unread: personaUnread, action: personas) {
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
                }
                projects
                if query.isEmpty {
                    if !offline { activity }
                    if store.connection?.fullControl == true {
                        TokenUsageView(openUsage: usage)
                    }
                }
            }
            .listStyle(.sidebar)
            .scrollContentBackground(.hidden)
            .background(theme.background)
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("tot.channels.projects")
            .navigationTitle("Channels")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: "Find projects, workers or messages")
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .toolbar {
                if store.connection?.scopes.contains("settings:write") == true {
                    ToolbarItem(placement: .primaryAction) {
                        Button("Add project", systemImage: "plus") { projectEntry = .add }
                            .disabled(offline)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Close channels", systemImage: "xmark", action: close)
                        .accessibilityIdentifier("tot.channels.close")
                }
                ToolbarItemGroup(placement: .bottomBar) {
                    utility("Usage", symbol: "chart.bar", id: "usage", action: usage)
                    Spacer()
                    utility("Terminals", symbol: "terminal", id: "terminals", action: terminals)
                    Spacer()
                    utility("Settings", symbol: "gearshape", id: "settings", action: settings)
                }
            }
        }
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
        let channels = workersOnly || toolsOnly ? [] : store.drawerProjectChannels(folders: refreshedFolders ?? openingFolders)
            .filter { term.isEmpty || $0.title.localizedStandardContains(term) }
        let pinned = channels.filter(\.pinned)
        let others = channels.filter { !$0.pinned }
        let workers = query.isEmpty || toolsOnly ? [] : store.searchableWorkers.filter {
            term.isEmpty || $0.title.localizedStandardContains(term) || $0.projectTitle?.localizedStandardContains(term) == true
        }
        let people = query.isEmpty || workersOnly || toolsOnly ? [] : store.phonePersonas.filter {
            $0.title.localizedStandardContains(query)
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
                ProjectIconView(projectId: project.id, size: 28, name: project.title)
            }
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
                        workRow(reference, row: ProjectWorkerRow(worker), note: worker.preview)
                    }
                    ForEach(extra) { agent in
                        workRow(agent.reference, row: ProjectWorkerRow(agent))
                    }
                }
            }
            if !finished.isEmpty {
                Section("Finished (\(finished.count))", isExpanded: $finishedExpanded) {
                    ForEach(finished) { worker in
                        workRow(worker, row: ProjectWorkerRow(worker))
                    }
                }
            }
        }
    }

    private func workRow(_ worker: WorkerReference, row: ProjectWorkerRow, note: String? = nil) -> some View {
        Button { openWorker(worker) } label: {
            VStack(alignment: .leading, spacing: 4) {
                if let project = worker.projectTitle {
                    Text(project).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                }
                row
                if let note, !note.isEmpty {
                    Text(note).font(.footnote).lineLimit(3)
                }
            }.padding(.vertical, 3)
        }.buttonStyle(.plain)
    }

    private func destination<Icon: View>(_ title: String, id: String, selected: Bool = false,
                                        unread: Bool = false, working: Bool = false,
                                        action: @escaping () -> Void, @ViewBuilder icon: () -> Icon) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                icon().font(.title3).frame(width: 30).accessibilityHidden(true)
                Text(title).font(.body.weight(selected ? .semibold : .regular))
                    .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                Spacer(minLength: 0)
                if working { ProgressView().controlSize(.small).accessibilityLabel("Working") }
                if unread { UnreadIndicator() }
                if selected {
                    Image(systemName: "checkmark").font(.footnote.bold()).accessibilityHidden(true)
                }
            }
            .foregroundStyle(selected ? Color.accentColor : theme.foreground)
            .frame(minHeight: 46)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowBackground(RoundedRectangle(cornerRadius: 14).fill(selected ? Color.accentColor.opacity(0.13) : .clear))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("tot.channels." + id)
    }

    private func utility(_ title: String, symbol: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 3) {
                Image(systemName: symbol).font(.body)
                if !textSize.isAccessibilitySize { Text(title).font(.caption2).lineLimit(1) }
            }
            .frame(minWidth: 44, minHeight: 44)
        }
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

private struct MessageMatch: Identifiable, Sendable {
    let id: String
    let excerpt: String

    nonisolated static func find(_ query: String, in rows: [ConversationRow]) -> [Self] {
        var results: [Self] = []
        for row in rows.reversed() {
            guard !Task.isCancelled else { return [] }
            let messages: [ChatMessage]
            switch row {
            case .user(let message), .agent(let message), .workerResult(let message): messages = [message]
            case .response(_, let group), .routine(_, let group): messages = group
            case .day, .workLog, .visual: continue
            }
            for message in messages.reversed() {
                if let match = match(message.id, text: message.text, query: query) { results.append(match) }
            }
        }
        return results
    }

    nonisolated static func match(_ id: String, text: String, query: String) -> Self? {
        guard let range = text.localizedStandardRange(of: query) else { return nil }
        let start = text.index(range.lowerBound, offsetBy: -32, limitedBy: text.startIndex) ?? text.startIndex
        let snippet = text[start...].prefix(180).replacingOccurrences(of: "\n", with: " ")
        return Self(id: id, excerpt: (start == text.startIndex ? "" : "…") + snippet)
    }
}

struct ThreadMessageSearch: View {
    enum Source {
        case main([ConversationRow])
        case thread([WorkerTranscript.Row])
    }
    let source: Source
    let select: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var matches: [MessageMatch] = []
    @State private var searched = ""
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            List {
                if query.isEmpty {
                    Text("Search loaded messages in this conversation.").foregroundStyle(.secondary)
                } else if searched != query {
                    ProgressView("Searching…")
                } else if matches.isEmpty {
                    ContentUnavailableView.search(text: query)
                } else {
                    Section("Loaded messages (\(matches.count))") {
                        ForEach(matches) { match in
                            Button { select(match.id) } label: {
                                Text(verbatim: match.excerpt).lineLimit(4)
                            }
                        }
                    }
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
            .task(id: query) {
                let term = query
                guard !term.isEmpty else { return }
                do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
                let search: Task<[MessageMatch], Never>
                switch source {
                case .main(let rows):
                    search = Task.detached(priority: .userInitiated) { MessageMatch.find(term, in: rows) }
                case .thread(let rows):
                    let messages = rows.compactMap { row -> WorkerTranscript.Item? in
                        guard case .message(let item) = row else { return nil }
                        return item
                    }
                    search = Task.detached(priority: .userInitiated) {
                        var results: [MessageMatch] = []
                        for item in messages.reversed() {
                            if Task.isCancelled { break }
                            if let text = item.text, let match = MessageMatch.match(item.id, text: text, query: term) {
                                results.append(match)
                            }
                        }
                        return results
                    }
                }
                let result = await withTaskCancellationHandler { await search.value } onCancel: { search.cancel() }
                guard !Task.isCancelled, query == term else { return }
                matches = result
                searched = term
            }
        }
    }
}
