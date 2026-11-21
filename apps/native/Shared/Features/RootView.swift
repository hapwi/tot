import AVFAudio
import SwiftUI

extension EnvironmentValues {
    @Entry var voiceModeExpanded = false
}

struct RootView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("Tot.voice.greetingName") private var greetingName = ""
    @State private var voice = VoiceMode()
    @State private var headerOrb = CGRect.zero
    @State private var showGreetingSetup = false
    @State private var setupName = ""
    @State private var section: TotSection?
    @State private var showPairing = false
    @State private var browser = BrowserModel()
    @State private var showBrowser = false
    @State private var questionTarget: String?
    @State private var activityLink: URL?
    @State private var activityProject: ProjectActivity?
    @State private var notificationRoutine: NativeNotifications.Route?
    @State private var notificationWorker: WorkerReference?
    @State private var workerQuestion: String?

    var body: some View { content.modifier(CompanionActivity()) }

    private var voiceReplies: [String: VoiceReply] { voice.replies(in: store) }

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
                    .safeAreaInset(edge: .top, spacing: 0) {
                        if voice.presentation == .minimized { resumeVoice }
                    }
                    .navigationTitle("")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        // Principal centers on the screen, not between the leading and trailing items.
                        ToolbarItem(placement: .principal) {
                            Button(action: openVoice) {
                                Color.clear
                                    .frame(width: 56, height: 56)
                                    .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { headerOrb = $0 }
                                    .offset(y: 6)
                                    .frame(width: 52, height: 52)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(voice.presentation == .minimized ? "Resume voice mode" : "Open voice mode")
                            .accessibilityIdentifier("tot.voice.open")
                            .disabled(store.connection?.canChat != true)
                        }.sharedBackgroundVisibility(.hidden)
                        // Hide the bar's automatic capsule so the button's own circle is the only glass.
                        ToolbarItem(placement: .topBarTrailing) {
                            moreMenu
                        }.sharedBackgroundVisibility(.hidden)
                    }
            }
        }
        .environment(\.voiceModeExpanded, voice.presentation == .expanded)
        .accessibilityHidden(voice.presentation == .expanded)
        .allowsHitTesting(voice.presentation != .expanded)
        .background {
            if let transport = voice.transport {
                LiveVoiceMediaView(transport: transport)
                    .frame(width: 1, height: 1)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .overlay {
            if store.state != nil, store.connection != nil, !showPairing, store.phase != "Pairing required" {
                VoiceModeView(voice: voice, headerOrb: headerOrb)
            }
        }
        .alert("What should Tot call you?", isPresented: $showGreetingSetup) {
            TextField("First name", text: $setupName).textContentType(.givenName)
            Button("Continue") {
                greetingName = String(setupName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
                openVoice()
            }
            .disabled(setupName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your greeting name stays on this iPhone. During a Live Voice call, OpenAI processes microphone audio and recent conversation context.")
        }
        .onChange(of: voiceReplies) { _, replies in voice.receive(replies) }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.didBecomeInactiveNotification,
                                                        object: AVAudioSession.sharedInstance())) { event in
            let context = event.userInfo?[AVAudioSession.deactivationContextKey] as? AVAudioSession.DeactivationContext
            if context?.interruptionContext != nil { voice.interrupted() }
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
            .sheetSizing(expandable: selected == .threads || selected == .terminals, openingHeight: selected == .terminals ? .medium : .fraction(0.68))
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
            if phase == .background { voice.minimize() }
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
        .onChange(of: store.jumpTarget) { _, target in if target != nil { section = nil } }
        .onChange(of: store.composerFocusRequest) { _, _ in section = nil }
        .onChange(of: store.restoredSnapshot) { _, restored in if !restored { openNotification(); openLiveActivity() } }
        .onChange(of: NativeNotifications.shared.route, initial: true) { _, _ in openNotification() }
        .onChange(of: NativeNotifications.shared.token) { _, _ in
            Task { await NativeNotifications.shared.synchronize(store: store, active: scenePhase == .active) }
        }
        .onChange(of: store.phase) { _, phase in
            if phase == "Pairing required" { voice.end(resetContext: true) }
            if phase == "Connected" {
                openNotification(); openLiveActivity()
                Task { await NativeNotifications.shared.synchronize(store: store, active: scenePhase == .active) }
            }
        }
        .onChange(of: store.connection?.deviceId) { _, _ in
            voice.end(resetContext: true)
            showPairing = false; section = nil; questionTarget = nil; notificationWorker = nil
        }
    }

    private var resumeVoice: some View {
        Button(action: openVoice) {
            Label("Voice mode paused", systemImage: "waveform")
                .font(.tot(.footnote, weight: .medium))
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule)
        .accessibilityHint("Returns to voice mode")
        .accessibilityIdentifier("tot.voice.resume")
        .frame(maxWidth: .infinity)
        .padding(.vertical, 3)
    }

    private func openVoice() {
        guard !greetingName.isEmpty else {
            setupName = ""
            showGreetingSetup = true
            return
        }
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        voice.open(name: greetingName, store: store)
    }

    @ViewBuilder private var moreMenu: some View {
        #if canImport(UIKit)
        MoreMenuButton(api: store.api) { section = $0 }
            .frame(width: 44, height: 44)
            .glassEffect(.regular.interactive(), in: .circle)
        #else
        Menu {
            Button("Threads", systemImage: "person.2") { section = .threads }
                .accessibilityIdentifier("tot.threads")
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
        voice.minimize()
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
        voice.minimize()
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
        case .threads:
            ThreadsView().navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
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
        var count: Int?

        func menu() -> UIMenu {
            func item(_ title: String, _ image: UIImage?, _ id: String, _ section: TotSection) -> UIAction {
                UIAction(title: title, image: image, identifier: UIAction.Identifier(id)) { _ in self.select?(section) }
            }
            let terminals = item("Terminals", UIImage(systemName: "terminal"), "tot.terminals", .terminals)
            terminals.subtitle = count.map { "\($0) running" } ?? "— running"
            return UIMenu(children: [
                item("Threads", UIImage(systemName: "person.2"), "tot.threads", .threads),
                terminals,
                item("Provider limits", UIImage(named: "LimitsChart"), "tot.limits", .limits),
                item("Settings", UIImage(systemName: "gearshape"), "tot.settings", .settings)
            ])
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
        button.menu = coordinator.menu()
        button.addAction(UIAction { [weak button] _ in
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            if let button { coordinator.refreshCount(for: button) }
        }, for: .menuActionTriggered)
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        let coordinator = context.coordinator
        coordinator.select = select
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
