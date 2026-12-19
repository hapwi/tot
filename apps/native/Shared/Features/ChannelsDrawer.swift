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
        .clipShape(.rect(cornerRadius: 26))
        .shadow(color: .black.opacity(0.14), radius: 16, y: 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.channels.drawer")
        .accessibilityAction(.escape) { close() }
        .gesture(ChannelsDismissPan(direction: direction, close: close))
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

    private var personaSelected: Bool {
        store.phonePersonas.contains { $0.id == activeChannel }
    }

    private var personaUnread: Bool {
        store.phonePersonas.contains { persona in
            store.phonePersonaThreads(persona.id).contains { $0.unread == true }
        }
    }

    @ViewBuilder private var projects: some View {
        let channels = store.drawerProjectChannels(folders: refreshedFolders ?? openingFolders)
            .filter { query.isEmpty || (!query.hasPrefix("@") && !query.hasPrefix(">") && $0.title.localizedStandardContains(query)) }
        let pinned = channels.filter(\.pinned)
        let others = channels.filter { !$0.pinned }
        let workersOnly = query.hasPrefix("@")
        let toolsOnly = query.hasPrefix(">")
        let term = String(query.dropFirst(workersOnly || toolsOnly ? 1 : 0)).trimmingCharacters(in: .whitespaces)
        let workers = query.isEmpty || toolsOnly ? [] : store.searchableWorkers.filter {
            term.isEmpty || $0.title.localizedStandardContains(term) || $0.projectTitle?.localizedStandardContains(term) == true
        }
        let people = query.isEmpty || workersOnly || toolsOnly ? [] : store.phonePersonas.filter {
            $0.title.localizedStandardContains(query)
        }
        let messages = searched == query ? matches : []
        if toolsOnly {
            let tools = [("Usage", usage), ("Terminals", terminals), ("Settings", settings)]
                .filter { term.isEmpty || $0.0.localizedStandardContains(term) }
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
                Section {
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
            let unread = route?.thread.flatMap { store.unreadPersonaReply(in: $0) } != nil
            destination(project.title, id: "project." + project.id,
                        selected: route != nil && activeChannel == route?.id,
                        unread: unread, working: project.working, action: {
                if let route { openChannel(route) }
            }) {
                ProjectIconView(projectId: project.id, size: 28, name: project.title)
            }
            .disabled(route == nil)
        }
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
        if pan.state == .ended && pan.translation(in: pan.view?.window).x * sign > 32 { close() }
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
                let text = message.text
                guard let range = text.localizedStandardRange(of: query) else { continue }
                let start = text.index(range.lowerBound, offsetBy: -32, limitedBy: text.startIndex) ?? text.startIndex
                let snippet = text[start...].prefix(180).replacingOccurrences(of: "\n", with: " ")
                results.append(Self(id: message.id, excerpt: (start == text.startIndex ? "" : "…") + snippet))
            }
        }
        return results
    }
}
