import SwiftUI

struct RootView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var section: TotSection?
    @State private var showPairing = false
    @State private var showingFind = false
    @State private var browser = BrowserModel()
    @State private var showBrowser = false
    @State private var drawerProgress: CGFloat = 0
    @State private var openingByPan = false
    @State private var channelsOpen = false
    @State private var channelsDismissal: UUID?
    @State private var channelsOpeningFolders: [ProjectFolder] = []
    @State private var phoneChannel: TotStore.PhoneChannel?
    @State private var showPhonePersonas = false
    @State private var creatingPersona = false
    @State private var surfaceWidth: CGFloat = 0
    @State private var questionTarget: String?
    @State private var activityLink: URL?
    private enum ActivityDrawerRoute: Identifiable {
        case inFlight(compact: Bool), project(ProjectActivity, team: Bool)

        var id: String {
            switch self {
            case .inFlight: "in-flight"
            case .project(let project, let team): "\(team ? "team" : "project"):\(project.id)"
            }
        }

        var opensCompact: Bool {
            if case .inFlight(let compact) = self { return compact }
            return false
        }
    }
    @State private var activityDrawer: ActivityDrawerRoute?
    @State private var notificationRoutine: NativeNotifications.Route?
    @State private var notificationWorker: WorkerReference?
    @State private var workerQuestion: String?
    @State private var voice = LiveVoice()
    private enum CallPresentation { case closed, fullScreen, compact, closingCompact }
    @State private var callPresentation: CallPresentation = .closed
    @Namespace private var callMotion
    @State private var callStarted = Date.now
    private var callExpanded: Bool { callPresentation == .fullScreen }
    private var callMinimized: Bool { callPresentation == .compact }
    private var callDockClosing: Bool { callPresentation == .closingCompact }
    private var channelsPresented: Bool { channelsOpen || channelsDismissal != nil }

    var body: some View {
        ZStack(alignment: .leading) {
            content
                .environment(\.chatCovered, channelsPresented || callExpanded || showBrowser ||
                    section != nil || showingFind || showPhonePersonas || activityDrawer != nil ||
                    notificationRoutine != nil || notificationWorker != nil)
                .accessibilityHidden(channelsPresented || callExpanded)
                .allowsHitTesting(!channelsPresented && !callExpanded)
            if channelsPresented {
                DrawerBackdrop(progress: $drawerProgress)
                    .ignoresSafeArea()
                    .onTapGesture { closeChannels() }
                    .accessibilityHidden(true)
                    .transition(.identity)
                    .zIndex(1)
                GeometryReader { proxy in
                    let width = proxy.size.width
                    ChannelsDrawer(
                        progress: $drawerProgress, width: width,
                        close: { closeChannels() },
                        restore: { withAnimation(channelsAnimation) { drawerProgress = 1 } },
                        main: { switchChatFromChannels { phoneChannel = nil } },
                        openMessage: { id in switchChatFromChannels {
                            phoneChannel = nil
                            store.jumpTarget = id
                        } },
                        openWorker: { worker in navigateFromChannels {
                            workerQuestion = nil
                            notificationWorker = worker
                        } },
                        usage: { section = .limits },
                        terminals: { navigateFromChannels { section = .terminals } },
                        chats: { navigateFromChannels { section = .chats } },
                        personas: { navigateFromChannels { showPhonePersonas = true } },
                        settings: { section = .settings },
                        openChannel: { channel in
                            warmPhoneChannel(channel)
                            switchChatFromChannels {
                                if phoneChannel?.id != channel.id { phoneChannel = channel }
                            }
                        },
                        activeChannel: phoneChannel?.id,
                        openingFolders: channelsOpeningFolders
                    )
                    .frame(width: width, height: proxy.size.height)
                }
                .accessibilityHidden(!channelsOpen)
                .allowsHitTesting(channelsOpen)
                .transition(.identity)
                .onAppear {
                    guard !openingByPan, channelsOpen else { return }
                    withAnimation(channelsAnimation) { drawerProgress = 1 }
                }
                .zIndex(2)
            }
        }
        .background { theme.background.ignoresSafeArea() }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { surfaceWidth = $0 }
        .gesture(DrawerPan(opening: true, width: surfaceWidth, enabled: canSwipeOpen,
                           change: updateOpening, finish: finishOpening))
        .modifier(CompanionActivity())
        .modifier(ChatPullFeed())
        .task(id: usageClient.map(ObjectIdentifier.init)) {
            if let api = usageClient { await store.usageSnapshot.load(api) }
        }
        .overlay {
            if callExpanded {
                LiveVoiceCallScreen(voice: voice, startedAt: callStarted, motion: callMotion,
                                    minimize: { setCallPresentation(voice.active ? .compact : .closed) },
                                    end: endCall)
                    .transition(reduceMotion ? .identity : .offset(y: 20).combined(with: .opacity))
            }
        }
        .onChange(of: voice.active) { _, active in
            if !active { closeCallPresentation() }
        }
    }

    private var usageClient: BackendClient? {
        guard scenePhase == .active else { return nil }
        return store.usageClient
    }

    private var channelsAnimation: Animation? {
        reduceMotion ? nil : .spring(duration: 0.36, bounce: 0)
    }

    // Switch the underlying conversation in place. Only modal destinations
    // need to wait for the drawer to finish dismissing.
    private func switchChatFromChannels(_ action: () -> Void) {
        guard channelsOpen else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { action() }
        closeChannels()
    }

    private func navigateFromChannels(_ action: @escaping () -> Void) {
        closeChannels(then: action)
    }

    private func closeChannels(then action: (() -> Void)? = nil) {
        guard channelsOpen else { return }
        let dismissal = UUID()
        // Finish sliding the drawer away before presenting a sheet.
        // A host change invalidates both the dismissal and its pending destination.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        channelsDismissal = dismissal
        withAnimation(channelsAnimation, completionCriteria: .logicallyComplete) {
            channelsOpen = false
            drawerProgress = 0
        } completion: {
            guard channelsDismissal == dismissal else { return }
            channelsDismissal = nil
            action?()
        }
    }

    private var canSwipeOpen: Bool {
        !channelsPresented && surfaceWidth > 0 && store.connection != nil &&
            !showPairing && store.phase != "Pairing required" && !callExpanded &&
            !showBrowser && section == nil && !showingFind && !showPhonePersonas &&
            activityDrawer == nil && notificationRoutine == nil && notificationWorker == nil
    }

    private func updateOpening(_ progress: CGFloat) {
        if !openingByPan {
            guard canSwipeOpen else { return }
            openingByPan = true
            prepareChannels()
        }
        drawerProgress = progress
    }

    private func finishOpening(_ commit: Bool) {
        guard openingByPan else { return }
        openingByPan = false
        if commit {
            withAnimation(channelsAnimation) { drawerProgress = 1 }
        } else {
            closeChannels()
        }
    }

    private var personaList: some View {
        List {
            ForEach(store.phonePersonas) { persona in
                let profile = store.personaProfiles[persona.id]
                let threads = store.phonePersonaThreads(persona.id)
                let primary = store.phoneThread(for: persona)?.threadId
                Section {
                    Button {
                        selectPhoneChannel(persona)
                        showPhonePersonas = false
                    } label: {
                        HStack(spacing: 12) {
                            PersonaTile(id: persona.id, icon: profile?.icon, color: profile?.color ?? .slate,
                                        updatedAt: profile?.updatedAt ?? "", size: 40)
                                .accessibilityHidden(true)
                            Text(persona.title).font(.headline)
                            Spacer(minLength: 0)
                            if threads.contains(where: { $0.id == primary && $0.unread == true }) {
                                UnreadIndicator()
                            }
                            if phoneChannel?.id == persona.id {
                                Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                                    .accessibilityLabel("Selected")
                            }
                        }
                        .frame(minHeight: 48)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("tot.persona.open." + persona.id)
                    if let environment = store.personaEnvironment {
                        ForEach(threads.filter { $0.id != primary }) { thread in
                            NavigationLink(value: thread.reference(title: thread.title ?? persona.title,
                                                                   environment: environment)) {
                                HStack {
                                    Label(thread.title ?? "Side conversation", systemImage: "bubble.left")
                                        .font(.subheadline)
                                    Spacer()
                                    if thread.unread == true { UnreadIndicator() }
                                }
                                .frame(minHeight: 44)
                            }
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .refreshable { await store.refreshPhoneActivity() }
    }

    private var channelButton: some View {
        Button(action: openChannels) { Label("Channels", systemImage: "sidebar.left") }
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
                    }
            } else {
                conversation
                    .modifier(ChatDrawerDepth(progress: $drawerProgress))
                    .toolbar { ToolbarItem(placement: .topBarLeading) { channelButton } }
                    .navigationDestination(item: $phoneChannel) { channel in
                        PhoneChannelView(channel: channel, hostID: store.connection?.instanceId ?? "",
                                         openChannels: openChannels, openTeam: openProjectTeam, voice: voice,
                                         openVoice: { if let api = store.api { startVoice(api) } },
                                         callDock: AnyView(callDock))
                            .id(channel.id)
                            .modifier(ChatDrawerDepth(progress: $drawerProgress))
                            .navigationBarBackButtonHidden()
                    }
            }
        }
        .sheet(isPresented: $showingFind) {
            ThreadMessageSearch(source: .main(store.conversationRows)) { id in
                store.jumpTarget = id
                showingFind = false
            }
        }
        .sheet(isPresented: $showPhonePersonas) {
            NavigationStack {
                personaList
                .task { await store.refreshPhoneActivity() }
                .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                .overlay {
                    if store.phonePersonas.isEmpty {
                        ContentUnavailableView {
                            Label("No personas yet", systemImage: "person.2")
                        } actions: {
                            if store.connection?.scopes.contains("settings:write") == true {
                                Button("New persona", systemImage: "plus") { creatingPersona = true }
                                    .buttonStyle(.borderedProminent)
                            }
                        }
                    }
                }
                .sheet(isPresented: $creatingPersona) { NewPersonaSheet() }
                .navigationTitle("Personas").inlineNavigationTitle()
                .toolbar { ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { showPhonePersonas = false }
                } }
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
                .sheetSizing()
        }
        .sheet(item: $notificationWorker) { worker in
            NavigationStack {
                WorkerThreadView(worker: worker, requestKey: workerQuestion)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { notificationWorker = nil } } }
            }.sheetSizing()
        }
        .sheet(item: $activityDrawer) { route in
            NavigationStack {
                switch route {
                case .inFlight:
                    ThreadsView(inFlightOnly: true, openChannel: openDrawerChannel)
                        .inlineNavigationTitle()
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) { Button("Done") { activityDrawer = nil } }
                        }
                        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                case .project(let project, let team):
                    ProjectActivityView(group: project, openChannel: openDrawerChannel, team: team)
                }
            }
            // Keep the initial detent stable as activity refreshes. An empty drawer starts
            // at medium, and opening a worker still expands it to full height.
            .sheetSizing(expandable: route.opensCompact)
            .accessibilityAction(.escape) { activityDrawer = nil }
        }
        .onOpenURL { url in
            guard url.scheme == "tot", url.host == "project" else { return }
            activityLink = url
            openLiveActivity()
        }
        .onChange(of: store.jumpTarget) { _, target in if target != nil { phoneChannel = nil; section = nil } }
        .onChange(of: store.composerFocusRequest) { _, _ in phoneChannel = nil; section = nil }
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

    private func setCallPresentation(_ presentation: CallPresentation) {
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.34, extraBounce: 0)) {
            callPresentation = presentation
        }
    }

    private func expandCall() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        setCallPresentation(.fullScreen)
    }

    private func startVoice(_ api: BackendClient) {
        guard !voice.active else { expandCall(); return }
        callStarted = .now
        expandCall()
        voice.start(api: api, projectId: phoneChannel?.projectId)
    }

    private func endCall() {
        closeCallPresentation()
        voice.end()
    }

    private func closeCallPresentation() {
        guard !callDockClosing else { return }
        guard callMinimized else { setCallPresentation(.closed); return }
        // Keep the pill and its inset mounted while its chrome leaves, even if the host
        // has already acknowledged End. Only release the transcript inset afterward.
        withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .smooth(duration: 0.28),
                      completionCriteria: .removed) {
            callPresentation = .closingCompact
        } completion: {
            guard callDockClosing else { return }
            setCallPresentation(.closed)
        }
    }

    @ViewBuilder private var callDock: some View {
        if !callMinimized && !callDockClosing && (voice.overviewWorking || voice.overviewNotice != nil) {
            LiveVoiceOverviewStatus(voice: voice)
        } else if let api = store.api, callMinimized || callDockClosing || voice.endedReason != nil {
            LiveVoiceBar(voice: voice, motion: callMotion, compact: callMinimized || callDockClosing,
                         dismissing: callDockClosing, retry: { startVoice(api) }, end: endCall, expand: expandCall)
                .padding(.horizontal, 12)
                .padding(.bottom, 6)
                .transition(.identity)
        }
    }

    private func openInFlight() {
        activityDrawer = .inFlight(compact: store.phoneFlightIsEmpty)
    }

    private func openProjectTeam(_ channel: TotStore.PhoneChannel) {
        guard let team = store.phoneProjectTeam(for: channel) else { return }
        activityDrawer = .project(team, team: true)
    }

    private func openDrawerChannel(_ channel: TotStore.PhoneChannel) {
        if phoneChannel?.id != channel.id { selectPhoneChannel(channel) }
        activityDrawer = nil
    }

    private func selectPhoneChannel(_ channel: TotStore.PhoneChannel) {
        warmPhoneChannel(channel)
        openPhoneChannel(channel)
    }

    private func warmPhoneChannel(_ channel: TotStore.PhoneChannel) {
        guard let api = store.api, let worker = store.phoneThread(for: channel) else { return }
        WorkerThreadCache.warm(worker, instance: api.record.instanceId, api: api)
    }

    private func openPhoneChannel(_ channel: TotStore.PhoneChannel) {
        closeChannels()
        phoneChannel = channel
    }

    private func openChannels() {
        if channelsOpen {
            closeChannels()
            return
        }
        guard !channelsPresented else { return }
        prepareChannels()
    }

    private func prepareChannels() {
        #if canImport(UIKit)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #endif
        // Seed the list before insertion so its header and count travel with the panel,
        // even if the host is busy and the catalog refresh takes another frame.
        channelsOpeningFolders = store.api?.projectFolders.rows ?? []
        drawerProgress = 0
        channelsOpen = true
    }

    private var conversation: some View {
        ConversationView(questionTarget: $questionTarget,
                         callDock: phoneChannel == nil ? AnyView(callDock) : nil,
                         composerCovered: phoneChannel != nil,
                         openActivity: openInFlight)
            .environment(\.openProjectChat, selectPhoneChannel)
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
            .toolbar {
                // Principal centers on the screen, not between the leading and trailing items.
                ToolbarItem(placement: .principal) {
                    ZStack {
                        CompanionView(motionPaused: voice.active).frame(width: 42, height: 42)
                            .opacity(voice.active ? 0 : 1)
                        LiveVoiceOrb(phase: voice.phase, size: 44, motionPaused: callExpanded || !voice.active)
                            .opacity(voice.active ? 1 : 0)
                    }
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.23), value: voice.active)
                        .opacity(callExpanded && !reduceMotion ? 0 : 1)
                        .frame(width: 52, height: 52)
                        .background {
                            if !reduceMotion, phoneChannel == nil, callPresentation == .closed {
                                // The stable header is the call's origin, but its canvas stays mounted.
                                Color.clear.frame(width: 60, height: 60)
                                    .matchedGeometryEffect(id: "call-orb", in: callMotion)
                                    .allowsHitTesting(false)
                            }
                        }
                        .contentShape(.rect)
                        // Absorb taps over the decoration before they reach the transcript behind the bar.
                        .onTapGesture { }
                        .accessibilityRepresentation { Text(store.nickname).accessibilityAddTraits(.isHeader) }
                }.sharedBackgroundVisibility(.hidden)
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Find in conversation", systemImage: "magnifyingglass") { showingFind = true }
                        .keyboardShortcut("f", modifiers: .command)
                }
                // Hide the bar's automatic capsule so the button's own circle is the only glass.
                if let api = store.api, api.record.canChat, !voice.active {
                    ToolbarItem(placement: .topBarTrailing) {
                        LiveVoiceButton { startVoice(api) }
                    }.sharedBackgroundVisibility(.hidden)
                }
            }

    }

    private func clearHostNavigation() {
        voice.cancel()
        callPresentation = .closed
        voice.endedReason = nil
        openingByPan = false
        drawerProgress = 0
        channelsOpen = false
        channelsDismissal = nil
        channelsOpeningFolders = []
        phoneChannel = nil
        showPhonePersonas = false
        showingFind = false
        showPairing = false
        section = nil
        questionTarget = nil
        notificationWorker = nil
        workerQuestion = nil
        notificationRoutine = nil
        activityDrawer = nil
        store.jumpTarget = nil
        showBrowser = false
        if browser.started { browser.stop() }
        browser = BrowserModel()
    }

    private func openLiveActivity() {
        guard let url = activityLink, scenePhase == .active, store.phase == "Connected", !store.restoredSnapshot else { return }
        activityLink = nil
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        guard let instance = items?.first(where: { $0.name == "instance" })?.value,
              instance == store.connection?.instanceId,
              let key = items?.first(where: { $0.name == "project" })?.value else { return }
        closeChannels()
        showBrowser = false; section = nil; notificationWorker = nil; notificationRoutine = nil
        if let group = store.projectActivity.first(where: { $0.id == key }) { activityDrawer = .project(group, team: false) }
        else if key.hasPrefix("thread:") {
            // A thread's own activity, keyed "thread:<environment>\u{0}<thread>", opens that exact thread.
            activityDrawer = nil
            let parts = key.dropFirst("thread:".count)
                .split(separator: "\u{0}", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
            if parts.count == 2 {
                notificationWorker = store.threadReference(threadId: parts[1], environmentId: parts[0].isEmpty ? nil : parts[0])
            }
        } else { activityDrawer = nil }
    }

    private func openNotification() {
        guard scenePhase == .active, let route = NativeNotifications.shared.route, let connection = store.connection,
              store.phase == "Connected", !store.restoredSnapshot else { return }
        defer { NativeNotifications.shared.clearRoute() }
        guard route.instanceId == connection.instanceId else {
            store.error = "This notification belongs to a different Tot host."; return
        }
        phoneChannel = nil
        activityDrawer = nil; section = nil; showBrowser = false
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
        case .chats:
            if let connection = store.connection, RuneWorkspaceView.canOpen(connection), let api = store.api {
                NativeChats(api: api)
            } else {
                ContentUnavailableView("Reconnect to Tot", systemImage: "network.slash")
            }
        case .settings: SettingsView()
        case .threads:
            ThreadsView()
                .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
        case .terminals: AgentTerminalsView()
        case .limits: TokenUsageView()
        }
    }
}

// Read the gesture binding only at the moving layers. Rebuilding the chat
// and project list on each pan event competes with the interactive transition.
private struct ChatDrawerDepth: ViewModifier {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var progress: CGFloat

    func body(content: Content) -> some View {
        // Scale the mounted chat without changing the transcript’s layout or scroll position.
        let scale = reduceMotion ? 1 : 1 - 0.035 * min(1, progress / 0.6)
        content
            .geometryGroup()
            .scaleEffect(scale)
            .background { theme.background.ignoresSafeArea() }
    }
}

private struct DrawerBackdrop: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @Binding var progress: CGFloat

    var body: some View {
        let base = scheme == .dark ? Color.black : Color.white
        Rectangle()
            .fill(.ultraThinMaterial)
            .overlay {
                DrawerShade(base: base, progress: progress)
            }
            .background(opaque ? base : .clear)
            .modifier(DrawerFade(progress: progress, range: 0...0.32))
    }
}

/// Keep the chat obscured while the lighter edge travels with the drawer.
nonisolated private struct DrawerShade: View, Animatable {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let base: Color
    var progress: CGFloat

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    var body: some View {
        let amount = min(1, max(0, progress))
        let edge = reduceMotion ? 1 : amount
        // Reserve a quarter-width beyond the edge to feather it during a drag.
        LinearGradient(stops: [
            .init(color: base.opacity(0.82), location: 0),
            .init(color: base.opacity(0.82 - 0.04 * amount), location: 0.60 / 1.25),
            .init(color: base.opacity(0.82 - 0.19 * amount), location: 0.78 / 1.25),
            .init(color: base.opacity(0.82 - 0.54 * amount), location: 1 / 1.25),
            .init(color: base.opacity(0.82), location: 1)
        ], startPoint: UnitPoint(x: edge - 1, y: 0.5), endPoint: UnitPoint(x: edge + 0.25, y: 0.5))
    }
}
