import SwiftUI

struct RootView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var section: TotSection?
    @State private var showPairing = false
    @State private var browser = BrowserModel()
    @State private var showBrowser = false
    private struct NotificationDecision: Identifiable {
        let request: PendingRequest
        let worker: Bool
        var id: String { request.key }
    }
    @State private var notificationDecision: NotificationDecision?
    @State private var notificationTask: TaskSummary?
    @State private var notificationWorker: WorkerReference?

    var body: some View {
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
                ConversationView()
                    .navigationTitle("")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            HStack(spacing: 7) {
                                CompanionView(working: store.marbleWorking, waiting: store.marbleWaiting)
                                    .frame(width: 32, height: 32)
                                Text(store.nickname).font(.tot(.headline)).lineLimit(1)
                            }
                            .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
                        }.sharedBackgroundVisibility(.hidden)
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Tasks", systemImage: "checklist") { section = .tasks }
                                .accessibilityIdentifier("tot.tasks")
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            Menu {
                                Button("Usage & limits", systemImage: "gauge.with.dots.needle.50percent") { section = .usage }
                                Button("Decisions (\(store.decisionCount))", systemImage: "questionmark.bubble") { section = .decisions }
                                Button("Workers", systemImage: "person.2") { section = .workers }
                                Button("Open web browser", systemImage: "globe") { showBrowser = true }
                                    .accessibilityIdentifier("tot.browser")
                            } label: { Label("More", systemImage: "ellipsis") }
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Settings", systemImage: "gearshape") { section = .settings }
                                .accessibilityIdentifier("tot.settings")
                        }
                    }
            }
        }
        .sheet(item: $section) { selected in
            NavigationStack {
                destination(selected)
                    .inlineNavigationTitle()
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Done") { section = nil }
                        }
                    }
            }
            .sheetSizing()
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
            store.setForeground(phase == .active)
            NativeNotifications.shared.lifecycle(active: phase == .active, store: store)
        }
        .sheet(item: $notificationDecision) { decision in
            NavigationStack {
                RequestView(request: decision.request, worker: decision.worker)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { notificationDecision = nil } } }
            }
        }
        .sheet(item: $notificationTask) { task in
            NavigationStack {
                TaskDetailView(taskID: task.id)
                    .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { notificationTask = nil } } }
            }
        }
        .sheet(item: $notificationWorker) { worker in
            NavigationStack {
                WorkerThreadView(worker: worker)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { notificationWorker = nil } } }
            }
        }
        .onChange(of: store.jumpTarget) { _, target in if target != nil { section = nil; notificationTask = nil } }
        .onChange(of: store.composerFocusRequest) { _, _ in section = nil }
        .onChange(of: NativeNotifications.shared.route) { _, _ in openNotification() }
        .onChange(of: NativeNotifications.shared.token) { _, _ in
            Task { await NativeNotifications.shared.synchronize(store: store, active: scenePhase == .active) }
        }
        .onChange(of: store.phase) { _, phase in
            if phase == "Connected" {
                openNotification()
                Task { await NativeNotifications.shared.synchronize(store: store, active: scenePhase == .active) }
            }
        }
        .onChange(of: store.connection?.deviceId) { _, _ in
            showPairing = false; section = nil; notificationDecision = nil; notificationTask = nil; notificationWorker = nil
        }
    }

    private func openNotification() {
        guard let route = NativeNotifications.shared.route, let connection = store.connection,
              store.phase == "Connected", !store.restoredSnapshot else { return }
        defer { NativeNotifications.shared.clearRoute() }
        guard route.instanceId == connection.instanceId else {
            store.error = "This notification belongs to a different Tot host."; return
        }
        section = nil; showBrowser = false
        notificationTask = nil; notificationWorker = nil; notificationDecision = nil
        if route.kind == "reply" {
            if let workId = route.workId,
               let message = store.messages.last(where: { $0.role == "assistant" && $0.work_id == workId }) {
                store.jumpTarget = message.id
            }
            return
        }
        if route.kind == "question" {
            if let key = route.requestKey,
               let request = (store.coordinatorRequests + store.workerRequests).first(where: { $0.key == key }) {
                notificationDecision = NotificationDecision(request: request, worker: store.workerRequests.contains { $0.key == key })
            } else { section = .decisions }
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
        case .chat: ConversationView()
        case .tasks: TasksView()
        case .decisions: DecisionsView()
        case .workers: ThreadsView()
        case .settings: SettingsView()
        case .usage: UsageLimitsView()
        }
    }
}
