import SwiftUI

struct RootView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var section: TotSection?
    @State private var showPairing = false
    @State private var browser = BrowserModel()
    @State private var showBrowser = false
    @State private var questionTarget: String?
    @State private var activityLink: URL?
    @State private var activityProject: ProjectActivity?
    @State private var notificationRoutine: NativeNotifications.Route?
    @State private var notificationTask: TaskSummary?
    @State private var notificationWorker: WorkerReference?
    @State private var workerQuestion: String?

    var body: some View { content.modifier(CompanionActivity()) }

    private var content: some View {
        NavigationStack {
            if store.connection == nil || store.phase == "Pairing required" || showPairing {
                OnboardingView()
                    .safeAreaInset(edge: .top, spacing: 0) { ErrorBanner().padding(.horizontal, 12) }
                    .toolbar {
                        if showPairing && store.connection != nil {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Back to saved host") { showPairing = false }
                            }
                        }
                    }
            } else if store.state == nil {
                ConnectionStatusView(showPairing: $showPairing)
            } else {
                ConversationView(questionTarget: $questionTarget)
                    .navigationTitle("")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        // Principal centers on the screen, not between the leading and trailing items.
                        ToolbarItem(placement: .principal) {
                            // Draw a slightly larger orb a little lower, inside the original 52pt toolbar footprint.
                            CompanionView()
                                .frame(width: 56, height: 56)
                                .offset(y: 6)
                                .frame(width: 52, height: 52)
                                .contentShape(.rect)
                                // Absorb taps over the decoration before they reach the transcript behind the bar.
                                .onTapGesture { }
                                .accessibilityRepresentation { Text(store.nickname).accessibilityAddTraits(.isHeader) }
                        }.sharedBackgroundVisibility(.hidden)
                        // Hide the bar's automatic capsule so the button's own circle is the only glass.
                        ToolbarItem(placement: .topBarTrailing) {
                            moreMenu
                        }.sharedBackgroundVisibility(.hidden)
                    }
            }
        }
        .sheet(item: $section) { selected in
            NavigationStack {
                destination(selected)
                    .inlineNavigationTitle()
                    .toolbar {
                        if selected != .settings {
                            ToolbarItem(placement: .cancellationAction) { Button("Done") { section = nil } }
                        }
                    }
            }
            .accessibilityAction(.escape) { section = nil }
            .sheetSizing(expandable: selected == .tasks || selected == .terminals, openingHeight: selected == .terminals ? .medium : .fraction(0.68))
        }
        .background { theme.background.ignoresSafeArea() }
        .environment(\.openURL, OpenURLAction { url in
            if BrowserAddress.permits(url) {
                browser.open(url.absoluteString); showBrowser = true
                return .handled
            }
            // System handler for the scanner's Settings URL only. Chat and web links cannot open other schemes.
            if BrowserAddress.isPairingSettingsURL(url) { return .systemAction }
            return .discarded
        })
        .fullScreenCover(isPresented: $showBrowser) { BrowserView(model: browser) }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase != .inactive { store.setForeground(phase == .active) }
            NativeNotifications.shared.lifecycle(active: phase == .active, store: store)
            if phase == .active { openNotification(); openLiveActivity() }
        }
        .sheet(item: $notificationRoutine) { route in
            NavigationStack { NativeRoutines(routineID: route.routineId).toolbar { Button("Done") { notificationRoutine = nil } } }
        }
        .sheet(item: $notificationTask) { task in
            NavigationStack {
                TaskDetailView(taskID: task.id)
                    .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { notificationTask = nil } } }
            }.sheetSizing()
        }
        .sheet(item: $notificationWorker) { worker in
            NavigationStack {
                WorkerThreadView(worker: worker, requestKey: workerQuestion)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { notificationWorker = nil } } }
            }.sheetSizing()
        }
        .sheet(item: $activityProject) { project in
            NavigationStack { ProjectActivityView(group: project) }.sheetSizing()
        }
        .onOpenURL { url in
            guard url.scheme == "tot", url.host == "project" else { return }
            activityLink = url
            openLiveActivity()
        }
        .onChange(of: store.jumpTarget) { _, target in if target != nil { section = nil; notificationTask = nil } }
        .onChange(of: store.composerFocusRequest) { _, _ in section = nil }
        .onChange(of: store.restoredSnapshot) { _, restored in if !restored { openNotification(); openLiveActivity() } }
        .onChange(of: NativeNotifications.shared.route, initial: true) { _, _ in openNotification() }
        .onChange(of: NativeNotifications.shared.token) { _, _ in
            Task { await NativeNotifications.shared.synchronize(store: store, active: scenePhase == .active) }
        }
        .onChange(of: store.phase) { _, phase in
            if phase == "Connected" {
                openNotification(); openLiveActivity()
                Task { await NativeNotifications.shared.synchronize(store: store, active: scenePhase == .active) }
            }
        }
        .onChange(of: store.connection?.deviceId) { _, _ in
            showPairing = false; section = nil; questionTarget = nil; notificationTask = nil; notificationWorker = nil
        }
    }

    @ViewBuilder private var moreMenu: some View {
        #if canImport(UIKit)
        MoreMenuButton(api: store.api) { section = $0 }
            .frame(width: 44, height: 44)
            .glassEffect(.regular.interactive(), in: .circle)
        #else
        Menu {
            Button("Tasks", systemImage: "checklist") { section = .tasks }
                .accessibilityIdentifier("tot.tasks")
            Button("Terminals", systemImage: "terminal") { section = .terminals }
            Button { section = .limits } label: { Label("Provider limits", image: "LimitsChart") }
                .accessibilityIdentifier("tot.limits")
            Button("Settings", systemImage: "gearshape") { section = .settings }
                .accessibilityIdentifier("tot.settings")
        } label: {
            Label("More", systemImage: "ellipsis").labelStyle(.iconOnly)
                .font(.system(size: 15, weight: .medium))
        }
        .tint(.primary).accessibilityIdentifier("tot.menu")
        .frame(width: 44, height: 44)
        .glassEffect(.regular.interactive(), in: .circle)
        #endif
    }

    private func openLiveActivity() {
        guard let url = activityLink, scenePhase == .active, store.phase == "Connected", !store.restoredSnapshot else { return }
        activityLink = nil
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        guard let instance = items?.first(where: { $0.name == "instance" })?.value,
              instance == store.connection?.instanceId,
              let key = items?.first(where: { $0.name == "project" })?.value else { return }
        showBrowser = false; section = nil; notificationTask = nil; notificationWorker = nil; notificationRoutine = nil
        if let group = store.projectActivity.first(where: { $0.id == key }) { activityProject = group }
        else if let task = store.tasks.first(where: { task in
            task.workers.contains { worker in
                let environment = worker.environmentId ?? ""
                if let id = task.projectId { return key == "project:\(environment):\(id)" }
                return key == "thread:\(environment)\u{0}\(worker.threadId)"
            }
        }) { activityProject = nil; notificationTask = task }
        else { activityProject = nil; section = .tasks }
    }

    private func openNotification() {
        guard scenePhase == .active, let route = NativeNotifications.shared.route, let connection = store.connection,
              store.phase == "Connected", !store.restoredSnapshot else { return }
        defer { NativeNotifications.shared.clearRoute() }
        guard route.instanceId == connection.instanceId else {
            store.error = "This notification belongs to a different Tot host."; return
        }
        activityProject = nil; section = nil; showBrowser = false
        notificationTask = nil; notificationWorker = nil; workerQuestion = nil; questionTarget = nil
        notificationRoutine = nil
        if let run = route.routineRunId {
            let row = "routine:\(run)"
            if store.conversationRows.contains(where: { $0.id == row }) { store.jumpTarget = row }
            else { notificationRoutine = route }
            return
        }
        if route.kind == "reply" {
            if let workId = route.workId,
               let message = store.messages.last(where: { $0.role == "assistant" && $0.work_id == workId }) {
                store.jumpTarget = message.id
            }
            return
        }
        if route.kind == "question" {
            if let key = route.requestKey, let pending = store.workerRequests.first(where: { $0.key == key }), let worker = pending.workerReference {
                workerQuestion = key
                notificationWorker = worker
            } else if let key = route.requestKey, store.coordinatorRequests.contains(where: { $0.key == key }) {
                questionTarget = key
            } else if !route.threadId.isEmpty && route.threadId != store.state?.coordinator?.session?.threadId {
                notificationWorker = WorkerReference(threadId: route.threadId, environmentId: route.environmentId, title: "Project work", status: "")
            }
            return
        }
        if let task = store.tasks.first(where: { task in
            route.workId.map { task.workIds.contains($0) || task.id == $0 } == true ||
            task.workers.contains { $0.threadId == route.threadId && $0.environmentId == route.environmentId }
        }) { notificationTask = task }
        else if !route.threadId.isEmpty { notificationWorker = WorkerReference(threadId: route.threadId, environmentId: route.environmentId, title: "Project work", status: "completed") }
        else { section = .tasks }
    }

    @ContentBuilder
    private func destination(_ selected: TotSection) -> some View {
        switch selected {
        case .settings: SettingsView()
        case .tasks: TasksView()
        case .terminals: AgentTerminalsView()
        case .limits: UsageLimitsView()
        }
    }
}

#if canImport(UIKit)
/// UIKit reports `.menuActionTriggered` after the open gesture (tap or VoiceOver activate) and
/// before the menu presents, so the keyboard drops with the menu instead of on a later frame.
private struct MoreMenuButton: UIViewRepresentable {
    let api: BackendClient?
    let select: (TotSection) -> Void

    @MainActor final class Coordinator {
        var api: BackendClient?
        var select: ((TotSection) -> Void)?
        var countRequest: Task<Void, Never>?
    }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIButton {
        var configuration = UIButton.Configuration.plain()
        configuration.image = UIImage(systemName: "ellipsis")
        configuration.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 15, weight: .medium)
        configuration.baseForegroundColor = .label
        configuration.contentInsets = .zero
        let button = UIButton(configuration: configuration)
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.accessibilityLabel = "More"
        button.accessibilityIdentifier = "tot.menu"
        let coordinator = context.coordinator
        func item(_ title: String, _ image: UIImage?, _ id: String, _ section: TotSection) -> UIAction {
            UIAction(title: title, image: image, identifier: UIAction.Identifier(id)) { _ in coordinator.select?(section) }
        }
        func menu(count: Int? = nil) -> UIMenu {
            let terminals = item("Terminals", UIImage(systemName: "terminal"), "tot.terminals", .terminals)
            if let count { terminals.subtitle = "\(count) running" }
            return UIMenu(children: [
                item("Tasks", UIImage(systemName: "checklist"), "tot.tasks", .tasks),
                terminals,
                item("Provider limits", UIImage(named: "LimitsChart"), "tot.limits", .limits),
                item("Settings", UIImage(systemName: "gearshape"), "tot.settings", .settings)
            ])
        }
        button.menu = menu()
        button.addAction(UIAction { [weak button] _ in
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            coordinator.countRequest?.cancel()
            guard let api = coordinator.api else { return }
            coordinator.countRequest = Task { @MainActor [weak button] in
                let count = try? await api.runningTerminalCount()
                guard !Task.isCancelled, coordinator.api === api, let button else { return }
                button.contextMenuInteraction?.updateVisibleMenu { _ in menu(count: count) }
            }
        }, for: .menuActionTriggered)
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        context.coordinator.api = api
        context.coordinator.select = select
    }
}
#endif
