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
                        ToolbarItem(placement: .topBarLeading) {
                            CompanionView()
                                .frame(width: 44, height: 44)
                                .contentShape(.rect)
                                // Absorb taps over the decoration before they reach the transcript behind the bar.
                                .onTapGesture { }
                                .accessibilityRepresentation { Text(store.nickname).accessibilityAddTraits(.isHeader) }
                        }.sharedBackgroundVisibility(.hidden)
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Tasks", systemImage: "checklist") { section = .tasks }
                                .tint(.primary).accessibilityIdentifier("tot.tasks")
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            limitsButton
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Settings", systemImage: "gearshape") { section = .settings }
                                .tint(.primary).accessibilityIdentifier("tot.settings")
                        }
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
            .sheetSizing(expandable: selected != .settings, openingHeight: selected == .tasks ? .fraction(0.68) : .medium)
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
            showPairing = false; section = nil; questionTarget = nil; notificationTask = nil; notificationWorker = nil
        }
    }

    private var limitsButton: some View {
        Button { section = .limits } label: {
            Label("Provider limits", image: "LimitsChart")
        }
        .labelStyle(.iconOnly)
        .tint(.primary).accessibilityIdentifier("tot.limits")
    }

    private func openNotification() {
        guard let route = NativeNotifications.shared.route, let connection = store.connection,
              store.phase == "Connected", !store.restoredSnapshot else { return }
        defer { NativeNotifications.shared.clearRoute() }
        guard route.instanceId == connection.instanceId else {
            store.error = "This notification belongs to a different Tot host."; return
        }
        section = nil; showBrowser = false
        notificationTask = nil; notificationWorker = nil; workerQuestion = nil; questionTarget = nil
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
        case .limits: UsageLimitsView()
        }
    }
}
