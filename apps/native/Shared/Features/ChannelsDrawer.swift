import SwiftUI
import UIKit

/// The phone navigation uses native scrolling while its parent keeps
/// the current chat, draft and keyboard scroll position mounted beneath this panel.
struct ChannelsDrawer: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var progress: CGFloat
    let width: CGFloat
    let close: () -> Void
    let restore: () -> Void
    let main: () -> Void
    let openMessage: (String) -> Void
    let openWorker: (WorkerReference) -> Void
    let usage: () -> Void
    let terminals: () -> Void
    let chats: () -> Void
    let personas: () -> Void
    let settings: () -> Void
    let openChannel: (TotStore.PhoneChannel) -> Void
    let activeChannel: String?
    let openingFolders: [ProjectFolder]
    @State private var projectEntry: NativeProjects.Entry?
    @State private var pinning = false
    @State private var pinError: String?
    @State private var projectsExpanded = false
    @AppStorage("channels.runningExpanded") private var runningExpanded = true
    @AppStorage("channels.finishedExpanded") private var finishedExpanded = false
    @State private var unreadChats = false
    @State private var query = ""
    @State private var searching = false
    @FocusState private var searchFocused: Bool
    @State private var matches: [MessageMatch] = []
    @State private var searched = ""
    @State private var refreshedFolders: [ProjectFolder]?
    @Environment(\.dynamicTypeSize) private var textSize

    private let sideInset: CGFloat = 16

    private var offline: Bool {
        store.api == nil || store.phase != "Connected" || store.restoredSnapshot
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            let activity = drawerActivity
            VStack(spacing: 0) {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if offline {
                            HStack(spacing: 10) {
                                ProgressView().controlSize(.small).accessibilityHidden(true)
                                Text(store.hostUpdateTitle ?? "Reconnecting to Tot…")
                                    .font(.footnote)
                                    .accessibilityIdentifier("tot.channels.reconnecting")
                            }
                            .foregroundStyle(.secondary)
                            .padding(10)
                        }
                        if searching {
                            if query.isEmpty {
                                ContentUnavailableView("Search projects, workers and messages", systemImage: "magnifyingglass")
                            } else { projects() }
                        } else {
                            shortcuts
                            projects(reserveActivity: !activity.running.isEmpty || !activity.extra.isEmpty)
                            runningTasks(activity)
                        }
                    }
                    .padding(.top, 18)
                    .padding(.horizontal, sideInset)
                    .padding(.bottom, 8)
                }
                .id(searching)
                .clipped()
                .scrollIndicators(.hidden)
                .scrollDismissesKeyboard(.interactively)
                .accessibilityIdentifier("tot.channels.projects")
                if !searching {
                    VStack(spacing: 0) {
                        finishedTasks(activity.finished)
                        TokenUsageView(openUsage: usage)
                    }
                    .padding(.horizontal, sideInset)
                }
            }
            .padding(.bottom, 66)
            .frame(width: width)
            .overlay(alignment: .trailing) {
                if !searching {
                    Button(action: close) {
                        Color.clear.frame(width: sideInset).contentShape(.rect)
                    }
                    .accessibilityLabel("Close channels")
                    .accessibilityIdentifier("tot.channels.close")
                }
            }
            actions
                .padding(.horizontal, 22)
                .padding(.bottom, 8)
        }
        .modifier(DrawerReveal(progress: $progress, width: width))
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
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.channels.drawer")
        .accessibilityAction(.escape) {
            if searching { cancelSearch() } else { close() }
        }
        .gesture(DrawerPan(opening: false, width: width, enabled: !searching,
                           change: { progress = 1 - $0 }, finish: { $0 ? close() : restore() }))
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

    private func cancelSearch() {
        searchFocused = false
        query = ""
        searching = false
    }

    @ViewBuilder private var actions: some View {
        if searching {
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("Search", text: $query)
                        .focused($searchFocused)
                        .accessibilityLabel("Find projects, workers or messages")
                        .accessibilityAddTraits(.isSearchField)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.search)
                    if !query.isEmpty {
                        Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                            .labelStyle(.iconOnly)
                    }
                }
                .padding(.horizontal, 16)
                .frame(minHeight: 48)
                .glassEffect(.regular, in: .capsule)
                utility("Cancel search", symbol: "xmark", id: "cancel-search", action: cancelSearch)
                    .glassEffect(.regular.interactive(), in: .circle)
            }
            .onAppear { searchFocused = true }
        } else {
            HStack(spacing: 8) {
                if store.connection?.scopes.contains("settings:write") == true {
                    Button { projectEntry = .add } label: {
                        ViewThatFits(in: .horizontal) {
                            Label("New project", systemImage: "plus").fixedSize()
                            Label("New project", systemImage: "plus").labelStyle(.iconOnly)
                        }
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 16)
                        .frame(minHeight: 48)
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.primary)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .disabled(offline)
                    .accessibilityIdentifier("tot.channels.add")
                }
                Spacer(minLength: 0)
                HStack(spacing: 6) {
                    utility("Search", symbol: "magnifyingglass", id: "search") { searching = true }
                    utility("Settings", symbol: "gearshape", id: "settings", action: settings)
                }
                .padding(.horizontal, 6)
                .frame(minHeight: 48)
                .glassEffect(.regular, in: .capsule)
            }
        }
    }

    private var shortcuts: some View {
        VStack(spacing: 0) {
            destination("Tot chat", id: "main", selected: activeChannel == nil, action: main) {
                CompanionView().frame(width: 29, height: 29)
            }
            destination("Personas", id: "personas", selected: personaSelected, unread: personaUnread, action: personas) {
                Image(systemName: "person.2")
            }
            if let connection = store.connection, RuneWorkspaceView.canOpen(connection) {
                destination("Chats", id: "chats", unread: unreadChats, action: chats) {
                    Image(systemName: "bubble.left.and.bubble.right")
                }
            }
            destination("Terminals", id: "terminals", action: terminals) {
                Image(systemName: "terminal")
            }
        }
    }

    private var availableTools: [(String, () -> Void)] {
        var tools = [("Tot chat", main), ("Personas", personas), ("Usage", usage),
                     ("Terminals", terminals), ("Settings", settings)]
        if let connection = store.connection, RuneWorkspaceView.canOpen(connection) {
            tools.append(("Chats", chats))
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

    @ViewBuilder private func projects(reserveActivity: Bool = false) -> some View {
        let workersOnly = query.hasPrefix("@")
        let toolsOnly = query.hasPrefix(">")
        let term = String(query.dropFirst(workersOnly || toolsOnly ? 1 : 0)).trimmingCharacters(in: .whitespaces)
        let channels = workersOnly || toolsOnly ? [] : store.drawerProjectChannels(folders: refreshedFolders ?? openingFolders)
            .filter { term.isEmpty || $0.title.localizedStandardContains(term) }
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
                groupLabel("Tools")
                ForEach(tools, id: \.0) { tool in
                    searchResult(tool.0, action: tool.1)
                }
            }
        } else if channels.isEmpty && workers.isEmpty && people.isEmpty && messages.isEmpty && (!offline || !query.isEmpty) {
            if query.isEmpty {
                projectsHeader(count: 0)
                if projectsExpanded {
                    Text("No projects yet").foregroundStyle(.secondary).padding(.horizontal, 10)
                }
            } else if workersOnly || searched == query {
                ContentUnavailableView.search(text: query)
                    .accessibilityIdentifier("tot.channels.no-results")
            }
        } else {
            if !channels.isEmpty {
                if query.isEmpty {
                    projectsHeader(count: channels.count)
                    if projectsExpanded {
                        if reserveActivity {
                            ScrollView {
                                LazyVStack(spacing: 0) { projectRows(channels) }
                            }
                            .containerRelativeFrame(.vertical) { height, _ in
                                let rowHeight: CGFloat = textSize.isAccessibilitySize ? 76 : 48
                                return min(CGFloat(channels.count) * rowHeight, height * 0.5)
                            }
                            .scrollBounceBehavior(.basedOnSize)
                            .accessibilityIdentifier("tot.channels.project-list")
                        } else {
                            projectRows(channels)
                        }
                    }
                } else {
                    groupLabel("Projects")
                    projectRows(channels)
                }
            }
            if !people.isEmpty {
                groupLabel("Personas")
                ForEach(people) { person in
                    searchResult(person.title) { openChannel(person) }
                }
            }
            if !workers.isEmpty {
                groupLabel("Workers")
                ForEach(workers) { worker in
                    workRow(worker, status: worker.status.capitalized)
                }
            }
            if !messages.isEmpty {
                groupLabel("Loaded Tot messages")
                ForEach(messages) { match in
                    searchResult(match.excerpt) { openMessage(match.id) }
                }
            }
        }
    }

    private func searchResult(_ text: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(text).font(.subheadline).multilineTextAlignment(.leading)
                .lineLimit(textSize.isAccessibilitySize ? nil : 3)
                .padding(.horizontal, 10).padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func groupLabel(_ title: String) -> some View {
        Text(title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(theme.mutedForeground)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, 10)
            .frame(minHeight: 34)
            .padding(.top, 10)
    }

    private func disclosure(_ title: String, id: String, count: Int, expanded: Binding<Bool>) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) {
                expanded.wrappedValue.toggle()
            }
        } label: {
            HStack(spacing: 6) {
                Text(title).fontWeight(.semibold)
                Spacer()
                Text(count, format: .number).monospacedDigit().font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("tot.channels." + id + "-count")
                Image(systemName: expanded.wrappedValue ? "chevron.down" : "chevron.forward")
                    .font(.caption2.weight(.semibold)).frame(width: 14)
            }
            .font(.body)
            .foregroundStyle(.primary)
            .padding(.horizontal, 10)
            .padding(.top, 10)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityValue(expanded.wrappedValue ? "Expanded" : "Collapsed")
    }

    private func projectsHeader(count: Int) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) { projectsExpanded.toggle() }
        } label: {
            HStack(spacing: 15) {
                Image(systemName: "folder").frame(width: 25)
                Text("Projects")
                Spacer(minLength: 0)
                Text(count, format: .number).monospacedDigit().font(.subheadline)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("tot.channels.project-count")
                Image(systemName: projectsExpanded ? "chevron.down" : "chevron.forward")
                    .font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
            }
            .font(.title3.weight(.medium))
            .padding(.horizontal, 10)
            .frame(minHeight: 56)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("tot.channels.toggle-projects")
        .accessibilityValue(projectsExpanded ? "Expanded" : "Collapsed")
    }

    private func projectRows(_ channels: [TotStore.DrawerProjectChannel]) -> some View {
        ForEach(channels) { project in
            let route = project.channel
            let unread = project.unread
            destination(project.title, id: "project." + project.id,
                        selected: route != nil && activeChannel == route?.id,
                        unread: unread, working: project.working, pinned: project.pinned, action: {
                if let route { openChannel(route) } else { projectEntry = .settings(project.id) }
            }) {
                ProjectIconView(projectId: project.id, size: 19, name: project.title)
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

    private struct DrawerActivity {
        var running: [(WorkerReference, PersonaActivity.Worker)] = []
        var extra: [Agent] = []
        var finished: [WorkerReference] = []
    }

    private var drawerActivity: DrawerActivity {
        guard !searching, !offline, let environment = store.personaEnvironment else { return DrawerActivity() }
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
        return DrawerActivity(running: running, extra: extra, finished: finished)
    }

    @ViewBuilder private func runningTasks(_ activity: DrawerActivity) -> some View {
        let running = activity.running
        let extra = activity.extra
        if !running.isEmpty || !extra.isEmpty {
            disclosure("Running tasks", id: "running", count: running.count + extra.count, expanded: $runningExpanded)
            if runningExpanded {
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
    }

    @ViewBuilder private func finishedTasks(_ finished: [WorkerReference]) -> some View {
        if !finished.isEmpty {
            disclosure("Finished", id: "finished", count: finished.count, expanded: $finishedExpanded)
            if finishedExpanded {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(finished) { worker in
                            workRow(worker, status: worker.status.capitalized, finished: true)
                        }
                    }
                }
                .frame(height: min(CGFloat(finished.count) * (textSize.isAccessibilitySize ? 76 : 44), 176))
                .scrollBounceBehavior(.basedOnSize)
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
    }

    private func destination<Icon: View>(_ title: String, id: String, selected: Bool = false,
                                        unread: Bool = false, working: Bool = false, pinned: Bool = false,
                                        action: @escaping () -> Void, @ViewBuilder icon: () -> Icon) -> some View {
        let primary = !id.hasPrefix("project.")
        return Button(action: action) {
            HStack(spacing: 15) {
                icon().font(.title3).frame(width: 25).accessibilityHidden(true)
                Text(title)
                    .font(primary ? .title3.weight(.medium) : .body.weight(selected ? .semibold : .regular))
                    .lineLimit(textSize.isAccessibilitySize ? nil : 1)
                Spacer(minLength: 0)
                if working { ProgressView().controlSize(.small).accessibilityLabel("Working") }
                if unread { UnreadIndicator() }
                if pinned {
                    Image(systemName: "pin.fill").font(.caption2)
                        .foregroundStyle(.secondary).accessibilityLabel("Pinned")
                }
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 10)
            .frame(minHeight: primary ? 56 : 48)
            .background {
                if selected && !primary {
                    RoundedRectangle(cornerRadius: 12).fill(.primary.opacity(0.08)).padding(.vertical, 3)
                }
            }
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

// Move the rows and footer as one surface, starting fully beyond the leading edge.
private struct DrawerReveal: ViewModifier {
    @Environment(\.layoutDirection) private var direction
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var progress: CGFloat
    let width: CGFloat

    func body(content: Content) -> some View {
        let travel = (direction == .rightToLeft ? 1.0 : -1.0) * width
        content
            .offset(x: reduceMotion ? 0 : travel * (1 - progress))
            .modifier(DrawerFade(progress: progress, range: reduceMotion ? 0...1 : 0.1...0.44))
    }
}

/// Interpolate the same progress on taps and drags. Obscure the chat before
/// the controls appear over it, and reverse that order on dismissal.
nonisolated struct DrawerFade: ViewModifier, Animatable {
    var progress: CGFloat
    let range: ClosedRange<CGFloat>

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View {
        let fraction = (progress - range.lowerBound) / (range.upperBound - range.lowerBound)
        let t = min(1, max(0, fraction))
        content.opacity(t * t * (3 - 2 * t))
    }
}

struct UnreadIndicator: View {
    var body: some View {
        Circle().fill(Color.accentColor).frame(width: 7, height: 7).accessibilityLabel("Unread")
    }
}

/// Keep the recognizer on its original surface for the entire touch, even as
/// the drawer is mounted above chat. Direction is locked before scrolling begins.
struct DrawerPan: UIGestureRecognizerRepresentable {
    private static let gestureFraction: CGFloat = 0.65
    @Environment(\.layoutDirection) private var direction
    let opening: Bool
    let width: CGFloat
    let enabled: Bool
    let change: (CGFloat) -> Void
    let finish: (Bool) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.cancelsTouchesInView = true
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) {
        context.coordinator.enabled = enabled
        context.coordinator.sign = (direction == .rightToLeft ? -1 : 1) * (opening ? 1 : -1)
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let sign = context.coordinator.sign
        let travel = max(1, width * Self.gestureFraction)
        let distance = pan.translation(in: pan.view?.window).x * sign
        switch pan.state {
        case .began:
            change(0)
        case .changed:
            // The first layout can coalesce several pan events. Interpolate from
            // the edge instead of jumping straight to the latest touch position.
            withAnimation(.interactiveSpring(response: 0.16, dampingFraction: 1)) {
                change(min(1, max(0, distance / travel)))
            }
        case .ended:
            let velocity = pan.velocity(in: pan.view?.window).x * sign
            let projected = distance + velocity * 0.18
            finish(distance > 6 && projected > travel * 0.4)
        case .cancelled, .failed: finish(false)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var enabled = false
        var sign: CGFloat = -1

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard enabled, let pan = gesture as? UIPanGestureRecognizer else { return false }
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
