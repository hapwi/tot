import SwiftUI

struct RootView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.layoutDirection) private var direction
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var section: TotSection?
    @State private var showPairing = false
    @State private var browser = BrowserModel()
    @State private var showBrowser = false
    /// Keep Rune mounted after first opening Channels so project drafts survive a trip home.
    @State private var workspaceOpened = false
    @State private var workspaceVisible = false
    @State private var channelsRequest = 0
    @State private var channelsOpen = false
    @State private var runeUnavailable: ObjectIdentifier?
    @State private var channelThread: WorkerReference?
    @State private var questionTarget: String?
    @State private var activityLink: URL?
    @State private var activityProject: ProjectActivity?
    @State private var notificationRoutine: NativeNotifications.Route?
    @State private var notificationWorker: WorkerReference?
    @State private var workerQuestion: String?
    @State private var voice = LiveVoice()

    var body: some View {
        ZStack(alignment: direction == .leftToRight ? .leading : .trailing) {
            content.accessibilityHidden(channelsOpen)
            if channelsOpen {
                Color.black.opacity(0.22).ignoresSafeArea()
                    .onTapGesture { setChannelsOpen(false) }
                    .accessibilityHidden(true)
                    .transition(.opacity)
                GeometryReader { proxy in
                    ChannelsDrawer(
                        workspaceUnavailable: runeUnavailable != nil,
                        close: { setChannelsOpen(false) },
                        retry: { runeUnavailable = nil; store.reconnect() },
                        main: { setChannelsOpen(false); showChat() },
                        inFlight: { setChannelsOpen(false); section = .inFlight },
                        usage: { setChannelsOpen(false); section = .limits },
                        settings: { setChannelsOpen(false); section = .settings },
                        openChannel: { channel in setChannelsOpen(false); channelThread = channel }
                    )
                    .frame(width: min(320, proxy.size.width * 0.84))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .frame(maxWidth: .infinity, maxHeight: .infinity,
                           alignment: direction == .leftToRight ? .leading : .trailing)
                }
                .transition(reduceMotion ? .opacity : .move(edge: direction == .leftToRight ? .leading : .trailing))
            }
        }
        .simultaneousGesture(DragGesture(minimumDistance: 18).onEnded(handleChannelSwipe))
        .modifier(CompanionActivity())
    }

    private func setChannelsOpen(_ open: Bool) {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.23)) { channelsOpen = open }
    }

    private func handleChannelSwipe(_ value: DragGesture.Value) {
        let horizontal = value.translation.width
        guard abs(horizontal) > abs(value.translation.height) * 1.5 else { return }
        if channelsOpen && horizontal < -32 {
            setChannelsOpen(false)
        } else if !channelsOpen && !workspaceVisible && store.connection != nil && !showPairing
                    && store.phase != "Pairing required" && value.startLocation.x <= 25 && horizontal > 36 {
            openChannels()
        }
    }

    private var channelButton: some View {
        Button(action: openChannels) { Label("Channels", totIcon: .sidebar) }
            .accessibilityIdentifier("tot.channels")
    }

    private var sessionID: ObjectIdentifier? { store.api.map(ObjectIdentifier.init) }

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
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) { channelButton }
                        ToolbarItem(placement: .topBarTrailing) { moreMenu(includeNativeChat: false) }
                    }
            } else {
                ZStack {
                    if let api = store.api, runeAvailable, workspaceOpened {
                        runeWorkspace(api)
                            .opacity(workspaceVisible ? 1 : 0)
                            .allowsHitTesting(workspaceVisible)
                            .accessibilityHidden(!workspaceVisible)
                    }
                    if !workspaceVisible {
                        conversation.toolbar {
                            ToolbarItem(placement: .topBarLeading) { channelButton }
                        }
                    }
                }
                .toolbar(workspaceVisible ? .hidden : .visible, for: .navigationBar)
            }
        }
        .sheet(item: $channelThread) { thread in
            NavigationStack {
                WorkerThreadView(worker: thread)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Done") { channelThread = nil }
                        }
                    }
            }
            .sheetSizing(expandable: true)
        }
        .id(sessionID)
        .sheet(item: $section) { selected in
            NavigationStack {
                destination(selected)
                    .inlineNavigationTitle()
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Done") { section = nil } }
                    }
            }
            .accessibilityAction(.escape) { section = nil }
            .sheetSizing(expandable: selected == .threads || selected == .terminals, openingHeight: selected == .terminals ? .medium : .fraction(0.68))
        }
        .background { theme.background.ignoresSafeArea() }
        .environment(\.openURL, OpenURLAction { url in
            if BrowserAddress.permits(url) {
                browser.open(url.absoluteString)
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { showBrowser = true }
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
        .onChange(of: store.jumpTarget) { _, target in if target != nil { showChat(); section = nil } }
        .onChange(of: store.composerFocusRequest) { _, _ in showChat(); section = nil }
        .onChange(of: store.restoredSnapshot) { _, restored in if !restored { openNotification(); openLiveActivity() } }
        .onChange(of: NativeNotifications.shared.route, initial: true) { _, _ in openNotification() }
        .onChange(of: NativeNotifications.shared.token) { _, _ in
            Task { await NativeNotifications.shared.synchronize(store: store, active: scenePhase == .active) }
        }
        .onChange(of: store.phase) { _, phase in
            if phase == "Pairing required" { clearHostNavigation() }
            if phase == "Connected" {
                openNotification(); openLiveActivity()
                Task { await NativeNotifications.shared.synchronize(store: store, active: scenePhase == .active) }
            }
        }
        .onChange(of: sessionID) { _, _ in clearHostNavigation() }
        #if DEBUG
        .task { if ProcessInfo.processInfo.environment["TOT_UI_VOICE_FIXTURE"] == "1" { voice.showFixture() } }
        #endif
    }

    private var runeAvailable: Bool {
        store.api.map { ObjectIdentifier($0) != runeUnavailable && RuneWorkspaceView.canOpen($0.record) } ?? false
    }

    private func openChannels() {
        if runeAvailable && store.state != nil {
            channelsRequest &+= 1
            workspaceOpened = true
            workspaceVisible = true
        } else {
            setChannelsOpen(true)
        }
    }

    /// Brings the native conversation and Liquid Glass composer forward.
    private func showChat() {
        setChannelsOpen(false)
        workspaceVisible = false
    }

    private var conversation: some View {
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
                if let api = store.api, api.record.canChat, !voice.active {
                    ToolbarItem(placement: .topBarTrailing) {
                        LiveVoiceButton { voice.start(api: api) }
                    }.sharedBackgroundVisibility(.hidden)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    moreMenu(includeNativeChat: false)
                }.sharedBackgroundVisibility(.hidden)
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if let api = store.api {
                    LiveVoiceBar(voice: voice) { voice.start(api: api) }
                        .padding(.horizontal, 12)
                        .padding(.bottom, 6)
                }
            }
    }

    private func runeWorkspace(_ api: BackendClient) -> some View {
        // Rune owns the opaque conversation and navigation. Glass controls stay in the
        // system safe area over the reserved header band, and call status has its own row.
        VStack(spacing: 0) {
            LiveVoiceBar(voice: voice) { voice.start(api: api) }
                .padding(.horizontal, 12)
                .padding(.bottom, voice.active || voice.endedReason != nil ? 4 : 0)
            ZStack(alignment: .topTrailing) {
                RuneWorkspaceView(connection: api.record, visible: scenePhase == .active
                    && !channelsOpen && !showBrowser && !showPairing && section == nil
                    && workspaceVisible && channelThread == nil && activityProject == nil
                    && notificationRoutine == nil && notificationWorker == nil,
                    channelsRequest: channelsRequest,
                    openSection: { destination in
                        guard store.api === api else { return }
                        section = destination
                    }, openMain: { if store.api === api { showChat() } }) {
                    guard store.api === api else { return }
                    runeUnavailable = ObjectIdentifier(api)
                    workspaceOpened = false
                    workspaceVisible = false
                    setChannelsOpen(true)
                }
                .ignoresSafeArea(.container, edges: .bottom)
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        if api.record.canChat && !voice.active {
                            LiveVoiceButton { voice.start(api: api) }
                        }
                        moreMenu(includeNativeChat: true)
                    }
                }
                .padding(.top, 8)
                .padding(.horizontal, 14)
            }
        }
    }

    private func clearHostNavigation() {
        voice.cancel()
        voice.endedReason = nil
        workspaceVisible = false
        workspaceOpened = false
        channelsRequest = 0
        channelsOpen = false
        channelThread = nil
        runeUnavailable = nil
        showPairing = false
        section = nil
        questionTarget = nil
        notificationWorker = nil
        workerQuestion = nil
        notificationRoutine = nil
        activityProject = nil
        store.jumpTarget = nil
        showBrowser = false
        if browser.started { browser.stop() }
        browser = BrowserModel()
    }

    @ViewBuilder private func moreMenu(includeNativeChat: Bool) -> some View {
        let openNativeChat: (() -> Void)? = includeNativeChat ? { showChat() } : nil
        #if canImport(UIKit)
        MoreMenuButton(api: store.api, onOpenNativeChat: openNativeChat) { section = $0 }
            .frame(width: 44, height: 44)
            .glassEffect(.regular.interactive(), in: .circle)
        #else
        Menu {
            if let openNativeChat {
                Button(action: openNativeChat) { Label("Tot chat", totIcon: .chat) }
                    .accessibilityIdentifier("tot.native-chat")
            }
            Button { section = .threads } label: { Label("Threads", totIcon: .threads) }
                .accessibilityIdentifier("tot.threads")
            Button { section = .terminals } label: { Label("Terminals", totIcon: .terminal) }
            Button { section = .limits } label: { Label("Provider limits", image: "LimitsChart") }
                .accessibilityIdentifier("tot.limits")
            Button { section = .settings } label: { Label("Settings", totIcon: .settings) }
                .accessibilityIdentifier("tot.settings")
        } label: {
            Label("More", totIcon: .more).labelStyle(.iconOnly)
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
        setChannelsOpen(false)
        showBrowser = false; section = nil; notificationWorker = nil; notificationRoutine = nil
        if let group = store.projectActivity.first(where: { $0.id == key }) { activityProject = group }
        else if key.hasPrefix("thread:") {
            // A thread's own activity, keyed "thread:<environment>\u{0}<thread>", opens that exact thread.
            activityProject = nil
            let parts = key.dropFirst("thread:".count)
                .split(separator: "\u{0}", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
            if parts.count == 2 {
                notificationWorker = store.threadReference(threadId: parts[1], environmentId: parts[0].isEmpty ? nil : parts[0])
            }
        } else { activityProject = nil }
    }

    private func openNotification() {
        guard scenePhase == .active, let route = NativeNotifications.shared.route, let connection = store.connection,
              store.phase == "Connected", !store.restoredSnapshot else { return }
        defer { NativeNotifications.shared.clearRoute() }
        guard route.instanceId == connection.instanceId else {
            store.error = "This notification belongs to a different Tot host."; return
        }
        showChat()
        activityProject = nil; section = nil; showBrowser = false
        notificationWorker = nil; workerQuestion = nil; questionTarget = nil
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
        // A result notification opens the exact thread that produced it.
        if !route.threadId.isEmpty { notificationWorker = store.threadReference(threadId: route.threadId, environmentId: route.environmentId) }
    }

    @ContentBuilder
    private func destination(_ selected: TotSection) -> some View {
        switch selected {
        case .settings: SettingsView()
        case .threads, .inFlight:
            ThreadsView(inFlightOnly: selected == .inFlight)
                .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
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
    let onOpenNativeChat: (() -> Void)?
    let select: (TotSection) -> Void

    @MainActor final class Coordinator {
        var api: BackendClient?
        var onOpenNativeChat: (() -> Void)?
        var select: ((TotSection) -> Void)?
        var countRequest: Task<Void, Never>?
        var count: Int?

        func menu() -> UIMenu {
            func item(_ title: String, _ image: UIImage?, _ id: String, _ section: TotSection) -> UIAction {
                UIAction(title: title, image: image, identifier: UIAction.Identifier(id)) { _ in self.select?(section) }
            }
            let terminals = item("Terminals", TotIcon.terminal.uiImage, "tot.terminals", .terminals)
            terminals.subtitle = count.map { "\($0) running" } ?? "— running"
            var children: [UIMenuElement] = []
            if onOpenNativeChat != nil {
                let nativeChat = UIAction(
                    title: "Tot chat",
                    image: TotIcon.chat.uiImage,
                    identifier: UIAction.Identifier("tot.native-chat")
                ) { _ in self.onOpenNativeChat?() }
                children.append(nativeChat)
            }
            children.append(contentsOf: [
                item("Threads", TotIcon.threads.uiImage, "tot.threads", .threads),
                terminals,
                item("Provider limits", TotIcon.limits.uiImage, "tot.limits", .limits),
                item("Settings", TotIcon.settings.uiImage, "tot.settings", .settings)
            ])
            return UIMenu(children: children)
        }

        func refreshCount(for button: UIButton) {
            guard countRequest == nil, let api else { return }
            countRequest = Task { [weak self, weak button] in
                let count = try? await api.runningTerminalCount()
                guard !Task.isCancelled, let self, self.api === api else { return }
                countRequest = nil
                guard let count, self.count != count else { return }
                self.count = count
                // Use the refreshed value for the next presentation without rebuilding the open popup.
                button?.menu = menu()
            }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIButton {
        var configuration = UIButton.Configuration.plain()
        configuration.image = TotIcon.more.uiImage(20)
        configuration.baseForegroundColor = .label
        configuration.contentInsets = .zero
        let button = UIButton(configuration: configuration)
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.accessibilityLabel = "More"
        button.accessibilityIdentifier = "tot.menu"
        let coordinator = context.coordinator
        coordinator.onOpenNativeChat = onOpenNativeChat
        coordinator.select = select
        button.menu = coordinator.menu()
        button.addAction(UIAction { [weak button] _ in
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            if let button { coordinator.refreshCount(for: button) }
        }, for: .menuActionTriggered)
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        let coordinator = context.coordinator
        let nativeChatChanged = (coordinator.onOpenNativeChat != nil) != (onOpenNativeChat != nil)
        coordinator.onOpenNativeChat = onOpenNativeChat
        coordinator.select = select
        if nativeChatChanged { button.menu = coordinator.menu() }
        guard coordinator.api !== api else { return }
        coordinator.countRequest?.cancel()
        coordinator.countRequest = nil
        coordinator.api = api
        coordinator.count = nil
        button.menu = coordinator.menu()
        coordinator.refreshCount(for: button)
    }
}
#endif
